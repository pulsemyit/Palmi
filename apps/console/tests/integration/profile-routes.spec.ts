// Profil d'instance certifié dans la console (ADR 0049, lot 4) : Better Auth réel sur PostgreSQL, profil posé dans la
// configuration, MCP et Stripe volontairement configurés, car le profil prime. Essais 26-a, 27-b, 27-h et IL-c de
// la note 17, sans compte puis connecté. Exemptions de liste d'IP : tests/unit/profile-routes.spec.ts ; les écrans relèvent du lot 6.
import { createHash, createHmac, randomBytes } from 'node:crypto'

import { CSPN_PROFILE } from '@rmm/shared/profile'
import { getAuthTables } from 'better-auth/db'
import { createApp, createRouter, defineEventHandler, toWebHandler, toWebRequest } from 'h3'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { ALTCHA_TTL_MS, createUsedChallenges, verifyAltchaPayload } from '../../server/lib/altcha'
import { createMemoryAuditSink } from '../../server/lib/audit'
import { buildAuthOptions, createAuth, type Auth, type AuthDeps } from '../../server/lib/auth'
import { createPool } from '../../server/lib/db'
import { createMemoryMailer } from '../../server/lib/mailer'
import { createProfileRouteGuard } from '../../server/lib/profile-routes'
import { loadOpenSignup, type SignupConfig } from '../../server/lib/signup/config'
import { createSignupChallengeHandler, createSignupInfoHandler, createSignupRequestHandler } from '../../server/lib/signup/handlers'
import { createSignupService } from '../../server/lib/signup/service'
import { migrate } from '../../server/scripts/migrate'
import { createFakeStripe } from './fake-stripe'
import { BASE_URL, Client, type WebHandler } from './helpers'

const RUN = randomBytes(4).toString('hex')
const PASSWORD = `Profil-${randomBytes(9).toString('base64url')}!5`
const KEY = randomBytes(32).toString('hex')
const EMAIL = `membre-${RUN}@profil.example`
const APPLICANT = `candidat-${RUN}@profil.example`
const { nitro, betterAuth } = CSPN_PROFILE.definition.console
const OAUTH = ['/oauth2/', '/admin/oauth2/', '/.well-known/']
const BILLING = ['/stripe/', '/subscription/', '/billing/']

const fake = createFakeStripe()
const mailer = createMemoryMailer()
const used = createUsedChallenges()
let pool: pg.Pool
let deps: AuthDeps
/** Même configuration, sans puis avec le profil. */
let full: Auth
let certified: Auth
let web: WebHandler
let userId = ''
let organizationId = ''
let savedJwks: unknown[] = []
let reached: string[] = []

type Endpoint = { path: string; method: 'GET' | 'POST' }
function endpointsOf(auth: Auth): Endpoint[] {
  return Object.values(auth.api as Record<string, { path?: unknown; options?: { method?: unknown } }>).flatMap((endpoint) => {
    if (typeof endpoint?.path !== 'string') return []
    const declared = endpoint.options?.method
    return [{ path: endpoint.path, method: (Array.isArray(declared) ? declared[0] : declared) === 'GET' ? ('GET' as const) : ('POST' as const) }]
  })
}
const under = (prefixes: string[]) => endpointsOf(full).filter(({ path }) => prefixes.some((prefix) => path.startsWith(prefix)))
const concrete = (path: string) => path.replace(/:\w+/g, 'exemple')
const clients = async () => (await pool.query<{ n: number }>('select count(*)::int as n from "oauthClient"')).rows[0]?.n

function solution(use: 'form' | 'signup'): string {
  const salt = `${randomBytes(12).toString('hex')}?expires=${Math.floor((Date.now() + ALTCHA_TTL_MS) / 1000)}&${use === 'signup' ? 'use=signup&' : ''}`
  const challenge = createHash('sha256').update(`${salt}7`).digest('hex')
  return Buffer.from(JSON.stringify({ algorithm: 'SHA-256', challenge, number: 7, salt, signature: createHmac('sha256', KEY).update(challenge).digest('hex') })).toString('base64')
}

/** Inscription libre ouverte aux réseaux autorisés, comme sur une instance auto-hébergée (ADR 0046). */
function signupConfig(): SignupConfig {
  const document = (name: string) => ({ url: `https://exploitant.example.test/${name}`, version: `${name}-${RUN}` })
  const { config, problems } = loadOpenSignup(
    {
      ALTCHA_HMAC_KEY: KEY,
      RMM_TRUSTED_PROXIES: '172.30.0.10/32',
      RMM_CONSOLE_ALLOWED_CIDRS: '198.18.0.0/15',
      RMM_SIGNUP_MAX_PER_IP_PER_DAY: '1000',
      RMM_SIGNUP_MAX_PER_DAY: '1000',
      RMM_SIGNUP_MAX_ORGS: '1000',
      RMM_SIGNUP_DOCUMENTS: JSON.stringify({ cgu: document('cgu'), privacy: document('privacy') }),
    },
    { production: true, smtp: true },
  )
  if (!config) throw new Error(`inscription non configurée : ${JSON.stringify(problems)}`)
  return config
}

beforeAll(async () => {
  const url = process.env.DATABASE_URL as string
  await migrate(url)
  pool = createPool(url, 4)
  // Une clé d'une autre suite, chiffrée avec un autre secret, ferait échouer `/token` (comme c3-console.spec.ts).
  savedJwks = (await pool.query('select * from "jwks"')).rows
  await pool.query('delete from "jwks"')
  deps = {
    config: { baseUrl: BASE_URL, secret: randomBytes(32).toString('base64url'), jwtIssuer: BASE_URL, jwtAudience: 'rmm-server', production: false, mcpEnabled: true, profile: null },
    pool,
    mailer,
    audit: createMemoryAuditSink(),
    billing: { stripeClient: fake.client, webhookSecret: randomBytes(24).toString('hex'), plans: [{ name: 'standard', label: 'Standard', priceId: 'test_price_standard' }] },
  }
  full = createAuth(deps)
  certified = createAuth({ ...deps, config: { ...deps.config, profile: CSPN_PROFILE } })

  const signup = createSignupService({
    pool,
    dataPool: pool,
    audit: createMemoryAuditSink(),
    mailer,
    publicMail: async () => false,
    baseUrl: BASE_URL,
    hashPassword: async () => 'x',
    runtime: { config: signupConfig(), verifyAltcha: (payload) => verifyAltchaPayload(payload, KEY, used, Date.now(), 'signup') },
  })
  const own = { service: () => signup, baseUrl: () => BASE_URL }
  const router = createRouter()
  router.get('/api/public/signup', createSignupInfoHandler(own))
  router.get('/api/public/signup/challenge', createSignupChallengeHandler(own))
  router.post('/api/public/signup', createSignupRequestHandler(own))
  router.use('/api/auth/**', defineEventHandler((event) => certified.handler(toWebRequest(event))))
  // Toute autre route : atteinte seulement si le profil la laisse passer.
  router.use(
    '/**',
    defineEventHandler((event) => {
      reached.push(event.path)
      return { atteint: true }
    }),
  )
  const app = createApp()
  app.use(createProfileRouteGuard(CSPN_PROFILE))
  app.use(router)
  web = toWebHandler(app) as WebHandler

  const ctx = await certified.$context
  const user = await ctx.internalAdapter.createUser({ email: EMAIL, name: 'Membre', emailVerified: true, role: 'user' }, { method: 'admin' })
  userId = user.id
  await ctx.internalAdapter.linkAccount({ userId, providerId: 'credential', accountId: userId, password: await ctx.password.hash(PASSWORD) })
  const organization = await certified.api.createOrganization({ body: { name: `Profil ${RUN}`, slug: `profil-${RUN}`, userId, metadata: { rmm: { kind: 'client' } } } })
  organizationId = organization?.id ?? ''
})

afterAll(async () => {
  if (!pool) return
  await pool.query('delete from "signupPending" where "email" = $1', [APPLICANT])
  await pool.query('delete from "signupLedger"')
  await pool.query('delete from "member" where "organizationId" = $1', [organizationId])
  await pool.query('delete from "organization" where "id" = $1', [organizationId])
  await pool.query('delete from "session" where "userId" = $1', [userId])
  await pool.query('delete from "account" where "userId" = $1', [userId])
  await pool.query('delete from "user" where "id" = $1', [userId])
  await pool.query('delete from "jwks"')
  await pool.query('insert into "jwks" select * from json_populate_recordset(null::"jwks", $1::json)', [JSON.stringify(savedJwks)])
  await pool.end()
})

/** Sans compte, puis connecté à travers la console du profil. */
async function visitors(): Promise<[string, Client][]> {
  const member = new Client(certified)
  expect((await member.send(web, 'POST', '/api/auth/sign-in/email', { email: EMAIL, password: PASSWORD })).status).toBe(200)
  return [
    ['sans compte', new Client(certified)],
    ['connecté', member],
  ]
}

describe('Better Auth dans le profil', () => {
  it('n’expose que les chemins inclus ; sans le profil, les mêmes et les exclus', () => {
    const paths = (auth: Auth) => [...new Set(endpointsOf(auth).map(({ path }) => `/api/auth${path}`))].sort()
    expect(paths(certified)).toEqual([...betterAuth.included].sort())
    const closed = [...under(OAUTH), ...under(BILLING)].map(({ path }) => `/api/auth${path}`)
    expect(paths(full)).toEqual([...new Set([...betterAuth.included, ...closed])].sort())
  })

  it('garde les mêmes tables', () => {
    const tables = (profile: typeof CSPN_PROFILE | null) => {
      const schema = getAuthTables(buildAuthOptions({ ...deps, config: { ...deps.config, profile } }))
      return Object.fromEntries(Object.entries(schema).map(([name, table]) => [name, [table.modelName, Object.keys(table.fields).sort()]]))
    }
    expect(tables(CSPN_PROFILE)).toEqual(tables(null))
    expect(Object.keys(tables(CSPN_PROFILE))).toEqual(expect.arrayContaining(['oauthClient', 'oauthConsent', 'subscription']))
  })
})

describe('essais du profil', () => {
  it('26-a : OAuth et découverte en 404, aucun client créé ; clés et jeton d’API conservés', async () => {
    const before = await clients()
    const endpoints = under(OAUTH)
    expect(endpoints.length).toBeGreaterThan(20)
    const registration = { client_name: `Profil ${RUN}`, redirect_uris: ['http://127.0.0.1:53682/callback'], token_endpoint_auth_method: 'none' }
    for (const [who, client] of await visitors()) {
      for (const { path, method } of endpoints) {
        const url = `/api/auth${concrete(path)}`
        const body = method === 'POST' ? registration : undefined
        expect((await client.send(web, method, url, body)).status, `${who} : ${method} ${url}`).toBe(404)
        // Même sans la garde des routes, Better Auth ne connaît plus ce chemin.
        expect((await client.send(certified.handler, method, url, body)).status, `${who}, Better Auth seul : ${method} ${url}`).toBe(404)
      }
      for (const url of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-authorization-server', '/.well-known/openid-configuration']) {
        expect((await client.send(web, 'GET', url)).status, `${who} : ${url}`).toBe(404)
      }
      expect((await client.send(web, 'GET', '/api/auth/jwks')).status).toBe(200)
      expect((await client.send(web, 'GET', '/api/auth/token')).status).toBe(who === 'connecté' ? 200 : 401)
    }
    expect(await clients()).toBe(before)
  })

  it('27-b : webhook Stripe et facturation en 404, aucun appel à Stripe', async () => {
    const calls = fake.calls.length
    const endpoints = under(BILLING)
    expect(endpoints.map(({ path }) => path)).toEqual(expect.arrayContaining(['/stripe/webhook', '/subscription/upgrade', '/billing/overview']))
    for (const [who, client] of await visitors()) {
      for (const { path, method } of endpoints) {
        const url = `/api/auth${concrete(path)}`
        const body = method === 'POST' ? { plan: 'standard', customerType: 'organization', referenceId: organizationId } : undefined
        expect((await client.send(web, method, url, body)).status, `${who} : ${method} ${url}`).toBe(404)
        expect((await client.send(certified.handler, method, url, body)).status, `${who}, Better Auth seul : ${method} ${url}`).toBe(404)
      }
    }
    expect(fake.calls.length).toBe(calls)
  })

  it('27-h : formulaires, onboarding, callback de signature et écrans IA en 404, connecté ou non', async () => {
    reached = []
    for (const [who, client] of await visitors()) {
      for (const route of nitro.excluded) {
        const [method = '', path = ''] = route.split(' ')
        const url = concrete(path).replace('/**', '/exemple')
        const verb = method === 'ANY' ? 'POST' : (method as 'GET' | 'POST' | 'DELETE')
        expect((await client.send(web, verb, url, verb === 'POST' ? {} : undefined)).status, `${who} : ${verb} ${url}`).toBe(404)
      }
    }
    expect(reached).toEqual([])
  })

  it('IL-c : inscription ouverte, son défi seul est admis ; formulaires du site fermés', async () => {
    const visitor = new Client(certified)
    const info = await visitor.send(web, 'GET', '/api/public/signup')
    expect([info.status, info.json?.newsletter]).toEqual([200, false])
    const challenge = await visitor.send(web, 'GET', '/api/public/signup/challenge')
    expect([challenge.status, String(challenge.json?.salt).includes('use=signup')]).toEqual([200, true])
    expect((await visitor.send(web, 'GET', '/api/public/altcha-challenge')).status).toBe(404)
    // Défi de l'inscription présenté au formulaire : route fermée. Défi des formulaires présenté à l'inscription : refusé.
    expect((await visitor.send(web, 'POST', '/api/public/lead', { form: 'contact', email: APPLICANT, altcha: solution('signup') })).status).toBe(404)
    const refused = await visitor.send(web, 'POST', '/api/public/signup', { email: APPLICANT, altcha: solution('form') })
    expect([refused.status, refused.json?.data?.code]).toEqual([400, 'SIGN_UP_CAPTCHA_FAILED'])
    const admitted = await visitor.send(web, 'POST', '/api/public/signup', { email: APPLICANT, altcha: solution('signup') })
    expect(admitted.status, JSON.stringify(admitted.json)).toBe(200)
  })
})
