//! Rattrapage des mises hors ligne que la base n'a pas enregistrées (#545) : sans lui, l'appareil
//! reste affiché « en ligne » jusqu'à sa prochaine reconnexion ou au prochain démarrage du serveur.
//!
//! **Une seule tâche** pour toute la passerelle ([`Catchup::run`]), avec une liste par machine (une
//! nouvelle entrée remplace l'ancienne), bornée à [`CAPACITY`]. Les écritures se font une à une,
//! espacées de [`PACE`] ; au premier échec, plus rien ne part pendant une attente croissante et
//! bornée ([`DELAYS`]), décalée d'un appareil à l'autre ([`spread`]). Base absente, la tâche ne fait
//! donc qu'un essai par attente, quelle que soit la taille de la liste.
//!
//! La session est finie, mais l'appareil peut revenir à tout moment : rien n'est écrit pour une
//! machine qui a une session, et le registre est relu après l'écriture. Les exécutions en vol ne
//! sont closes que si aucune session ne s'est inscrite pour la machine depuis ([`Catchup::forget`]),
//! et seules celles parties avant la perte de la session le sont : dans le doute, l'échéance les clôt.
//!
//! La tâche s'arrête avec le serveur, écriture en cours comprise : le démarrage suivant remet tous
//! les états à zéro.

use std::collections::hash_map::DefaultHasher;
use std::collections::{BTreeSet, HashMap};
use std::future::Future;
use std::hash::{Hash, Hasher};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use rmm_protocol::ids::AgentId;
use rmm_server_core::repo::machines::MachineStatus;
use rmm_server_core::{Database, MachineId, OrgScope};
use tokio::sync::Notify;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

use crate::hub::Hub;

/// Attentes avant une nouvelle tentative ; la dernière se répète jusqu'à la réussite.
const DELAYS: [Duration; 6] = [
    Duration::from_secs(1),
    Duration::from_secs(2),
    Duration::from_secs(4),
    Duration::from_secs(8),
    Duration::from_secs(15),
    Duration::from_secs(30),
];
/// Machines en attente au plus. Au-delà, les suivantes restent affichées en ligne jusqu'à leur
/// reconnexion ou au prochain démarrage.
const CAPACITY: usize = 10_000;
/// Pause entre deux machines rattrapées : 50 par seconde au plus au retour de la base.
const PACE: Duration = Duration::from_millis(20);

/// Attente allongée d'au plus un quart, différente d'un appareil et d'une tentative à l'autre : les
/// reprises d'un parc ne frappent pas la base au même instant.
pub(crate) fn spread(delay: Duration, machine: MachineId, attempt: usize) -> Duration {
    let mut hasher = DefaultHasher::new();
    (machine, attempt).hash(&mut hasher);
    let part = u32::try_from(hasher.finish() % 256).unwrap_or(0);
    delay + delay * part / 1024
}

fn delay(attempt: usize) -> Duration {
    DELAYS[attempt.min(DELAYS.len() - 1)]
}

/// Ce qu'il reste à écrire pour une session finie.
#[derive(Debug, Clone)]
pub(crate) struct Lost {
    pub(crate) agent: AgentId,
    pub(crate) machine: MachineId,
    /// Portée de la session d'origine : chaque écriture reste dans son organisation.
    pub(crate) scope: OrgScope,
    /// Les exécutions en vol sont encore à clore.
    pub(crate) close_commands: bool,
    /// Fin de la session.
    pub(crate) at: Instant,
}

/// Écritures du rattrapage.
pub(crate) trait Store: Send + Sync {
    /// Passe la machine hors ligne ; `false` si rien n'était à changer (déjà hors ligne, retirée du
    /// parc, réenrôlée).
    fn set_offline(
        &self,
        lost: &Lost,
    ) -> impl Future<Output = rmm_server_core::Result<bool>> + Send;
    /// Rétablit « en ligne » pour une session inscrite pendant l'écriture.
    fn set_online(&self, lost: &Lost) -> impl Future<Output = rmm_server_core::Result<()>> + Send;
    /// Clôt les exécutions en vol parties il y a au moins `age`.
    fn close_commands(
        &self,
        lost: &Lost,
        age: Duration,
    ) -> impl Future<Output = rmm_server_core::Result<u32>> + Send;
}

impl Store for Database {
    async fn set_offline(&self, lost: &Lost) -> rmm_server_core::Result<bool> {
        self.set_machine_offline_late(&lost.scope, lost.machine)
            .await
    }

    async fn set_online(&self, lost: &Lost) -> rmm_server_core::Result<()> {
        self.set_machine_status(&lost.scope, lost.machine, MachineStatus::Online, None)
            .await
    }

    async fn close_commands(&self, lost: &Lost, age: Duration) -> rmm_server_core::Result<u32> {
        self.fail_inflight_commands_older_than(&lost.scope, lost.machine, age)
            .await
    }
}

/// Issue d'une inscription dans la liste.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Added {
    Queued,
    /// Liste pleine ; `warned` : c'est cette inscription qui l'a journalisé.
    Full {
        warned: bool,
    },
}

struct Entry {
    lost: Lost,
    /// Distingue l'entrée de celle qui l'aurait remplacée pendant son traitement.
    id: u64,
    attempts: usize,
    due: Instant,
}

#[derive(Default)]
struct State {
    entries: HashMap<MachineId, Entry>,
    /// Échéances des entrées.
    order: BTreeSet<(Instant, u64, MachineId)>,
    next_id: u64,
    /// Borne atteinte, déjà journalisée ; remis à zéro quand la liste se vide.
    full: bool,
}

impl State {
    fn remove(&mut self, machine: MachineId) {
        if let Some(entry) = self.entries.remove(&machine) {
            self.order.remove(&(entry.due, entry.id, machine));
        }
        if self.entries.is_empty() {
            self.full = false;
        }
    }
}

/// Liste des mises hors ligne à refaire.
pub(crate) struct Catchup {
    state: Mutex<State>,
    added: Notify,
    capacity: usize,
}

impl Default for Catchup {
    fn default() -> Self {
        Self::with_capacity(CAPACITY)
    }
}

impl Catchup {
    fn with_capacity(capacity: usize) -> Self {
        Self {
            state: Mutex::new(State::default()),
            added: Notify::new(),
            capacity,
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        // Un verrou empoisonné ne protège qu'une liste : on continue avec son contenu.
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Nombre de machines en attente.
    #[cfg(test)]
    pub(crate) fn len(&self) -> usize {
        self.state().entries.len()
    }

    /// Inscrit une machine ; remplace son entrée, sauf si elle vient d'une session finie plus tard.
    pub(crate) fn add(&self, lost: Lost) -> Added {
        let machine = lost.machine;
        let mut state = self.state();
        match state.entries.get(&machine) {
            Some(known) if known.lost.at > lost.at => return Added::Queued,
            Some(_) => state.remove(machine),
            None if state.entries.len() >= self.capacity => {
                let warned = !std::mem::replace(&mut state.full, true);
                if warned {
                    tracing::warn!(
                        capacity = self.capacity,
                        "trop de mises hors ligne en attente : les suivantes ne seront pas refaites"
                    );
                }
                return Added::Full { warned };
            }
            None => {}
        }
        state.next_id += 1;
        let id = state.next_id;
        let due = Instant::now() + spread(delay(0), machine, 0);
        state.order.insert((due, id, machine));
        state.entries.insert(
            machine,
            Entry {
                lost,
                id,
                attempts: 0,
                due,
            },
        );
        drop(state);
        self.added.notify_one();
        Added::Queued
    }

    /// Une session s'inscrit pour la machine : son état et ses exécutions sont désormais les siens.
    pub(crate) fn forget(&self, machine: MachineId) {
        self.state().remove(machine);
    }

    /// Entrée à l'échéance la plus proche.
    fn head(&self) -> Option<(Instant, u64, Lost)> {
        let state = self.state();
        let (due, id, machine) = state.order.first()?;
        let entry = state.entries.get(machine)?;
        Some((*due, *id, entry.lost.clone()))
    }

    fn holds(&self, machine: MachineId, id: u64) -> bool {
        self.state()
            .entries
            .get(&machine)
            .is_some_and(|entry| entry.id == id)
    }

    /// Retire l'entrée traitée, pas celle qui l'aurait remplacée.
    fn done(&self, machine: MachineId, id: u64) {
        let mut state = self.state();
        if state.entries.get(&machine).is_some_and(|e| e.id == id) {
            state.remove(machine);
            if state.entries.is_empty() {
                tracing::info!("mises hors ligne en attente toutes traitées");
            }
        }
    }

    /// Repousse l'entrée que la base n'a pas enregistrée.
    fn postpone(&self, machine: MachineId, id: u64) {
        let mut state = self.state();
        let State { entries, order, .. } = &mut *state;
        if let Some(entry) = entries.get_mut(&machine)
            && entry.id == id
        {
            order.remove(&(entry.due, id, machine));
            entry.attempts += 1;
            entry.due = Instant::now() + spread(delay(entry.attempts), machine, entry.attempts);
            order.insert((entry.due, id, machine));
        }
    }

    /// La tâche de rattrapage, jusqu'à l'arrêt du serveur.
    pub(crate) async fn run<S: Store>(&self, store: &S, hub: &Hub, shutdown: CancellationToken) {
        tokio::select! {
            () = shutdown.cancelled() => {}
            () = self.work(store, hub) => {}
        }
    }

    async fn work<S: Store>(&self, store: &S, hub: &Hub) {
        // Aucune écriture avant cet instant : la base vient d'échouer, ou le débit l'impose.
        let mut blocked_until = Instant::now();
        let mut failures = 0;
        loop {
            let Some((due, id, lost)) = self.head() else {
                self.added.notified().await;
                continue;
            };
            tokio::select! {
                () = tokio::time::sleep_until(due.max(blocked_until)) => {}
                () = self.added.notified() => continue,
            }
            let machine = lost.machine;
            match self.apply(store, hub, id, &lost).await {
                Ok(()) => {
                    self.done(machine, id);
                    failures = 0;
                    blocked_until = Instant::now() + PACE;
                }
                Err(error) => {
                    tracing::debug!(agent_id = %lost.agent, %error, "mise hors ligne à refaire");
                    self.postpone(machine, id);
                    blocked_until = Instant::now() + spread(delay(failures), machine, failures);
                    failures += 1;
                }
            }
        }
    }

    /// Une tentative ; `Ok` quand il n'y a plus rien à faire pour cette entrée.
    async fn apply<S: Store>(
        &self,
        store: &S,
        hub: &Hub,
        id: u64,
        lost: &Lost,
    ) -> rmm_server_core::Result<()> {
        let connected = || {
            hub.session_of(&lost.agent)
                .is_some_and(|(_, machine)| machine == lost.machine)
        };
        if !self.holds(lost.machine, id) || connected() {
            return Ok(());
        }
        let changed = store.set_offline(lost).await?;
        // La machine s'est reconnectée pendant l'écriture : on rétablit l'état de sa session.
        if connected() {
            if changed && let Err(error) = store.set_online(lost).await {
                // La session le réécrit à sa mise à jour de présence.
                tracing::warn!(agent_id = %lost.agent, %error, "état de la machine non rétabli");
            }
            // Repartie pendant le rétablissement : son « hors ligne » a pu précéder notre écriture.
            if !connected() {
                self.add(Lost {
                    close_commands: false,
                    at: Instant::now(),
                    ..lost.clone()
                });
            }
            return Ok(());
        }
        // `holds` : aucune session inscrite puis repartie pendant l'écriture.
        if lost.close_commands && self.holds(lost.machine, id) {
            let closed = store.close_commands(lost, lost.at.elapsed()).await?;
            if closed > 0 {
                tracing::info!(
                    agent_id = %lost.agent,
                    closed,
                    "exécutions en vol closes en échec après la fin de la session"
                );
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use rmm_server_core::OrgId;

    use super::*;

    /// Ce que la base factice fait pendant l'écriture « hors ligne ».
    #[derive(Default, Clone, Copy, PartialEq, Eq)]
    enum During {
        #[default]
        Nothing,
        /// La machine se reconnecte.
        Reconnect,
        /// Une session s'inscrit puis repart.
        ComeAndGo,
    }

    #[derive(Default)]
    struct Base {
        down: AtomicBool,
        /// Les écritures ne répondent jamais.
        stuck: AtomicBool,
        /// Machine retirée : l'écriture ne change rien.
        removed: AtomicBool,
        during: Mutex<During>,
        calls: Mutex<Vec<(Instant, &'static str, MachineId, String)>>,
        hub: Option<Arc<Hub>>,
        catchup: Option<Arc<Catchup>>,
    }

    impl Base {
        fn record(&self, what: &'static str, lost: &Lost) -> rmm_server_core::Result<()> {
            self.calls.lock().expect("appels").push((
                Instant::now(),
                what,
                lost.machine,
                lost.scope.org_id().as_str().to_owned(),
            ));
            if self.down.load(Ordering::Relaxed) {
                return Err(rmm_server_core::Error::NotFound);
            }
            Ok(())
        }

        fn names(&self) -> Vec<&'static str> {
            self.calls
                .lock()
                .expect("appels")
                .iter()
                .map(|c| c.1)
                .collect()
        }

        fn instants(&self) -> Vec<Instant> {
            self.calls
                .lock()
                .expect("appels")
                .iter()
                .map(|c| c.0)
                .collect()
        }
    }

    impl Store for Base {
        async fn set_offline(&self, lost: &Lost) -> rmm_server_core::Result<bool> {
            if self.stuck.load(Ordering::Relaxed) {
                std::future::pending::<()>().await;
            }
            self.record("offline", lost)?;
            let during = *self.during.lock().expect("pendant");
            if during != During::Nothing {
                let hub = self.hub.as_ref().expect("registre");
                let session = hub.register(lost.agent, lost.scope.org_id().clone(), lost.machine);
                self.catchup.as_ref().expect("liste").forget(lost.machine);
                if during == During::ComeAndGo {
                    hub.unregister(&lost.agent, session.generation);
                }
            }
            Ok(!self.removed.load(Ordering::Relaxed))
        }

        async fn set_online(&self, lost: &Lost) -> rmm_server_core::Result<()> {
            self.record("online", lost)
        }

        async fn close_commands(
            &self,
            lost: &Lost,
            _age: Duration,
        ) -> rmm_server_core::Result<u32> {
            self.record("close", lost).map(|()| 1)
        }
    }

    struct Bench {
        hub: Arc<Hub>,
        catchup: Arc<Catchup>,
        base: Arc<Base>,
        shutdown: CancellationToken,
        task: tokio::task::JoinHandle<()>,
    }

    fn bench(capacity: usize, during: During) -> Bench {
        let hub = Arc::new(Hub::new(8));
        let catchup = Arc::new(Catchup::with_capacity(capacity));
        let base = Arc::new(Base {
            during: Mutex::new(during),
            hub: Some(Arc::clone(&hub)),
            catchup: Some(Arc::clone(&catchup)),
            ..Base::default()
        });
        let shutdown = CancellationToken::new();
        let task = tokio::spawn({
            let (hub, catchup, base) = (Arc::clone(&hub), Arc::clone(&catchup), Arc::clone(&base));
            let token = shutdown.clone();
            async move { catchup.run(&*base, &hub, token).await }
        });
        Bench {
            hub,
            catchup,
            base,
            shutdown,
            task,
        }
    }

    fn lost(n: u32) -> Lost {
        let mut key = [0u8; 32];
        key[..4].copy_from_slice(&n.to_le_bytes());
        let org = OrgId::new(format!("org_{n}")).expect("org");
        Lost {
            agent: AgentId::from_public_key(&key),
            machine: format!("6f0e2c4a-0d8b-4a63-9c2e-{n:012}")
                .parse()
                .expect("identifiant"),
            scope: OrgScope::system_for(org, "test"),
            close_commands: true,
            at: Instant::now(),
        }
    }

    /// Temps simulé : l'horloge avance d'elle-même.
    async fn wait(seconds: u64) {
        tokio::time::sleep(Duration::from_secs(seconds)).await;
    }

    #[tokio::test(start_paused = true)]
    async fn refaite_avec_des_attentes_croissantes_et_bornees_jusqu_a_la_reussite() {
        let bench = bench(8, During::Nothing);
        bench.base.down.store(true, Ordering::Relaxed);
        bench.catchup.add(lost(1));
        wait(600).await;
        let tries = bench.base.instants();
        assert!(tries.len() >= 16, "abandonnée après {} essais", tries.len());
        let gaps: Vec<Duration> = tries.windows(2).map(|w| w[1] - w[0]).collect();
        assert!(gaps[0] >= Duration::from_secs(1), "{gaps:?}");
        assert!(gaps[4] >= Duration::from_secs(15), "{gaps:?}");
        let longest = Duration::from_secs(38);
        assert!(gaps.iter().all(|gap| *gap <= longest), "{gaps:?}");
        assert!(bench.base.names().iter().all(|name| *name == "offline"));

        bench.base.down.store(false, Ordering::Relaxed);
        wait(60).await;
        assert_eq!(bench.catchup.len(), 0);
        assert_eq!(bench.base.names()[tries.len()..], ["offline", "close"]);
        // Portée de la session d'origine.
        assert!(
            bench
                .base
                .calls
                .lock()
                .expect("appels")
                .iter()
                .all(|c| c.3 == "org_1")
        );
    }

    #[tokio::test(start_paused = true)]
    async fn sans_execution_a_clore_seul_l_etat_est_ecrit() {
        let bench = bench(8, During::Nothing);
        bench.catchup.add(Lost {
            close_commands: false,
            ..lost(1)
        });
        wait(10).await;
        assert_eq!(bench.base.names(), ["offline"]);
    }

    #[tokio::test(start_paused = true)]
    async fn une_machine_reconnectee_pendant_l_attente_n_est_pas_ecrite() {
        let bench = bench(8, During::Nothing);
        let gone = lost(1);
        bench.catchup.add(gone.clone());
        let _session = bench
            .hub
            .register(gone.agent, gone.scope.org_id().clone(), gone.machine);
        wait(60).await;
        assert_eq!(bench.base.names(), Vec::<&str>::new());
        assert_eq!(bench.catchup.len(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn une_reconnexion_pendant_l_ecriture_est_retablie_sans_rien_clore() {
        let bench = bench(8, During::Reconnect);
        bench.catchup.add(lost(1));
        wait(60).await;
        assert_eq!(bench.base.names(), ["offline", "online"]);
        assert_eq!(bench.catchup.len(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn une_session_venue_et_repartie_pendant_l_ecriture_laisse_ses_executions() {
        let bench = bench(8, During::ComeAndGo);
        bench.catchup.add(lost(1));
        wait(60).await;
        assert_eq!(bench.base.names(), ["offline"]);
        assert_eq!(bench.catchup.len(), 0);
    }

    /// Retirée du parc puis réenrôlée : l'agent a une session sur une autre machine.
    #[tokio::test(start_paused = true)]
    async fn une_machine_retiree_ou_reenrolee_arrete_la_reprise() {
        let bench = bench(8, During::Nothing);
        bench.base.removed.store(true, Ordering::Relaxed);
        let (gone, other) = (lost(1), lost(2));
        let _session = bench
            .hub
            .register(gone.agent, other.scope.org_id().clone(), other.machine);
        bench.catchup.add(Lost {
            close_commands: false,
            ..gone.clone()
        });
        wait(600).await;
        assert_eq!(bench.base.names(), ["offline"], "ni rétablie ni refaite");
        assert_eq!(bench.base.calls.lock().expect("appels")[0].2, gone.machine);
        assert_eq!(bench.catchup.len(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn la_liste_est_bornee_et_ne_previent_qu_une_fois() {
        let catchup = Catchup::with_capacity(3);
        for n in 0..3 {
            assert_eq!(catchup.add(lost(n)), Added::Queued);
        }
        assert_eq!(catchup.add(lost(3)), Added::Full { warned: true });
        assert_eq!(catchup.add(lost(4)), Added::Full { warned: false });
        // Une machine déjà inscrite est remplacée, pas ajoutée.
        assert_eq!(catchup.add(lost(0)), Added::Queued);
        assert_eq!(catchup.len(), 3);
        for n in 0..3 {
            catchup.forget(lost(n).machine);
        }
        for n in 0..3 {
            catchup.add(lost(n));
        }
        assert_eq!(catchup.add(lost(3)), Added::Full { warned: true });
    }

    #[tokio::test(start_paused = true)]
    async fn base_absente_un_seul_essai_par_attente_puis_un_debit_borne() {
        let bench = bench(1_000, During::Nothing);
        bench.base.down.store(true, Ordering::Relaxed);
        for n in 0..500 {
            bench.catchup.add(lost(n));
        }
        wait(60).await;
        let down = bench.base.instants().len();
        assert!(down <= 9, "{down} essais en une minute base absente");

        bench.base.down.store(false, Ordering::Relaxed);
        wait(120).await;
        assert_eq!(bench.catchup.len(), 0);
        let back = bench.base.calls.lock().expect("appels")[down..]
            .iter()
            .filter(|c| c.1 == "offline")
            .map(|c| c.0)
            .collect::<Vec<_>>();
        assert_eq!(back.len(), 500);
        assert!(back.windows(2).all(|w| w[1] - w[0] >= PACE), "rafale");
    }

    #[tokio::test(start_paused = true)]
    async fn l_arret_n_attend_ni_une_echeance_ni_une_ecriture_en_cours() {
        let bench = bench(8, During::Nothing);
        bench.base.stuck.store(true, Ordering::Relaxed);
        bench.catchup.add(lost(1));
        wait(10).await;
        bench.shutdown.cancel();
        tokio::time::timeout(Duration::from_millis(1), bench.task)
            .await
            .expect("arrêt retardé")
            .expect("tâche");
    }

    #[test]
    fn les_attentes_sont_decalees_d_un_appareil_a_l_autre() {
        let base = Duration::from_secs(30);
        let delays: BTreeSet<Duration> = (0..50)
            .map(|n| {
                let machine = format!("6f0e2c4a-0d8b-4a63-9c2e-{n:012}")
                    .parse()
                    .expect("identifiant");
                spread(base, machine, 3)
            })
            .collect();
        assert!(delays.len() > 20, "{delays:?}");
        assert!(delays.iter().all(|d| *d >= base && *d <= base * 5 / 4));
    }
}
