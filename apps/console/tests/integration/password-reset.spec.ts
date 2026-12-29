// Réinitialisation du mot de passe, de bout en bout (Better Auth réel sur PostgreSQL) :
// - une réinitialisation réussie annule les autres liens en attente du même compte, demandés par la personne ou
//   par un administrateur, jamais ceux d'un autre compte ; une tentative refusée n'annule rien ;
// - un mot de passe changé par la personne connectée, ou imposé par l'administrateur de l'instance, annule de
//   même tous les liens en attente du compte ;
// - la demande d'un lien donne la même réponse, sans attendre l'envoi, que l'adresse ait un compte ou non ;
// - un envoi raté reste au journal du serveur, et l'administrateur a toujours le résultat réel du sien ;
// - l'entrée d'audit `user.password.reset` désigne le compte dont le mot de passe a changé, quelle que soit la
//   session du navigateur ; un échec n'en désigne aucun, et le jeton n'est écrit nulle part ;
// - cette entrée va toujours au journal de l'instance, acteur inconnu ; la session ouverte n'y est qu'un détail.
import { randomBytes } from 'node:crypto'
import { inspect } from 'node:util'

import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { createMemoryAuditSink } from '../../server/lib/audit'
import { createAuth, sendPasswordResetLink, type Auth, type AuthDeps } from '../../server/lib/auth'
import { createPool } from '../../server/lib/db'
// Chargés à l'envoi par auth.ts : ici dès le départ, pour que l'attente du premier courriel ne compte pas ce chargement.
import '../../server/lib/mail-templates'
import { createMemoryMailer, type Mailer, type MailMessage } from '../../server/lib/mailer'
import { migrate } from '../../server/scripts/migrate'
import { BASE_URL, Client } from './helpers'

const RUN = randomBytes(4).toString('hex')
const PASSWORD = `Avant-${randomBytes(9).toString('base64url')}!4`
const NEW_PASSWORD = `Apres-${randomBytes(9).toString('base64url')}!5`
const TOO_SHORT = 'court'
const config = { baseUrl: BASE_URL, secret: randomBytes(32).toString('base64url'), jwtIssuer: BASE_URL, jwtAudience: 'rmm-server', production: false }

let pool: pg.Pool
let auth: Auth
let savedJwks: unknown[] = []
const mailer = createMemoryMailer()
const audit = createMemoryAuditSink()
const users: Record<string, string> = {}
let tiersOrg = ''
const email = (key: string) => `${key}-${RUN}@reinitialisation.example`

const authWith = (over: Pick<AuthDeps, 'mailer'> & Partial<AuthDeps>): Auth => createAuth({ config, pool, audit: createMemoryAuditSink(), ...over })

async function ensureUser(key: string): Promise<void> {
  const ctx = await auth.$context
  const created = await ctx.internalAdapter.createUser({ email: email(key), name: key, emailVerified: true, role: 'user' }, { method: 'admin' })
  await ctx.internalAdapter.linkAccount({ userId: created.id, providerId: 'credential', accountId: created.id, password: await ctx.password.hash(PASSWORD) })
  users[key] = created.id
}

const askLink = (key: string, instance = auth) => new Client(instance).post('/request-password-reset', { email: email(key), redirectTo: '/reset-password' })
const linksOf = (key: string) => mailer.sent.filter((m) => m.to === email(key)).flatMap((m) => /\/reset-password\/([A-Za-z0-9]+)/.exec(m.text)?.[1] ?? [])

/** Demande un lien par « Mot de passe oublié » et rend le jeton reçu (l'envoi n'est pas attendu par la réponse). */
async function receiveLink(key: string): Promise<string> {
  const before = linksOf(key).length
  expect((await askLink(key)).status).toBe(200)
  await vi.waitFor(() => expect(linksOf(key)).toHaveLength(before + 1))
  return linksOf(key).at(-1)!
}

async function useLink(token: string, newPassword = NEW_PASSWORD) {
  const res = await new Client(auth).post('/reset-password', { token, newPassword })
  return [res.status, res.json?.code ?? null]
}

/** Où mène le lien du courriel : la page de choix du mot de passe, avec le jeton ou l'erreur. */
async function openLink(token: string): Promise<URLSearchParams> {
  const res = await new Client(auth).get(`/reset-password/${token}?callbackURL=${encodeURIComponent('/reset-password')}`)
  expect(res.status).toBe(302)
  return new URL(res.headers.get('location') as string, BASE_URL).searchParams
}

/** Serveur de courriel qui n'aboutit que quand le test le décide. */
function heldMailer() {
  const sent: MailMessage[] = []
  let started = 0
  let release: () => void = () => undefined
  const released = new Promise<void>((resolve) => (release = resolve))
  const send = async (message: MailMessage) => {
    started += 1
    await released
    sent.push(message)
  }
  return { sent, send, started: () => started, release: () => release() }
}

const smtpDown = new Error('serveur SMTP injoignable (test)')
const failingMailer: Mailer = {
  send: async () => {
    throw smtpDown
  },
}

beforeAll(async () => {
  const url = process.env.DATABASE_URL as string
  await migrate(url)
  pool = createPool(url, 4)
  // `/get-session` signe un jeton : une clé laissée par une autre suite, chiffrée avec un autre secret, le ferait
  // échouer. Mises de côté, puis remises à la fin.
  savedJwks = (await pool.query(`select * from "jwks"`)).rows
  await pool.query(`delete from "jwks"`)
  auth = authWith({ mailer, audit })
  for (const key of ['cible', 'voisin', 'double', 'reglages', 'impose', 'instance', 'envoi', 'trace', 'tiers']) await ensureUser(key)
  await pool.query(`update "user" set "role" = 'admin' where "id" = $1`, [users.instance])
  const org = await auth.api.createOrganization({ body: { name: `Tiers ${RUN}`, slug: `tiers-${RUN}`, userId: users.tiers, metadata: { rmm: { kind: 'client' } } } })
  tiersOrg = org!.id
})

afterAll(async () => {
  if (pool) {
    const userIds = Object.values(users)
    await pool.query(`delete from "verification" where "value" = any($1)`, [userIds])
    await pool.query(`delete from "member" where "organizationId" = $1`, [tiersOrg])
    await pool.query(`delete from "organization" where "id" = $1`, [tiersOrg])
    await pool.query(`delete from "session" where "userId" = any($1)`, [userIds])
    await pool.query(`delete from "account" where "userId" = any($1)`, [userIds])
    await pool.query(`delete from "user" where "id" = any($1)`, [userIds])
    await pool.query(`delete from "jwks"`)
    await pool.query(`insert into "jwks" select * from json_populate_recordset(null::"jwks", $1::json)`, [JSON.stringify(savedJwks)])
    await pool.end()
  }
})

describe('liens en attente après une réinitialisation', () => {
  it('réussie : les autres liens du compte sont annulés, ceux d’un autre compte non', async () => {
    const first = await receiveLink('cible')
    const second = await receiveLink('cible')
    expect(await sendPasswordResetLink(auth, email('cible'), new Headers())).toBe(true)
    const byAdmin = linksOf('cible').at(-1)!
    expect(new Set([first, second, byAdmin]).size).toBe(3)
    const neighbour = await receiveLink('voisin')
    // Autre donnée du même compte dans la même table (appareil de confiance) : pas un lien, conservée.
    const { internalAdapter } = await auth.$context
    await internalAdapter.createVerificationValue({ identifier: `trust-device-${RUN}`, value: users.cible as string, expiresAt: new Date(Date.now() + 600_000) })

    // Refusée : rien n'est annulé, pas même le lien présenté.
    expect(await useLink(second, TOO_SHORT)).toEqual([400, 'PASSWORD_TOO_SHORT'])
    for (const token of [first, second, byAdmin]) expect((await openLink(token)).get('token')).toBe(token)

    expect(await useLink(second)).toEqual([200, null])
    for (const token of [first, byAdmin]) {
      expect((await openLink(token)).get('error')).toBe('INVALID_TOKEN')
      expect(await useLink(token, `${NEW_PASSWORD}-bis`)).toEqual([400, 'INVALID_TOKEN'])
    }
    await new Client(auth).signIn(email('cible'), NEW_PASSWORD)
    expect(await internalAdapter.findVerificationValue(`trust-device-${RUN}`)).toMatchObject({ value: users.cible })
    expect(await useLink(neighbour)).toEqual([200, null])
    // Un lien demandé ensuite fonctionne.
    expect(await useLink(await receiveLink('cible'), `${NEW_PASSWORD}-ter`)).toEqual([200, null])
  })

  it('une tentative refusée avec le même lien, au même moment, ne change rien à ses effets', async () => {
    const used = await receiveLink('double')
    const other = await receiveLink('double')
    await pool.query(`update "user" set "passwordChangeRequired" = true where "id" = $1`, [users.double])
    // La refusée finit la première : son mot de passe trop court n'est jamais condensé pour être enregistré.
    expect(await Promise.all([useLink(used), useLink(used, TOO_SHORT)])).toEqual([[200, null], [400, 'PASSWORD_TOO_SHORT']])
    const required = await pool.query(`select "passwordChangeRequired" from "user" where "id" = $1`, [users.double])
    expect(required.rows[0]?.passwordChangeRequired).toBe(false)
    expect(await useLink(other)).toEqual([400, 'INVALID_TOKEN'])
  })
})

describe('liens en attente après un changement de mot de passe par la personne connectée', () => {
  // La fermeture des autres sessions (#67, D1 ; éprouvée dans mcp-oauth.spec.ts) et l'annulation des liens vont
  // ensemble, même si le client demande de garder les sessions.
  it('réussi : tous les liens du compte sont annulés et ses autres sessions fermées, rien pour un autre compte', async () => {
    const asked = await receiveLink('reglages')
    expect(await sendPasswordResetLink(auth, email('reglages'), new Headers())).toBe(true)
    const byAdmin = linksOf('reglages').at(-1)!
    expect(byAdmin).not.toBe(asked)
    const neighbour = await receiveLink('voisin')
    const [person, elsewhere] = [new Client(auth), new Client(auth)]
    for (const client of [person, elsewhere]) await client.signIn(email('reglages'), PASSWORD)
    // `null` : aucune session. Une erreur du serveur n'en est pas une preuve.
    const accountOf = async (client: Client) => {
      const res = await client.get('/get-session')
      expect(res.status, JSON.stringify(res.json)).toBe(200)
      return res.json?.user?.id ?? null
    }
    const change = async (currentPassword: string) => {
      const res = await person.post('/change-password', { currentPassword, newPassword: NEW_PASSWORD, revokeOtherSessions: false })
      return [res.status, res.json?.code ?? null]
    }

    // Refusé : ni lien annulé, ni session fermée.
    expect(await change(`${PASSWORD}-faux`)).toEqual([400, 'INVALID_PASSWORD'])
    for (const token of [asked, byAdmin]) expect((await openLink(token)).get('token')).toBe(token)
    expect(await accountOf(elsewhere)).toBe(users.reglages)

    expect(await change(PASSWORD)).toEqual([200, null])
    for (const token of [asked, byAdmin]) {
      expect((await openLink(token)).get('error')).toBe('INVALID_TOKEN')
      expect(await useLink(token, `${NEW_PASSWORD}-bis`)).toEqual([400, 'INVALID_TOKEN'])
    }
    expect([await accountOf(person), await accountOf(elsewhere)]).toEqual([users.reglages, null])
    await new Client(auth).signIn(email('reglages'), NEW_PASSWORD)
    expect((await openLink(neighbour)).get('token')).toBe(neighbour)
  })
})

describe('liens en attente après un mot de passe imposé par l’administrateur de l’instance', () => {
  it('réussi : tous les liens du compte sont annulés, ceux d’un autre compte non', async () => {
    const asked = await receiveLink('impose')
    expect(await sendPasswordResetLink(auth, email('impose'), new Headers())).toBe(true)
    const byAdmin = linksOf('impose').at(-1)!
    expect(byAdmin).not.toBe(asked)
    const neighbour = await receiveLink('voisin')
    const signedIn = async (key: string) => {
      const client = new Client(auth)
      await client.signIn(email(key), PASSWORD)
      return client
    }
    const impose = async (client: Client, newPassword: string) => {
      const res = await client.post('/admin/set-user-password', { userId: users.impose, newPassword })
      return [res.status, res.json?.code ?? null]
    }
    const admin = await signedIn('instance')

    // Refusé, par la règle du mot de passe ou faute de droit : rien n'est annulé.
    expect(await impose(admin, TOO_SHORT)).toEqual([400, 'PASSWORD_TOO_SHORT'])
    expect(await impose(await signedIn('envoi'), NEW_PASSWORD)).toEqual([403, 'YOU_ARE_NOT_ALLOWED_TO_SET_USERS_PASSWORD'])
    for (const token of [asked, byAdmin]) expect((await openLink(token)).get('token')).toBe(token)

    expect(await impose(admin, NEW_PASSWORD)).toEqual([200, null])
    for (const token of [asked, byAdmin]) {
      expect((await openLink(token)).get('error')).toBe('INVALID_TOKEN')
      expect(await useLink(token, `${NEW_PASSWORD}-bis`)).toEqual([400, 'INVALID_TOKEN'])
    }
    await new Client(auth).signIn(email('impose'), NEW_PASSWORD)
    expect((await openLink(neighbour)).get('token')).toBe(neighbour)
  })
})

describe('entrée d’audit d’une réinitialisation', () => {
  /** Navigateur sans session, ou avec une session ouverte sur `key`. */
  async function browser(key: string | null, password = PASSWORD): Promise<Client> {
    const client = new Client(auth)
    if (key) await client.signIn(email(key), password)
    return client
  }

  /** Présente un lien : la réponse faite à l'appelant et ce que dit la seule entrée écrite. */
  async function reset(client: Client, token: string, newPassword = NEW_PASSWORD) {
    const from = audit.entries.length
    const res = await client.post('/reset-password', { token, newPassword })
    const written = audit.entries.slice(from)
    expect(written.map((e) => e.action)).toEqual(['user.password.reset'])
    const { result, actor, organizationId, target, details } = written[0]!
    return { answer: [res.status, res.json?.code ?? null], result, actor, organizationId, target, details }
  }

  /** Commun à toute entrée : acteur inconnu, journal de l'instance (organisation nulle). */
  const unattributed = { actor: { userId: null, email: null }, organizationId: null }
  const sessionDetail = (session: string | null) => (session ? { sessionUserId: users[session] } : {})

  it('la session de l’autre compte porte bien une organisation active', async () => {
    expect((await (await browser('tiers')).get('/get-session')).json.session.activeOrganizationId).toBe(tiersOrg)
  })

  it.each([
    ['sans session', null],
    ['avec la session d’un autre compte', 'tiers'],
    ['avec une session du même compte', 'trace'],
  ])('réussie %s : la cible est le compte changé, l’acteur est inconnu, au journal de l’instance', async (_label, session) => {
    // Mot de passe connu avant d'ouvrir la session, quel que soit l'ordre des cas.
    expect((await reset(await browser(null), await receiveLink('trace'), PASSWORD)).answer).toEqual([200, null])
    const client = await browser(session)
    expect(await reset(client, await receiveLink('trace'))).toEqual({
      ...unattributed,
      answer: [200, null],
      result: 'success',
      target: { type: 'user', id: users.trace },
      details: sessionDetail(session),
    })
    await browser('trace', NEW_PASSWORD)
  })

  it.each([
    ['sans session', null],
    ['avec la session d’un autre compte', 'tiers'],
  ])('refusée %s : aucun compte désigné, et la même réponse pour tout lien qui ne vaut rien', async (_label, session) => {
    const client = await browser(session)
    const refusal = (error: string) => ({
      ...unattributed,
      answer: [400, error],
      result: 'failure',
      target: { type: 'user', id: null },
      details: { error, ...sessionDetail(session) },
    })
    const used = await receiveLink('trace')
    expect((await reset(await browser(null), used)).answer).toEqual([200, null])
    const expired = await receiveLink('trace')
    await pool.query(`update "verification" set "expiresAt" = now() - interval '1 minute' where "identifier" = $1`, [`reset-password:${expired}`])
    expect(await reset(client, randomBytes(12).toString('hex'))).toEqual(refusal('INVALID_TOKEN'))
    expect(await reset(client, used)).toEqual(refusal('INVALID_TOKEN'))
    expect(await reset(client, expired)).toEqual(refusal('INVALID_TOKEN'))
    // Lien valable, mot de passe refusé : rien n'a changé pour ce compte, l'entrée ne le désigne pas.
    expect(await reset(client, await receiveLink('trace'), TOO_SHORT)).toEqual(refusal('PASSWORD_TOO_SHORT'))
  })

  it('ni le jeton ni le lien ne sont écrits, au journal d’audit comme dans la sortie du serveur', async () => {
    const from = audit.entries.length
    const output = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined))
    try {
      const token = await receiveLink('trace')
      const client = await browser('tiers')
      expect((await reset(client, token)).result).toBe('success')
      expect((await reset(client, token)).result).toBe('failure')
      const written = inspect([audit.entries.slice(from), output.map((spy) => spy.mock.calls)], { depth: 10, maxStringLength: null, maxArrayLength: null })
      expect(written).toContain('user.password.reset')
      expect(written).not.toContain(token)
    } finally {
      for (const spy of output) spy.mockRestore()
    }
  })
})

describe('demande d’un lien', () => {
  it.each([
    ['fermée', null],
    ['ouverte', async () => true],
  ])('inscription libre %s : même réponse que l’adresse ait un compte ou non, sans attendre l’envoi', async (_label, publicMail) => {
    const held = heldMailer()
    const instance = authWith({ mailer: held, publicMail })
    const unknown = await askLink('inconnue', instance)
    expect(unknown.status).toBe(200)
    try {
      // L'envoi est bloqué : une réponse qui l'attendrait n'arriverait jamais (borne d'échec, pas une mesure).
      const known = await Promise.race([askLink('envoi', instance), new Promise<null>((resolve) => setTimeout(() => resolve(null), 5_000))])
      expect([known?.status, known?.json]).toEqual([unknown.status, unknown.json])
      expect(held.sent).toEqual([])
    } finally {
      held.release()
    }
    await vi.waitFor(() => expect(held.sent.map((m) => m.to)).toEqual([email('envoi')]))
  })

  it('envoi raté : même réponse, et l’échec est au journal du serveur', async () => {
    const instance = authWith({ mailer: failingMailer })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const unknown = await askLink('inconnue', instance)
      const known = await askLink('envoi', instance)
      expect([known.status, known.json]).toEqual([unknown.status, unknown.json])
      await vi.waitFor(() => expect(logged).toHaveBeenCalledWith('[courriel] envoi impossible (reset)', smtpDown))
    } finally {
      logged.mockRestore()
    }
  })

  it('lien demandé par un administrateur : le résultat réel de l’envoi est attendu et rendu', async () => {
    const held = heldMailer()
    let result: boolean | null = null
    const pending = sendPasswordResetLink(authWith({ mailer: held }), email('envoi'), new Headers()).then((sent) => (result = sent))
    await vi.waitFor(() => expect(held.started()).toBe(1))
    expect(result).toBeNull()
    held.release()
    expect(await pending).toBe(true)
    expect(await sendPasswordResetLink(authWith({ mailer: failingMailer }), email('envoi'), new Headers())).toBe(false)
  })
})
