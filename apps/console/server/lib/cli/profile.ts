// Préparation de l'instance au profil certifié (`profile prepare`, ADR 0049 § 4 et § 5, DEV-09).
//
// Les accès accordés avant le profil sont INVALIDÉS, jamais supprimés : la base garde toutes ses lignes.
//
// Deux rôles PostgreSQL, donc deux transactions (ADR 0031), ouvertes ensemble : les comptes (`auth`) sont
// validés d'abord, le parc (`rmm`) ensuite, avec la marque et la trace. Un échec avant la première
// validation ne change rien ; un échec entre les deux laisse des accès fermés mais AUCUNE marque : le
// démarrage reste refusé et la commande se relance.
import { randomUUID } from 'node:crypto'

import type { Profile } from '@rmm/shared/profile'
import type { Pool, PoolClient } from 'pg'

import { checkSchemaName } from '../db'
import { PENDING_CODE } from '../mcp-tokens'
import { markMismatch, readProfileMark } from '../profile-mark'
import { CLI_ACTOR_ID, CliError } from './operations'

export interface ProfileDeps {
  /** Rôle du schéma `auth`. */
  pool: Pool
  /** Rôle du schéma `rmm`. */
  dataPool: Pool
  schema?: string
}

/** Préfixe de `oauthConsent.referenceId` : la bibliothèque ne cherche que les consentements sans référence. */
export const PREPARATION_REFERENCE = 'profile-preparation:'

const NOT_EXPIRED = `coalesce("expiresAt", 'infinity') > now()`
/**
 * Un jeton déjà `revoked` mais non expiré est marqué aussi : rejoué hors du profil, il ferait supprimer
 * par la bibliothèque tous les jetons de la personne pour ce client. L'expiration est testée avant.
 */
const CLOSE_TOKEN = `"revoked" = coalesce("revoked", now()), "expiresAt" = now()`

interface Step {
  key: string
  label: string
  /** Table et condition des lignes à invalider : le recensement et la préparation lisent la même. */
  table: string
  where: string
}

interface AuthStep extends Step {
  set: string
}

const AUTH_STEPS: AuthStep[] = [
  { key: 'sessions', label: 'sessions ouvertes', table: '"session"', where: '"expiresAt" > now()', set: '"expiresAt" = now()' },
  { key: 'accessTokens', label: "jetons d'accès OAuth", table: '"oauthAccessToken"', where: NOT_EXPIRED, set: CLOSE_TOKEN },
  { key: 'refreshTokens', label: 'jetons de rafraîchissement OAuth', table: '"oauthRefreshToken"', where: NOT_EXPIRED, set: CLOSE_TOKEN },
  { key: 'consents', label: 'consentements OAuth', table: '"oauthConsent"', where: '"referenceId" is null', set: '"referenceId" = $1' },
  { key: 'codes', label: "codes d'autorisation en attente", table: '"verification"', where: `${PENDING_CODE} and "expiresAt" > now()`, set: '"expiresAt" = now()' },
]

interface FleetStep extends Step {
  set: string
  returning: string
  action: string
  targetKind: string
  targetId: string
  details: string
  /** Mise à jour liée, sur les lignes de `closed`. */
  also?: (schema: string) => string
}

/** `$1` : acteur ; `$2` : cause ; `$3` : note portée par les lignes closes. */
const FLEET_STEPS: FleetStep[] = [
  {
    key: 'aiPending',
    label: "demandes d'action IA en attente",
    table: 'ai_action_request',
    where: `status = 'pending'`,
    set: `status = 'cancelled', decided_by = $1::text, decided_at = now(), decision_note = $3::text`,
    returning: 'organization_id, id, kind',
    action: 'ai_action.cancelled',
    targetKind: 'ai_action_request',
    targetId: 'id',
    details: `'request_id', id, 'kind', kind, 'decision_note', $3::text`,
  },
  {
    key: 'aiApproving',
    label: "validations d'action IA interrompues",
    table: 'ai_action_request',
    where: `status = 'approving'`,
    set: `status = 'refused', decision_note = $3::text`,
    returning: 'organization_id, id, kind',
    action: 'ai_action.refused',
    targetKind: 'ai_action_request',
    targetId: 'id',
    details: `'request_id', id, 'kind', kind, 'decision_note', $3::text`,
  },
  {
    key: 'aiSessions',
    label: "sessions visuelles d'IA ouvertes",
    table: 'ai_action_request',
    where: `kind = 'desktop_session' and status = 'approved' and session_closed_at is null`,
    set: `session_closed_at = now()`,
    returning: 'organization_id, id, machine_ids',
    action: 'desktop.ai_session.close',
    targetKind: 'ai_action_request',
    targetId: 'id',
    details: `'request_id', id, 'machine_id', machine_ids[1], 'note', $3::text`,
  },
  {
    key: 'campaigns',
    label: "campagnes de mise à jour d'agents en cours",
    table: 'agent_update_campaigns',
    where: `status = 'running'`,
    set: `status = 'cancelled', finished_at = now()`,
    returning: 'organization_id, id, version',
    action: 'agent_update.campaign.cancel',
    targetKind: 'agent_update_campaign',
    targetId: 'id',
    details: `'version', version, 'note', $3::text`,
    also: (schema) =>
      `update ${schema}.agent_update_targets t set status = 'cancelled', reason = 'campagne annulée', finished_at = now(), updated_at = now()
         from closed c where t.campaign_id = c.id and t.status = 'pending' returning 1`,
  },
  {
    key: 'links',
    label: 'liens de téléchargement actifs',
    table: 'agent_download_links',
    where: `revoked_at is null and expires_at > now()`,
    set: `revoked_at = now(), revoked_by = $1::text`,
    returning: 'organization_id, id, release_id',
    action: 'agent_release.link_revoke',
    targetKind: 'agent_release',
    targetId: 'release_id',
    details: `'link_id', id, 'note', $3::text`,
  },
]

const NOTE = "préparation au profil d'instance certifié"

export interface CensusLine {
  key: string
  label: string
  count: number
}

/**
 * Entrées d'audit pas encore confirmées par le collecteur externe, dont l'envoi est interdit dans le profil :
 * comptées, jamais modifiées (ADR 0049 § 11, C8). Même compte que `audit_export_backlog` de rmm-server.
 */
async function auditEntriesNotExported(db: Pool | PoolClient, schema: string): Promise<number> {
  const res = await db.query<{ n: number }>(
    `select ((select count(*) from ${schema}.audit_export_queue)
           + (select coalesce(sum(to_id - next_id + 1), 0) from ${schema}.audit_export_ranges))::int as n`,
  )
  return res.rows[0]?.n ?? 0
}

export interface ProfileCensus {
  /** Ce que la préparation invalide. */
  lines: CensusLine[]
  /** Signalés, non modifiés : exécutions issues d'une demande d'IA, encore en cours. */
  aiExecutions: number
  /** Signalés, non modifiés : la passerelle les refuse dans le profil. */
  offProfileMachines: { organizationId: string; hostname: string; os: string; arch: string }[]
  /** Signalées, non modifiées : entrées d'audit en attente d'envoi. */
  auditNotExported: number
}

const count = (step: Step, table: string) => `select count(*)::int as n from ${table} where ${step.where}`

async function countAuth(db: Pool | PoolClient): Promise<CensusLine[]> {
  const lines: CensusLine[] = []
  for (const step of AUTH_STEPS) {
    const res = await db.query<{ n: number }>(count(step, step.table))
    lines.push({ key: step.key, label: step.label, count: res.rows[0]?.n ?? 0 })
  }
  return lines
}

async function requireMarkTable(dataPool: Pool, schema: string): Promise<void> {
  const res = await dataPool.query<{ ok: boolean }>(`select to_regclass($1) is not null as ok`, [`${schema}.instance_profile_marks`])
  if (!res.rows[0]?.ok) {
    throw new CliError('schéma rmm absent ou antérieur au profil : démarrer rmm-server une fois dans cette version, sans RMM_PROFILE, puis relancer')
  }
}

/** Recensement à blanc : que des lectures. */
export async function profileCensus(profile: Profile, deps: ProfileDeps): Promise<ProfileCensus> {
  const schema = checkSchemaName(deps.schema ?? 'rmm')
  await requireMarkTable(deps.dataPool, schema)
  const lines = await countAuth(deps.pool)
  for (const step of FLEET_STEPS) {
    const res = await deps.dataPool.query<{ n: number }>(count(step, `${schema}.${step.table}`))
    lines.push({ key: step.key, label: step.label, count: res.rows[0]?.n ?? 0 })
  }
  const executions = await deps.dataPool.query<{ n: number }>(
    `select count(distinct j.id)::int as n from ${schema}.command_jobs j join ${schema}.command_results r on r.job_id = j.id
      where j.ai_action_request_id is not null and r.status in ('queued', 'pending', 'running')`,
  )
  const machines = await deps.dataPool.query<ProfileCensus['offProfileMachines'][number]>(
    `select organization_id as "organizationId", hostname, coalesce(os_family, '?') as os, coalesce(arch, '?') as arch
       from ${schema}.machines m
      where deleted_at is null and not exists (
        select 1 from jsonb_to_recordset($1::jsonb) as a(os text, arch text) where a.os = m.os_family and a.arch = m.arch)
      order by organization_id, hostname`,
    [JSON.stringify(profile.definition.agents)],
  )
  return { lines, aiExecutions: executions.rows[0]?.n ?? 0, offProfileMachines: machines.rows, auditNotExported: await auditEntriesNotExported(deps.dataPool, schema) }
}

export interface Preparation {
  markId: string
  preparedAt: Date
  lines: CensusLine[]
  auditNotExported: number
}

/** Invalide les accès antérieurs et pose la marque. Rejouable : une nouvelle marque remplace la précédente. */
export async function prepareProfile(profile: Profile, deps: ProfileDeps, reason: string): Promise<Preparation> {
  const { definition, digest } = profile
  // Même règle que `RMM_PROFILE` : tant qu'une fonction exclue peut répondre, rien ne se prépare.
  if (!definition.complete) {
    throw new CliError(`profil incomplet (révision ${definition.revision}, empreinte ${digest}) : préparation refusée, rien n'est modifié ; --dry-run reste possible`)
  }
  const schema = checkSchemaName(deps.schema ?? 'rmm')
  await requireMarkTable(deps.dataPool, schema)
  const markId = randomUUID()
  const auth = await deps.pool.connect()
  let fleet: PoolClient | null = null
  try {
    fleet = await deps.dataPool.connect()
    await auth.query('begin')
    await fleet.query('begin')
    // Compté avant les traces écrites ici, qui entrent aussi dans la file si l'envoi est encore actif en base.
    const auditNotExported = await auditEntriesNotExported(fleet, schema)
    const lines: CensusLine[] = []
    for (const step of AUTH_STEPS) {
      const params = step.set.includes('$1') ? [`${PREPARATION_REFERENCE}${markId}`] : []
      const res = await auth.query(`update ${step.table} set ${step.set} where ${step.where}`, params)
      lines.push({ key: step.key, label: step.label, count: res.rowCount ?? 0 })
    }
    for (const step of FLEET_STEPS) {
      const res = await fleet.query(
        `with closed as (update ${schema}.${step.table} set ${step.set} where ${step.where} returning ${step.returning})
         ${step.also ? `, linked as (${step.also(schema)})` : ''}
         insert into ${schema}.audit_log (organization_id, actor_kind, actor_id, action, target_kind, target_id, outcome, details)
         select organization_id, 'system', $1::text, '${step.action}', '${step.targetKind}', ${step.targetId}::text, 'success',
                jsonb_build_object(${step.details}, 'reason', $2::text)
           from closed`,
        [CLI_ACTOR_ID, reason, NOTE],
      )
      lines.push({ key: step.key, label: step.label, count: res.rowCount ?? 0 })
    }
    await auth.query('commit')

    // Contrôle final, sur les comptes tels que validés : un service resté en marche a pu en rouvrir.
    const reopened = (await countAuth(deps.pool)).filter((line) => line.count > 0)
    if (reopened.length) {
      throw new CliError(
        `accès rouverts pendant la préparation (${reopened.map((l) => `${l.label} : ${l.count}`).join(', ')}) : marque non posée. ` +
          'Arrêter la console et rmm-server, puis relancer',
      )
    }
    // Marque datée après la fermeture des sessions : aucun jeton d'une session fermée ne la dépasse.
    await fleet.query(`update ${schema}.instance_profile_marks set closed_at = clock_timestamp() where closed_at is null`)
    const mark = await fleet.query<{ prepared_at: Date }>(
      `insert into ${schema}.instance_profile_marks (id, profile, revision, digest, prepared_by) values ($1, $2, $3, $4, $5) returning prepared_at`,
      [markId, definition.profile, definition.revision, digest, CLI_ACTOR_ID],
    )
    const invalidated = Object.fromEntries(lines.map((line) => [line.key, line.count]))
    await fleet.query(
      `insert into ${schema}.instance_audit_log (actor_kind, actor_id, action, target_kind, target_id, outcome, details)
       values ('system', $1, 'instance.profile.prepared', 'instance', 'profile', 'success', $2::jsonb)`,
      [CLI_ACTOR_ID, JSON.stringify({ mark_id: markId, profile: definition.profile, revision: definition.revision, digest, invalidated, audit_entries_not_exported: auditNotExported, reason })],
    )
    await fleet.query('commit')
    return { markId, preparedAt: mark.rows[0]!.prepared_at, lines, auditNotExported }
  } catch (error) {
    // Sans effet sur une transaction déjà validée. Une connexion perdue est annulée par PostgreSQL.
    for (const client of [auth, fleet]) {
      await client?.query('rollback').catch((e: unknown) => console.error('[profil] annulation impossible', e))
    }
    throw error
  } finally {
    auth.release()
    fleet?.release()
  }
}

/** Lignes de `profile status`. */
export async function profileStatus(profile: Profile, deps: ProfileDeps): Promise<string[]> {
  const { definition, digest } = profile
  const mark = await readProfileMark(deps.dataPool, deps.schema)
  const open = (await countAuth(deps.pool)).filter((line) => line.key.endsWith('Tokens') && line.count > 0)
  return [
    `définition : ${definition.profile}, révision ${definition.revision}, empreinte ${digest}, ${definition.complete ? 'complète' : 'incomplète (profil indisponible)'}`,
    `instance   : ${markMismatch(profile, mark) ?? 'préparée pour cette définition'}`,
    ...(mark ? [`préparée le ${mark.preparedAt.toISOString()} par ${mark.preparedBy}`, `entrée     : ${mark.enteredAt?.toISOString() ?? 'pas encore démarrée dans le profil'}`] : []),
    ...open.map((line) => `encore actifs : ${line.label}, ${line.count}`),
  ]
}
