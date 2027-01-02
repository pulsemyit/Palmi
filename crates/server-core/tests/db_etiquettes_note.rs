//! Étiquettes et note d'une machine (#458), contre une vraie base (job `rust-db`) : bornes, casse,
//! écritures concurrentes, retrait, transfert, fin de contrat, et journal d'audit sans le texte.

// Crate de test : les tests peuvent `expect` (lint `expect_used` du workspace).
#![allow(clippy::expect_used)]

mod common;

use common::*;
use rmm_server_core::repo::annotations::{
    ADD_TAGS_SQL, Annotations, MAX_MACHINES_PER_TAG_CHANGE, MAX_NOTE_CHARS, MAX_TAG_CHARS,
    MAX_TAGS_PER_MACHINE, NOTE_CHANGED, TOO_MANY_TAGS,
};
use rmm_server_core::repo::machines::MachineFilter;
use rmm_server_core::repo::retention::{ORPHAN_MACHINE_NOTES, ORPHAN_MACHINE_TAGS, PurgeMode};
use rmm_server_core::{Database, Error, MachineId, OrgScope, PageRequest};
use sqlx::PgPool;
use time::{Duration, OffsetDateTime};

async fn raw() -> PgPool {
    let url = std::env::var("DATABASE_URL").expect("DATABASE_URL (job rust-db)");
    PgPool::connect(&url).await.expect("connexion directe")
}

fn list(values: &[&str]) -> Vec<String> {
    values.iter().map(|v| (*v).to_owned()).collect()
}

async fn read(db: &Database, scope: &OrgScope, id: MachineId) -> Annotations {
    db.machine_annotations(scope, &[id])
        .await
        .expect("lecture")
        .remove(&id)
        .unwrap_or_default()
}

/// Lignes de la machine, toutes organisations confondues.
async fn rows(pool: &PgPool, id: MachineId) -> i64 {
    sqlx::query_scalar(
        "SELECT (SELECT count(*) FROM rmm.machine_tags WHERE machine_id = $1) \
              + (SELECT count(*) FROM rmm.machine_notes WHERE machine_id = $1)",
    )
    .bind(id.0)
    .fetch_one(pool)
    .await
    .expect("compte")
}

#[track_caller]
fn assert_rejected<T: std::fmt::Debug>(result: Result<T, Error>, expected: &str) {
    match result {
        Err(Error::Rejected { code, .. }) => assert_eq!(code, expected),
        other => panic!("{expected} attendu, obtenu {other:?}"),
    }
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn etiquettes_ajoutees_retirees_filtrees_et_suggerees() {
    let db = database().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let one = enrolled_machine(&db, &scope, &g, "PC-1").await.machine.id;
    let two = enrolled_machine(&db, &scope, &g, "PC-2").await.machine.id;

    let changed = db
        .change_machine_tags(&scope, &[one], &list(&["Sauvegarde", " Site  Nord "]), &[])
        .await
        .expect("ajout");
    assert_eq!(changed, 1);
    // Une machine l'avait déjà : seule l'autre change, avec la graphie déjà utilisée.
    let changed = db
        .change_machine_tags(&scope, &[one, two, two], &list(&["SAUVEGARDE"]), &[])
        .await
        .expect("ajout sur une sélection");
    assert_eq!(changed, 1);
    assert_eq!(
        read(&db, &scope, one).await.tags,
        ["Sauvegarde", "Site Nord"]
    );
    assert_eq!(read(&db, &scope, two).await.tags, ["Sauvegarde"]);

    let filter = |tag: &str| MachineFilter {
        tag: Some(tag.into()),
        ..MachineFilter::default()
    };
    for (tag, expected) in [("sauvegarde", 2), (" site nord", 1), ("sauve", 0), ("%", 0)] {
        let page = db
            .list_machines(&scope, &filter(tag), PageRequest::default())
            .await
            .expect("liste");
        assert_eq!(page.items.len(), expected, "{tag}");
        let count = db.count_machines(&scope, &filter(tag)).await;
        assert_eq!(count.expect("compte"), expected as u64, "{tag}");
    }
    // La page suivante garde le filtre.
    let second = db
        .list_machines(&scope, &filter("sauvegarde"), PageRequest::new(1, 1))
        .await
        .expect("page 2");
    assert_eq!(second.items[0].id, two);

    let used = |contains: Option<&'static str>, page| {
        let (db, scope) = (&db, &scope);
        async move {
            let page = db.list_machine_tags(scope, contains, page).await;
            let page = page.expect("suggestions");
            let names: Vec<(String, u64)> = page
                .items
                .into_iter()
                .map(|t| (t.name, t.machine_count))
                .collect();
            (names, page.next_offset)
        }
    };
    let all = [("Sauvegarde".to_owned(), 2), ("Site Nord".to_owned(), 1)];
    assert_eq!(
        used(None, PageRequest::default()).await,
        (all.to_vec(), None)
    );
    assert_eq!(
        used(None, PageRequest::first(1)).await,
        (all[..1].to_vec(), Some(1))
    );
    assert_eq!(
        used(Some("NORD"), PageRequest::default()).await.0,
        all[1..].to_vec()
    );
    assert!(used(Some("%"), PageRequest::default()).await.0.is_empty());

    // Ajout et retrait dans la même demande ; un retrait sans effet ne laisse pas de trace.
    db.change_machine_tags(&scope, &[one, two], &list(&["VIP"]), &list(&["sauvegarde"]))
        .await
        .expect("échange");
    assert_eq!(read(&db, &scope, one).await.tags, ["Site Nord", "VIP"]);
    let unchanged = db
        .change_machine_tags(&scope, &[one, two], &[], &list(&["absente"]))
        .await
        .expect("retrait sans effet");
    assert_eq!(unchanged, 0);

    // Une entrée par machine changée, en nombres seulement.
    let audit = db
        .list_audit(&scope, PageRequest::first(200))
        .await
        .expect("audit");
    let entries: Vec<_> = audit
        .items
        .iter()
        .filter(|e| e.action == "machine.tags_update")
        .collect();
    assert_eq!(entries.len(), 4, "{entries:?}");
    assert_eq!(
        entries[0].details,
        serde_json::json!({ "added": 1, "removed": 1 })
    );
    assert!(entries.iter().all(|e| {
        let text = e.details.to_string().to_lowercase();
        !text.contains("sauvegarde") && !text.contains("nord") && !text.contains("vip")
    }));
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn les_etiquettes_sont_bornees_et_la_demande_est_tout_ou_rien() {
    let db = database().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let full = enrolled_machine(&db, &scope, &g, "PC-PLEIN")
        .await
        .machine
        .id;
    let free = enrolled_machine(&db, &scope, &g, "PC-LIBRE")
        .await
        .machine
        .id;
    let twenty: Vec<String> = (0..MAX_TAGS_PER_MACHINE)
        .map(|n| format!("e{n:02}"))
        .collect();
    db.change_machine_tags(&scope, &[full], &twenty, &[])
        .await
        .expect("vingt étiquettes");

    assert_rejected(
        db.change_machine_tags(&scope, &[free, full], &list(&["de trop"]), &[])
            .await,
        TOO_MANY_TAGS,
    );
    assert!(
        read(&db, &scope, free).await.tags.is_empty(),
        "rien d'écrit"
    );
    // En retirer une dans la même demande fait la place.
    db.change_machine_tags(&scope, &[free, full], &list(&["de trop"]), &list(&["e00"]))
        .await
        .expect("place faite");
    assert_eq!(
        read(&db, &scope, full).await.tags.len(),
        MAX_TAGS_PER_MACHINE
    );

    let unknown = MachineId(uuid::Uuid::new_v4());
    assert_not_found(
        db.change_machine_tags(&scope, &[free, unknown], &list(&["x"]), &[])
            .await,
        "machine inconnue",
    );
    let too_long = "é".repeat(MAX_TAG_CHARS + 1);
    let crowd: Vec<MachineId> = (0..=MAX_MACHINES_PER_TAG_CHANGE)
        .map(|_| MachineId(uuid::Uuid::new_v4()))
        .collect();
    for (machines, add, remove) in [
        (&[free][..], list(&[&too_long]), vec![]),
        (&[free][..], list(&["a,b"]), vec![]),
        (&[free][..], vec![], vec![]),
        (&[free][..], list(&["Vu"]), list(&["vu"])),
        (&[][..], list(&["x"]), vec![]),
        (&crowd[..], list(&["x"]), vec![]),
    ] {
        let result = db
            .change_machine_tags(&scope, machines, &add, &remove)
            .await;
        assert!(matches!(result, Err(Error::Invalid(_))), "{result:?}");
    }
    assert_eq!(read(&db, &scope, free).await.tags, ["de trop"]);
}

/// Les verrous des machines ne durent pas un aller-retour par machine : les entrées d'audit sont écrites en
/// deux requêtes au plus (le lot, puis celle qui valide), quel que soit leur nombre. `cmin` : rang de la
/// requête qui a écrit la ligne, dans sa transaction.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn une_selection_ecrit_ses_entrees_d_audit_en_un_lot() {
    let db = database().await;
    let pool = raw().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let mut machines = Vec::new();
    for n in 0..6 {
        let enrolled = enrolled_machine(&db, &scope, &g, &format!("PC-{n}")).await;
        machines.push(enrolled.machine.id);
    }
    let changed = db
        .change_machine_tags(&scope, &machines, &list(&["Paie", "VIP"]), &[])
        .await
        .expect("étiquettes");
    assert_eq!(changed, 6);

    let entries: Vec<(String, serde_json::Value, String)> = sqlx::query_as(
        "SELECT target_id, details, cmin::text FROM rmm.audit_log \
         WHERE organization_id = $1 AND action = 'machine.tags_update' ORDER BY id",
    )
    .bind(scope.org_id().as_str())
    .fetch_all(&pool)
    .await
    .expect("entrées");
    let mut expected: Vec<String> = machines.iter().map(|m| m.0.to_string()).collect();
    expected.sort_unstable();
    let targets: Vec<&str> = entries.iter().map(|(id, ..)| id.as_str()).collect();
    assert_eq!(targets, expected, "une entrée par machine, par identifiant");
    for (_, details, _) in &entries {
        assert_eq!(*details, serde_json::json!({ "added": 2, "removed": 0 }));
    }
    let statements: std::collections::BTreeSet<&str> =
        entries.iter().map(|(.., cmin)| cmin.as_str()).collect();
    assert!(statements.len() <= 2, "{statements:?}");
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn deux_personnes_etiquettent_la_meme_machine_sans_s_effacer() {
    let db = database().await;
    let org = random_org();
    let (a, b) = (owner(&org), owner(&org));
    let g = group(&db, &a, "Postes").await;
    let id = enrolled_machine(&db, &a, &g, "PC-1").await.machine.id;
    let machines = [id];
    let first = list(&["un"]);
    let second = list(&["deux"]);
    let (one, two) = tokio::join!(
        db.change_machine_tags(&a, &machines, &first, &[]),
        db.change_machine_tags(&b, &machines, &second, &[]),
    );
    assert_eq!((one.expect("a"), two.expect("b")), (1, 1));
    assert_eq!(read(&db, &a, id).await.tags, ["deux", "un"]);
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn deux_techniciens_modifient_la_note_en_meme_temps() {
    let db = database().await;
    let org = random_org();
    let (a, b) = (owner(&org), owner(&org));
    let g = group(&db, &a, "Postes").await;
    let id = enrolled_machine(&db, &a, &g, "PC-1").await.machine.id;

    // Les deux partent de « pas de note » : une seule écriture passe, l'autre est refusée.
    let (one, two) = tokio::join!(
        db.set_machine_note(&a, id, "note de A", None),
        db.set_machine_note(&b, id, "note de B", None),
    );
    let (kept, refused) = if one.is_ok() { (one, two) } else { (two, one) };
    let kept = kept.expect("une écriture passe").expect("note");
    assert_rejected(refused, NOTE_CHANGED);
    assert_eq!(read(&db, &a, id).await.note, Some(kept.clone()));

    // Même chose depuis une révision commune.
    let (one, two) = tokio::join!(
        db.set_machine_note(&a, id, "suite de A", Some(kept.revision)),
        db.set_machine_note(&b, id, "suite de B", Some(kept.revision)),
    );
    assert_ne!(one.is_ok(), two.is_ok(), "{one:?} {two:?}");
    let current = read(&db, &a, id).await.note.expect("note");
    let author = if one.is_ok() { &a } else { &b };
    assert_eq!(current.updated_by, author.actor().id());

    // Même texte : ni l'auteur ni la date ne changent.
    let other = if one.is_ok() { &b } else { &a };
    let same = db
        .set_machine_note(other, id, &current.text, Some(current.revision))
        .await
        .expect("texte identique");
    assert_eq!(same, Some(current.clone()));

    // Effacée par l'un, elle n'est pas recréée par l'autre sans le voir.
    let cleared = db
        .set_machine_note(&a, id, "  ", Some(current.revision))
        .await
        .expect("effacement");
    assert_eq!(cleared, None);
    assert_rejected(
        db.set_machine_note(&b, id, "de retour", Some(current.revision))
            .await,
        NOTE_CHANGED,
    );
    let longest = "é".repeat(MAX_NOTE_CHARS);
    db.set_machine_note(&b, id, &longest, None)
        .await
        .expect("note à la borne");
    let revision = read(&db, &b, id).await.note.map(|n| n.revision);
    let over = db
        .set_machine_note(&b, id, &format!("{longest}é"), revision)
        .await;
    assert!(matches!(over, Err(Error::Invalid(_))), "{over:?}");

    let audit = db
        .list_audit(&a, PageRequest::first(200))
        .await
        .expect("audit");
    let details: Vec<String> = audit
        .items
        .iter()
        .filter(|e| e.action == "machine.note_update")
        .map(|e| e.details.to_string())
        .collect();
    assert_eq!(details.len(), 4, "{details:?}");
    assert!(
        details
            .iter()
            .all(|d| !d.contains("de A") && !d.contains("de B") && !d.contains('é'))
    );
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn retrait_et_transfert_effacent_etiquettes_et_note() {
    let db = database().await;
    let pool = raw().await;
    let (a, b) = (owner(&random_org()), owner(&random_org()));
    let (ga, gb) = (group(&db, &a, "A").await, group(&db, &b, "B").await);
    let gone = enrolled_machine(&db, &a, &ga, "PC-RETIRE").await.machine.id;
    let moved = enrolled_machine(&db, &a, &ga, "PC-CEDE").await.machine.id;
    let kept = enrolled_machine(&db, &a, &ga, "PC-RESTE").await.machine.id;
    db.change_machine_tags(&a, &[gone, moved, kept], &list(&["Paie"]), &[])
        .await
        .expect("étiquettes");
    for id in [gone, moved, kept] {
        db.set_machine_note(&a, id, "ne pas redémarrer", None)
            .await
            .expect("note");
        assert_eq!(rows(&pool, id).await, 2);
    }

    db.delete_machine(&a, gone).await.expect("retrait");
    assert_eq!(rows(&pool, gone).await, 0);
    assert_not_found(
        db.set_machine_note(&a, gone, "trop tard", None).await,
        "note d'une machine retirée",
    );
    assert_not_found(
        db.change_machine_tags(&a, &[gone], &list(&["trop tard"]), &[])
            .await,
        "étiquette d'une machine retirée",
    );

    db.transfer_machine(&a, &b, moved, gb.id)
        .await
        .expect("transfert");
    assert_eq!(rows(&pool, moved).await, 0);
    assert_eq!(read(&db, &b, moved).await, Annotations::default());
    assert_eq!(
        rows(&pool, kept).await,
        2,
        "les autres machines gardent les leurs"
    );
}

/// Retour à la version précédente, puis remontée : elle transfère et retire sans rien effacer. Ce
/// qui reste à l'ancienne organisation n'apparaît nulle part et part avec elle.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn un_transfert_par_la_version_precedente_ne_montre_rien_a_la_nouvelle_organisation() {
    let db = database().await;
    let pool = raw().await;
    let org_a = random_org();
    let (a, b) = (owner(&org_a), owner(&random_org()));
    let (ga, gb) = (group(&db, &a, "A").await, group(&db, &b, "B").await);
    let moved = enrolled_machine(&db, &a, &ga, "PC-CEDE").await.machine.id;
    let gone = enrolled_machine(&db, &a, &ga, "PC-RETIRE").await.machine.id;
    db.change_machine_tags(&a, &[moved, gone], &list(&["Paie"]), &[])
        .await
        .expect("étiquettes");
    db.set_machine_note(&a, moved, "note de A", None)
        .await
        .expect("note");
    // Les écritures de la version précédente, telles quelles.
    sqlx::query("UPDATE rmm.machines SET organization_id = $2, group_id = $3 WHERE id = $1")
        .bind(moved.0)
        .bind(b.org_id().as_str())
        .bind(gb.id.0)
        .execute(&pool)
        .await
        .expect("le transfert n'est pas bloqué");
    sqlx::query("UPDATE rmm.machines SET deleted_at = now() WHERE id = $1")
        .bind(gone.0)
        .execute(&pool)
        .await
        .expect("retrait");

    let tagged = MachineFilter {
        tag: Some("Paie".into()),
        ..MachineFilter::default()
    };
    for scope in [&a, &b] {
        assert_eq!(read(&db, scope, moved).await, Annotations::default());
        assert_eq!(read(&db, scope, gone).await, Annotations::default());
        assert_eq!(db.count_machines(scope, &tagged).await.expect("compte"), 0);
        let used = db.list_machine_tags(scope, None, PageRequest::default());
        assert!(used.await.expect("suggestions").items.is_empty());
    }
    // La nouvelle organisation écrit les siennes à côté.
    db.set_machine_note(&b, moved, "note de B", None)
        .await
        .expect("note de B");
    assert_eq!(
        read(&db, &b, moved).await.note.map(|n| n.text).as_deref(),
        Some("note de B")
    );

    end_and_purge(&db, &pool, &a).await;
    let left: Vec<String> = sqlx::query_scalar(
        "SELECT note FROM rmm.machine_notes WHERE machine_id = ANY($1) \
         UNION ALL SELECT tag FROM rmm.machine_tags WHERE machine_id = ANY($1)",
    )
    .bind(vec![moved.0, gone.0])
    .fetch_all(&pool)
    .await
    .expect("lignes");
    assert_eq!(left, ["note de B"]);
}

/// Même situation, sans fin de contrat : le passage de purge suivant efface ce que la version précédente a
/// laissé, et rien d'autre.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_purge_efface_ce_que_la_version_precedente_a_laisse() {
    let db = database().await;
    let pool = raw().await;
    let (a, b) = (owner(&random_org()), owner(&random_org()));
    let (ga, gb) = (group(&db, &a, "A").await, group(&db, &b, "B").await);
    let moved = enrolled_machine(&db, &a, &ga, "PC-CEDE").await.machine.id;
    let gone = enrolled_machine(&db, &a, &ga, "PC-RETIRE").await.machine.id;
    let kept = enrolled_machine(&db, &a, &ga, "PC-RESTE").await.machine.id;
    let disabled = enrolled_machine(&db, &a, &ga, "PC-COUPE").await.machine.id;
    db.change_machine_tags(&a, &[moved, gone, kept, disabled], &list(&["Paie"]), &[])
        .await
        .expect("étiquettes");
    for id in [moved, gone, kept, disabled] {
        db.set_machine_note(&a, id, "note de A", None)
            .await
            .expect("note");
    }
    db.set_machine_disabled(&a, disabled, true)
        .await
        .expect("désactivée");
    sqlx::query("UPDATE rmm.machines SET organization_id = $2, group_id = $3 WHERE id = $1")
        .bind(moved.0)
        .bind(b.org_id().as_str())
        .bind(gb.id.0)
        .execute(&pool)
        .await
        .expect("transfert");
    sqlx::query("UPDATE rmm.machines SET deleted_at = now() WHERE id = $1")
        .bind(gone.0)
        .execute(&pool)
        .await
        .expect("retrait");
    db.set_machine_note(&b, moved, "note de B", None)
        .await
        .expect("note de B");

    for (mode, moved_rows, gone_rows) in [(PurgeMode::DryRun, 3, 2), (PurgeMode::Apply, 1, 0)] {
        for rule in [&ORPHAN_MACHINE_TAGS, &ORPHAN_MACHINE_NOTES] {
            let counted = db.history_rule(rule, 365, mode).await.expect("règle");
            assert!(counted >= 2, "{} : {counted}", rule.kind);
        }
        assert_eq!(rows(&pool, moved).await, moved_rows);
        assert_eq!(rows(&pool, gone).await, gone_rows);
        assert_eq!(rows(&pool, kept).await, 2);
        assert_eq!(
            rows(&pool, disabled).await,
            2,
            "désactivée : toujours au parc"
        );
    }
    assert_eq!(
        read(&db, &b, moved).await.note.map(|n| n.text).as_deref(),
        Some("note de B")
    );
}

/// Résilie l'organisation, échéance passée, et supprime ses données.
async fn end_and_purge(db: &Database, pool: &PgPool, scope: &OrgScope) -> (u64, u64) {
    let now = OffsetDateTime::now_utc();
    sqlx::query(
        "INSERT INTO rmm.organization_contracts (organization_id, ended_at, ended_by, purge_due_at) \
         VALUES ($1, $2, 'system:test', $3)",
    )
    .bind(scope.org_id().as_str())
    .bind(now - Duration::days(31))
    .bind(now - Duration::days(1))
    .execute(pool)
    .await
    .expect("fin de contrat");
    let purge = db
        .purge_ended_organization(scope.org_id(), now, PurgeMode::Apply)
        .await
        .expect("purge")
        .expect("échue");
    (purge.counts["machine_tags"], purge.counts["machine_notes"])
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_fin_de_contrat_efface_etiquettes_et_note() {
    let db = database().await;
    let pool = raw().await;
    let scope = owner(&random_org());
    let g = group(&db, &scope, "Postes").await;
    let id = enrolled_machine(&db, &scope, &g, "PC-1").await.machine.id;
    db.change_machine_tags(&scope, &[id], &list(&["un", "deux"]), &[])
        .await
        .expect("étiquettes");
    db.set_machine_note(&scope, id, "note", None)
        .await
        .expect("note");
    assert_eq!(end_and_purge(&db, &pool, &scope).await, (2, 1));
    assert_eq!(rows(&pool, id).await, 0);
}

/// Nombre d'exécutions (`Actual Loops`) du nœud qui lit la graphie déjà utilisée (alias `u`).
fn lookups(node: &serde_json::Value) -> Option<u64> {
    if node["Alias"] == "u" {
        return node["Actual Loops"].as_f64().map(|loops| loops as u64);
    }
    node["Plans"].as_array()?.iter().find_map(lookups)
}

/// #542 : sur une grande sélection, la graphie déjà utilisée d'une étiquette est lue une fois par
/// étiquette, pas une fois par machine et par étiquette.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "base PostgreSQL requise : job rust-db (cargo test -- --ignored)"]
async fn la_graphie_deja_utilisee_est_lue_une_fois_par_etiquette() {
    let _db = database().await;
    let pool = raw().await;
    let org = random_org();
    // Tout est annulé à la fin : 5 000 machines portent 20 étiquettes, 500 autres les reçoivent.
    let mut tx = pool.begin().await.expect("transaction");
    let group: uuid::Uuid = sqlx::query_scalar(
        "INSERT INTO rmm.machine_groups (id, organization_id, name, consent_mode) \
         VALUES (gen_random_uuid(), $1, 'Volume', 'none') RETURNING id",
    )
    .bind(org.as_str())
    .fetch_one(&mut *tx)
    .await
    .expect("groupe");
    let machines: Vec<uuid::Uuid> = sqlx::query_scalar(
        "INSERT INTO rmm.machines \
             (id, organization_id, group_id, agent_id, public_key, hostname, agent_version) \
         SELECT gen_random_uuid(), $1, $2, \
                uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()), \
                uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()), 'PC-' || n, '0.1.0' \
         FROM generate_series(1, 5500) n RETURNING id",
    )
    .bind(org.as_str())
    .bind(group)
    .fetch_all(&mut *tx)
    .await
    .expect("machines");
    sqlx::query(
        "INSERT INTO rmm.machine_tags (machine_id, organization_id, tag_key, tag) \
         SELECT m, $1, 'etiquette ' || n, 'Etiquette ' || n \
         FROM unnest($2::uuid[]) m, generate_series(1, 20) n",
    )
    .bind(org.as_str())
    .bind(&machines[500..])
    .execute(&mut *tx)
    .await
    .expect("étiquettes en place");
    sqlx::query("ANALYZE rmm.machine_tags")
        .execute(&mut *tx)
        .await
        .expect("statistiques");

    let keys: Vec<String> = (1..=20).map(|n| format!("etiquette {n}")).collect();
    let typed: Vec<String> = (1..=20).map(|n| format!("ETIQUETTE {n}")).collect();
    let plan: serde_json::Value =
        sqlx::query_scalar(&format!("EXPLAIN (ANALYZE, FORMAT JSON) {ADD_TAGS_SQL}"))
            .bind(org.as_str())
            .bind(&machines[..500])
            .bind(&keys)
            .bind(&typed)
            .fetch_one(&mut *tx)
            .await
            .expect("plan");
    eprintln!("durée : {} ms\n{plan:#}", plan[0]["Execution Time"]);
    assert_eq!(lookups(&plan[0]["Plan"]), Some(20), "{plan:#}");

    let spellings: Vec<String> = sqlx::query_scalar(
        "SELECT DISTINCT tag FROM rmm.machine_tags \
         WHERE organization_id = $1 AND machine_id = ANY($2)",
    )
    .bind(org.as_str())
    .bind(&machines[..500])
    .fetch_all(&mut *tx)
    .await
    .expect("graphies");
    assert_eq!(spellings.len(), 20, "{spellings:?}");
    assert!(
        spellings.iter().all(|tag| tag.starts_with("Etiquette ")),
        "{spellings:?}"
    );
    tx.rollback().await.expect("annulation");
}
