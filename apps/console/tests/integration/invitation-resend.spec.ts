// Issue #501 : renvoyer une invitation, c'est la refaire par `invite-member` (Better Auth réel sur PostgreSQL) :
// - l'ancienne ligne, valable ou expirée, est close : une seule invitation en attente par adresse ;
// - l'option de renvoi de Better Auth n'est pas prise en charge ;
// - mêmes droits et même preuve d'identité que pour inviter, un refus ne touche pas l'invitation en place ;
// - une organisation n'agit jamais sur l'invitation d'une autre à la même adresse ;
// - courriels d'invitation bornés par adresse et par organisation, sans perdre l'invitation en cours.
import { randomBytes } from 'node:crypto'

import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryAuditSink } from '../../server/lib/audit'
import { createAuth, INVITATION_MAIL_LIMIT, INVITATION_TTL_SECONDS, type Auth } from '../../server/lib/auth'
import { createPool } from '../../server/lib/db'
import { findPendingInvitation } from '../../server/lib/console-queries'
import { createMemoryMailer, type Mailer } from '../../server/lib/mailer'
import { migrate } from '../../server/scripts/migrate'
import { BASE_URL, Client } from './helpers'

const RUN = randomBytes(4).toString('hex')
const PASSWORD = `Inv-${randomBytes(9).toString('base64url')}!7`

let pool: pg.Pool
let auth: Auth
const memory = createMemoryMailer()
/** Expéditeur réglable : panne de l'envoi, ou instance qui n'en a pas. */
let outage: 'none' | 'smtp' | 'unconfigured' | 'held' = 'none'
/** Envois retenus (`held`) : chacun attend d'être refusé. */
const held: (() => void)[] = []
const mailer: Mailer & { sent: typeof memory.sent } = {
  sent: memory.sent,
  get delivers() {
    return outage === 'unconfigured' ? (false as const) : undefined
  },
  async send(message) {
    if (outage === 'smtp') throw new Error('SMTP injoignable')
    if (outage === 'held') await new Promise<void>((_, reject) => held.push(() => reject(new Error('SMTP injoignable'))))
    if (outage === 'none') await memory.send(message)
  },
}
const audit = createMemoryAuditSink()
const users: Record<string, string> = {}
const clients: Record<string, Client> = {}
const orgs: Record<'one' | 'two', string> = { one: '', two: '' }
const email = (key: string) => `${key}-${RUN}@renvoi.example`
let counter = 0
let address = ''

interface Row { id: string; role: string; status: string; expiresAt: Date }
async function rows(organizationId: string, to = address): Promise<Row[]> {
  return (await pool.query<Row>(`select "id", "role", "status", "expiresAt" from "invitation" where "organizationId" = $1 and "email" = $2 order by "createdAt", "id"`, [organizationId, to])).rows
}
const pendingRows = async (organizationId: string) => (await rows(organizationId)).filter((r) => r.status === 'pending')
const invite = (who: string, role: unknown, organizationId: string, extra: Record<string, unknown> = {}) =>
  (clients[who] as Client).post('/organization/invite-member', { email: address, role, organizationId, ...extra })
const mailsTo = (to: string) => mailer.sent.filter((m) => m.to === to)
const lastInvite = () => [...audit.entries].reverse().find((e) => e.action === 'member.invite')

/** Invitation envoyée puis vieillie de huit jours. */
async function expired(who: string, role: string, organizationId: string): Promise<Row> {
  const res = await invite(who, role, organizationId)
  if (res.status !== 200) throw new Error(`invitation : ${res.status} ${JSON.stringify(res.json)}`)
  await pool.query(`update "invitation" set "expiresAt" = now() - interval '1 day', "createdAt" = now() - interval '8 days' where "id" = $1`, [res.json.id])
  return (await rows(organizationId)).find((r) => r.id === res.json.id) as Row
}

beforeAll(async () => {
  const url = process.env.DATABASE_URL as string
  await migrate(url)
  pool = createPool(url, 4)
  const config = { baseUrl: BASE_URL, secret: randomBytes(32).toString('base64url'), jwtIssuer: BASE_URL, jwtAudience: 'rmm-server', production: false }
  auth = createAuth({ config, pool, mailer, audit })
  const ctx = await auth.$context
  for (const key of ['owner', 'admin', 'tech', 'viewer', 'stale', 'owner2']) {
    const created = await ctx.internalAdapter.createUser({ email: email(key), name: `${key} ${RUN}`, emailVerified: true, role: 'user' }, { method: 'admin' })
    await ctx.internalAdapter.linkAccount({ userId: created.id, providerId: 'credential', accountId: created.id, password: await ctx.password.hash(PASSWORD) })
    users[key] = created.id
  }
  const create = async (slug: string, owner: string) => {
    const org = await auth.api.createOrganization({ body: { name: `Organisation ${slug} ${RUN}`, slug: `${slug}-${RUN}`, userId: users[owner], metadata: { rmm: { kind: 'client' } } } })
    if (!org) throw new Error(`organisation ${slug} non créée`)
    return org.id
  }
  orgs.one = await create('renvoi-1', 'owner')
  orgs.two = await create('renvoi-2', 'owner2')
  for (const [key, role] of [['admin', 'admin'], ['stale', 'owner'], ['tech', 'technician'], ['viewer', 'viewer']] as const) {
    await auth.api.addMember({ body: { userId: users[key] as string, role, organizationId: orgs.one } })
  }
  for (const key of Object.keys(users)) {
    const client = new Client(auth)
    await client.signIn(email(key), PASSWORD)
    clients[key] = client
  }
  // Connexion trop ancienne pour inviter un administrateur ou un propriétaire.
  await pool.query(`update "session" set "createdAt" = now() - interval '1 hour', "stepUpAt" = null where "userId" = $1`, [users.stale])
})

beforeEach(() => {
  outage = 'none'
  counter += 1
  address = email(`invite-${counter}`)
})

afterAll(async () => {
  if (!pool) return
  const orgIds = Object.values(orgs)
  const userIds = Object.values(users)
  await pool.query(`delete from "invitation" where "organizationId" = any($1)`, [orgIds])
  await pool.query(`delete from "member" where "organizationId" = any($1)`, [orgIds])
  await pool.query(`delete from "organization" where "id" = any($1)`, [orgIds])
  await pool.query(`delete from "session" where "userId" = any($1)`, [userIds])
  await pool.query(`delete from "account" where "userId" = any($1)`, [userIds])
  await pool.query(`delete from "user" where "id" = any($1)`, [userIds])
  await pool.end()
})

describe('renvoyer une invitation', () => {
  it('expirée : l’ancienne est close, une seule reste en attente, avec le rôle d’origine et une date neuve', async () => {
    const old = await expired('owner', 'technician', orgs.one)
    const before = Date.now()
    const res = await invite('owner', old.role, orgs.one)
    expect(res.status, JSON.stringify(res.json)).toBe(200)

    const all = await rows(orgs.one)
    expect(all.map((r) => [r.id, r.status])).toEqual([[old.id, 'canceled'], [res.json.id, 'pending']])
    expect(all[1]?.role).toBe('technician')
    const lifetime = (all[1] as Row).expiresAt.getTime() - before
    expect(Math.abs(lifetime - INVITATION_TTL_SECONDS * 1000)).toBeLessThan(60_000)
    expect(mailsTo(address)).toHaveLength(2)
    expect(mailsTo(address)[1]?.text).toContain(`${BASE_URL}/invitation/${res.json.id}?k=`)
    expect(lastInvite()).toMatchObject({ result: 'success', actor: { userId: users.owner }, organizationId: orgs.one, target: { type: 'invitation', id: res.json.id }, details: { email: address, role: 'technician' } })
  })

  it('encore valable : remplacée elle aussi', async () => {
    const first = await invite('admin', 'viewer', orgs.one)
    const second = await invite('admin', 'viewer', orgs.one)
    expect([first.status, second.status]).toEqual([200, 200])
    expect((await pendingRows(orgs.one)).map((r) => r.id)).toEqual([second.json.id])
  })

  it('option de renvoi de Better Auth : non prise en charge, rien n’est modifié ni envoyé', async () => {
    const first = await invite('owner', 'viewer', orgs.one)
    expect(first.status).toBe(200)
    const [before] = await rows(orgs.one)
    for (const resend of [true, false]) {
      const res = await invite('owner', 'viewer', orgs.one, { resend })
      expect([res.status, res.json?.code]).toEqual([400, 'INVITATION_OPTION_UNSUPPORTED'])
    }
    expect(await rows(orgs.one)).toEqual([before])
    expect(mailsTo(address)).toHaveLength(1)
    expect(lastInvite()).toMatchObject({ result: 'failure', details: { error: 'INVITATION_OPTION_UNSUPPORTED' } })
  })
})

describe('droits', () => {
  it.each(['tech', 'viewer'])('%s : refusé, l’invitation expirée reste telle quelle', async (who) => {
    const old = await expired('owner', 'viewer', orgs.one)
    const res = await invite(who, 'viewer', orgs.one)
    expect(res.status).toBe(403)
    expect(await rows(orgs.one)).toEqual([old])
    expect(mailsTo(address)).toHaveLength(1)
    expect(lastInvite()).toMatchObject({ result: 'denied', actor: { userId: users[who] } })
  })

  it('un administrateur ne renvoie pas l’invitation d’un propriétaire', async () => {
    const old = await expired('owner', 'owner', orgs.one)
    const res = await invite('admin', 'owner', orgs.one)
    expect([res.status, res.json?.code]).toEqual([403, 'ONLY_OWNER_MANAGES_OWNERS'])
    expect(await rows(orgs.one)).toEqual([old])
  })

  it('administrateur ou propriétaire : preuve d’identité récente, comme pour inviter', async () => {
    const old = await expired('owner', 'admin', orgs.one)
    const res = await invite('stale', 'admin', orgs.one)
    expect([res.status, res.json?.code]).toEqual([403, 'REAUTH_REQUIRED'])
    expect(await rows(orgs.one)).toEqual([old])
    expect(mailsTo(address)).toHaveLength(1)
  })
})

describe('cloisonnement', () => {
  it('même adresse invitée par deux organisations : chacune ne clôt que la sienne', async () => {
    const theirs = await expired('owner2', 'admin', orgs.two)
    const ours = await expired('owner', 'viewer', orgs.one)
    expect((await invite('owner', 'viewer', orgs.one)).status).toBe(200)
    expect(await rows(orgs.two)).toEqual([theirs])
    expect((await rows(orgs.one)).find((r) => r.id === ours.id)?.status).toBe('canceled')
  })

  it('renvoyer dans une organisation qui n’est pas l’active : refusé', async () => {
    const theirs = await expired('owner2', 'viewer', orgs.two)
    const res = await invite('owner', 'viewer', orgs.two)
    expect([res.status, res.json?.code]).toEqual([403, 'ORGANIZATION_NOT_ACTIVE'])
    expect(await rows(orgs.two)).toEqual([theirs])
  })
})

describe('débit des courriels', () => {
  it('au-delà de la limite : 429, aucun courriel, l’invitation en cours reste valable ; une autre organisation n’est pas bloquée', async () => {
    // Les refus d'un technicien n'usent pas les envois de l'organisation.
    for (let i = 0; i < INVITATION_MAIL_LIMIT.max; i++) expect((await invite('tech', 'viewer', orgs.one)).status).toBe(403)
    let last = ''
    for (let i = 0; i < INVITATION_MAIL_LIMIT.max; i++) {
      const res = await invite('owner', 'viewer', orgs.one)
      expect(res.status, JSON.stringify(res.json)).toBe(200)
      last = res.json.id
    }
    const before = await rows(orgs.one)
    for (const to of [address, address.toUpperCase()]) {
      const res = await (clients.admin as Client).post('/organization/invite-member', { email: to, role: 'viewer', organizationId: orgs.one })
      expect([res.status, res.json?.code], to).toEqual([429, 'INVITATION_RATE_LIMITED'])
    }
    expect(await rows(orgs.one)).toEqual(before)
    expect((await pendingRows(orgs.one)).map((r) => r.id)).toEqual([last])
    expect(mailsTo(address)).toHaveLength(INVITATION_MAIL_LIMIT.max)
    expect(lastInvite()).toMatchObject({ result: 'failure', details: { error: 'INVITATION_RATE_LIMITED' } })

    expect((await invite('owner2', 'viewer', orgs.two)).status).toBe(200)
  })
})

describe('adresse', () => {
  it('invalide : le refus de Better Auth, jamais compté', async () => {
    const post = (email: string) => (clients.owner as Client).post('/organization/invite-member', { email, role: 'viewer', organizationId: orgs.one })
    for (let i = 0; i <= INVITATION_MAIL_LIMIT.max; i++) {
      const res = await post(`invalide-${RUN}@exemple`)
      expect([res.status, res.json?.code], `essai ${i + 1}`).toEqual([400, 'INVALID_EMAIL'])
    }
  })

  it('au-delà de 254 caractères : refusée, rien n’est créé ni envoyé', async () => {
    address = `${'a'.repeat(244)}@exemple.fr`
    const sent = mailer.sent.length
    const res = await invite('owner', 'viewer', orgs.one)
    expect([res.status, res.json?.code]).toEqual([400, 'INVALID_EMAIL'])
    expect(await rows(orgs.one)).toEqual([])
    expect(mailer.sent).toHaveLength(sent)
  })
})

describe('courriel non parti', () => {
  it.each(['smtp', 'unconfigured'] as const)('%s : la réponse et le journal le disent, l’invitation reste ; un envoi réussi ne dit rien', async (kind) => {
    outage = kind
    for (const _attempt of ['première invitation', 'renvoi']) {
      const res = await invite('owner', 'viewer', orgs.one)
      expect(res.status, JSON.stringify(res.json)).toBe(200)
      expect(res.json).toMatchObject({ email: address, role: 'viewer', status: 'pending', mailSent: false })
      expect((await pendingRows(orgs.one)).map((r) => r.id)).toEqual([res.json.id])
      expect(lastInvite()).toMatchObject({ result: 'success', target: { id: res.json.id }, details: { notified: 'false' } })
    }
    expect(mailsTo(address)).toHaveLength(0)
    outage = 'none'
    const res = await invite('owner', 'viewer', orgs.one)
    expect(res.status).toBe(200)
    expect(res.json).not.toHaveProperty('mailSent')
    expect(lastInvite()?.details).not.toHaveProperty('notified')
    expect(mailsTo(address)).toHaveLength(1)
  })
})

describe('courriel non parti et débit (#520)', () => {
  const max = INVITATION_MAIL_LIMIT.max
  const statuses = async (n: number) => {
    const all: number[] = []
    for (let i = 0; i < n; i++) all.push((await invite('owner', 'viewer', orgs.one)).status)
    return all
  }

  it.each(['smtp', 'unconfigured'] as const)('%s : la place est rendue, le renvoi passe au rétablissement', async (kind) => {
    outage = kind
    expect(await statuses(max + 1)).toEqual(Array(max + 1).fill(200))
    outage = 'none'
    expect(await statuses(max + 1)).toEqual([...Array(max).fill(200), 429])
    expect(mailsTo(address)).toHaveLength(max)
  })

  it('seule la place du courriel non parti est rendue', async () => {
    expect(await statuses(max - 1)).toEqual(Array(max - 1).fill(200))
    outage = 'smtp'
    expect(await statuses(2)).toEqual([200, 200])
    outage = 'none'
    expect(await statuses(2)).toEqual([200, 429])
    expect(mailsTo(address)).toHaveLength(max)
  })

  it('demande refusée avant tout envoi : sa place est rendue', async () => {
    address = email('tech') // déjà membre : refusé par Better Auth, après le décompte
    const sent = mailer.sent.length
    expect(await statuses(max + 1)).toEqual(Array(max + 1).fill(400))
    expect(mailer.sent).toHaveLength(sent)
  })

  it('erreur de base avant tout envoi : sa place est rendue', async () => {
    const name = `refus_${RUN}`
    await pool.query(`create function ${name}() returns trigger language plpgsql as $$ begin raise exception 'écriture refusée'; end $$`)
    await pool.query(`create trigger ${name} before insert on "invitation" for each row when (new."email" = '${address}') execute function ${name}()`)
    try {
      expect(await statuses(max + 1)).toEqual(Array(max + 1).fill(500))
    } finally {
      await pool.query(`drop trigger ${name} on "invitation"`)
      await pool.query(`drop function ${name}()`)
    }
    expect(await statuses(max + 1)).toEqual([...Array(max).fill(200), 429])
  })

  it('demandes en parallèle : jamais plus d’envois en cours que la limite, les places reviennent ensuite', async () => {
    outage = 'held'
    const sending = Array.from({ length: max }, () => invite('owner', 'viewer', orgs.one))
    await vi.waitFor(() => expect(held).toHaveLength(max), { timeout: 10_000 })
    expect((await invite('admin', 'viewer', orgs.one)).status).toBe(429)
    for (const fail of held.splice(0)) fail()
    await Promise.all(sending)
    outage = 'none'
    expect((await invite('owner', 'viewer', orgs.one)).status).toBe(200)
  })
})

describe('acceptation dont la réponse s’est perdue', () => {
  it('le nouvel essai est refusé, mais l’organisation de l’invitation figure dans celles de la personne', async () => {
    address = email('viewer')
    const invited = await invite('owner2', 'viewer', orgs.two)
    expect(invited.status, JSON.stringify(invited.json)).toBe(200)
    const info = await findPendingInvitation(pool, invited.json.id)
    expect(info?.organizationId).toBe(orgs.two)
    const guest = clients.viewer as Client
    const accept = () => guest.post('/organization/accept-invitation', { invitationId: invited.json.id })
    const ids = async () => ((await guest.get('/organization/list')).json as { id: string }[]).map((o) => o.id)
    expect(await ids()).not.toContain(orgs.two)
    expect((await accept()).status).toBe(200)
    const again = await accept()
    expect([again.status, again.json?.code]).toEqual([400, 'INVITATION_NOT_FOUND'])
    expect(await ids()).toContain(orgs.two)
    expect((await guest.post('/organization/set-active', { organizationId: orgs.two })).status).toBe(200)
  })
})
