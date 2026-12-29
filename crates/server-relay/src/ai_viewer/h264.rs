//! Décodeur H.264 dont la mémoire est réservée **avant** qu'OpenH264 ne l'alloue.
//!
//! OpenH264 dimensionne ses tampons sur l'en-tête de séquence (SPS) du flux, que l'agent choisit, et
//! pas sur l'en-tête de la trame : une image 4K à deux images de référence retient une centaine de
//! Mio, seize images de référence plusieurs centaines. Le SPS est donc lu ici d'abord (dimensions et
//! nombre d'images de référence), et une séquence illisible est refusée.
//!
//! Les tailles viennent des allocations d'OpenH264 2.x (`AllocPicture`, `InitialDqLayersContext`,
//! `GetTargetRefListSize`, `ExpandBsBuffer`) ; à revoir quand `openh264-sys2` monte de version.

use openh264::decoder::{DecodedYUV, Decoder};

use super::budget::{OrgImages, Reservation};
use super::frame::FrameError;

/// Contexte du décodeur, hors tampons ci-dessous.
const CONTEXT_BYTES: usize = 1024 * 1024;
/// Tampon du flux à l'ouverture : trois unités de 1 Mio.
const STREAM_BYTES: usize = 3 * 1024 * 1024;
/// Unité la plus longue qu'OpenH264 accepte ; au-delà, il la refuse sans rien allouer.
const MAX_UNIT_BYTES: usize = 7_077_888;
/// Macroblocs d'une image, au plus (niveau 5.2) : OpenH264 refuse au-delà.
const MAX_MACROBLOCKS: usize = 36_864;
/// Images de référence, au plus.
const MAX_REFERENCES: usize = 16;
/// Octets par macrobloc que garde chaque image (vecteurs, références, type), hors pixels.
const PICTURE_MACROBLOCK_BYTES: usize = 165;
/// Octets par macrobloc de l'image en cours de décodage (coefficients, vecteurs, modes…).
const LAYER_MACROBLOCK_BYTES: usize = 1_182;
/// Octets d'une unité lus au plus pour en analyser l'en-tête.
const HEADER_BYTES: usize = 8 * 1024;

/// Ce qu'un SPS fait allouer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Sequence {
    /// Dimensions en macroblocs de 16 × 16.
    pub width: usize,
    pub height: usize,
    pub references: usize,
}

impl Sequence {
    /// Une image du décodeur : pixels 4:2:0 avec leur marge de 32 pixels, et données par macrobloc.
    fn picture_bytes(self) -> usize {
        let side = |macroblocks: usize| (macroblocks * 16 + 64).next_multiple_of(32);
        side(self.width) * side(self.height) / 2 * 3
            + self.width * self.height * PICTURE_MACROBLOCK_BYTES
    }

    /// Images de référence, et les deux de plus que prend OpenH264.
    fn reference_bytes(self) -> usize {
        self.picture_bytes() * (self.references + 2)
    }

    /// Tampons de l'image en cours de décodage.
    fn layer_bytes(self) -> usize {
        self.width * self.height * LAYER_MACROBLOCK_BYTES
    }
}

/// Décodeur ouvert et la place qu'il tient.
pub(super) struct Decoding {
    decoder: Decoder,
    /// Taille du tampon du flux, qu'OpenH264 agrandit pour les longues unités.
    stream: usize,
    /// Tampon du flux et, s'il a grandi, celui qu'il remplace (les deux existent pendant la copie).
    stream_held: usize,
    /// Plus grands besoins vus, un SPS reçu pouvant n'être activé que plus tard. Images de référence
    /// et tampons de l'image en cours à part : OpenH264 réalloue les premières à chaque changement
    /// de séquence, mais garde les seconds tant que la nouvelle image y tient.
    references: usize,
    layers: usize,
    picture: usize,
    /// Une image de plus, qu'OpenH264 alloue à la première tranche B.
    spare_picture: bool,
    /// Après le décodeur : la place n'est rendue qu'une fois ses tampons libérés.
    held: Reservation,
}

impl Decoding {
    pub(super) fn open(memory: &OrgImages) -> Result<Self, FrameError> {
        let held = memory.reserve(CONTEXT_BYTES + STREAM_BYTES)?;
        Ok(Self {
            decoder: Decoder::new().map_err(|error| FrameError::H264(error.to_string()))?,
            stream: STREAM_BYTES,
            stream_held: STREAM_BYTES,
            references: 0,
            layers: 0,
            picture: 0,
            spare_picture: false,
            held,
        })
    }

    /// Décode une unité, une fois réservé ce qu'elle peut faire allouer.
    pub(super) fn decode(&mut self, unit: &[u8]) -> Result<Option<DecodedYUV<'_>>, FrameError> {
        self.admit(unit)?;
        self.decoder
            .decode(unit)
            .map_err(|error| FrameError::H264(error.to_string()))
    }

    fn admit(&mut self, unit: &[u8]) -> Result<(), FrameError> {
        if unit.len() <= MAX_UNIT_BYTES && unit.len() > self.stream / 3 {
            let grown = (unit.len() * 3).max(self.stream * 2);
            self.stream_held = self.stream + grown;
            self.stream = grown;
        }
        // Tous les codes de début, pas seulement le premier : OpenH264 redécoupe ce qu'il reçoit.
        for (at, code) in unit.windows(3).enumerate() {
            if code != [0, 0, 1] {
                continue;
            }
            let Some((header, rest)) = unit[at + 3..].split_first() else {
                continue;
            };
            match header & 0x1f {
                // SPS, et SPS étendu (même début).
                7 | 15 => {
                    let sequence = read_sequence(&mut Bits::new(rest))
                        .ok_or_else(|| FrameError::H264("séquence non prise en charge".into()))?;
                    self.references = self.references.max(sequence.reference_bytes());
                    self.layers = self.layers.max(sequence.layer_bytes());
                    self.picture = self.picture.max(sequence.picture_bytes());
                }
                1 | 5 => self.spare_picture |= needs_spare_picture(rest),
                // Tranche étendue : trois octets d'en-tête de plus.
                20 => self.spare_picture |= needs_spare_picture(rest.get(3..).unwrap_or_default()),
                _ => {}
            }
        }
        let spare = if self.spare_picture { self.picture } else { 0 };
        self.held
            .grow_to(CONTEXT_BYTES + self.stream_held + self.references + self.layers + spare)?;
        Ok(())
    }
}

/// Une tranche autre que P ou I (ou illisible) peut faire allouer une image de plus.
fn needs_spare_picture(slice: &[u8]) -> bool {
    let mut bits = Bits::new(slice);
    let kind = bits.unsigned().and_then(|_first| bits.unsigned());
    !matches!(kind, Some(0 | 2 | 5 | 7))
}

/// Dimensions et images de référence d'un SPS (H.264 § 7.3.2.1.1), `None` si OpenH264 ne le prend
/// pas en charge ou s'il est tronqué.
fn read_sequence(bits: &mut Bits) -> Option<Sequence> {
    let profile = bits.take(8)?;
    bits.take(16)?; // contraintes, niveau
    bits.unsigned()?; // identifiant
    if matches!(profile, 83 | 86 | 100) {
        // Seuls 4:0:0 et 4:2:0 sur 8 bits sont décodés.
        if bits.unsigned()? > 1 || bits.unsigned()? != 0 || bits.unsigned()? != 0 {
            return None;
        }
        bits.take(1)?;
        if bits.take(1)? == 1 {
            for list in 0..8 {
                skip_scaling_list(bits, if list < 6 { 16 } else { 64 })?;
            }
        }
    } else if !matches!(profile, 66 | 77 | 88) {
        return None;
    }
    bits.unsigned()?; // numéro d'image
    match bits.unsigned()? {
        0 => {
            bits.unsigned()?;
        }
        1 => {
            bits.take(1)?;
            bits.signed()?;
            bits.signed()?;
            let cycle = bits.unsigned()?;
            if cycle > 255 {
                return None;
            }
            for _ in 0..cycle {
                bits.signed()?;
            }
        }
        2 => {}
        _ => return None,
    }
    let references = usize::try_from(bits.unsigned()?).ok()?;
    bits.take(1)?;
    let width = usize::try_from(bits.unsigned()?).ok()?.checked_add(1)?;
    let height = usize::try_from(bits.unsigned()?).ok()?.checked_add(1)?;
    let fits = references <= MAX_REFERENCES && width.checked_mul(height)? <= MAX_MACROBLOCKS;
    fits.then_some(Sequence {
        width,
        height,
        references,
    })
}

fn skip_scaling_list(bits: &mut Bits, len: usize) -> Option<()> {
    if bits.take(1)? == 0 {
        return Some(());
    }
    let (mut last, mut next) = (8i64, 8i64);
    for _ in 0..len {
        if next != 0 {
            next = (last + bits.signed()?).rem_euclid(256);
        }
        if next != 0 {
            last = next;
        }
    }
    Some(())
}

/// Lecture bit à bit du début d'une unité, octets d'échappement (`00 00 03`) retirés.
struct Bits {
    bytes: Vec<u8>,
    at: usize,
}

impl Bits {
    fn new(unit: &[u8]) -> Self {
        let mut bytes = Vec::new();
        let mut zeros = 0;
        for &byte in unit.iter().take(HEADER_BYTES) {
            if zeros >= 2 && byte == 3 {
                zeros = 0;
                continue;
            }
            zeros = if byte == 0 { zeros + 1 } else { 0 };
            bytes.push(byte);
        }
        Self { bytes, at: 0 }
    }

    fn take(&mut self, count: usize) -> Option<u32> {
        let mut value = 0;
        for _ in 0..count {
            let byte = self.bytes.get(self.at / 8)?;
            value = (value << 1) | u32::from((byte >> (7 - self.at % 8)) & 1);
            self.at += 1;
        }
        Some(value)
    }

    /// Exp-Golomb non signé.
    fn unsigned(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.take(1)? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        Some((1u32 << zeros) - 1 + self.take(zeros)?)
    }

    /// Exp-Golomb signé.
    fn signed(&mut self) -> Option<i64> {
        let code = i64::from(self.unsigned()?);
        Some(if code % 2 == 0 {
            -(code / 2)
        } else {
            code / 2 + 1
        })
    }
}

/// Place d'un décodeur ouvert sur une séquence, sans longue unité ni tranche B.
#[cfg(test)]
pub(super) fn decoder_bytes(width: u32, height: u32, references: usize) -> usize {
    let macroblocks = |side: u32| side.div_ceil(16) as usize;
    let sequence = Sequence {
        width: macroblocks(width),
        height: macroblocks(height),
        references,
    };
    CONTEXT_BYTES + STREAM_BYTES + sequence.reference_bytes() + sequence.layer_bytes()
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use openh264::encoder::Encoder;
    use openh264::formats::{RgbSliceU8, YUVBuffer};
    use rmm_server_core::OrgId;

    use super::super::budget::ImageBudget;
    use super::*;

    fn encoded(width: usize, height: usize) -> Vec<u8> {
        let rgb = vec![90u8; width * height * 3];
        let yuv = YUVBuffer::from_rgb8_source(RgbSliceU8::new(&rgb, (width, height)));
        let mut encoder = Encoder::new().expect("encodeur");
        encoder.encode(&yuv).expect("encodage").to_vec()
    }

    /// Écrit des champs `(valeur, bits)` ; `bits` nul : Exp-Golomb.
    fn written(fields: &[(u32, usize)]) -> Vec<u8> {
        let mut bits = Vec::new();
        for &(value, len) in fields {
            let (value, len) = if len == 0 {
                let code = value + 1;
                let digits = 32 - code.leading_zeros() as usize;
                (code, digits * 2 - 1)
            } else {
                (value, len)
            };
            bits.extend((0..len).rev().map(|at| at < 32 && (value >> at) & 1 == 1));
        }
        bits.chunks(8)
            .map(|byte| {
                byte.iter()
                    .enumerate()
                    .fold(0, |sum, (at, bit)| sum | (u8::from(*bit) << (7 - at)))
            })
            .collect()
    }

    #[test]
    fn la_sequence_d_un_flux_reel_est_lue() {
        let body = encoded(320, 240);
        let at = body
            .windows(4)
            .position(|unit| unit[..3] == [0, 0, 1] && unit[3] & 0x1f == 7)
            .expect("SPS");
        let sequence = read_sequence(&mut Bits::new(&body[at + 4..])).expect("séquence");
        assert_eq!((sequence.width, sequence.height), (20, 15));
        assert!((1..=4).contains(&sequence.references), "{sequence:?}");
    }

    #[test]
    fn une_sequence_a_listes_d_echelle_est_lue_et_les_exces_sont_refuses() {
        let sequence = |references: u32, width: u32| {
            let mut fields = vec![(100, 8), (0, 8), (51, 8), (0, 0)];
            fields.extend([(1, 0), (0, 0), (0, 0), (0, 1), (1, 1)]);
            // Première liste : arrêt dès le premier écart (−8 → code 16) ; les autres, absentes.
            fields.extend([(1, 1), (16, 0)]);
            fields.extend([(0, 1); 7]);
            fields.extend([(0, 0), (2, 0), (references, 0), (0, 1)]);
            fields.extend([(width - 1, 0), (134, 0), (1, 8)]);
            read_sequence(&mut Bits::new(&written(&fields)))
        };
        assert_eq!(
            sequence(3, 240),
            Some(Sequence {
                width: 240,
                height: 135,
                references: 3
            })
        );
        assert_eq!(sequence(17, 240), None, "trop d'images de référence");
        assert_eq!(sequence(1, 300), None, "image trop grande");
        assert_eq!(read_sequence(&mut Bits::new(&[66, 0, 51])), None, "tronqué");
    }

    /// Sans place pour la séquence, l'unité est refusée avant d'atteindre OpenH264.
    #[test]
    fn la_place_du_decodeur_est_reservee_avant_le_decodage() {
        let body = encoded(320, 240);
        let org = || OrgId::new("a").expect("org");
        let budget = Arc::new(ImageBudget::new(usize::MAX, usize::MAX));
        let mut decoding = Decoding::open(&budget.share(org())).expect("décodeur");
        assert!(decoding.decode(&body).expect("image").is_some());
        let needed = budget.used();
        assert!(needed >= decoder_bytes(320, 240, 1), "{needed}");
        drop(decoding);
        assert_eq!(budget.used(), 0);

        let tight = Arc::new(ImageBudget::new(needed - 1, needed - 1));
        let mut decoding = Decoding::open(&tight.share(org())).expect("décodeur");
        assert!(matches!(
            decoding.decode(&body),
            Err(FrameError::MemoryFull(_))
        ));
    }

    /// Un changement de séquence garde les tampons de la plus grande image et prend les images de
    /// référence de la nouvelle : les deux sont réservés ensemble, dans les deux ordres.
    #[test]
    fn un_changement_de_sequence_reserve_les_plus_grands_tampons_et_les_plus_grandes_references() {
        let large = Sequence {
            width: 240,
            height: 135,
            references: 1,
        };
        let small = Sequence {
            width: 120,
            height: 68,
            references: 16,
        };
        let unit = |sequence: Sequence| {
            let mut fields = vec![(66, 8), (0xC0, 8), (51, 8), (0, 0), (0, 0), (2, 0)];
            fields.extend([(sequence.references as u32, 0), (0, 1)]);
            fields.extend([
                (sequence.width as u32 - 1, 0),
                (sequence.height as u32 - 1, 0),
            ]);
            fields.push((1, 8));
            [vec![0, 0, 1, 0x67], written(&fields)].concat()
        };
        for order in [[large, small], [small, large]] {
            let budget = Arc::new(ImageBudget::new(usize::MAX, usize::MAX));
            let org = OrgId::new("a").expect("org");
            let mut decoding = Decoding::open(&budget.share(org)).expect("décodeur");
            for sequence in order {
                decoding.admit(&unit(sequence)).expect("place");
            }
            assert_eq!(
                budget.used(),
                CONTEXT_BYTES + STREAM_BYTES + large.layer_bytes() + small.reference_bytes()
            );
        }
    }

    #[test]
    fn une_tranche_b_reserve_une_image_de_plus() {
        assert!(!needs_spare_picture(&written(&[(0, 0), (5, 0)])));
        assert!(!needs_spare_picture(&written(&[(0, 0), (7, 0)])));
        assert!(needs_spare_picture(&written(&[(0, 0), (1, 0)])));
        assert!(needs_spare_picture(&written(&[(0, 0), (6, 0)])));
        assert!(needs_spare_picture(&[]));
    }
}
