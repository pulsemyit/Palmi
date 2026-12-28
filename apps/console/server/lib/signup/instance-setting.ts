// Bouton de l'inscription libre d'une instance auto-hébergée (ADR 0046 § 1 et § 5), écran « Serveur » :
// `/api/console/instance/signup`, montée par `server/api/console/instance/**` et par les tests.
//
// Ouvrir demande un administrateur de l'instance, un second facteur actif sur son compte depuis 24 heures, une preuve
// d'identité de moins de 15 minutes, et des réglages du serveur complets. Fermer ne demande que le premier : rien ne doit
// retarder une fermeture. Chaque ouverture prévient tous les administrateurs (open-notice.ts). En mode hébergé, 404 : l'inscription s'y règle par `RMM_SIGNUP_MODE` (ADR 0035).
//
// Les gardes de `/api/console/**` (session d'agent IA, exigences du compte, identité d'un membre) s'appliquent
// avant ces routes.
import { createError, defineEventHandler, getRequestHeader, getRequestHeaders, setResponseHeaders, type H3Event } from 'h3'
import type { Pool } from 'pg'

import { isInstanceAdmin } from '../../../shared/access'
import { OPEN_SIGNUP_DOCUMENTS, type InstanceSignupStatus } from '../../../shared/signup'
import type { AuditSink } from '../audit'
import { MEMBER_ADMIN_REAUTH_SECONDS, sessionAuthTime, type Auth } from '../auth'
import { CONSOLE_JSON_MAX_BODY_BYTES, readJsonBodyWithin } from '../body-limit'
import { CLIENT_IP_HEADER } from '../ip-filter-handler'
import { localeFromHeaders } from '../mail-templates'
import type { Mailer } from '../mailer'
import { createRateLimiter } from '../rate-limit'
import { impersonatorOf, sessionActor } from '../session-actor'
import { twoFactorActiveSince } from '../two-factor-date'
import type { OpenSignupSettings } from './config'
import { administratorEmails, notifySignupOpened } from './open-notice'
import { closeSignup, keepUnnotified, openSignup, readSignupSetting, recordSignupSetting, SIGNUP_CONFIGURED_ACTION, type SignupSettingActor } from './state'

export interface SignupSettingHandlerDeps {
  auth: () => Auth
  pool: () => Pool
  audit: () => AuditSink
  /** Origine de la console (`BETTER_AUTH_URL`) : la seule d'où son écran envoie une demande. */
  baseUrl: () => string
  /** Réglages du serveur ; `null` en mode hébergé. */
  settings: () => OpenSignupSettings | null
}

/** Demandes par minute et par compte, refus compris : ils vont au journal de l'instance. */
export const SIGNUP_SETTING_LIMIT = { max: 10, windowMs: 60_000 } as const
/** Depuis combien de temps le second facteur doit être actif pour ouvrir (décision c_sjl9g8). */
export const SIGNUP_TWO_FACTOR_AGE_MS = 24 * 3600 * 1000

const fail = (statusCode: number, code: string) => createError({ statusCode, statusMessage: code, data: { code } })

function settingsOf(deps: SignupSettingHandlerDeps): OpenSignupSettings {
  const settings = deps.settings()
  if (!settings) throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  return settings
}

/** Session relue en base à chaque requête (aucun cache de cookie) : rôle et second facteur sont ceux du moment. */
async function sessionOf(event: H3Event, deps: SignupSettingHandlerDeps) {
  const session = await deps.auth().api.getSession({ headers: new Headers(getRequestHeaders(event) as Record<string, string>) })
  if (!session) throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  const admin = isInstanceAdmin(session.user as { role?: string | null }) && !impersonatorOf(session.session)
  return { session, admin, twoFactor: admin ? await twoFactorOf(deps, session.user.id) : { twoFactorEnabled: false, twoFactorReadyAt: null } }
}

type TwoFactorStatus = Pick<InstanceSignupStatus, 'twoFactorEnabled' | 'twoFactorReadyAt'>

async function twoFactorOf(deps: SignupSettingHandlerDeps, userId: string): Promise<TwoFactorStatus> {
  const since = await twoFactorActiveSince(deps.pool(), userId)
  const readyAt = since && new Date(since.getTime() + SIGNUP_TWO_FACTOR_AGE_MS)
  return { twoFactorEnabled: !!since, twoFactorReadyAt: readyAt && readyAt.getTime() > Date.now() ? readyAt.toISOString() : null }
}

async function statusOf(deps: SignupSettingHandlerDeps, settings: OpenSignupSettings, twoFactor: TwoFactorStatus): Promise<InstanceSignupStatus> {
  const { config, networks, problems } = settings
  const { open, changedAt, unnotified } = await readSignupSetting(deps.pool())
  return {
    state: !open ? 'closed' : config ? 'open' : 'suspended',
    changedAt: changedAt?.toISOString() ?? null,
    unnotified: open ? unnotified && (await administratorEmails(deps.pool(), unnotified)) : [],
    problems: [...problems],
    offer: config && {
      networks: [...networks],
      maxPerIpPerDay: config.maxPerIpPerDay,
      maxPerDay: config.maxPerDay,
      maxOrgs: config.maxOrgs,
      documents: OPEN_SIGNUP_DOCUMENTS.flatMap((document) => {
        const [url, version] = [config.legalUrls[document], config.legalVersions[document]]
        return url && version ? [{ document, url, version }] : []
      }),
    },
    ...twoFactor,
  }
}

/** `GET` : état, ce qui manque, et ce qui serait proposé. */
export function createSignupSettingHandler(deps: SignupSettingHandlerDeps) {
  return defineEventHandler(async (event): Promise<InstanceSignupStatus> => {
    const settings = settingsOf(deps)
    const { admin, twoFactor } = await sessionOf(event, deps)
    if (!admin) throw fail(403, 'FORBIDDEN')
    setResponseHeaders(event, { 'Cache-Control': 'no-store' })
    return statusOf(deps, settings, twoFactor)
  })
}

/** `POST` `{ open: boolean }` : ouvre ou ferme aussitôt, et rend le nouvel état. */
export function createSignupSettingChangeHandler(deps: SignupSettingHandlerDeps & { mailer: () => Mailer }) {
  const limiter = createRateLimiter(SIGNUP_SETTING_LIMIT.max, SIGNUP_SETTING_LIMIT.windowMs)
  return defineEventHandler(async (event): Promise<InstanceSignupStatus> => {
    const settings = settingsOf(deps)
    const { session, admin, twoFactor } = await sessionOf(event, deps)
    const wait = limiter.hit(session.user.id)
    if (wait !== null) {
      setResponseHeaders(event, { 'Retry-After': String(wait) })
      throw createError({ statusCode: 429, statusMessage: 'Too Many Requests' })
    }
    const { actor, details } = await sessionActor(deps.pool(), session)
    const by: SignupSettingActor = { actor, ip: getRequestHeader(event, CLIENT_IP_HEADER) || null, details }
    const refuse = async (status: number, code: string, asked: Record<string, string> = {}): Promise<never> => {
      try {
        await recordSignupSetting(deps.audit(), by, status === 403 ? 'denied' : 'failure', { ...asked, error: code })
      } catch (error) {
        // La demande reste refusée ; l'échec du journal est dit au journal du serveur.
        console.error('[audit] écriture impossible', SIGNUP_CONFIGURED_ACTION, error)
      }
      throw fail(status, code)
    }

    if (!admin) return refuse(403, 'FORBIDDEN')
    if (getRequestHeader(event, 'origin') !== new URL(deps.baseUrl()).origin) return refuse(403, 'INVALID_ORIGIN')
    const body = (await readJsonBodyWithin(event, CONSOLE_JSON_MAX_BODY_BYTES)) as { open?: unknown } | null
    const open = body?.open
    if (typeof open !== 'boolean') throw fail(400, 'INVALID_BODY')

    const store = { pool: deps.pool(), audit: deps.audit() }
    if (open) {
      const asked = { to: 'open' }
      if (!settings.config) return refuse(409, 'SIGNUP_SETTINGS_MISSING', asked)
      if (!twoFactor.twoFactorEnabled) return refuse(403, 'SIGNUP_TWO_FACTOR_REQUIRED', asked)
      if (twoFactor.twoFactorReadyAt) return refuse(403, 'SIGNUP_TWO_FACTOR_TOO_RECENT', { ...asked, possibleFrom: twoFactor.twoFactorReadyAt })
      const authTime = sessionAuthTime(session.session as { createdAt?: unknown; stepUpAt?: unknown })
      if (authTime === null || Math.floor(Date.now() / 1000) - authTime > MEMBER_ADMIN_REAUTH_SECONDS) return refuse(403, 'REAUTH_REQUIRED', asked)
    }
    let opening: string | null = null
    try {
      if (open) opening = await openSignup(store, settings, by)
      else await closeSignup(store, by)
    } catch (error) {
      console.error('[inscription] état non modifié', error)
      throw fail(503, 'SIGNUP_CHANGE_FAILED')
    }
    if (opening) {
      const { name, email } = session.user
      const locale = localeFromHeaders(new Headers(getRequestHeaders(event) as Record<string, string>))
      const unnotified = await notifySignupOpened({ ...store, mailer: deps.mailer, baseUrl: deps.baseUrl() }, { by, name, email, locale })
      if (unnotified) await keepUnnotified(store.pool, opening, unnotified)
    }
    setResponseHeaders(event, { 'Cache-Control': 'no-store' })
    return statusOf(deps, settings, twoFactor)
  })
}
