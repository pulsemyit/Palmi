//! Plafond de mémoire commun aux images de **toutes** les sessions d'agent IA du serveur.
//!
//! Tout ce qu'une session retient ou calcule (trames en file et leurs copies, décodeur H.264, image
//! courante, image en composition, capture et sa réduction, PNG jusqu'à sa remise) est **réservé
//! avant d'être alloué**, et rendu par [`Drop`] : fin de session, coupure, erreur, appel abandonné ou
//! panique, la place revient sans code à part.
//!
//! - **Jamais d'attente** : une réservation est accordée ou refusée aussitôt. Une session refusée
//!   lâche ce qu'elle tenait ; aucune n'attend une place en gardant la sienne, donc pas
//!   d'interblocage. Le verrou ne dure que le temps d'une addition.
//! - **Une part par organisation** ([`MAX_ORG_IMAGE_BYTES`]) : quoi que fasse une organisation, un
//!   quart du plafond reste aux autres. Une file d'attente équitable ferait attendre des calculs, et
//!   ne rendrait pas ce qu'une session retient pendant toute sa durée.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use rmm_server_core::OrgId;

use crate::lock;

const MIB: usize = 1024 * 1024;

/// Mémoire d'images de toutes les sessions d'agent IA, au plus. Laisse 352 Mio au reste du serveur
/// sur une machine de 1 Gio.
///
/// Usage normal, au pic (H.264 à deux images de référence, capture et image suivante en même temps,
/// une trame de 1 Mio en décodage et une en file) : 168 Mio par session en 4K, 71 Mio en 1080p. Trois
/// sessions 4K d'une organisation et une d'une autre tiennent ensemble (671,5 Mio), ou neuf sessions
/// 1080p (635 Mio). Calcul rejoué par l'essai `l_usage_normal_tient_sous_le_plafond`.
pub const MAX_IMAGE_BYTES: usize = 672 * MIB;

/// Part d'une organisation, au plus : trois quarts du plafond (504 Mio, trois sessions 4K au pic).
/// Les 168 Mio restants suffisent à une session 4K au pic d'une autre organisation.
pub const MAX_ORG_IMAGE_BYTES: usize = MAX_IMAGE_BYTES / 4 * 3;

/// Réservation refusée : plafond du serveur ou part de l'organisation atteints. Réessayable.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("mémoire d'images du serveur occupée")]
pub struct MemoryFull;

#[derive(Debug, Default)]
struct Used {
    total: usize,
    orgs: HashMap<OrgId, usize>,
}

/// Compte de la mémoire d'images d'un serveur.
#[derive(Debug)]
pub struct ImageBudget {
    max: usize,
    max_per_org: usize,
    used: Mutex<Used>,
}

impl Default for ImageBudget {
    fn default() -> Self {
        Self::new(MAX_IMAGE_BYTES, MAX_ORG_IMAGE_BYTES)
    }
}

impl ImageBudget {
    pub fn new(max: usize, max_per_org: usize) -> Self {
        Self {
            max,
            max_per_org,
            used: Mutex::new(Used::default()),
        }
    }

    /// Accès au compte pour une session de l'organisation `org`.
    pub fn share(self: &Arc<Self>, org: OrgId) -> OrgImages {
        OrgImages {
            budget: Arc::clone(self),
            org,
        }
    }

    /// Octets réservés en ce moment.
    pub fn used(&self) -> usize {
        lock(&self.used).total
    }
}

/// Compte de la mémoire d'images, vu d'une organisation.
#[derive(Debug, Clone)]
pub struct OrgImages {
    budget: Arc<ImageBudget>,
    org: OrgId,
}

impl OrgImages {
    /// Réserve `bytes` octets, ou refuse aussitôt.
    pub fn reserve(&self, bytes: usize) -> Result<Reservation, MemoryFull> {
        self.charge(bytes)?;
        Ok(Reservation {
            images: self.clone(),
            bytes,
        })
    }

    fn charge(&self, bytes: usize) -> Result<(), MemoryFull> {
        let mut used = lock(&self.budget.used);
        let of_org = used.orgs.get(&self.org).copied().unwrap_or(0);
        let total = used.total.checked_add(bytes).ok_or(MemoryFull)?;
        let of_org = of_org.checked_add(bytes).ok_or(MemoryFull)?;
        if total > self.budget.max || of_org > self.budget.max_per_org {
            return Err(MemoryFull);
        }
        used.total = total;
        used.orgs.insert(self.org.clone(), of_org);
        Ok(())
    }

    fn release(&self, bytes: usize) {
        let mut used = lock(&self.budget.used);
        used.total = used.total.saturating_sub(bytes);
        let left = used
            .orgs
            .get(&self.org)
            .map_or(0, |held| held.saturating_sub(bytes));
        if left == 0 {
            used.orgs.remove(&self.org);
        } else {
            used.orgs.insert(self.org.clone(), left);
        }
    }
}

/// Place réservée ; rendue quand elle est lâchée.
#[derive(Debug)]
pub struct Reservation {
    images: OrgImages,
    bytes: usize,
}

impl Reservation {
    /// Porte la réservation à `bytes` octets (jamais moins). Refusée, elle garde sa taille.
    pub fn grow_to(&mut self, bytes: usize) -> Result<(), MemoryFull> {
        if let Some(more) = bytes.checked_sub(self.bytes) {
            self.images.charge(more)?;
            self.bytes = bytes;
        }
        Ok(())
    }

    /// Rend ce qui dépasse `bytes` octets.
    pub fn shrink_to(&mut self, bytes: usize) {
        if let Some(less) = self.bytes.checked_sub(bytes) {
            self.images.release(less);
            self.bytes = bytes;
        }
    }
}

impl Drop for Reservation {
    fn drop(&mut self) {
        self.images.release(self.bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn org(name: &str) -> OrgId {
        OrgId::new(name).expect("org")
    }

    #[test]
    fn le_plafond_est_commun_et_la_place_revient() {
        let budget = Arc::new(ImageBudget::new(100, 80));
        let (a, b) = (budget.share(org("a")), budget.share(org("b")));
        let mut first = a.reserve(50).expect("place");
        let second = b.reserve(40).expect("place");
        assert!(a.reserve(11).is_err(), "plafond commun");
        assert!(first.grow_to(61).is_err());
        assert_eq!(budget.used(), 90, "un refus ne réserve rien");
        first.grow_to(60).expect("place");
        first.grow_to(10).expect("jamais réduite");
        first.shrink_to(70);
        assert_eq!(budget.used(), 100);
        assert!(b.reserve(usize::MAX).is_err(), "pas de débordement");
        drop(second);
        assert_eq!(budget.used(), 60);
        first.shrink_to(20);
        assert_eq!(budget.used(), 20);
        drop(first);
        assert_eq!(budget.used(), 0);
        assert!(lock(&budget.used).orgs.is_empty());
    }

    /// Une organisation à sa part ne prive pas les autres, quel que soit son nombre de sessions.
    #[test]
    fn une_organisation_ne_prend_pas_la_part_des_autres() {
        let budget = Arc::new(ImageBudget::default());
        let greedy = budget.share(org("a"));
        let held: Vec<_> = (0..100)
            .map_while(|_| greedy.reserve(8 * MIB).ok())
            .collect();
        assert_eq!(held.len() * 8 * MIB, MAX_ORG_IMAGE_BYTES);
        let _other = budget
            .share(org("b"))
            .reserve(MAX_IMAGE_BYTES - MAX_ORG_IMAGE_BYTES)
            .expect("la part des autres reste libre");
    }

    #[test]
    fn une_panique_rend_la_place() {
        let budget = Arc::new(ImageBudget::new(100, 100));
        let images = budget.share(org("a"));
        let panicked = std::thread::spawn(move || {
            let _held = images.reserve(60).expect("place");
            panic!("panique voulue par l'essai");
        });
        assert!(panicked.join().is_err());
        assert_eq!(budget.used(), 0);
    }
}
