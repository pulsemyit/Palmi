// Schéma `rmm` des services Rust dans la base du job : les VRAIES migrations de
// crates/server-core/migrations (lues sur disque), chacune seulement si sa table (ou sa colonne) principale
// manque. 0009 : journal de l'instance (ADR 0011). 0011 : machines retirées du parc (ADR 0012). 0029 : fins de
// contrat (issue #234). 0031 et 0032 : état de facturation et relevé des appareils (ADR 0035).
//
// La base est PARTAGÉE par les suites d'un même lancement, dans un ordre qui varie, et la console interroge une
// table `rmm` dès qu'elle existe. Une table créée ici doit donc porter toutes les colonnes que la console lit :
// sans 0011, `rmm.machines` existait sans `deleted_at` et la suppression d'une organisation répondait 500 dans
// les suites suivantes. Aucune suite ne crée ni ne complète elle-même une table de `rmm` que ces migrations définissent.
import { readFileSync } from 'node:fs'

import type pg from 'pg'

const MIGRATIONS: [file: string, table: string][] = [
  ['0001_parc.up.sql', 'rmm.machine_groups'],
  ['0002_enrolement.up.sql', 'rmm.enrollment_tokens'],
  ['0004_ip_audit.up.sql', 'rmm.ip_allowlist_entries'],
  ['0009_audit_instance.up.sql', 'rmm.instance_audit_log'],
  ['0011_machines_suppression_logique.up.sql', 'rmm.machines.deleted_at'],
  ['0029_fin_de_contrat.up.sql', 'rmm.organization_contracts'],
  ['0031_facturation_hebergee.up.sql', 'rmm.organization_billing'],
  ['0032_releve_appareils.up.sql', 'rmm.device_usage_daily'],
]

/** Demandes des agents IA (issue #163) : seulement pour la suite qui les demande. */
const AI_ACTIONS: typeof MIGRATIONS = [
  ['0003_commandes.up.sql', 'rmm.command_jobs'],
  ['0015_acces_agents_ia.up.sql', 'rmm.org_ai_access'],
  ['0016_actions_agents_ia.up.sql', 'rmm.ai_action_request'],
  ['0022_fonctionnalites_organisation.up.sql', 'rmm.org_features'],
  ['0028_parametres_scripts.up.sql', 'rmm.ai_action_request.parameters'],
]

function migration(file: string): string {
  return readFileSync(new URL(`../../../../crates/server-core/migrations/${file}`, import.meta.url), 'utf8')
}

export async function applyRmmMigrations(pool: pg.Pool, aiActions = false): Promise<void> {
  await pool.query('create schema if not exists rmm')
  for (const [file, name] of aiActions ? [...MIGRATIONS, ...AI_ACTIONS] : MIGRATIONS) {
    const [schema, table, column] = name.split('.')
    const present = await pool.query<{ ok: boolean }>(
      `select exists (select 1 from information_schema.columns where table_schema = $1 and table_name = $2 and ($3::text is null or column_name = $3)) as ok`,
      [schema, table, column ?? null],
    )
    if (present.rows[0]?.ok) continue
    await pool.query(migration(file))
  }
}
