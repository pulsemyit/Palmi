// Nom et image d'un compte, contrôlés par le serveur sur chaque route de Better Auth qui les écrit : réglages
// (`/update-user`), inscription par invitation (`/sign-up/email`), administration de l'instance
// (`/admin/create-user`, `/admin/update-user`). L'inscription libre et la CLI ont leurs cas dans signup.spec.ts
// et cli.spec.ts. Un compte dont le nom enregistré ne respecte plus la règle garde l'usage de la console.
// Better Auth réel sur PostgreSQL ; la base est relue après chaque refus.
import { randomBytes } from 'node:crypto'

import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createMemoryAuditSink } from '../../server/lib/audit'
import { createAuth, type Auth } from '../../server/lib/auth'
import { listOrganizationMembers } from '../../server/lib/console-queries'
import { createPool } from '../../server/lib/db'
import { createMemoryMailer } from '../../server/lib/mailer'
import { migrate } from '../../server/scripts/migrate'
import { BASE_URL, Client, totp } from './helpers'

const RUN = randomBytes(4).toString('hex')
const DOMAIN = `nom-${RUN}.example`
const PASSWORD = `Nom-${randomBytes(9).toString('base64url')}!3`
const config = { baseUrl: BASE_URL, secret: randomBytes(32).toString('base64url'), jwtIssuer: BASE_URL, jwtAudience: 'rmm-server', production: false }
const email = (key: string) => `${key}@${DOMAIN}`

let pool: pg.Pool
let auth: Auth
let organizationId = ''
const mailer = createMemoryMailer()
const audit = createMemoryAuditSink()
const users: Record<string, string> = {}
/** Clés JWKS des autres suites (chiffrées avec LEUR secret), mises de côté puis remises. */
let savedJwks: unknown[] = []

async function ensureUser(key: string, role = 'user'): Promise<string> {
  const ctx = await auth.$context
  const created = await ctx.internalAdapter.createUser({ email: email(key), name: key, emailVerified: true, role }, { method: 'admin' })
  await ctx.internalAdapter.linkAccount({ userId: created.id, providerId: 'credential', accountId: created.id, password: await ctx.password.hash(PASSWORD) })
  users[key] = created.id
  return created.id
}

async function signedIn(key: string, password = PASSWORD): Promise<Client> {
  const client = new Client(auth)
  await client.signIn(email(key), password)
  return client
}

async function stored(key: string): Promise<{ name: string; image: string | null } | undefined> {
  return (await pool.query<{ name: string; image: string | null }>(`select "name", "image" from "user" where "email" = $1`, [email(key)])).rows[0]
}

/** Invitation envoyée par le propriétaire : identifiant et clé du lien reçu par courriel. */
async function invited(owner: Client, key: string): Promise<{ invitationId: string; invitationKey: string }> {
  const invite = await owner.post('/organization/invite-member', { email: email(key), role: 'viewer', organizationId })
  expect(invite.status, JSON.stringify(invite.json)).toBe(200)
  const link = mailer.sent.findLast((m) => m.to === email(key))?.text.match(/\/invitation\/([^?\s]+)\?k=([A-Za-z0-9_-]+)/)
  return { invitationId: link?.[1] ?? '', invitationKey: link?.[2] ?? '' }
}

beforeAll(async () => {
  const url = process.env.DATABASE_URL as string
  await migrate(url)
  pool = createPool(url, 4)
  savedJwks = (await pool.query(`select * from "jwks"`)).rows
  await pool.query(`delete from "jwks"`)
  auth = createAuth({ config, pool, mailer, audit })
  await ensureUser('instance', 'admin')
  await ensureUser('proprietaire')
  await ensureUser('membre')
  await ensureUser('ancien')
  const created = await auth.api.createOrganization({ body: { name: `Noms ${RUN}`, slug: `noms-${RUN}`, userId: users.proprietaire as string } })
  if (!created) throw new Error('organisation non créée')
  organizationId = created.id
  await auth.api.addMember({ body: { userId: users.membre as string, role: 'technician', organizationId } })
  await auth.api.addMember({ body: { userId: users.ancien as string, role: 'owner', organizationId } })
})

afterAll(async () => {
  if (!pool) return
  const ids = (await pool.query<{ id: string }>(`select "id" from "user" where "email" like $1`, [`%@${DOMAIN}`])).rows.map((r) => r.id)
  await pool.query(`delete from "member" where "organizationId" = $1 or "userId" = any($2)`, [organizationId, ids])
  await pool.query(`delete from "invitation" where "organizationId" = $1`, [organizationId])
  await pool.query(`delete from "organization" where "id" = $1`, [organizationId])
  for (const table of ['session', 'account', 'twoFactor']) await pool.query(`delete from "${table}" where "userId" = any($1)`, [ids])
  await pool.query(`delete from "user" where "id" = any($1)`, [ids])
  await pool.query(`delete from "jwks"`)
  await pool.query(`insert into "jwks" select * from json_populate_recordset(null::"jwks", $1::json)`, [JSON.stringify(savedJwks)])
  await pool.end()
})

const REFUSED: [label: string, value: unknown, code: string][] = [
  ['vide', '', 'PERSON_NAME_REQUIRED'],
  ['espaces', '     ', 'PERSON_NAME_REQUIRED'],
  ['espaces sans largeur', '\u200B\u200B', 'PERSON_NAME_REQUIRED'],
  ['null', null, 'PERSON_NAME_REQUIRED'],
  ['nombre', 42, 'PERSON_NAME_INVALID'],
  ['objet', { a: 1 }, 'PERSON_NAME_INVALID'],
  ['tableau', ['a'], 'PERSON_NAME_INVALID'],
  ['booléen', true, 'PERSON_NAME_INVALID'],
  ['101 caractères', 'x'.repeat(101), 'PERSON_NAME_TOO_LONG'],
  ['255 caractères', 'x'.repeat(255), 'PERSON_NAME_TOO_LONG'],
  ['2 000 caractères', 'x'.repeat(2000), 'PERSON_NAME_TOO_LONG'],
  ['10 000 caractères', 'x'.repeat(10_000), 'PERSON_NAME_TOO_LONG'],
  ['retour à la ligne', 'Alix\nEssai', 'PERSON_NAME_INVALID'],
  ['séparateur de ligne', 'Alix\u2028Essai', 'PERSON_NAME_INVALID'],
  ['caractère nul', 'Alix\u0000', 'PERSON_NAME_INVALID'],
  ['inversion du sens (RLO)', 'Alix \u202Eissa', 'PERSON_NAME_INVALID'],
  ['isolat de sens (RLI)', 'Alix \u2067issa', 'PERSON_NAME_INVALID'],
]

describe('nom, dans les réglages (/update-user)', () => {
  let client: Client
  beforeAll(async () => {
    client = await signedIn('membre')
  })

  it.each(REFUSED)('refusé, base inchangée : %s', async (_label, name, code) => {
    const before = await stored('membre')
    const res = await client.post('/update-user', { name })
    expect([res.status, res.json?.code, (await stored('membre'))?.name]).toEqual([400, code, before?.name])
  })

  it.each([
    ['espaces autour retirés', '  Alix  ', 'Alix'],
    ['accents et apostrophe', 'Zoé-Noëlle D’Œuvre', 'Zoé-Noëlle D’Œuvre'],
    ['émoji composé et arabe', '👩‍💻 ليلى', '👩‍💻 ليلى'],
    ['balises, gardées en texte', '<b>Zoé</b>', '<b>Zoé</b>'],
    ['100 caractères', 'x'.repeat(100), 'x'.repeat(100)],
  ])('accepté : %s', async (_label, name, expected) => {
    const res = await client.post('/update-user', { name })
    expect([res.status, (await stored('membre'))?.name]).toEqual([200, expected])
    expect((await client.get('/get-session')).json.user.name).toBe(expected)
  })
})

describe('nom, sur les autres routes de Better Auth', () => {
  const SAMPLES = REFUSED.filter(([label]) => ['espaces', '101 caractères', 'retour à la ligne', 'inversion du sens (RLO)'].includes(label))

  it('inscription par invitation : refusé sans créer le compte, puis accepté avec la même invitation', async () => {
    const link = await invited(await signedIn('proprietaire'), 'invite')
    const signUp = (name: unknown) => new Client(auth).post('/sign-up/email', { email: email('invite'), password: PASSWORD, name, ...link })
    for (const [label, name, code] of SAMPLES) {
      const res = await signUp(name)
      expect([res.status, res.json?.code, await stored('invite')], label).toEqual([400, code, undefined])
    }
    expect((await signUp(' Nouveau Venu ')).status).toBe(200)
    expect((await stored('invite'))?.name).toBe('Nouveau Venu')
  })

  it('administration de l’instance : création et modification d’un compte', async () => {
    const admin = await signedIn('instance')
    const create = (name: unknown) => admin.post('/admin/create-user', { email: email('cree'), password: PASSWORD, name, role: 'user' })
    const update = (name: unknown) => admin.post('/admin/update-user', { userId: users.membre, data: { name } })
    const before = (await stored('membre'))?.name
    for (const [label, name, code] of SAMPLES) {
      const created = await create(name)
      expect([created.status, created.json?.code, await stored('cree')], `création : ${label}`).toEqual([400, code, undefined])
      const updated = await update(name)
      expect([updated.status, updated.json?.code, (await stored('membre'))?.name], `modification : ${label}`).toEqual([400, code, before])
    }
    expect([(await create(' Compte Créé ')).status, (await stored('cree'))?.name]).toEqual([200, 'Compte Créé'])
    expect([(await update(' Membre Renommé ')).status, (await stored('membre'))?.name]).toEqual([200, 'Membre Renommé'])
  })
})

describe('image de profil : aucune valeur enregistrée', () => {
  const IMAGES = ['https://images.example/a.png', 'javascript:alert(1)', 'data:image/png;base64,AAAA', '', 42]

  it('réglages : refusée ; l’effacer reste possible', async () => {
    const client = await signedIn('membre')
    for (const image of IMAGES) {
      const res = await client.post('/update-user', { image })
      expect([res.status, res.json?.code, (await stored('membre'))?.image], String(image)).toEqual([400, 'PROFILE_IMAGE_REFUSED', null])
    }
    await pool.query(`update "user" set "image" = 'https://images.example/ancienne.png' where "id" = $1`, [users.membre])
    // Une image déjà enregistrée n'empêche pas de changer de nom.
    expect((await client.post('/update-user', { name: 'Membre' })).status).toBe(200)
    expect((await client.post('/update-user', { image: null })).status).toBe(200)
    expect(await stored('membre')).toEqual({ name: 'Membre', image: null })
  })

  it('invitation et administration de l’instance : refusée', async () => {
    const image = 'https://images.example/a.png'
    const link = await invited(await signedIn('proprietaire'), 'imagee')
    const signUp = await new Client(auth).post('/sign-up/email', { email: email('imagee'), password: PASSWORD, name: 'Imagée', image, ...link })
    expect([signUp.status, signUp.json?.code, await stored('imagee')]).toEqual([400, 'PROFILE_IMAGE_REFUSED', undefined])
    const admin = await signedIn('instance')
    const created = await admin.post('/admin/create-user', { email: email('imagee'), password: PASSWORD, name: 'Imagée', role: 'user', data: { image } })
    expect([created.status, created.json?.code, await stored('imagee')]).toEqual([400, 'PROFILE_IMAGE_REFUSED', undefined])
    const updated = await admin.post('/admin/update-user', { userId: users.membre, data: { image } })
    expect([updated.status, updated.json?.code, (await stored('membre'))?.image]).toEqual([400, 'PROFILE_IMAGE_REFUSED', null])
  })
})

describe('compte dont le nom déjà enregistré ne respecte pas la règle', () => {
  it.each([
    ['2 000 caractères', 'x'.repeat(2000)],
    ['vide', ''],
    ['retour à la ligne', 'Alix\nEssai'],
  ])('%s : connexion et console utilisables, nom jamais modifié d’office', async (_label, name) => {
    await pool.query(`update "user" set "name" = $2, "twoFactorEnabled" = false where "id" = $1`, [users.ancien, name])
    await pool.query(`delete from "twoFactor" where "userId" = $1`, [users.ancien])
    const kept = async () => expect((await stored('ancien'))?.name).toBe(name)

    const client = await signedIn('ancien')
    expect((await client.get('/get-session')).json.user.name).toBe(name)
    expect((await client.get('/token')).status).toBe(200)
    expect((await client.post('/organization/set-active', { organizationId })).status).toBe(200)
    expect((await listOrganizationMembers(pool, users.ancien as string, organizationId)).find((m) => m.userId === users.ancien)?.name).toBe(name)
    // Il invite (son nom est dans le courriel), et son compte reçoit les écritures qui ne portent pas le nom.
    await invited(client, `par-ancien-${name.length}`)
    const enabled = await client.post('/two-factor/enable', { password: PASSWORD })
    expect(enabled.status).toBe(200)
    const secret = new URL(enabled.json.totpURI).searchParams.get('secret') ?? ''
    expect((await client.post('/two-factor/verify-totp', { code: totp(secret) })).status).toBe(200)
    expect((await client.post('/two-factor/disable', { password: PASSWORD })).status).toBe(200)
    expect((await client.post('/change-password', { currentPassword: PASSWORD, newPassword: PASSWORD })).status).toBe(200)
    const admin = await signedIn('instance')
    for (const [path, body] of [
      ['/admin/set-role', { userId: users.ancien, role: 'user' }],
      ['/admin/ban-user', { userId: users.ancien }],
      ['/admin/unban-user', { userId: users.ancien }],
    ] as const) expect((await admin.post(path, body)).status, path).toBe(200)
    await kept()

    // Seul un nouveau nom est contrôlé : l'ancien, renvoyé tel quel, est refusé ; un nom conforme passe.
    const again = await signedIn('ancien')
    expect((await again.post('/update-user', { name })).status).toBe(400)
    await kept()
    expect((await again.post('/update-user', { name: 'Alix Essai' })).status).toBe(200)
    expect((await stored('ancien'))?.name).toBe('Alix Essai')
  })
})
