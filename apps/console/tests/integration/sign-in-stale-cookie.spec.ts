// Une connexion réussie tient du premier coup, quel que soit le cookie de session que le navigateur porte encore
// (Better Auth réel sur PostgreSQL). Cas d'origine : page de connexion restée ouverte pendant une restauration,
// qui purge les sessions (docs/recette/installation-reprise-banc-local.md, écart 8).
// - cookie d'une session effacée ou expirée, ou encore valable pour un autre compte : la session ouverte est celle
//   du compte qui se connecte, au mot de passe comme au second facteur (l'inscription sur invitation n'ouvre pas de
//   session : la page enchaîne sur la connexion par mot de passe) ;
// - l'entrée d'audit est la même qu'avec un navigateur neuf : ce compte, cette adresse ;
// - aucun contrôle relâché : une session effacée ou révoquée reste refusée.
import { randomBytes } from 'node:crypto'

import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createMemoryAuditSink } from '../../server/lib/audit'
import { createAuth, type Auth } from '../../server/lib/auth'
import { createPool } from '../../server/lib/db'
import { createMemoryMailer } from '../../server/lib/mailer'
import { migrate } from '../../server/scripts/migrate'
import { BASE_URL, Client, totp } from './helpers'

const RUN = randomBytes(4).toString('hex')
const PASSWORD = `Cookie-${randomBytes(9).toString('base64url')}!6`
const SESSION_COOKIE = 'better-auth.session_token'

let pool: pg.Pool
let auth: Auth
let organizationId: string
let totpSecret: string
let savedJwks: unknown[] = []
const audit = createMemoryAuditSink()
const users: Record<string, string> = {}
const email = (key: string) => `${key}-${RUN}@cookie-perime.example`

async function ensureUser(key: string): Promise<void> {
  const ctx = await auth.$context
  const created = await ctx.internalAdapter.createUser({ email: email(key), name: key, emailVerified: true, role: 'user' }, { method: 'admin' })
  await ctx.internalAdapter.linkAccount({ userId: created.id, providerId: 'credential', accountId: created.id, password: await ctx.password.hash(PASSWORD) })
  users[key] = created.id
}

/** Navigateur resté sur la session de `key`, que `spoil` rend ensuite périmée dans la base. */
async function browserOf(key: string, spoil: 'effacée' | 'expirée' | 'à prolonger'): Promise<Client> {
  const browser = new Client(auth)
  await browser.signIn(email(key), PASSWORD)
  const { token } = (await browser.get('/get-session')).json.session
  // « effacée » : ce que fait restaurer.sh. « à prolonger » : encore valable, mais Better Auth renverra son cookie.
  if (spoil === 'effacée') await pool.query(`delete from "session" where "token" = $1`, [token])
  else await pool.query(`update "session" set "expiresAt" = now() + $2::interval where "token" = $1`, [token, spoil === 'expirée' ? '-1 minute' : '5 days'])
  return browser
}

const sessionUser = async (browser: Client): Promise<string | null> => (await browser.get('/get-session')).json?.user.id ?? null
const lastAudit = (action: string) => audit.entries.filter((e) => e.action === action).at(-1)

/** L'entrée d'une connexion : le compte connecté, son adresse IP, le journal de l'instance. */
const entryOf = (key: string, browser: Client) => ({
  result: 'success',
  actor: { userId: users[key], email: email(key) },
  organizationId: null,
  target: { type: 'user', id: users[key] },
  ip: browser.ip,
})

beforeAll(async () => {
  const url = process.env.DATABASE_URL as string
  await migrate(url)
  pool = createPool(url, 4)
  auth = createAuth({ config: { baseUrl: BASE_URL, secret: randomBytes(32).toString('base64url'), jwtIssuer: BASE_URL, jwtAudience: 'rmm-server', production: false }, pool, mailer: createMemoryMailer(), audit })
  // Clés de jetons chiffrées par le secret d'une autre spec sur la même base : écartées, puis remises.
  savedJwks = (await pool.query(`select * from "jwks"`)).rows
  await pool.query(`delete from "jwks"`)
  for (const key of ['alice', 'bruno', 'tina']) await ensureUser(key)
  // Alice a une organisation active : l'audit d'une connexion de Bruno ne doit pas y entrer.
  const org = await auth.api.createOrganization({ body: { name: `Cookie ${RUN}`, slug: `cookie-${RUN}`, userId: users.alice, metadata: { rmm: { kind: 'client' } } } })
  organizationId = org!.id
  // Tina : double authentification active.
  const tina = new Client(auth)
  await tina.signIn(email('tina'), PASSWORD)
  totpSecret = new URL((await tina.post('/two-factor/enable', { password: PASSWORD })).json.totpURI).searchParams.get('secret') as string
  expect((await tina.post('/two-factor/verify-totp', { code: totp(totpSecret) })).status).toBe(200)
})

afterAll(async () => {
  if (!pool) return
  await pool.query(`delete from "organization" where "id" = $1`, [organizationId])
  await pool.query(`delete from "user" where "email" like $1`, [`%-${RUN}@cookie-perime.example`])
  await pool.query(`delete from "jwks"`)
  await pool.query(`insert into "jwks" select * from json_populate_recordset(null::"jwks", $1::json)`, [JSON.stringify(savedJwks)])
  await pool.end()
})

describe('connexion par mot de passe', () => {
  it('sans ancien cookie : la session tient, l’entrée d’audit nomme le compte et son adresse', async () => {
    const browser = new Client(auth)
    await browser.signIn(email('alice'), PASSWORD)
    expect(await sessionUser(browser)).toBe(users.alice)
    expect(lastAudit('auth.sign-in')).toMatchObject({ ...entryOf('alice', browser), details: { email: email('alice') } })
  })

  for (const spoil of ['effacée', 'expirée'] as const) {
    it(`cookie d’une session ${spoil} : la première connexion tient, même entrée d’audit`, async () => {
      const browser = await browserOf('alice', spoil)
      const signIn = await browser.signIn(email('alice'), PASSWORD)
      const cookies = signIn.headers.getSetCookie().filter((c) => c.startsWith(`${SESSION_COOKIE}=`))
      expect(cookies).toHaveLength(1)
      expect(cookies[0]).not.toMatch(/max-age=0/i)
      expect(await sessionUser(browser)).toBe(users.alice)
      expect(lastAudit('auth.sign-in')).toMatchObject({ ...entryOf('alice', browser), details: { email: email('alice') } })
    })
  }

  it('cookie encore valable d’un autre compte : la session et l’audit sont ceux du compte qui se connecte', async () => {
    const browser = await browserOf('alice', 'à prolonger')
    await browser.signIn(email('bruno'), PASSWORD)
    expect(await sessionUser(browser)).toBe(users.bruno)
    expect(lastAudit('auth.sign-in')).toMatchObject({ ...entryOf('bruno', browser), details: { email: email('bruno') } })
  })

  it('mauvais mot de passe avec le cookie d’une session effacée : refusé, aucune session', async () => {
    const browser = await browserOf('alice', 'effacée')
    const res = await browser.post('/sign-in/email', { email: email('alice'), password: 'mauvais-mot-de-passe' })
    expect(res.status).toBe(401)
    expect(await sessionUser(browser)).toBeNull()
    expect(lastAudit('auth.sign-in')).toMatchObject({ result: 'denied', actor: { userId: null }, organizationId: null, ip: browser.ip, details: { email: email('alice') } })
  })
})

describe('connexion avec second facteur', () => {
  it('cookie d’une session effacée : le code TOTP ouvre une session qui tient', async () => {
    const browser = await browserOf('alice', 'effacée')
    expect((await browser.post('/sign-in/email', { email: email('tina'), password: PASSWORD })).json.twoFactorRedirect).toBe(true)
    expect(lastAudit('auth.sign-in')).toMatchObject(entryOf('tina', browser))
    expect(await sessionUser(browser)).toBeNull() // rien d'ouvert avant le second facteur
    expect((await browser.post('/two-factor/verify-totp', { code: totp(totpSecret) })).status).toBe(200)
    expect(await sessionUser(browser)).toBe(users.tina)
    expect(lastAudit('auth.two-factor')).toMatchObject({ ...entryOf('tina', browser), details: { method: 'totp' } })
  })

  it('cookie périmé posé par un autre onglet entre le mot de passe et le code : la session tient aussi', async () => {
    const browser = new Client(auth)
    expect((await browser.post('/sign-in/email', { email: email('tina'), password: PASSWORD })).json.twoFactorRedirect).toBe(true)
    await browser.signIn(email('alice'), PASSWORD)
    await pool.query(`delete from "session" where "userId" = $1`, [users.alice])
    expect((await browser.post('/two-factor/verify-totp', { code: totp(totpSecret) })).status).toBe(200)
    expect(await sessionUser(browser)).toBe(users.tina)
    expect(lastAudit('auth.two-factor')).toMatchObject({ ...entryOf('tina', browser), details: { method: 'totp' } })
    // La connexion n'est pas une reconfirmation (« mode sudo ») d'une session déjà ouverte.
    const opened = await pool.query(`select "stepUpAt" from "session" where "userId" = $1 order by "createdAt" desc limit 1`, [users.tina])
    expect(opened.rows).toEqual([{ stepUpAt: null }])
  })
})

describe('contrôles de session inchangés', () => {
  it('une session révoquée ou effacée reste refusée, même après une nouvelle connexion du compte', async () => {
    const revoked = new Client(auth)
    await revoked.signIn(email('bruno'), PASSWORD)
    expect((await revoked.get('/token')).status).toBe(200)
    const current = new Client(auth)
    await current.signIn(email('bruno'), PASSWORD)
    expect((await current.post('/revoke-other-sessions')).status).toBe(200)
    await new Client(auth).signIn(email('bruno'), PASSWORD)
    expect((await revoked.get('/token')).status).toBe(401)
    expect(await sessionUser(revoked)).toBeNull()
    expect(await sessionUser(current)).toBe(users.bruno)

    const erased = await browserOf('bruno', 'effacée')
    expect((await erased.get('/token')).status).toBe(401)
    expect(await sessionUser(erased)).toBeNull()
  })
})
