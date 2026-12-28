// Inscription libre en auto-hébergement (ADR 0046) sur PostgreSQL réel : fermée tant qu'un administrateur de
// l'instance ne l'ouvre pas ; ce qu'il faut pour ouvrir ; fermeture sans condition ; suspension ; journal ;
// parcours sans facturation ni Brevo ; plafonds.
import { createHash, createHmac, randomBytes } from 'node:crypto'

import { createApp, createRouter, toWebHandler } from 'h3'
import pg from 'pg'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createAccountGuardHandler } from '../../server/lib/account-guard'
import { createAiSessionGuardHandler } from '../../server/lib/ai-session-guard'
import { ALTCHA_TTL_MS, createUsedChallenges, verifyAltchaPayload } from '../../server/lib/altcha'
import { createMemoryAuditSink, type AuditSink } from '../../server/lib/audit'
import { createAuth, type Auth } from '../../server/lib/auth'
import { runCli } from '../../server/lib/cli/main'
import { createPool } from '../../server/lib/db'
import { createImpersonationGuardHandler } from '../../server/lib/impersonation-guard'
import { createMemoryMailer, type Mailer } from '../../server/lib/mailer'
import { loadOpenSignup, type OpenSignupSettings } from '../../server/lib/signup/config'
import {
  createSignupChallengeHandler,
  createSignupCompleteHandler,
  createSignupInfoHandler,
  createSignupOrganizationHandler,
  createSignupOrganizationInfoHandler,
  createSignupRequestHandler,
} from '../../server/lib/signup/handlers'
import { createSignupSettingChangeHandler, createSignupSettingHandler, SIGNUP_SETTING_LIMIT } from '../../server/lib/signup/instance-setting'
import { createPublicMailGate, publicMailWhile } from '../../server/lib/signup/mail-limit'
import { SIGNUP_NOTIFIED_ACTION } from '../../server/lib/signup/open-notice'
import { SIGNUP_SETTING_TABLE } from '../../server/lib/signup/schema'
import { createSignupService, reservedOrganizationId, runSignupMaintenance, type SignupService } from '../../server/lib/signup/service'
import { isSignupOpen, traceSignupSettings, whileSignupOpen } from '../../server/lib/signup/state'
import { migrate } from '../../server/scripts/migrate'
import { BASE_URL, Client, totp, type WebHandler } from './helpers'
import { applyRmmMigrations } from './rmm-migrations'

const RUN = randomBytes(4).toString('hex')
const DOMAIN = `ouverte-${RUN}.example`
const PASSWORD = `Ouvre-${randomBytes(9).toString('base64url')}!3`
const KEY = randomBytes(32).toString('hex')
const SECRET = randomBytes(32).toString('base64url')
const PUBLIC = '/api/public/signup'
const MINE = '/api/console/signup'
const SETTING = '/api/console/instance/signup'
const CONFIGURED = 'instance.signup.configured'
const FULL = 'instance.signup.capacity_reached'
const DAY_MS = 24 * 3600 * 1000

const DOCUMENTS = {
  cgu: { url: 'https://exploitant.example.test/conditions', version: `cgu-${RUN}` },
  privacy: { url: 'https://exploitant.example.test/donnees', version: `privacy-${RUN}` },
}
const DPA = { url: 'https://exploitant.example.test/sous-traitance', version: `dpa-${RUN}` }
const ENV = {
  ALTCHA_HMAC_KEY: KEY,
  RMM_TRUSTED_PROXIES: '172.30.0.10/32',
  RMM_CONSOLE_ALLOWED_CIDRS: '198.18.0.0/15',
  RMM_SIGNUP_MAX_PER_IP_PER_DAY: '1000',
  RMM_SIGNUP_MAX_PER_DAY: '1000',
  RMM_SIGNUP_MAX_ORGS: '1000',
  RMM_SIGNUP_DOCUMENTS: JSON.stringify(DOCUMENTS),
}

let pool: pg.Pool
let dataPool: pg.Pool
let auth: Auth
let web: WebHandler
let savedJwks: unknown[] = []
let settings: OpenSignupSettings
/** Compte dont une session d'agent IA est ouverte. */
let aiSessionOf: string | null = null
const secrets: Record<string, string> = {}
const users: Record<string, string> = {}
const mailer = createMemoryMailer()
const audit = createMemoryAuditSink()
const used = createUsedChallenges()

/** Réglages du serveur, comme après un redémarrage de la console. */
function restart(over: Record<string, string | undefined> = {}): OpenSignupSettings {
  settings = loadOpenSignup({ ...ENV, ...over }, { production: true, smtp: true })
  return settings
}
const email = (key: string) => `${key}@${DOMAIN}`
const codeOf = (res: { status: number; json: any }) => [res.status, res.json?.data?.code]
const entries = (action: string) => audit.entries.filter((e) => e.action === action)

function solution(use = 'signup'): string {
  const salt = `${randomBytes(12).toString('hex')}?expires=${Math.floor((Date.now() + ALTCHA_TTL_MS) / 1000)}&${use ? `use=${use}&` : ''}`
  const challenge = createHash('sha256').update(`${salt}7`).digest('hex')
  const signature = createHmac('sha256', KEY).update(challenge).digest('hex')
  return Buffer.from(JSON.stringify({ algorithm: 'SHA-256', challenge, number: 7, salt, signature })).toString('base64')
}

/** Gardes puis routes, dans l'ordre et avec les fabriques de Nitro. */
function mount(over: { pool?: pg.Pool; audit?: AuditSink; mailer?: Mailer } = {}): WebHandler {
  const sink = over.audit ?? audit
  const authPool = over.pool ?? pool
  // Comme `server/utils/auth.ts` : un service par configuration, rendu tant que l'inscription est ouverte.
  let built: { for: OpenSignupSettings; service: SignupService } | null = null
  const service = whileSignupOpen({ pool: () => authPool, settings: () => settings }, (config) => {
    if (built?.for !== settings) {
      built = {
        for: settings,
        service: createSignupService({
          pool,
          dataPool,
          audit: sink,
          mailer,
          publicMail: createPublicMailGate(pool, SECRET),
          baseUrl: BASE_URL,
          hashPassword: async (password) => (await auth.$context).password.hash(password),
          runtime: { config, verifyAltcha: (payload) => verifyAltchaPayload(payload, KEY, used, Date.now(), 'signup') },
        }),
      }
    }
    return built.service
  })
  const own = { auth: () => auth, service, baseUrl: () => BASE_URL }
  const setting = { auth: () => auth, pool: () => authPool, audit: () => sink, mailer: () => over.mailer ?? mailer, baseUrl: () => BASE_URL, settings: () => settings }
  const guard = { auth: () => auth, pool: () => pool, audit: () => sink }
  const router = createRouter()
  router.get(PUBLIC, createSignupInfoHandler(own))
  router.get(`${PUBLIC}/challenge`, createSignupChallengeHandler(own))
  router.post(PUBLIC, createSignupRequestHandler(own))
  router.post(`${PUBLIC}/complete`, createSignupCompleteHandler(own))
  router.get(MINE, createSignupOrganizationInfoHandler(own))
  router.post(MINE, createSignupOrganizationHandler(own))
  router.get(SETTING, createSignupSettingHandler(setting))
  router.post(SETTING, createSignupSettingChangeHandler(setting))
  const app = createApp()
  app.use(createAiSessionGuardHandler({ ...guard, aiSessions: () => ({ openFor: async (userId) => userId === aiSessionOf }) }))
  app.use(createAccountGuardHandler(guard))
  app.use(createImpersonationGuardHandler(guard))
  app.use(router)
  return toWebHandler(app) as WebHandler
}

/** Pool dont les requêtes qui citent `fragment`, par défaut la table d'état, échouent. */
function unreadable(fragment: string = SIGNUP_SETTING_TABLE): pg.Pool {
  const fail = (sql: unknown) => typeof sql === 'string' && sql.includes(fragment)
  return new Proxy(pool, {
    get(target, key) {
      const value = Reflect.get(target, key, target) as unknown
      if (typeof value !== 'function') return value
      if (key === 'query') return (...args: unknown[]) => (fail(args[0]) ? Promise.reject(new Error('panne simulée')) : (value as (...a: unknown[]) => unknown).apply(target, args))
      return (value as (...a: unknown[]) => unknown).bind(target)
    },
  })
}

async function account(key: string, role: 'admin' | 'user', twoFactor = false): Promise<void> {
  const ctx = await auth.$context
  const created = await ctx.internalAdapter.createUser({ email: email(key), name: `Compte ${key}`, emailVerified: true, role }, { method: 'admin' })
  await ctx.internalAdapter.linkAccount({ userId: created.id, providerId: 'credential', accountId: created.id, password: await ctx.password.hash(PASSWORD) })
  users[key] = created.id
  if (twoFactor) await enrol(await signedIn(key), key)
}

/** Active le second facteur, comme l'écran des réglages de sécurité. */
async function enrol(client: Client, key: string): Promise<void> {
  const enabled = await client.post('/two-factor/enable', { password: PASSWORD })
  secrets[key] = new URL(enabled.json.totpURI).searchParams.get('secret') as string
  expect((await client.post('/two-factor/verify-totp', { code: totp(secrets[key]) })).status).toBe(200)
}

/** Vieillit l'activation du second facteur ; `null` : date inconnue. */
const twoFactorActiveFor = (key: string, age: string | null) => pool.query('update "user" set "twoFactorSince" = now() - $2::interval where "id" = $1', [users[key], age])
const activatedAt = async (key: string) => (await pool.query<{ twoFactorSince: Date | null }>('select "twoFactorSince" from "user" where "id" = $1', [users[key]])).rows[0]!.twoFactorSince

async function signedIn(key: string): Promise<Client> {
  const client = new Client(auth)
  await client.signIn(email(key), PASSWORD)
  if (secrets[key]) expect((await client.post('/two-factor/verify-totp', { code: totp(secrets[key]) })).status).toBe(200)
  return client
}

const change = (client: Client, open: unknown, handler = web) => client.send(handler, 'POST', SETTING, { open })
const stateOf = async (client: Client, handler = web) => (await client.send(handler, 'GET', SETTING)).json
const rows = async () => (await pool.query(`select * from "${SIGNUP_SETTING_TABLE}"`)).rows
/** Ouvre directement en base : le geste lui-même est éprouvé à part. */
async function openNow(over: Record<string, string | undefined> = {}): Promise<void> {
  restart(over)
  expect((await change(await signedIn('chef'), true)).status).toBe(200)
}

const tokensOf = (key: string) => mailer.sent.filter((m) => m.to === email(key)).flatMap((m) => /\/inscription#jeton=([\w-]+)/.exec(m.text)?.[1] ?? [])
const ask = (key: string, client = new Client(auth), over: Record<string, unknown> = {}) => client.send(web, 'POST', PUBLIC, { email: email(key), altcha: solution(), ...over })
async function linkFor(key: string): Promise<string> {
  const res = await ask(key)
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  await vi.waitFor(() => expect(tokensOf(key)).toHaveLength(1))
  return tokensOf(key)[0]!
}
const complete = (client: Client, token: string) => client.send(web, 'POST', `${PUBLIC}/complete`, { token, name: 'Camille Martin', password: PASSWORD })
async function register(key: string): Promise<Client> {
  const client = new Client(auth)
  expect((await complete(client, await linkFor(key))).status).toBe(200)
  await client.signIn(email(key), PASSWORD)
  return client
}
const organization = (key: string, consents: Record<string, unknown> = { terms: true, privacy: true }) => ({ organizationName: `Atelier ${key}`, country: 'FR', consents })
const orgOf = async (key: string) =>
  (await pool.query<{ id: string; metadata: string; role: string }>(
    `select o."id", o."metadata", m."role" from "organization" o join "member" m on m."organizationId" = o."id" join "user" u on u."id" = m."userId" where u."email" = $1`,
    [email(key)],
  )).rows
const billingRows = async (id: string) => (await dataPool.query(`select 1 from rmm.organization_billing where organization_id = $1`, [id])).rowCount

beforeAll(async () => {
  const url = process.env.DATABASE_URL as string
  await migrate(url)
  pool = createPool(url, 6)
  dataPool = new pg.Pool({ connectionString: url, max: 3 })
  await applyRmmMigrations(dataPool)
  savedJwks = (await pool.query('select * from "jwks"')).rows
  await pool.query('delete from "jwks"')
  restart()
  const publicMail = publicMailWhile(() => isSignupOpen(pool), createPublicMailGate(pool, SECRET))
  auth = createAuth({ config: { baseUrl: BASE_URL, secret: SECRET, jwtIssuer: BASE_URL, jwtAudience: 'rmm-server', production: false }, pool, dataPool, mailer, audit, publicMail })
  await account('chef', 'admin', true)
  await account('chef-sans-code', 'admin')
  await account('chef-bloque', 'admin')
  await pool.query('update "user" set "banned" = true where "id" = $1', [users['chef-bloque']])
  await account('patron', 'user')
  const org = await auth.api.createOrganization({ body: { name: `Interne ${RUN}`, slug: `interne-${RUN}`, userId: users.patron, metadata: { rmm: { kind: 'client' } } } })
  users.organisation = org!.id
  await account('gestion', 'user')
  await auth.api.addMember({ body: { userId: users.gestion as string, role: 'admin', organizationId: org!.id } })
})

beforeEach(async () => {
  restart()
  // Débits à neuf : ils sont tenus par montage, et un même compte sert à tous les essais.
  web = mount()
  aiSessionOf = null
  audit.entries.length = 0
  await twoFactorActiveFor('chef', '25 hours')
  await pool.query(`delete from "${SIGNUP_SETTING_TABLE}"`)
  await pool.query('delete from "signupLedger"')
})
afterEach(() => vi.restoreAllMocks())

afterAll(async () => {
  if (!pool) return
  const ids = (await pool.query<{ id: string }>(`select "id" from "user" where "email" like $1`, [`%@${DOMAIN}`])).rows.map((r) => r.id)
  const orgs = [...ids.map(reservedOrganizationId), users.organisation ?? '']
  await pool.query(`delete from "${SIGNUP_SETTING_TABLE}"`)
  await pool.query('delete from "signupLedger"')
  await pool.query('delete from "signupPending"')
  await pool.query(`delete from "legalAcceptance" where "acceptedBy" = any($1)`, [ids])
  await pool.query(`delete from "twoFactor" where "userId" = any($1)`, [ids])
  await pool.query(`delete from "member" where "organizationId" = any($1)`, [orgs])
  await pool.query(`delete from "organization" where "id" = any($1)`, [orgs])
  await pool.query(`delete from "session" where "userId" = any($1)`, [ids])
  await pool.query(`delete from "account" where "userId" = any($1)`, [ids])
  await pool.query(`delete from "user" where "id" = any($1)`, [ids])
  await dataPool.query('delete from rmm.machine_groups where organization_id = any($1)', [orgs])
  await pool.query('delete from "jwks"')
  await pool.query(`insert into "jwks" select * from json_populate_recordset(null::"jwks", $1::json)`, [JSON.stringify(savedJwks)])
  await pool.end()
  await dataPool.end()
})

/** Aucune route de l'inscription ne répond. */
async function expectShut(handler = web, client = new Client(auth)): Promise<void> {
  for (const [method, path] of [['GET', PUBLIC], ['GET', `${PUBLIC}/challenge`], ['POST', PUBLIC], ['POST', `${PUBLIC}/complete`]] as const) {
    const res = await client.send(handler, method, path, method === 'POST' ? { email: email('ferme'), altcha: solution() } : undefined)
    expect(res.status, `${method} ${path}`).toBe(404)
  }
}

describe('fermée tant qu’un administrateur de l’instance ne l’ouvre pas', () => {
  it('réglages complets, rien en base : fermée, et l’écran le dit', async () => {
    await expectShut()
    const patron = await signedIn('patron')
    expect((await patron.send(web, 'GET', MINE)).status).toBe(404)
    expect((await patron.send(web, 'POST', MINE, organization('patron'))).status).toBe(404)
    const status = await stateOf(await signedIn('chef'))
    expect(status).toEqual({
      state: 'closed',
      changedAt: null,
      problems: [],
      unnotified: [],
      twoFactorEnabled: true,
      twoFactorReadyAt: null,
      offer: {
        networks: ['198.18.0.0/15'],
        maxPerIpPerDay: 1000,
        maxPerDay: 1000,
        maxOrgs: 1000,
        documents: [
          { document: 'cgu', ...DOCUMENTS.cgu },
          { document: 'privacy', ...DOCUMENTS.privacy },
        ],
      },
    })
    expect(JSON.stringify(status)).not.toContain(KEY)
  })
  it('état ou réseaux inconnus en base : fermée', async () => {
    for (const [state, networks] of [['ouverte', 'allowed'], ['', 'allowed'], ['open', 'any'], ['open', '']]) {
      await pool.query(`delete from "${SIGNUP_SETTING_TABLE}"`)
      await pool.query(`insert into "${SIGNUP_SETTING_TABLE}" ("id", "state", "networks", "changedAt") values ('instance', $1, $2, now())`, [state, networks])
      await expectShut()
    }
  })
  it('état illisible : fermée, et la réinitialisation d’un mot de passe part quand même', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await openNow()
    await expectShut(mount({ pool: unreadable() }))
    expect(await isSignupOpen(unreadable())).toBe(false)
    const gate = vi.fn(async () => false)
    expect(await publicMailWhile(() => isSignupOpen(unreadable()), gate)(email('patron'), 'reset')).toBe(true)
    expect(gate).not.toHaveBeenCalled()
    expect(log.mock.calls.some((c) => String(c[0]).includes('[inscription]'))).toBe(true)
  })
})

describe('ouvrir', () => {
  it('administrateur de l’instance, second facteur actif, identité récente : ouverte aussitôt, et tracée', async () => {
    const chef = await signedIn('chef')
    const res = await change(chef, true)
    expect([res.status, res.json.state]).toEqual([200, 'open'])
    expect((await new Client(auth).send(web, 'GET', PUBLIC)).json).toEqual({ documents: { cgu: DOCUMENTS.cgu.url, privacy: DOCUMENTS.privacy.url }, newsletter: false })
    expect(await stateOf(chef)).toMatchObject({ state: 'open', changedAt: expect.stringMatching(/^\d{4}-/) })
    expect(entries(CONFIGURED)).toEqual([
      expect.objectContaining({
        result: 'success',
        actor: { userId: users.chef, email: email('chef') },
        organizationId: null,
        target: { type: 'instance', id: 'signup' },
        ip: chef.ip,
        details: {
          from: 'closed',
          to: 'open',
          networks: '198.18.0.0/15',
          maxPerIpPerDay: '1000',
          maxPerDay: '1000',
          maxOrgs: '1000',
          documents: `cgu ${DOCUMENTS.cgu.version}, privacy ${DOCUMENTS.privacy.version}`,
        },
      }),
    ])
    // La base ne garde pas l'auteur : il est au journal.
    expect(JSON.stringify(await rows())).not.toContain(users.chef)
    // Déjà ouverte : sans effet, sans seconde entrée.
    expect((await change(chef, true)).status).toBe(200)
    expect(entries(CONFIGURED)).toHaveLength(1)
    expect(await rows()).toHaveLength(1)
  })

  const refusals: [name: string, code: unknown[], run: () => Promise<{ status: number; json: any }>][] = [
    ['sans session', [401, undefined], async () => change(new Client(auth), true)],
    ['propriétaire d’une organisation', [403, 'FORBIDDEN'], async () => change(await signedIn('patron'), true)],
    ['administrateur d’une organisation', [403, 'FORBIDDEN'], async () => change(await signedIn('gestion'), true)],
    ['administrateur de l’instance sans second facteur', [403, 'SIGNUP_TWO_FACTOR_REQUIRED'], async () => change(await signedIn('chef-sans-code'), true)],
    [
      'second facteur actif depuis moins de 24 heures',
      [403, 'SIGNUP_TWO_FACTOR_TOO_RECENT'],
      async () => {
        await twoFactorActiveFor('chef', '23 hours 59 minutes')
        return change(await signedIn('chef'), true)
      },
    ],
    [
      'identité prouvée il y a plus de 15 minutes',
      [403, 'REAUTH_REQUIRED'],
      async () => {
        const chef = await signedIn('chef')
        await pool.query(`update "session" set "createdAt" = now() - interval '16 minutes', "stepUpAt" = null where "userId" = $1`, [users.chef])
        return change(chef, true)
      },
    ],
    [
      'sous l’identité d’un membre',
      [403, 'IMPERSONATION_FORBIDDEN'],
      async () => {
        const chef = await signedIn('chef')
        await pool.query(`update "session" set "impersonatedBy" = $2 where "userId" = $1`, [users.chef, users['chef-sans-code']])
        return change(chef, true)
      },
    ],
    [
      'pendant une session d’agent IA',
      [409, 'AI_SESSION_OPEN'],
      async () => {
        aiSessionOf = users.chef!
        return change(await signedIn('chef'), true)
      },
    ],
    [
      'réglage manquant',
      [409, 'SIGNUP_SETTINGS_MISSING'],
      async () => {
        restart({ RMM_SIGNUP_DOCUMENTS: undefined })
        return change(await signedIn('chef'), true)
      },
    ],
  ]
  it.each(refusals)('refusé : %s', async (_name, expected, run) => {
    expect(codeOf(await run())).toEqual(expected)
    expect(await rows()).toEqual([])
    restart()
    await expectShut()
    expect(entries(CONFIGURED).filter((e) => e.result === 'success')).toEqual([])
    // Tout refus d'une personne connectée laisse une trace, ici ou par la garde qui l'a prononcé.
    if (expected[0] !== 401) expect(audit.entries.filter((e) => e.details.error === expected[1] && e.result !== 'success')).toHaveLength(1)
  })
  it('refusé : autre origine, sans origine, corps invalide', async () => {
    const chef = await signedIn('chef')
    const cookies = new Headers()
    await chef.send(async (request) => {
      cookies.set('cookie', request.headers.get('cookie') ?? '')
      return new Response()
    }, 'GET', SETTING)
    for (const origin of ['https://ailleurs.example', null]) {
      const headers = new Headers(cookies)
      headers.set('content-type', 'application/json')
      if (origin) headers.set('origin', origin)
      expect((await web(new Request(`${BASE_URL}${SETTING}`, { method: 'POST', headers, body: '{"open":true}' }))).status).toBe(403)
    }
    for (const open of [undefined, 'true', 1, null]) expect(codeOf(await change(chef, open))).toEqual([400, 'INVALID_BODY'])
    expect(await rows()).toEqual([])
  })
  it('second facteur : 24 heures, comptées par le serveur depuis sa dernière activation', async () => {
    await account('chef-neuf', 'admin', true)
    const expectWaiting = async (client: Client) => {
      audit.entries.length = 0
      const { twoFactorReadyAt, offer } = await stateOf(client)
      expect(offer).not.toBeNull()
      expect(Date.parse(twoFactorReadyAt)).toBe((await activatedAt('chef-neuf'))!.getTime() + DAY_MS)
      expect(Math.abs(Date.parse(twoFactorReadyAt) - DAY_MS - Date.now())).toBeLessThan(60_000)
      expect(codeOf(await change(client, true))).toEqual([403, 'SIGNUP_TWO_FACTOR_TOO_RECENT'])
      expect(entries(CONFIGURED).map((e) => [e.result, e.details.possibleFrom])).toEqual([['denied', twoFactorReadyAt]])
      expect(await rows()).toEqual([])
    }
    const withdrawals = [
      async (client: Client) => expect((await client.post('/two-factor/disable', { password: PASSWORD })).status).toBe(200),
      // Réinitialisation par un administrateur (server/lib/member-admin.ts).
      async () => {
        await pool.query('delete from "twoFactor" where "userId" = $1', [users['chef-neuf']])
        await pool.query('update "user" set "twoFactorEnabled" = false, "twoFactorRequired" = true where "id" = $1', [users['chef-neuf']])
      },
    ]
    try {
      for (const withdraw of withdrawals) {
        const client = await signedIn('chef-neuf')
        await expectWaiting(client)
        await twoFactorActiveFor('chef-neuf', '24 hours')
        expect((await stateOf(client)).twoFactorReadyAt).toBeNull()
        expect((await change(client, true)).json.state).toBe('open')
        expect((await change(client, false)).json.state).toBe('closed')
        await pool.query(`delete from "${SIGNUP_SETTING_TABLE}"`)
        await withdraw(client)
        delete secrets['chef-neuf']
        await enrol(await signedIn('chef-neuf'), 'chef-neuf')
      }
      await expectWaiting(await signedIn('chef-neuf'))
    } finally {
      await pool.query(`update "user" set "role" = 'user' where "id" = $1`, [users['chef-neuf']])
    }
  })
  it('second facteur récent : fermer reste possible', async () => {
    await openNow()
    await twoFactorActiveFor('chef', '1 minute')
    expect((await change(await signedIn('chef'), false)).json.state).toBe('closed')
  })
  it('date d’activation inconnue : le délai part de la mise à jour, sinon de la première lecture', async () => {
    const chef = await signedIn('chef')
    await twoFactorActiveFor('chef', null)
    const { twoFactorReadyAt } = await stateOf(chef)
    expect(Math.abs(Date.parse(twoFactorReadyAt) - DAY_MS - Date.now())).toBeLessThan(60_000)
    expect((await stateOf(chef)).twoFactorReadyAt).toBe(twoFactorReadyAt)
    expect(codeOf(await change(chef, true))).toEqual([403, 'SIGNUP_TWO_FACTOR_TOO_RECENT'])

    await twoFactorActiveFor('chef', null)
    await migrate(process.env.DATABASE_URL as string)
    const since = await activatedAt('chef')
    expect(Math.abs(since!.getTime() - Date.now())).toBeLessThan(60_000)
    // Rejouée, la mise à jour ne la change plus ; sans second facteur, aucune date.
    await migrate(process.env.DATABASE_URL as string)
    expect(await activatedAt('chef')).toEqual(since)
    expect(await activatedAt('chef-sans-code')).toBeNull()
  })
  it('date d’activation : posée par le serveur, refusée dans une requête', async () => {
    const chef = await signedIn('chef')
    const since = await activatedAt('chef')
    const twoFactorSince = '2020-01-01T00:00:00.000Z'
    for (const [path, body] of [
      ['/admin/update-user', { userId: users.chef, data: { twoFactorSince } }],
      ['/admin/create-user', { email: email('datee'), name: 'Datée', password: PASSWORD, data: { twoFactorSince } }],
    ] as const) {
      const res = await chef.post(path, body)
      expect([res.status, res.json.code], path).toEqual([400, 'TWO_FACTOR_DATE_REFUSED'])
    }
    expect((await chef.post('/update-user', { twoFactorSince })).status).toBe(400)
    expect(await activatedAt('chef')).toEqual(since)
    expect((await pool.query('select 1 from "user" where "email" = $1', [email('datee')])).rowCount).toBe(0)
    expect(JSON.stringify((await chef.get('/get-session')).json)).not.toContain('twoFactorSince')
  })
  it('un code du second facteur sur la session ouverte vaut preuve d’identité', async () => {
    const chef = await signedIn('chef')
    await pool.query(`update "session" set "createdAt" = now() - interval '1 hour', "stepUpAt" = null where "userId" = $1`, [users.chef])
    expect(codeOf(await change(chef, true))).toEqual([403, 'REAUTH_REQUIRED'])
    expect((await chef.post('/two-factor/verify-totp', { code: totp(secrets.chef!) })).status).toBe(200)
    expect((await change(chef, true)).status).toBe(200)
  })
  it('dix demandes par minute et par compte : au-delà, ni effet ni entrée au journal', async () => {
    const [patron, chef] = [await signedIn('patron'), await signedIn('chef')]
    for (let i = 0; i < SIGNUP_SETTING_LIMIT.max; i++) expect((await change(patron, true)).status).toBe(403)
    expect((await change(patron, true)).status).toBe(429)
    expect(entries(CONFIGURED)).toHaveLength(SIGNUP_SETTING_LIMIT.max)
    // Le débit d'un compte n'en gêne pas un autre.
    expect((await change(chef, true)).status).toBe(200)
  })
  it('journal en panne : elle reste fermée', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = mount({ audit: { record: async () => Promise.reject(new Error('journal en panne')) } })
    expect(codeOf(await change(await signedIn('chef'), true, broken))).toEqual([503, 'SIGNUP_CHANGE_FAILED'])
    expect(await rows()).toEqual([])
    await expectShut()
  })
})

describe('courriel aux administrateurs de l’instance', () => {
  /** Destinataires de cet essai ; la base peut porter les administrateurs d'un autre. */
  const notified = (sent = mailer.sent) => sent.filter((m) => m.to.endsWith(`@${DOMAIN}`) && m.text.includes(`${BASE_URL}/server`))
  beforeEach(() => void (mailer.sent.length = 0))

  it('à chaque ouverture, à tous, celui qui ouvre compris ; à eux seuls', async () => {
    const chef = await signedIn('chef')
    for (let opening = 1; opening <= 2; opening++) {
      const res = await change(chef, true)
      expect([res.status, res.json.state, res.json.unnotified]).toEqual([200, 'open', []])
      expect(notified().map((m) => m.to).sort()).toEqual([email('chef'), email('chef-sans-code')].sort())
      for (const { text } of notified()) expect(text).toContain(`Compte chef (${email('chef')})`)
      expect(entries(SIGNUP_NOTIFIED_ACTION)).toHaveLength(opening)
      mailer.sent.length = 0
      // Déjà ouverte, puis fermée : rien ne part.
      expect((await change(chef, true)).status).toBe(200)
      expect((await change(chef, false)).json.unnotified).toEqual([])
      expect(notified()).toEqual([])
    }
  })
  it('ouverture refusée : aucun courriel', async () => {
    expect((await change(await signedIn('chef-sans-code'), true)).status).toBe(403)
    expect(notified()).toEqual([])
    expect(entries(SIGNUP_NOTIFIED_ACTION)).toEqual([])
  })
  it('dans la langue de la console qui ouvre', async () => {
    const chef = await signedIn('chef')
    const speaking = (language: string): WebHandler => (request) => {
      request.headers.set('accept-language', language)
      return web(request)
    }
    const subjects: string[] = []
    for (const language of ['fr-FR', 'en-GB']) {
      expect((await change(chef, true, speaking(language))).status).toBe(200)
      subjects.push(notified()[0]!.subject)
      mailer.sent.length = 0
      await change(chef, false)
    }
    expect(subjects[0]).not.toBe(subjects[1])
  })
  it('envoi en échec : l’inscription s’ouvre ; l’échec est rendu, inscrit au journal, et reste affiché tant qu’elle est ouverte', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const flaky: Mailer = { send: async (message) => (message.to === email('chef-sans-code') ? Promise.reject(new Error('refus du serveur')) : mailer.send(message)) }
    const chef = await signedIn('chef')
    const res = await change(chef, true, mount({ mailer: flaky }))
    expect([res.status, res.json.state, res.json.unnotified]).toEqual([200, 'open', [email('chef-sans-code')]])
    expect(notified().map((m) => m.to)).toEqual([email('chef')])
    expect(entries(SIGNUP_NOTIFIED_ACTION)).toEqual([
      expect.objectContaining({ result: 'failure', actor: { userId: users.chef, email: email('chef') }, target: { type: 'instance', id: 'signup' }, details: expect.objectContaining({ unsent: users['chef-sans-code'] }) }),
    ])
    // Page rechargée, console redémarrée, autre administrateur, ou bouton rejoué : toujours là.
    for (const client of [chef, await signedIn('chef-sans-code')]) expect((await stateOf(client, mount())).unnotified).toEqual([email('chef-sans-code')])
    expect((await change(chef, true)).json.unnotified).toEqual([email('chef-sans-code')])
    // La base garde le compte, pas son adresse.
    expect(JSON.stringify(await rows())).not.toContain('@')
    // Fermée puis rouverte avec un envoi réussi : plus rien à signaler.
    expect((await change(chef, false)).json.unnotified).toEqual([])
    expect((await change(chef, true)).json.unnotified).toEqual([])
    expect((await stateOf(chef)).unnotified).toEqual([])
  })
  it('administrateur non prévenu dont le compte est bloqué depuis : plus à prévenir', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const chef = await signedIn('chef')
    const flaky: Mailer = { send: async (message) => (message.to === email('chef-sans-code') ? Promise.reject(new Error('refus du serveur')) : undefined) }
    expect((await change(chef, true, mount({ mailer: flaky }))).json.unnotified).toEqual([email('chef-sans-code')])
    try {
      await pool.query('update "user" set "banned" = true where "id" = $1', [users['chef-sans-code']])
      expect((await stateOf(chef)).unnotified).toEqual([])
    } finally {
      await pool.query('update "user" set "banned" = false where "id" = $1', [users['chef-sans-code']])
    }
  })
  it('résultat de l’envoi inconnu, ou impossible à garder : rien n’est dit confirmé', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const chef = await signedIn('chef')
    expect((await change(chef, true, mount({ pool: unreadable('set "unnotified"') }))).json).toMatchObject({ state: 'open', unnotified: null })
    expect((await stateOf(chef)).unnotified).toBeNull()
  })
  it('envoi d’une ouverture précédente, terminé après une nouvelle : n’en change pas le résultat', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const chef = await signedIn('chef')
    const failures: ((error: Error) => void)[] = []
    const stuck: Mailer = { send: () => new Promise((_, reject) => void failures.push(reject)) }
    const first = change(chef, true, mount({ mailer: stuck }))
    await vi.waitFor(() => expect(failures.length).toBeGreaterThanOrEqual(2))
    // Envoi en cours : rien ne confirme encore que quelqu'un est prévenu.
    expect((await stateOf(chef)).unnotified).toBeNull()
    await change(chef, false)
    expect((await change(chef, true)).json.unnotified).toEqual([])
    for (const fail of failures) fail(new Error('trop tard'))
    expect((await first).status).toBe(200)
    expect((await stateOf(chef)).unnotified).toEqual([])
  })
})

describe('fermer', () => {
  it('aussitôt, liens déjà envoyés compris ; comptes et organisations gardés', async () => {
    await openNow()
    const member = await register('gardee')
    expect((await member.send(web, 'POST', MINE, organization('gardee'))).status).toBe(200)
    const token = await linkFor('trop-tard')
    const chef = await signedIn('chef')
    audit.entries.length = 0
    expect((await change(chef, false)).json.state).toBe('closed')
    await expectShut()
    expect((await complete(new Client(auth), token)).status).toBe(404)
    expect(await orgOf('gardee')).toHaveLength(1)
    expect(entries(CONFIGURED)).toEqual([expect.objectContaining({ result: 'success', actor: { userId: users.chef, email: email('chef') }, details: { from: 'open', to: 'closed' } })])
    // Déjà fermée : sans effet.
    expect((await change(chef, false)).status).toBe(200)
    expect(entries(CONFIGURED)).toHaveLength(1)
  })
  it('sans second facteur, sans identité récente, réglages perdus et journal en panne : elle se ferme', async () => {
    await openNow()
    restart({ RMM_SIGNUP_MAX_ORGS: undefined })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const chef = await signedIn('chef-sans-code')
    await pool.query(`update "session" set "createdAt" = now() - interval '1 day', "stepUpAt" = null where "userId" = $1`, [users['chef-sans-code']])
    const broken = mount({ audit: { record: async () => Promise.reject(new Error('journal en panne')) } })
    expect((await change(chef, false, broken)).json.state).toBe('closed')
    restart()
    await expectShut()
  })
  it('réservé à l’administrateur de l’instance', async () => {
    await openNow()
    expect((await change(await signedIn('patron'), false)).status).toBe(403)
    expect((await new Client(auth).send(web, 'GET', PUBLIC)).status).toBe(200)
  })
  it('lecture de l’état : administrateur de l’instance seulement', async () => {
    expect((await new Client(auth).send(web, 'GET', SETTING)).status).toBe(401)
    for (const key of ['patron', 'gestion']) expect((await (await signedIn(key)).send(web, 'GET', SETTING)).status).toBe(403)
  })
})

describe('ligne de commande', () => {
  const cli = async (argv: string[], env: Record<string, string> = {}) => {
    const out: string[] = []
    const err: string[] = []
    const code = await runCli(argv, { env: { DATABASE_URL: process.env.DATABASE_URL, BETTER_AUTH_URL: BASE_URL, BETTER_AUTH_SECRET: SECRET, ...env }, stdout: (l) => out.push(l), stderr: (l) => err.push(l), readStdin: async () => null })
    return { code, out: out.join('\n'), err: err.join('\n') }
  }
  const journal = async () => (await dataPool.query<{ actor_id: string; details: Record<string, string> }>(`select actor_id, details from rmm.instance_audit_log where action = $1 and details->>'reason' = $2`, [CONFIGURED, `cause ${RUN}`])).rows

  it('ferme sans compte de la console, avec sa cause au journal ; relancée, ne fait rien', async () => {
    await openNow()
    expect(await cli(['signup', 'close', '--reason', `cause ${RUN}`])).toMatchObject({ code: 0, out: expect.stringContaining('fermée') })
    await expectShut()
    expect(await journal()).toEqual([{ actor_id: 'cli', details: expect.objectContaining({ from: 'open', to: 'closed' }) }])
    expect(await cli(['signup', 'close', '--reason', `cause ${RUN}`])).toMatchObject({ code: 0, out: expect.stringContaining('déjà fermée') })
    expect(await journal()).toHaveLength(1)
  })
  it('ne sait pas ouvrir ; en mode hébergé, renvoie au réglage', async () => {
    expect((await cli(['signup', 'open'])).code).toBe(2)
    expect(await rows()).toEqual([])
    expect(await cli(['signup', 'close'], { RMM_HOSTING_MODE: 'hosted' })).toMatchObject({ code: 1, err: expect.stringContaining('RMM_SIGNUP_MODE') })
  })
})

describe('réglage perdu ou changé après l’ouverture', () => {
  const trace = () => traceSignupSettings({ pool, audit, settings })
  it('suspendue : routes en 404, l’écran nomme la variable ; le réglage remis, elle reprend', async () => {
    await openNow()
    const chef = await signedIn('chef')
    restart({ RMM_CONSOLE_ALLOWED_CIDRS: '0.0.0.0/0' })
    await expectShut()
    expect(await stateOf(chef)).toMatchObject({ state: 'suspended', problems: [{ variable: 'RMM_CONSOLE_ALLOWED_CIDRS', problem: 'too_wide' }], offer: null })
    restart()
    expect((await new Client(auth).send(web, 'GET', PUBLIC)).status).toBe(200)
    expect((await stateOf(chef)).state).toBe('open')
  })
  it('chaque changement est tracé une fois au démarrage, au nom du système', async () => {
    await openNow()
    audit.entries.length = 0
    await trace()
    expect(audit.entries).toEqual([])

    restart({ RMM_SIGNUP_MAX_ORGS: '3' })
    await trace()
    await trace()
    expect(entries(CONFIGURED)).toEqual([
      expect.objectContaining({
        result: 'success',
        actor: { userId: null, email: null, kind: 'system', system: 'console' },
        ip: null,
        details: expect.objectContaining({ from: 'open', to: 'open', maxOrgs: '3', previous_maxOrgs: '1000' }),
      }),
    ])

    restart({ RMM_SIGNUP_MAX_ORGS: undefined })
    await trace()
    await trace()
    expect(entries(CONFIGURED)).toHaveLength(2)
    expect(entries(CONFIGURED)[1]!.details).toMatchObject({ from: 'open', to: 'suspended', suspendedBy: 'RMM_SIGNUP_MAX_ORGS' })

    restart()
    await trace()
    expect(entries(CONFIGURED)[2]!.details).toMatchObject({ from: 'suspended', to: 'open', maxOrgs: '1000' })
  })
  it('journal en panne : retentée au démarrage suivant', async () => {
    await openNow()
    restart({ RMM_SIGNUP_MAX_ORGS: '3' })
    await expect(traceSignupSettings({ pool, audit: { record: async () => Promise.reject(new Error('journal en panne')) }, settings })).rejects.toThrow()
    audit.entries.length = 0
    await trace()
    expect(entries(CONFIGURED)).toHaveLength(1)
  })
  it('jamais ouverte, ou refermée : rien n’est écrit', async () => {
    restart({ RMM_SIGNUP_MAX_ORGS: undefined })
    await trace()
    expect(await rows()).toEqual([])
    await openNow()
    await change(await signedIn('chef'), false)
    audit.entries.length = 0
    restart({ RMM_SIGNUP_MAX_ORGS: '3' })
    await trace()
    expect(audit.entries).toEqual([])
  })
})

describe('parcours, sans facturation ni service tiers', () => {
  it('organisation, propriétaire, groupe et preuve ; ni essai, ni appel sortant, ni nouvelles', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('aucun appel attendu'))
    await openNow()
    const client = await register('parcours')
    expect((await client.send(web, 'GET', MINE)).json).toEqual({ documents: { cgu: DOCUMENTS.cgu.url, privacy: DOCUMENTS.privacy.url }, newsletter: false })
    // `consents` posé hors de l'aide : absent, il y prendrait sa valeur par défaut, les deux accords.
    for (const consents of [{ terms: true }, { privacy: true }, {}, undefined]) {
      expect(codeOf(await client.send(web, 'POST', MINE, { ...organization('parcours'), consents })), JSON.stringify(consents)).toEqual([400, 'SIGN_UP_CONSENT_REQUIRED'])
    }
    expect(await orgOf('parcours')).toEqual([])
    const res = await client.send(web, 'POST', MINE, organization('parcours', { terms: true, privacy: true, newsletter: true }))
    expect(res.status, JSON.stringify(res.json)).toBe(200)
    const [org] = await orgOf('parcours')
    expect(org).toMatchObject({ id: res.json.organizationId, role: 'owner' })
    expect(JSON.parse(org!.metadata)).toEqual({ rmm: { kind: 'client', origin: 'open_signup', country: 'FR' } })
    expect(await billingRows(org!.id)).toBe(0)
    expect((await dataPool.query('select name from rmm.machine_groups where organization_id = $1', [org!.id])).rows).toEqual([{ name: 'Général' }])
    const proofs = (await pool.query(`select "document", "version", "ip" from "legalAcceptance" where "acceptedFor" = $1 order by "document"`, [org!.id])).rows
    expect(proofs).toEqual([
      { document: 'cgu', version: DOCUMENTS.cgu.version, ip: client.ip },
      { document: 'privacy', version: DOCUMENTS.privacy.version, ip: client.ip },
    ])
    expect(entries('organization.self_service_created').map((e) => e.details)).toEqual([
      { slug: expect.any(String), country: 'FR', accepted_cgu: DOCUMENTS.cgu.version, accepted_privacy: DOCUMENTS.privacy.version },
    ])
    expect(fetched).not.toHaveBeenCalled()
    // Passée plus tard en mode hébergé, l'instance ne la transforme pas en essai.
    await runSignupMaintenance({ pool, dataPool, audit })
    expect(await billingRows(org!.id)).toBe(0)
    // Une seule par compte, et aucun droit sur l'instance.
    expect((await client.post('/organization/create', { name: 'Seconde', slug: `seconde-${RUN}` })).status).toBe(403)
    expect((await client.send(web, 'GET', SETTING)).status).toBe(403)
    // Comme l'écran après la création : l'organisation devient active, seule visée possible d'une requête.
    expect((await client.post('/organization/set-active', { organizationId: org!.id })).status).toBe(200)
    expect((await client.post('/organization/update', { organizationId: org!.id, data: { metadata: { rmm: { kind: 'client' } } } })).json.code).toBe('ORGANIZATION_MARKER_READ_ONLY')
  })
  it('contrat de sous-traitance fourni : accepté et prouvé lui aussi', async () => {
    await openNow({ RMM_SIGNUP_DOCUMENTS: JSON.stringify({ ...DOCUMENTS, dpa: DPA }) })
    const client = await register('sous-traitance')
    expect((await client.send(web, 'GET', MINE)).json.documents).toEqual({ cgu: DOCUMENTS.cgu.url, privacy: DOCUMENTS.privacy.url, dpa: DPA.url })
    const { json } = await client.send(web, 'POST', MINE, organization('sous-traitance'))
    const proofs = (await pool.query(`select "document" from "legalAcceptance" where "acceptedFor" = $1 order by "document"`, [json.organizationId])).rows
    expect(proofs.map((r) => r.document)).toEqual(['cgu', 'dpa', 'privacy'])
  })
  it('défi résolu pour un autre formulaire : refusé', async () => {
    await openNow()
    for (const use of ['', 'form']) expect(codeOf(await ask('autre-usage', new Client(auth), { altcha: solution(use) }))).toEqual([400, 'SIGN_UP_CAPTCHA_FAILED'])
  })
})

describe('plafonds', () => {
  /** Les places gardées aux demandes de moins d'une heure sont rendues. */
  const anHourLater = () => pool.query(`update "signupLedger" set "createdAt" = "createdAt" - interval '61 minutes'`)
  const existing = async () => Number((await pool.query<{ n: string }>(`select count(*) as n from "organization" where "metadata" like '%open_signup%'`)).rows[0]!.n)

  it('nombre d’organisations exact sous envois simultanés, sans compter celles de l’administrateur', async () => {
    await openNow()
    const clients = await Promise.all(['rang-1', 'rang-2', 'rang-3'].map(register))
    await anHourLater()
    // Une seule place de plus que l'existant : l'organisation interne de l'instance ne compte pas.
    restart({ RMM_SIGNUP_MAX_ORGS: String((await existing()) + 1) })
    const answers = await Promise.all(clients.map((c, i) => c.send(web, 'POST', MINE, organization(`rang-${i + 1}`))))
    expect(answers.map((r) => r.status).sort()).toEqual([200, 503, 503])
    expect(codeOf(await ask('complet'))).toEqual([503, 'SIGN_UP_FULL'])
    // Une entrée par plafond et par heure, quel que soit le nombre de refus.
    expect(entries(FULL).map((e) => [e.target.id, e.details])).toEqual([['RMM_SIGNUP_MAX_ORGS', { limit: 'RMM_SIGNUP_MAX_ORGS', refusals: '1' }]])
  })
  it('abaissé sous le nombre atteint : rien n’est supprimé, les nouvelles sont refusées', async () => {
    await openNow()
    const client = await register('abaisse')
    expect((await client.send(web, 'POST', MINE, organization('abaisse'))).status).toBe(200)
    const before = await existing()
    await anHourLater()
    restart({ RMM_SIGNUP_MAX_ORGS: '1' })
    expect(codeOf(await ask('abaisse-bis'))).toEqual([503, 'SIGN_UP_FULL'])
    expect(await existing()).toBe(before)
  })
  it('chaque plafond a son entrée ; celui d’une adresse porte le nombre de refus, sans l’adresse', async () => {
    await openNow({ RMM_SIGNUP_MAX_PER_IP_PER_DAY: '1', RMM_SIGNUP_MAX_PER_DAY: '2' })
    const [one, two, three] = [new Client(auth), new Client(auth), new Client(auth)]
    expect((await ask('debit-1', one)).status).toBe(200)
    const clock = vi.spyOn(Date, 'now')
    const start = Date.now()
    for (let i = 0; i < 3; i++) expect(codeOf(await ask(`debit-1-${i}`, one))).toEqual([429, 'SIGN_UP_TOO_MANY'])
    expect((await ask('debit-2', two)).status).toBe(200)
    expect(codeOf(await ask('debit-3', three))).toEqual([503, 'SIGN_UP_FULL'])
    const seen = () => entries(FULL).map((e) => [e.details.limit, e.details.refusals])
    expect(seen()).toEqual([['RMM_SIGNUP_MAX_PER_IP_PER_DAY', '1'], ['RMM_SIGNUP_MAX_PER_DAY', '1']])
    // Une heure plus tard, l'entrée suivante dit combien de refus ont suivi la première.
    clock.mockImplementation(() => start + 3_600_001 + performance.now())
    expect(codeOf(await ask('debit-1-plus-tard', one))).toEqual([429, 'SIGN_UP_TOO_MANY'])
    expect(seen().at(-1)).toEqual(['RMM_SIGNUP_MAX_PER_IP_PER_DAY', '3'])
    for (const entry of entries(FULL)) expect([entry.ip, JSON.stringify(entry).includes(one.ip)]).toEqual([null, false])
  })
})
