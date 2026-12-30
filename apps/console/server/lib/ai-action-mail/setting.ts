// Réglage de la personne connectée, écran « Profil » : `/api/console/ai-action-mail` (issue #163). Aucune organisation
// ni personne n'est lue dans la requête : la ligne modifiée est celle du compte de la session. Les gardes de
// `/api/console/**` (session d'agent IA, exigences du compte, identité d'un membre) s'appliquent avant ces routes.
import { createError, defineEventHandler, getRequestHeader, getRequestHeaders, setResponseHeaders, type H3Event } from 'h3'
import type { Pool } from 'pg'

import type { Auth } from '../auth'
import { CONSOLE_JSON_MAX_BODY_BYTES, readJsonBodyWithin } from '../body-limit'
import { localeFromHeaders } from '../mail-templates'

export interface AiActionMailSetting {
  enabled: boolean
  /** Faux : aucun serveur de courriel n'est configuré sur l'instance. */
  available: boolean
}

export interface AiActionMailSettingDeps {
  auth: () => Auth
  pool: () => Pool
  /** Origine de la console (`BETTER_AUTH_URL`). */
  baseUrl: () => string
  smtpConfigured: () => boolean
}

const fail = (statusCode: number, code: string) => createError({ statusCode, statusMessage: code, data: { code } })
const headersOf = (event: H3Event) => new Headers(getRequestHeaders(event) as Record<string, string>)

async function userIdOf(event: H3Event, deps: AiActionMailSettingDeps): Promise<string> {
  const session = await deps.auth().api.getSession({ headers: headersOf(event) })
  if (!session) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  setResponseHeaders(event, { 'Cache-Control': 'no-store' })
  return session.user.id
}

export function createAiActionMailSettingHandler(deps: AiActionMailSettingDeps) {
  return defineEventHandler(async (event): Promise<AiActionMailSetting> => {
    const userId = await userIdOf(event, deps)
    const res = await deps.pool().query<{ enabled: boolean }>(`select "aiActionMail" is not null as "enabled" from "user" where "id" = $1`, [userId])
    return { enabled: res.rows[0]?.enabled === true, available: deps.smtpConfigured() }
  })
}

/** `PUT` `{ enabled: boolean }`. Sans serveur de courriel, activer est refusé ; désactiver reste possible. */
export function createAiActionMailSettingChangeHandler(deps: AiActionMailSettingDeps) {
  return defineEventHandler(async (event): Promise<AiActionMailSetting> => {
    const userId = await userIdOf(event, deps)
    if (getRequestHeader(event, 'origin') !== new URL(deps.baseUrl()).origin) throw fail(403, 'INVALID_ORIGIN')
    const body = (await readJsonBodyWithin(event, CONSOLE_JSON_MAX_BODY_BYTES)) as { enabled?: unknown } | null
    const enabled = body?.enabled
    if (typeof enabled !== 'boolean') throw fail(400, 'INVALID_BODY')
    const available = deps.smtpConfigured()
    if (enabled && !available) throw fail(409, 'MAIL_NOT_CONFIGURED')
    await deps.pool().query(`update "user" set "aiActionMail" = $2 where "id" = $1`, [userId, enabled ? localeFromHeaders(headersOf(event)) : null])
    return { enabled, available }
  })
}
