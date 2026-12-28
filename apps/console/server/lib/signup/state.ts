// État de l'inscription libre d'une instance auto-hébergée (ADR 0046 § 1) : ouverte ou fermée par un
// administrateur de l'instance, relu à chaque requête d'inscription. Échec fermé : pas de ligne, base
// illisible, valeur inconnue ou réglage du serveur manquant, l'inscription est fermée.
import { randomUUID } from 'node:crypto'

import type { Pool, PoolClient } from 'pg'

import type { AuditEntry, AuditSink } from '../audit'
import type { OpenSignupConfig, OpenSignupSettings } from './config'
import { SIGNUP_SETTING_TABLE } from './schema'

export const SIGNUP_CONFIGURED_ACTION = 'instance.signup.configured'

const SETTING_ID = 'instance'
/** Seule valeur connue : l'inscription est servie aux réseaux autorisés de l'instance. */
const ALLOWED_NETWORKS = 'allowed'
/** Verrou consultatif : une ouverture, une fermeture ou un relevé à la fois. */
const SETTING_LOCK_KEY = 0x524d5345 // « RMSE »

/** Réglages en vigueur, à plat, tels qu'ils vont au journal. */
type Snapshot = Record<string, string>

export interface SignupSetting {
  open: boolean
  changedAt: Date | null
  snapshot: Snapshot
  /** Comptes que le courriel d'ouverture n'a pas atteints ; `null` : résultat inconnu. */
  unnotified: string[] | null
}

/** Envoi en attente de résultat : suivi de l'identifiant de l'ouverture. */
const PENDING = 'pending:'

function parseUnnotified(raw: string | null): string[] | null {
  if (!raw || raw.startsWith(PENDING)) return null
  try {
    const value: unknown = JSON.parse(raw)
    if (Array.isArray(value) && value.every((id) => typeof id === 'string')) return value
  } catch (error) {
    console.error('[inscription] résultat du courriel d’ouverture illisible', error)
  }
  return null
}

function parseSnapshot(raw: string | null): Snapshot {
  if (!raw) return {}
  try {
    const value: unknown = JSON.parse(raw)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'))
  } catch (error) {
    console.error('[inscription] relevé des réglages illisible : repris à neuf', error)
  }
  return {}
}

export async function readSignupSetting(client: Pick<Pool | PoolClient, 'query'>): Promise<SignupSetting> {
  const res = await client.query<{ state: string; networks: string; changedAt: Date; settings: string | null; unnotified: string | null }>(
    `select "state", "networks", "changedAt", "settings", "unnotified" from "${SIGNUP_SETTING_TABLE}" where "id" = $1`,
    [SETTING_ID],
  )
  const row = res.rows[0]
  if (!row) return { open: false, changedAt: null, snapshot: {}, unnotified: null }
  return { open: row.state === 'open' && row.networks === ALLOWED_NETWORKS, changedAt: row.changedAt, snapshot: parseSnapshot(row.settings), unnotified: parseUnnotified(row.unnotified) }
}

/** Un administrateur l'a-t-il ouverte ? Base illisible : non, et le journal du serveur le dit. */
export async function isSignupOpen(pool: Pick<Pool, 'query'>): Promise<boolean> {
  try {
    return (await readSignupSetting(pool)).open
  } catch (error) {
    console.error('[inscription] état illisible : inscription fermée', error)
    return false
  }
}

/**
 * Rend `value` tant que l'inscription est ouverte ET que les réglages du serveur sont complets ; `null` sinon,
 * et les routes répondent 404.
 */
export function whileSignupOpen<T>(deps: { pool: () => Pick<Pool, 'query'>; settings: () => OpenSignupSettings | null }, value: (config: OpenSignupConfig) => T): () => Promise<T | null> {
  return async () => {
    const config = deps.settings()?.config
    return config && (await isSignupOpen(deps.pool())) ? value(config) : null
  }
}

export interface SignupSettingDeps {
  pool: Pool
  audit: AuditSink
}

/** Qui agit, et d'où. */
export type SignupSettingActor = Pick<AuditEntry, 'actor' | 'ip'> & { details?: Record<string, string> }

const SYSTEM: SignupSettingActor = { actor: { userId: null, email: null, kind: 'system', system: 'console' }, ip: null }

export async function recordSignupSetting(audit: AuditSink, by: SignupSettingActor, result: AuditEntry['result'], details: Record<string, string>): Promise<void> {
  await audit.record({
    occurredAt: new Date().toISOString(),
    action: SIGNUP_CONFIGURED_ACTION,
    result,
    actor: by.actor,
    organizationId: null,
    target: { type: 'instance', id: 'signup' },
    ip: by.ip,
    details: { ...details, ...by.details },
  })
}

/** Transaction sous le verrou de l'état ; `run` reçoit l'état courant. */
async function locked<T>(pool: Pool, run: (client: PoolClient, current: SignupSetting) => Promise<T>): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('begin')
    await client.query(`set local lock_timeout = '5s'`)
    await client.query('select pg_advisory_xact_lock($1)', [SETTING_LOCK_KEY])
    const result = await run(client, await readSignupSetting(client))
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback').catch((rollbackError: unknown) => console.error('[inscription] annulation impossible', rollbackError))
    throw error
  } finally {
    client.release()
  }
}

async function write(client: PoolClient, state: 'open' | 'closed', snapshot: Snapshot, unnotified: string | null): Promise<void> {
  await client.query(
    `insert into "${SIGNUP_SETTING_TABLE}" ("id", "state", "networks", "changedAt", "settings", "unnotified") values ($1, $2, $3, now(), $4, $5)
     on conflict ("id") do update set "state" = excluded."state", "networks" = excluded."networks", "changedAt" = excluded."changedAt", "settings" = excluded."settings", "unnotified" = excluded."unnotified"`,
    [SETTING_ID, state, ALLOWED_NETWORKS, JSON.stringify(snapshot), unnotified],
  )
}

/** Réseaux, plafonds et versions des textes, ou ce qui suspend l'inscription. */
function snapshotOf({ config, networks, problems }: OpenSignupSettings): Snapshot {
  if (!config) return { suspendedBy: problems.map((p) => p.variable).join(', ') }
  return {
    networks: networks.join(', '),
    maxPerIpPerDay: String(config.maxPerIpPerDay),
    maxPerDay: String(config.maxPerDay),
    maxOrgs: String(config.maxOrgs),
    documents: Object.entries(config.legalVersions).map(([document, version]) => `${document} ${version}`).join(', '),
  }
}

const stateOf = (snapshot: Snapshot) => ('suspendedBy' in snapshot ? 'suspended' : 'open')

/**
 * Ouvre ; rend l'identifiant de l'ouverture, ou `null` si elle l'était déjà. Tant que `keepUnnotified` n'a pas gardé le
 * résultat du courriel, rien n'est dit confirmé : un envoi interrompu se voit donc aussi. L'entrée du journal est écrite AVANT l'effet : sans elle, la
 * transaction est annulée et l'inscription reste fermée. Les conditions sont vérifiées par l'appelant.
 */
export async function openSignup(deps: SignupSettingDeps, settings: OpenSignupSettings, by: SignupSettingActor): Promise<string | null> {
  if (!settings.config) throw new Error('inscription libre : réglages du serveur incomplets')
  let recorded = false
  const snapshot = snapshotOf(settings)
  const opening = randomUUID()
  try {
    return await locked(deps.pool, async (client, current) => {
      if (current.open) return null
      await write(client, 'open', snapshot, PENDING + opening)
      await recordSignupSetting(deps.audit, by, 'success', { from: 'closed', to: 'open', ...snapshot })
      recorded = true
      return opening
    })
  } catch (error) {
    // Entrée écrite, effet perdu : le journal ne doit pas laisser croire à une ouverture.
    if (recorded) await recordSignupSetting(deps.audit, by, 'failure', { from: 'closed', to: 'open', error: 'SIGNUP_CHANGE_FAILED' }).catch((auditError: unknown) => console.error('[audit] écriture impossible', SIGNUP_CONFIGURED_ACTION, auditError))
    throw error
  }
}

/**
 * Garde les comptes non prévenus, pour que l'échec reste affiché après un rechargement. Ne lève jamais. Sans effet si
 * l'inscription a été fermée ou rouverte pendant l'envoi : ce résultat n'est plus celui de l'ouverture en cours.
 */
export async function keepUnnotified(pool: Pick<Pool, 'query'>, opening: string, unnotified: string[]): Promise<void> {
  try {
    await pool.query(`update "${SIGNUP_SETTING_TABLE}" set "unnotified" = $3 where "id" = $1 and "unnotified" = $2`, [SETTING_ID, PENDING + opening, JSON.stringify(unnotified)])
  } catch (error) {
    console.error('[inscription] résultat du courriel d’ouverture non gardé : l’écran le dira non confirmé', error)
  }
}

/** Ferme ; rend faux si elle l'était déjà. Le journal ne retient jamais une fermeture : son échec va au journal du serveur. */
export async function closeSignup(deps: SignupSettingDeps, by: SignupSettingActor): Promise<boolean> {
  const closed = await locked(deps.pool, async (client, current) => {
    if (!current.open) return false
    await write(client, 'closed', {}, null)
    return true
  })
  if (closed) {
    await recordSignupSetting(deps.audit, by, 'success', { from: 'open', to: 'closed' }).catch((error: unknown) => console.error('[audit] écriture impossible', SIGNUP_CONFIGURED_ACTION, error))
  }
  return closed
}

/**
 * Au démarrage : inscription ouverte dont les réglages du serveur ont changé depuis le dernier relevé. Un
 * fichier ne dit pas qui l'a modifié : l'entrée est au nom du système. Rien pour une inscription fermée. Un
 * journal en panne laisse l'ancien relevé : le changement sera tracé au passage suivant.
 */
export async function traceSignupSettings(deps: SignupSettingDeps & { settings: OpenSignupSettings }): Promise<void> {
  const next = snapshotOf(deps.settings)
  await locked(deps.pool, async (client, { open, snapshot: previous }) => {
    if (!open) return
    const keys = new Set([...Object.keys(previous), ...Object.keys(next)])
    if ([...keys].every((key) => previous[key] === next[key])) return
    const replaced = Object.keys(next).flatMap((key) => (previous[key] !== undefined && previous[key] !== next[key] ? [[`previous_${key}`, previous[key]]] : []))
    await recordSignupSetting(deps.audit, SYSTEM, 'success', { from: stateOf(previous), to: stateOf(next), ...next, ...Object.fromEntries(replaced) })
    await client.query(`update "${SIGNUP_SETTING_TABLE}" set "settings" = $2 where "id" = $1`, [SETTING_ID, JSON.stringify(next)])
  })
}
