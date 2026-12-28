//! Image courante d'une session de bureau, reconstituée **côté serveur** à partir du flux que
//! l'agent envoie aux navigateurs : H.264 (Annex B, décodé par OpenH264) ou tuiles JPEG du repli
//! (décodeur Rust pur). Sert les captures rendues à un agent IA (ADR 0022, dépannage visuel).
//!
//! - H.264 : chaque image doit être décodée dans l'ordre (une image delta s'applique à la
//!   précédente). Rien n'est rendu avant la première image clé ; une erreur de décodage ou une
//!   perte d'images ([`FrameStore::reset`]) fait attendre la prochaine image clé, que l'appelant
//!   redemande à l'agent.
//! - Tuiles JPEG : une image clé couvre tout l'écran ; une image delta remplace les tuiles
//!   modifiées dans l'image courante.
//!
//! La capture ([`FrameStore::snapshot`]) est réduite à `max_side` pixels de grand côté (ratio
//! gardé), encodée en PNG, avec son empreinte SHA-256 : l'image elle-même n'est jamais conservée
//! au-delà de la session.

use std::io::Cursor;
use std::sync::Arc;

use image::imageops::FilterType;
use image::{ImageFormat, RgbImage};
use openh264::decoder::{DecodedYUV, Decoder};
use openh264::formats::YUVSource;
use openh264::nal_units;
use rmm_protocol::desktop::{VideoCodec, VideoFrame, decode_tiles};
use sha2::{Digest, Sha256};

/// Pixels au plus d'une image reconstituée : 4096 × 4096, la plus grande image que les agents savent
/// envoyer en tuiles (`MAX_TILES` tuiles de 64 × 64). Au-delà de 4096 × 2304, ils réduisent l'image
/// de moitié : un écran 8K (3840 × 2160 envoyés) et huit écrans 4K alignés (15360 × 1080 envoyés)
/// tiennent dessous.
pub const MAX_PIXELS: u64 = 16_777_216;

/// Côté d'une tuile, au plus. Les agents découpent l'image en carrés de 64 pixels : une tuile décodée
/// reste petite devant l'image.
const MAX_TILE_SIDE: u16 = 512;

/// Image d'une trame inexploitable.
#[derive(Debug, thiserror::Error)]
pub enum FrameError {
    #[error("image trop grande : {0}×{1}")]
    TooLarge(u32, u32),
    #[error("décodage H.264 : {0}")]
    H264(String),
    #[error("tuiles JPEG : {0}")]
    Tiles(String),
    #[error("capture PNG : {0}")]
    Png(String),
}

/// Géométrie de l'image courante : ce qu'un agent IA voit, et ce que l'agent du poste attend en
/// coordonnées d'entrée (pixels de l'image reçue, `DesktopControl`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Geometry {
    pub width: u32,
    pub height: u32,
    /// Écran affiché (index de `ScreenInfo`), ou `ALL_SCREENS`.
    pub screen: u8,
}

/// Capture rendue à un agent IA.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    /// Image PNG, réduite.
    pub png: Vec<u8>,
    /// Dimensions de la capture.
    pub width: u32,
    pub height: u32,
    /// Image d'origine (coordonnées d'entrée de l'agent du poste).
    pub frame: Geometry,
    /// Empreinte SHA-256 (hexadécimal) de `png`.
    pub sha256: String,
}

/// Dimensions d'une capture réduite à `max_side` pixels de grand côté, ratio gardé.
pub fn scaled(width: u32, height: u32, max_side: u32) -> (u32, u32) {
    let side = width.max(height);
    if side <= max_side || side == 0 {
        return (width, height);
    }
    let scale = |value: u32| {
        let scaled =
            (u64::from(value) * u64::from(max_side) + u64::from(side) / 2) / u64::from(side);
        u32::try_from(scaled.max(1)).unwrap_or(1)
    };
    (scale(width), scale(height))
}

fn check_size(width: u32, height: u32) -> Result<(), FrameError> {
    if u64::from(width) * u64::from(height) > MAX_PIXELS {
        return Err(FrameError::TooLarge(width, height));
    }
    Ok(())
}

/// Décode une tuile JPEG annoncée `width × height`. Les dimensions de l'en-tête JPEG sont lues et
/// comparées **avant** tout décodage, puis le décodage est borné à ces dimensions : une tuile qui
/// annonce une image démesurée est refusée sans rien allouer (#54).
fn decode_tile(jpeg: &[u8], width: u16, height: u16) -> Result<RgbImage, FrameError> {
    let (w, h) = (u32::from(width), u32::from(height));
    let announced = image::ImageReader::with_format(Cursor::new(jpeg), ImageFormat::Jpeg)
        .into_dimensions()
        .map_err(|error| FrameError::Tiles(error.to_string()))?;
    if announced != (w, h) {
        return Err(FrameError::Tiles("tuile aux dimensions inattendues".into()));
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(w);
    limits.max_image_height = Some(h);
    // Trois octets par pixel (RVB), plus une marge pour les tampons du décodeur comptés par `image`.
    limits.max_alloc = Some(
        u64::from(w)
            .saturating_mul(u64::from(h))
            .saturating_mul(3)
            .saturating_add(TILE_ALLOC_MARGIN),
    );
    let mut reader = image::ImageReader::with_format(Cursor::new(jpeg), ImageFormat::Jpeg);
    reader.limits(limits);
    let decoded = reader
        .decode()
        .map_err(|error| FrameError::Tiles(error.to_string()))?;
    // Niveaux de gris : converti en RVB à la taille de la tuile, déjà vérifiée.
    let rgb = decoded.into_rgb8();
    if rgb.dimensions() != (w, h) {
        return Err(FrameError::Tiles("tuile aux dimensions inattendues".into()));
    }
    Ok(rgb)
}

/// Surface cumulée des tuiles d'une trame, au plus, en multiple de la surface de l'image. L'agent
/// découpe l'image en grille (aucun recouvrement) : au-delà, des tuiles qui se recouvrent ne
/// feraient que multiplier le décodage (#286).
const MAX_TILE_COVERAGE: u64 = 2;

/// Marge d'allocation accordée au décodage d'une tuile, au-delà de son image RVB.
const TILE_ALLOC_MARGIN: u64 = 1024 * 1024;

/// Image courante d'une session de bureau.
#[derive(Default)]
pub struct FrameStore {
    decoder: Option<Decoder>,
    /// Codec et dimensions (en-tête) de la dernière image clé acceptée.
    stream: Option<(VideoCodec, u16, u16)>,
    /// Partagée avec les captures en cours (`Arc`) : une capture travaille sur sa copie, hors du
    /// verrou du décodage (#286).
    image: Option<Arc<RgbImage>>,
    screen: u8,
    awaiting_keyframe: bool,
    /// Images appliquées depuis l'ouverture.
    applied: u64,
}

impl std::fmt::Debug for FrameStore {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FrameStore")
            .field("stream", &self.stream)
            .field("geometry", &self.geometry())
            .field("awaiting_keyframe", &self.awaiting_keyframe)
            .field("applied", &self.applied)
            .finish_non_exhaustive()
    }
}

impl FrameStore {
    pub fn new() -> Self {
        Self {
            awaiting_keyframe: true,
            ..Self::default()
        }
    }

    /// Géométrie de l'image courante, s'il y en a une.
    pub fn geometry(&self) -> Option<Geometry> {
        self.image.as_ref().map(|image| Geometry {
            width: image.width(),
            height: image.height(),
            screen: self.screen,
        })
    }

    /// Image courante et sa géométrie, s'il y en a une : à capturer hors du verrou du décodage.
    pub fn current(&self) -> Option<(Arc<RgbImage>, Geometry)> {
        let image = self.image.as_ref()?;
        let geometry = Geometry {
            width: image.width(),
            height: image.height(),
            screen: self.screen,
        };
        Some((Arc::clone(image), geometry))
    }

    /// Images appliquées depuis l'ouverture (une capture « après l'action » attend la suivante).
    pub fn applied(&self) -> u64 {
        self.applied
    }

    /// Faut-il une image clé pour repartir ?
    pub fn awaiting_keyframe(&self) -> bool {
        self.awaiting_keyframe
    }

    /// Des images ont été perdues (file pleine) : l'image courante reste, mais la suite du flux
    /// H.264 n'est plus décodable avant la prochaine image clé.
    pub fn reset(&mut self) {
        self.decoder = None;
        self.awaiting_keyframe = true;
    }

    /// Applique une trame vidéo. `Ok(true)` : l'image courante a changé ; `Ok(false)` : trame
    /// ignorée (image delta avant une image clé). Une erreur remet le flux en attente d'une image
    /// clé : l'appelant en redemande une à l'agent.
    pub fn push(&mut self, frame: &VideoFrame) -> Result<bool, FrameError> {
        let header = &frame.header;
        if self.awaiting_keyframe && !header.keyframe {
            return Ok(false);
        }
        let stream = (header.codec, header.width, header.height);
        if header.keyframe && self.stream != Some(stream) {
            // Autre codec, autres dimensions (écran choisi, repli JPEG) : décodeur neuf.
            self.decoder = None;
        }
        let result = match header.codec {
            VideoCodec::H264 => self.push_h264(&frame.body),
            VideoCodec::JpegTiles => {
                self.push_tiles(header.keyframe, header.width, header.height, &frame.body)
            }
        };
        match result {
            Ok(updated) => {
                if header.keyframe {
                    self.stream = Some(stream);
                    self.awaiting_keyframe = false;
                }
                if updated {
                    self.screen = header.screen;
                    self.applied += 1;
                }
                Ok(updated)
            }
            Err(error) => {
                self.reset();
                if matches!(error, FrameError::TooLarge(..)) {
                    // Plus l'écran du poste : l'image d'avant n'est pas gardée.
                    self.image = None;
                }
                Err(error)
            }
        }
    }

    fn push_h264(&mut self, body: &[u8]) -> Result<bool, FrameError> {
        let decoder = match &mut self.decoder {
            Some(decoder) => decoder,
            None => self
                .decoder
                .insert(Decoder::new().map_err(|error| FrameError::H264(error.to_string()))?),
        };
        // Unité par unité (SPS, PPS, tranches) : la dernière image produite est l'image courante.
        let mut latest = None;
        for unit in nal_units(body) {
            let Some(yuv) = decoder
                .decode(unit)
                .map_err(|error| FrameError::H264(error.to_string()))?
            else {
                continue;
            };
            latest = Some(to_rgb(&yuv)?);
        }
        match latest {
            Some(image) => {
                self.image = Some(Arc::new(image));
                Ok(true)
            }
            None => Ok(false),
        }
    }

    fn push_tiles(
        &mut self,
        keyframe: bool,
        width: u16,
        height: u16,
        body: &[u8],
    ) -> Result<bool, FrameError> {
        let (w, h) = (u32::from(width), u32::from(height));
        check_size(w, h)?;
        let tiles = decode_tiles(body, width, height)
            .map_err(|error| FrameError::Tiles(error.to_string()))?;
        let covered = tiles.iter().fold(0u64, |sum, tile| {
            sum.saturating_add(u64::from(tile.width) * u64::from(tile.height))
        });
        if tiles
            .iter()
            .any(|tile| tile.width > MAX_TILE_SIDE || tile.height > MAX_TILE_SIDE)
        {
            return Err(FrameError::Tiles("tuile trop grande".into()));
        }
        if covered > (u64::from(w) * u64::from(h)).saturating_mul(MAX_TILE_COVERAGE) {
            return Err(FrameError::Tiles("tuiles qui se recouvrent".into()));
        }
        let mut canvas = match self.image.take() {
            // Copie sur écriture : l'image d'avant reste entière pour qui la lit (capture, état lu
            // par le code asynchrone) pendant que la suivante se compose.
            Some(image) if !keyframe && image.dimensions() == (w, h) => Arc::unwrap_or_clone(image),
            Some(_) | None if !keyframe => {
                return Err(FrameError::Tiles(
                    "image delta sans image courante de mêmes dimensions".into(),
                ));
            }
            _ => RgbImage::new(w, h),
        };
        for tile in &tiles {
            let decoded = decode_tile(&tile.jpeg, tile.width, tile.height)?;
            image::imageops::replace(&mut canvas, &decoded, i64::from(tile.x), i64::from(tile.y));
        }
        self.image = Some(Arc::new(canvas));
        Ok(true)
    }

    /// Capture de l'image courante, réduite à `max_side` pixels de grand côté ; `None` avant la
    /// première image.
    pub fn snapshot(&self, max_side: u32) -> Result<Option<Snapshot>, FrameError> {
        match self.current() {
            Some((image, frame)) => snapshot_of(&image, frame, max_side).map(Some),
            None => Ok(None),
        }
    }
}

/// Capture d'une image, réduite à `max_side` pixels de grand côté.
pub fn snapshot_of(
    image: &RgbImage,
    frame: Geometry,
    max_side: u32,
) -> Result<Snapshot, FrameError> {
    let (width, height) = scaled(frame.width, frame.height, max_side);
    let resized;
    let shown = if (width, height) == image.dimensions() {
        image
    } else {
        resized = image::imageops::resize(image, width, height, FilterType::Triangle);
        &resized
    };
    let mut png = Vec::new();
    shown
        .write_to(&mut Cursor::new(&mut png), ImageFormat::Png)
        .map_err(|error| FrameError::Png(error.to_string()))?;
    let sha256 = hex(&Sha256::digest(&png));
    Ok(Snapshot {
        png,
        width,
        height,
        frame,
        sha256,
    })
}

/// Image YUV décodée → RVB, aux dimensions du décodeur (et non de l'en-tête).
fn to_rgb(yuv: &DecodedYUV<'_>) -> Result<RgbImage, FrameError> {
    let (width, height) = yuv.dimensions();
    let (w, h) = (
        u32::try_from(width).map_err(|_| FrameError::TooLarge(u32::MAX, 0))?,
        u32::try_from(height).map_err(|_| FrameError::TooLarge(0, u32::MAX))?,
    );
    check_size(w, h)?;
    let mut rgb = vec![0u8; width * height * 3];
    yuv.write_rgb8(&mut rgb);
    RgbImage::from_raw(w, h, rgb)
        .ok_or_else(|| FrameError::H264("image décodée incohérente".into()))
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use openh264::encoder::Encoder;
    use openh264::formats::{RgbSliceU8, YUVBuffer};
    use rmm_desktop::jpeg::JpegTiles;
    use rmm_desktop::pipeline::FrameEncoder;
    use rmm_desktop::pixels::Frame;
    use rmm_protocol::desktop::{ALL_SCREENS, VideoFrameHeader};

    use super::*;

    const W: usize = 320;
    const H: usize = 240;

    /// Image de référence : moitié gauche rouge, moitié droite bleue, et un carré blanc de 40 px en
    /// (`square_x`, 100).
    fn reference_rgb(square_x: usize) -> Vec<u8> {
        let mut rgb = vec![0u8; W * H * 3];
        for y in 0..H {
            for x in 0..W {
                let at = (y * W + x) * 3;
                let pixel = if (square_x..square_x + 40).contains(&x) && (100..140).contains(&y) {
                    [255, 255, 255]
                } else if x < W / 2 {
                    [220, 30, 30]
                } else {
                    [30, 30, 220]
                };
                rgb[at..at + 3].copy_from_slice(&pixel);
            }
        }
        rgb
    }

    fn header(codec: VideoCodec, keyframe: bool, width: u16, height: u16) -> VideoFrameHeader {
        VideoFrameHeader {
            codec,
            keyframe,
            screen: ALL_SCREENS,
            width,
            height,
            timestamp_us: 0,
            input_seq: 0,
        }
    }

    /// Séquence H.264 de référence (Annex B), encodée par OpenH264 : une image clé, puis deux
    /// images delta où le carré blanc se déplace.
    fn h264_sequence() -> Vec<VideoFrame> {
        let mut encoder = Encoder::new().expect("encodeur");
        [20usize, 120, 220]
            .iter()
            .enumerate()
            .map(|(index, square)| {
                let rgb = reference_rgb(*square);
                let yuv = YUVBuffer::from_rgb8_source(RgbSliceU8::new(&rgb, (W, H)));
                let body = encoder.encode(&yuv).expect("encodage").to_vec();
                VideoFrame {
                    header: header(VideoCodec::H264, index == 0, W as u16, H as u16),
                    body,
                }
            })
            .collect()
    }

    fn pixel(store: &FrameStore, x: u32, y: u32) -> [u8; 3] {
        store.image.as_ref().expect("image").get_pixel(x, y).0
    }

    #[track_caller]
    fn near(actual: [u8; 3], expected: [u8; 3]) {
        let close = actual
            .iter()
            .zip(expected)
            .all(|(a, e)| (i16::from(*a) - i16::from(e)).abs() <= 40);
        assert!(close, "pixel {actual:?}, attendu ≈ {expected:?}");
    }

    #[test]
    fn rien_n_est_rendu_avant_la_premiere_image_cle() {
        let frames = h264_sequence();
        let mut store = FrameStore::new();
        assert_eq!(store.snapshot(1568).expect("capture"), None);
        // Image delta seule : ignorée, toujours rien.
        assert!(!store.push(&frames[1]).expect("ignorée"));
        assert_eq!(store.geometry(), None);
        assert!(store.awaiting_keyframe());
    }

    #[test]
    fn la_sequence_h264_de_reference_est_decodee_images_delta_comprises() {
        let frames = h264_sequence();
        assert!(frames[0].body.starts_with(&[0, 0, 0, 1]), "Annex B");
        let mut store = FrameStore::new();
        assert!(store.push(&frames[0]).expect("image clé"));
        assert_eq!(
            store.geometry(),
            Some(Geometry {
                width: 320,
                height: 240,
                screen: ALL_SCREENS
            })
        );
        near(pixel(&store, 10, 10), [220, 30, 30]);
        near(pixel(&store, 300, 10), [30, 30, 220]);
        near(pixel(&store, 40, 120), [255, 255, 255]);
        // Images delta : le carré a bougé, l'ancienne place a repris la couleur du fond.
        assert!(store.push(&frames[1]).expect("delta"));
        assert!(store.push(&frames[2]).expect("delta"));
        assert_eq!(store.applied(), 3);
        near(pixel(&store, 240, 120), [255, 255, 255]);
        near(pixel(&store, 40, 120), [220, 30, 30]);
        near(pixel(&store, 140, 120), [220, 30, 30]);
    }

    #[test]
    fn une_perte_fait_attendre_la_prochaine_image_cle() {
        let frames = h264_sequence();
        let mut store = FrameStore::new();
        store.push(&frames[0]).expect("image clé");
        store.reset();
        assert!(!store.push(&frames[1]).expect("ignorée"));
        // L'image courante reste lisible en attendant.
        assert!(store.snapshot(1568).expect("capture").is_some());
        // Un corps illisible : erreur, et attente d'une image clé.
        let garbage = VideoFrame {
            header: header(VideoCodec::H264, true, 320, 240),
            body: vec![0, 0, 0, 1, 0x65, 0xff, 0x00, 0x13],
        };
        let mut fresh = FrameStore::new();
        if fresh.push(&garbage).is_err() {
            assert!(fresh.awaiting_keyframe());
        }
    }

    fn bgra_frame(width: u32, height: u32, color: [u8; 3]) -> Frame {
        let mut frame = Frame::new(width, height);
        for px in frame.data.as_chunks_mut::<4>().0 {
            // BGRA
            px.copy_from_slice(&[color[2], color[1], color[0], 255]);
        }
        frame
    }

    #[test]
    fn les_tuiles_jpeg_sont_assemblees_dans_l_image_courante() {
        let mut encoder: Box<dyn FrameEncoder> = Box::new(JpegTiles::new());
        let mut frame = bgra_frame(200, 130, [20, 160, 20]);
        let key = encoder
            .encode(&frame, true, 20_000, 30)
            .expect("encodage")
            .expect("image clé");
        let mut store = FrameStore::new();
        // Delta avant toute image clé : ignorée.
        let early = VideoFrame {
            header: header(VideoCodec::JpegTiles, false, 200, 130),
            body: key.data.clone(),
        };
        assert!(!store.push(&early).expect("ignorée"));
        let first = VideoFrame {
            header: header(VideoCodec::JpegTiles, key.keyframe, 200, 130),
            body: key.data,
        };
        assert!(store.push(&first).expect("image clé"));
        near(pixel(&store, 199, 129), [20, 160, 20]);

        // Une zone change : seule sa tuile part, et elle est remplacée dans l'image.
        for y in 70..130 {
            for x in 140..200 {
                let at = y * frame.stride() + x * 4;
                frame.data[at..at + 4].copy_from_slice(&[240, 240, 240, 255]);
            }
        }
        let delta = encoder
            .encode(&frame, false, 20_000, 30)
            .expect("encodage")
            .expect("tuile modifiée");
        assert!(!delta.keyframe);
        let second = VideoFrame {
            header: header(VideoCodec::JpegTiles, false, 200, 130),
            body: delta.data,
        };
        assert!(store.push(&second).expect("delta"));
        near(pixel(&store, 170, 100), [240, 240, 240]);
        near(pixel(&store, 10, 10), [20, 160, 20]);
        assert_eq!(store.applied(), 2);
    }

    #[test]
    fn la_capture_est_reduite_a_1568_px_en_gardant_le_ratio() {
        assert_eq!(scaled(3840, 1080, 1568), (1568, 441));
        assert_eq!(scaled(1920, 1080, 1568), (1568, 882));
        assert_eq!(scaled(1080, 1920, 1568), (882, 1568));
        assert_eq!(scaled(1280, 720, 1568), (1280, 720));
        assert_eq!(scaled(1568, 10, 1568), (1568, 10));

        let mut store = FrameStore::new();
        let mut encoder: Box<dyn FrameEncoder> = Box::new(JpegTiles::new());
        let key = encoder
            .encode(&bgra_frame(400, 100, [200, 10, 10]), true, 20_000, 30)
            .expect("encodage")
            .expect("image");
        store
            .push(&VideoFrame {
                header: header(VideoCodec::JpegTiles, true, 400, 100),
                body: key.data,
            })
            .expect("image clé");
        let shot = store.snapshot(200).expect("capture").expect("image");
        assert_eq!((shot.width, shot.height), (200, 50));
        assert_eq!((shot.frame.width, shot.frame.height), (400, 100));
        assert!(shot.png.starts_with(&[0x89, b'P', b'N', b'G']));
        assert_eq!(shot.sha256, hex(&Sha256::digest(&shot.png)));
        assert_eq!(shot.sha256.len(), 64);
        let decoded = image::load_from_memory_with_format(&shot.png, ImageFormat::Png)
            .expect("png")
            .to_rgb8();
        assert_eq!(decoded.dimensions(), (200, 50));
        near(decoded.get_pixel(100, 25).0, [200, 10, 10]);
    }

    /// JPEG de référence `width × height`, en niveaux de gris ou en RVB.
    fn jpeg(width: u32, height: u32, gray: bool) -> Vec<u8> {
        let mut out = Vec::new();
        let image = if gray {
            image::DynamicImage::ImageLuma8(image::GrayImage::from_pixel(
                width,
                height,
                image::Luma([200]),
            ))
        } else {
            image::DynamicImage::ImageRgb8(RgbImage::from_pixel(
                width,
                height,
                image::Rgb([200, 10, 10]),
            ))
        };
        image
            .write_to(&mut Cursor::new(&mut out), ImageFormat::Jpeg)
            .expect("jpeg");
        out
    }

    /// Réécrit les dimensions de l'en-tête SOF d'un JPEG (sans toucher aux données).
    fn with_header_dimensions(mut jpeg: Vec<u8>, width: u16, height: u16) -> Vec<u8> {
        let mut at = 2;
        while at + 9 < jpeg.len() {
            assert_eq!(jpeg[at], 0xFF, "segment JPEG");
            let marker = jpeg[at + 1];
            let len = usize::from(u16::from_be_bytes([jpeg[at + 2], jpeg[at + 3]]));
            if (0xC0..=0xC2).contains(&marker) {
                jpeg[at + 5..at + 7].copy_from_slice(&height.to_be_bytes());
                jpeg[at + 7..at + 9].copy_from_slice(&width.to_be_bytes());
                return jpeg;
            }
            at += 2 + len;
        }
        panic!("en-tête SOF introuvable");
    }

    fn tiles_frame(jpeg: Vec<u8>, width: u16, height: u16) -> VideoFrame {
        let tile = rmm_protocol::desktop::JpegTile {
            x: 0,
            y: 0,
            width,
            height,
            jpeg,
        };
        VideoFrame {
            header: header(VideoCodec::JpegTiles, true, width, height),
            body: rmm_protocol::desktop::encode_tiles(&[tile]).expect("tuiles"),
        }
    }

    /// #54 : une tuile 16 × 16 dont le JPEG annonce 20 000 × 20 000 est refusée sur son en-tête,
    /// sans décodage (le décoder allouerait 1,2 Gio).
    #[test]
    fn une_tuile_au_jpeg_demesure_est_refusee_avant_decodage() {
        let forged = with_header_dimensions(jpeg(16, 16, false), 20_000, 20_000);
        assert_eq!(
            image::ImageReader::with_format(Cursor::new(&forged), ImageFormat::Jpeg)
                .into_dimensions()
                .expect("en-tête"),
            (20_000, 20_000)
        );
        let started = std::time::Instant::now();
        let error = decode_tile(&forged, 16, 16).expect_err("refusée");
        assert!(
            matches!(&error, FrameError::Tiles(reason) if reason.contains("dimensions inattendues")),
            "{error:?}"
        );
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
        let mut store = FrameStore::new();
        assert!(store.push(&tiles_frame(forged, 16, 16)).is_err());
        assert!(store.awaiting_keyframe());
        // Niveaux de gris aussi.
        let gray = with_header_dimensions(jpeg(16, 16, true), 20_000, 20_000);
        assert!(decode_tile(&gray, 16, 16).is_err());
    }

    /// Une tuile en niveaux de gris aux bonnes dimensions est décodée et convertie en RVB.
    #[test]
    fn une_tuile_en_niveaux_de_gris_est_rendue_en_rvb() {
        let mut store = FrameStore::new();
        assert!(
            store
                .push(&tiles_frame(jpeg(24, 16, true), 24, 16))
                .expect("tuile")
        );
        near(pixel(&store, 10, 10), [200, 200, 200]);
        let rgb = decode_tile(&jpeg(24, 16, false), 24, 16).expect("rvb");
        near(rgb.get_pixel(5, 5).0, [200, 10, 10]);
    }

    /// #286 : des tuiles qui recouvrent plusieurs fois l'image ne font pas multiplier le décodage :
    /// la trame est refusée avant tout décodage de tuile.
    #[test]
    fn des_tuiles_qui_se_recouvrent_sont_refusees() {
        let full = |_: usize| rmm_protocol::desktop::JpegTile {
            x: 0,
            y: 0,
            width: 24,
            height: 16,
            jpeg: jpeg(24, 16, false),
        };
        let frame = |count: usize| VideoFrame {
            header: header(VideoCodec::JpegTiles, true, 24, 16),
            body: rmm_protocol::desktop::encode_tiles(&(0..count).map(full).collect::<Vec<_>>())
                .expect("tuiles"),
        };
        let mut store = FrameStore::new();
        assert!(store.push(&frame(2)).expect("deux couvertures admises"));
        let error = store
            .push(&frame(3))
            .expect_err("trois couvertures refusées");
        assert!(
            matches!(&error, FrameError::Tiles(reason) if reason.contains("recouvrent")),
            "{error:?}"
        );
        assert!(store.awaiting_keyframe());
    }

    /// #286 : une capture garde sa copie de l'image ; une image delta appliquée pendant ce temps ne
    /// la modifie pas.
    #[test]
    fn une_capture_garde_sa_copie_de_l_image() {
        let mut store = FrameStore::new();
        assert!(
            store
                .push(&tiles_frame(jpeg(24, 16, false), 24, 16))
                .expect("image clé")
        );
        let (held, geometry) = store.current().expect("image");
        let delta = VideoFrame {
            header: header(VideoCodec::JpegTiles, false, 24, 16),
            body: tiles_frame(jpeg(24, 16, true), 24, 16).body,
        };
        assert!(store.push(&delta).expect("delta"));
        near(pixel(&store, 10, 10), [200, 200, 200]);
        near(held.get_pixel(10, 10).0, [200, 10, 10]);
        let shot = snapshot_of(&held, geometry, 1568).expect("capture");
        assert_eq!((shot.width, shot.height), (24, 16));
    }

    /// JPEG d'une mosaïque de blocs 8 × 8 de couleurs variées : une image qui se compresse mal une
    /// fois réduite, sans dépasser une trame.
    fn mosaic_jpeg(width: u32, height: u32) -> Vec<u8> {
        let image = RgbImage::from_fn(width, height, |x, y| {
            let seed = ((x / 8) * 7919 + (y / 8) * 104_729).wrapping_mul(2_654_435_761);
            let [r, g, b, _] = seed.to_le_bytes();
            image::Rgb([r, g, b])
        });
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 30)
            .encode_image(&image)
            .expect("jpeg");
        out
    }

    /// Trame de tuiles de `side` pixels de côté qui couvre une image carrée de `image_side`.
    fn grid_frame(image_side: u16, side: u16, jpeg: &[u8]) -> VideoFrame {
        let tiles: Vec<_> = (0..image_side)
            .step_by(usize::from(side))
            .flat_map(|y| {
                (0..image_side).step_by(usize::from(side)).map(move |x| {
                    rmm_protocol::desktop::JpegTile {
                        x,
                        y,
                        width: side,
                        height: side,
                        jpeg: jpeg.to_vec(),
                    }
                })
            })
            .collect();
        VideoFrame {
            header: header(VideoCodec::JpegTiles, true, image_side, image_side),
            body: rmm_protocol::desktop::encode_tiles(&tiles).expect("tuiles"),
        }
    }

    /// Valeur d'une ligne de `/proc/self/status`, en Mio.
    fn status_mib(name: &str) -> u64 {
        let status = std::fs::read_to_string("/proc/self/status").expect("status");
        let line = status
            .lines()
            .find(|line| line.starts_with(name))
            .expect("ligne");
        let kib: u64 = line
            .split_whitespace()
            .nth(1)
            .expect("valeur")
            .parse()
            .expect("nombre");
        kib / 1024
    }

    /// Mesure de `push`, de `snapshot` et de la mémoire à la taille maximale admise (#286). Hors de
    /// la CI : `cargo test --release -p rmm-server-relay --locked --lib -- --ignored --nocapture mesure_`.
    #[test]
    #[ignore = "mesure de durées et de mémoire, à lancer à la main en --release"]
    fn mesure_push_et_snapshot_a_la_taille_maximale() {
        const SIDE: u16 = 4096;
        const ROUNDS: usize = 5;
        assert_eq!(u64::from(SIDE) * u64::from(SIDE), MAX_PIXELS);

        let timed = |label: &str, run: &mut dyn FnMut()| {
            let mut durations: Vec<u128> = (0..ROUNDS)
                .map(|_| {
                    let started = std::time::Instant::now();
                    run();
                    started.elapsed().as_millis()
                })
                .collect();
            durations.sort_unstable();
            println!(
                "{label} : médiane {} ms, min {} ms, max {} ms ({ROUNDS} passages)",
                durations[ROUNDS / 2],
                durations[0],
                durations[ROUNDS - 1]
            );
        };

        let agent = grid_frame(SIDE, 64, &mosaic_jpeg(64, 64));
        let large = grid_frame(SIDE, MAX_TILE_SIDE, &mosaic_jpeg(512, 512));
        for frame in [&agent, &large] {
            let bytes = frame.encode().len();
            println!("trame de {bytes} octets");
            assert!(bytes < rmm_protocol::MAX_RELAY_FRAME_BYTES, "trop grande");
        }
        let small = VideoFrame {
            header: header(VideoCodec::JpegTiles, false, SIDE, SIDE),
            body: tiles_frame(jpeg(16, 16, false), 16, 16).body,
        };
        let mut store = FrameStore::new();
        timed("push, tuiles de 64 × 64", &mut || {
            assert!(store.push(&agent).expect("image clé"));
        });
        timed("push, tuiles de 512 × 512", &mut || {
            assert!(store.push(&large).expect("image clé"));
        });
        timed("push, delta 16 × 16, image partagée", &mut || {
            let held = store.current();
            assert!(store.push(&small).expect("delta"));
            drop(held);
        });
        timed("snapshot, grand côté 1568", &mut || {
            assert!(store.snapshot(1568).expect("capture").is_some());
        });
        drop(store);

        // Pire cas d'une session : une image publiée, une en composition, une troisième retenue par
        // une capture en plein calcul.
        let before = status_mib("VmRSS");
        if let Err(error) = std::fs::write("/proc/self/clear_refs", "5") {
            println!("pic de mémoire non remis à zéro ({error}) : il compte les mesures de durée");
        }
        let mut store = FrameStore::new();
        assert!(store.push(&large).expect("image clé"));
        let (held, geometry) = store.current().expect("image");
        std::thread::scope(|scope| {
            let capture = scope.spawn(move || {
                for _ in 0..ROUNDS {
                    snapshot_of(&held, geometry, 1568).expect("capture");
                }
            });
            while !capture.is_finished() {
                let published = store.current();
                assert!(store.push(&large).expect("image clé"));
                drop(published);
            }
        });
        println!(
            "mémoire, pire cas d'une session : {} Mio au-dessus de {before} Mio",
            status_mib("VmHWM").saturating_sub(before)
        );

        // H.264 : les plus grandes images que l'encodeur de référence accepte.
        for (width, height) in [(3840usize, 2160usize), (4096, 2304)] {
            let rgb: Vec<u8> = (0..width * height * 3).map(|at| (at / 97) as u8).collect();
            let yuv = YUVBuffer::from_rgb8_source(RgbSliceU8::new(&rgb, (width, height)));
            let encoded = Encoder::new()
                .expect("encodeur")
                .encode(&yuv)
                .map(|stream| stream.to_vec());
            let body = match encoded {
                Ok(body) if !body.is_empty() => body,
                Ok(_) => {
                    println!("H.264 {width}×{height} : l'encodeur ne rend rien");
                    continue;
                }
                Err(error) => {
                    println!("H.264 {width}×{height} : refusé par l'encodeur ({error})");
                    continue;
                }
            };
            let key = VideoFrame {
                header: header(VideoCodec::H264, true, width as u16, height as u16),
                body,
            };
            timed(&format!("push H.264 {width}×{height}"), &mut || {
                let mut store = FrameStore::new();
                assert!(store.push(&key).expect("image clé"));
            });
        }
    }

    /// La limite couvre ce que les agents envoient (réduction de moitié au-delà de 4096 × 2304) ; un
    /// pixel de plus est refusé, et l'image d'avant n'est plus rendue.
    #[test]
    fn la_limite_de_taille_couvre_les_ecrans_reels_et_refuse_au_dela() {
        use rmm_desktop::geometry::{Rect, Screen, capture_area};
        let screen = |index: u8, x: i32, width: u32, height: u32| Screen {
            index,
            name: format!("écran {index}"),
            rect: Rect::new(x, 0, width, height),
            primary: index == 0,
        };
        let wall: Vec<_> = (0..8u8)
            .map(|index| screen(index, i32::from(index) * 3840, 3840, 2160))
            .collect();
        for screens in [
            vec![screen(0, 0, 7680, 4320)],
            vec![screen(0, 0, 7680, 4320), screen(1, 7680, 7680, 4320)],
            wall,
        ] {
            let (width, height) = capture_area(&screens, None).expect("zone").encoded_size();
            check_size(width, height).expect("usage réel admis");
        }
        check_size(4096, 4096).expect("limite admise");

        let mut store = FrameStore::new();
        let healthy = tiles_frame(jpeg(24, 16, false), 24, 16);
        assert!(store.push(&healthy).expect("image clé"));
        let large = VideoFrame {
            header: header(VideoCodec::JpegTiles, true, 4097, 4096),
            body: rmm_protocol::desktop::encode_tiles(&[]).expect("tuiles"),
        };
        assert!(matches!(
            store.push(&large),
            Err(FrameError::TooLarge(4097, 4096))
        ));
        assert!(store.current().is_none());
        assert!(store.push(&healthy).expect("image suivante"));
    }

    #[test]
    fn une_tuile_trop_grande_est_refusee_avant_decodage() {
        let side = MAX_TILE_SIDE + 1;
        let frame = tiles_frame(jpeg(u32::from(side), 16, false), side, 16);
        let error = FrameStore::new().push(&frame).expect_err("refusée");
        assert!(
            matches!(&error, FrameError::Tiles(reason) if reason.contains("trop grande")),
            "{error:?}"
        );
    }

    #[test]
    fn une_image_demesuree_est_refusee() {
        let mut store = FrameStore::new();
        let huge = VideoFrame {
            header: header(VideoCodec::JpegTiles, true, u16::MAX, u16::MAX),
            body: rmm_protocol::desktop::encode_tiles(&[]).expect("vide"),
        };
        assert!(matches!(store.push(&huge), Err(FrameError::TooLarge(..))));
        assert!(store.awaiting_keyframe());
    }
}
