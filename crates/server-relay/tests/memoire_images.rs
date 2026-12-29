//! Mémoire d'images des sessions d'agent IA, mesurée sur les allocations réelles : le plafond commun
//! tient quand plusieurs sessions sont au pire cas en même temps. Plafond et images réduits d'autant,
//! pour un essai court. OpenH264 alloue hors de ce compteur : voir `ai_viewer/h264.rs`.

#![allow(clippy::expect_used)]

use std::alloc::{GlobalAlloc, Layout, System};
use std::io::Cursor;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Barrier, Mutex, PoisonError};

use image::{ImageFormat, Rgb, RgbImage};
use rmm_protocol::desktop::{JpegTile, VideoCodec, VideoFrame, VideoFrameHeader, encode_tiles};
use rmm_server_core::OrgId;
use rmm_server_relay::ai_viewer::budget::{ImageBudget, OrgImages};
use rmm_server_relay::ai_viewer::frame::{FrameStore, snapshot_of};

/// Allocateur du système, avec le compte des octets vivants de tous les fils et son pic.
struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

// SAFETY: chaque appel est transmis tel quel à `System` ; seuls des compteurs atomiques sont ajoutés.
unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        let live = LIVE.fetch_add(layout.size(), Ordering::SeqCst) + layout.size();
        PEAK.fetch_max(live, Ordering::SeqCst);
        // SAFETY: mêmes obligations que l'appelant.
        unsafe { System.alloc(layout) }
    }

    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        LIVE.fetch_sub(layout.size(), Ordering::SeqCst);
        // SAFETY: mêmes obligations que l'appelant.
        unsafe { System.dealloc(ptr, layout) }
    }
}

#[global_allocator]
static ALLOCATOR: Counting = Counting;

/// Un essai à la fois : le compteur est commun au processus.
static ALONE: Mutex<()> = Mutex::new(());

/// Pic des octets alloués pendant `work`, au-dessus de ce qui l'était déjà.
fn peak(work: impl FnOnce()) -> usize {
    let before = LIVE.load(Ordering::SeqCst);
    PEAK.store(before, Ordering::SeqCst);
    work();
    PEAK.load(Ordering::SeqCst) - before
}

const MIB: usize = 1024 * 1024;

fn images(budget: &Arc<ImageBudget>, org: &str) -> OrgImages {
    budget.share(OrgId::new(org).expect("org"))
}

/// Bruit : rien ne se compresse, l'encodeur PNG prend toute sa place.
fn noise(width: u32, height: u32) -> RgbImage {
    let mut state = 0x9E37_79B9u32;
    RgbImage::from_fn(width, height, |_, _| {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        let [r, g, b, _] = state.to_le_bytes();
        Rgb([r, g, b])
    })
}

/// Image clé carrée, en tuiles de 256 pixels de bruit.
fn keyframe(side: u16) -> VideoFrame {
    const TILE: u16 = 256;
    let mut jpeg = Vec::new();
    noise(u32::from(TILE), u32::from(TILE))
        .write_to(&mut Cursor::new(&mut jpeg), ImageFormat::Jpeg)
        .expect("jpeg");
    let step = || (0..side).step_by(usize::from(TILE));
    let tiles: Vec<_> = step()
        .flat_map(|y| step().map(move |x| (x, y)))
        .map(|(x, y)| JpegTile {
            x,
            y,
            width: TILE,
            height: TILE,
            jpeg: jpeg.clone(),
        })
        .collect();
    VideoFrame {
        header: VideoFrameHeader {
            codec: VideoCodec::JpegTiles,
            keyframe: true,
            screen: 0,
            width: side,
            height: side,
            timestamp_us: 0,
            input_seq: 0,
        },
        body: encode_tiles(&tiles).expect("tuiles"),
    }
}

#[test]
fn plusieurs_sessions_au_pire_cas_restent_sous_le_plafond_commun() {
    const SESSIONS: usize = 6;
    const CEILING: usize = 48 * MIB;
    let _alone = ALONE.lock().unwrap_or_else(PoisonError::into_inner);
    let frame = keyframe(1024);
    let budget = Arc::new(ImageBudget::new(CEILING, CEILING / 4 * 3));
    let (done, refused) = (AtomicUsize::new(0), AtomicUsize::new(0));
    // Chaque session garde sa capture jusqu'à ce que toutes aient fini leur tour : ensemble, elles
    // demandent plus que le plafond, donc des refus sont certains.
    let turn = Barrier::new(SESSIONS);
    let count = |ok: bool| {
        let counter = if ok { &done } else { &refused };
        counter.fetch_add(1, Ordering::Relaxed);
    };
    let used = peak(|| {
        std::thread::scope(|scope| {
            for session in 0..SESSIONS {
                let memory = images(&budget, ["org_a", "org_b", "org_c"][session % 3]);
                let (frame, count, turn) = (&frame, &count, &turn);
                scope.spawn(move || {
                    let mut store = FrameStore::new(memory.clone());
                    for _ in 0..5 {
                        // Une capture lit l'image courante pendant que la suivante se compose.
                        let current = store.current();
                        let _shot = std::thread::scope(|scope| {
                            let capture = scope.spawn(|| {
                                let (image, geometry) = current?;
                                let shot = snapshot_of(image, geometry, 1000, &memory);
                                count(shot.is_ok());
                                shot.ok()
                            });
                            count(store.push(frame).is_ok());
                            capture.join().expect("capture")
                        });
                        turn.wait();
                    }
                });
            }
        });
    });
    // Hors du plafond ici : les copies des tuiles compressées, que le spectateur réserve avec la
    // trame, et les piles des fils.
    let slack = SESSIONS * frame.body.len() + MIB;
    assert!(
        used <= CEILING + slack,
        "{used} octets alloués pour un plafond de {CEILING}"
    );
    assert!(done.into_inner() > 0, "des sessions passent");
    assert!(refused.into_inner() > 0, "le plafond est atteint");
    assert_eq!(budget.used(), 0, "tout est rendu");
}

/// Une capture n'alloue jamais plus que sa réservation, réduite ou non, même sur une image qui ne se
/// compresse pas.
#[test]
fn une_capture_alloue_moins_que_sa_reservation() {
    let _alone = ALONE.lock().unwrap_or_else(PoisonError::into_inner);
    let frame = keyframe(1024);
    for max_side in [1568, 1000, 300] {
        let budget: Arc<ImageBudget> = Arc::default();
        let memory = images(&budget, "org_a");
        let mut store = FrameStore::new(memory.clone());
        assert!(store.push(&frame).expect("image clé"));
        let (image, geometry) = store.current().expect("image");
        drop(store);
        let mut result = None;
        let used = peak(|| result = Some(snapshot_of(image, geometry, max_side, &memory)));
        let _shot = result.expect("capture").expect("place");
        let reserved = budget.used();
        assert!(
            used <= reserved,
            "grand côté {max_side} : {used} octets alloués, {reserved} réservés"
        );
    }
}
