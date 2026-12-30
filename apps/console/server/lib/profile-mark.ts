// Marque d'activation du profil d'instance certifié (ADR 0049 § 4) : contrôle au démarrage de la console.
// La marque est posée par la CLI (cli/profile.ts) ; rmm-server inscrit l'entrée et la sortie.
import type { Profile } from '@rmm/shared/profile'
import type pg from 'pg'

import { ConfigError } from './config-error'
import { checkSchemaName } from './db'

export interface ProfileMark {
  id: string
  profile: string
  revision: number
  digest: string
  preparedAt: Date
  preparedBy: string
  enteredAt: Date | null
}

/** Jeton OAuth encore accepté : `expiresAt` absent vaut sans échéance. */
export const LIVE_OAUTH_TOKEN = `"revoked" is null and coalesce("expiresAt", 'infinity') > now()`

/** Marque ouverte ; `null` sans marque, ou si rmm-server n'a pas encore créé la table. */
export async function readProfileMark(dataPool: pg.Pool, schema = 'rmm'): Promise<ProfileMark | null> {
  const table = `${checkSchemaName(schema)}.instance_profile_marks`
  const present = await dataPool.query<{ ok: boolean }>(`select to_regclass($1) is not null as ok`, [table])
  if (!present.rows[0]?.ok) return null
  const res = await dataPool.query<ProfileMark>(
    `select id, profile, revision, digest, prepared_at as "preparedAt", prepared_by as "preparedBy", entered_at as "enteredAt"
       from ${table} where closed_at is null`,
  )
  return res.rows[0] ?? null
}

/** Jetons OAuth d'accès et de rafraîchissement encore acceptés, toutes personnes confondues. */
export async function countLiveOAuthTokens(pool: pg.Pool | pg.PoolClient): Promise<number> {
  const res = await pool.query<{ n: number }>(
    `select ((select count(*) from "oauthAccessToken" where ${LIVE_OAUTH_TOKEN})
           + (select count(*) from "oauthRefreshToken" where ${LIVE_OAUTH_TOKEN}))::int as n`,
  )
  return res.rows[0]?.n ?? 0
}

/** Ce qui manque à la marque pour ce profil ; `null` si l'instance est préparée. */
export function markMismatch(profile: Profile, mark: ProfileMark | null): string | null {
  const { definition, digest } = profile
  if (!mark) return 'instance non préparée'
  if (mark.profile === definition.profile && mark.revision === definition.revision && mark.digest === digest) return null
  return `instance préparée pour une autre définition, révision ${mark.revision}, empreinte ${mark.digest}`
}

/** Refuse le démarrage de la console dans `profile` si l'instance n'est pas préparée. */
export async function checkPreparedInstance(profile: Profile, deps: { pool: pg.Pool; dataPool: pg.Pool; schema?: string }): Promise<ProfileMark> {
  const mark = await readProfileMark(deps.dataPool, deps.schema)
  const tokens = await countLiveOAuthTokens(deps.pool)
  const refusal = markMismatch(profile, mark) ?? (tokens ? `${tokens} jeton(s) OAuth encore actif(s)` : null)
  if (mark && !refusal) return mark
  throw new ConfigError(
    `RMM_PROFILE=cspn refusé : ${refusal} (attendu : révision ${profile.definition.revision}, empreinte ${profile.digest}). ` +
      'Arrêter la console et rmm-server, lancer « console-admin profile prepare », puis redémarrer',
  )
}
