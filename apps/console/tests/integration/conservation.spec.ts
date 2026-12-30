// Conservation côté console (issue #234), sur PostgreSQL réel : résiliation par l'opérateur (organisation
// interne refusée, double résiliation refusée, annulation), organisation fermée à ses membres, puis
// suppression de l'organisation et des comptes qui n'appartiennent à aucune autre organisation, une fois
// les données du parc supprimées par rmm-server. La facturation (`subscription`, `billingEvent`, client
// Stripe) n'est jamais supprimée ; les comptes multi-organisations, administrateurs de l'instance et
// porteurs d'un client Stripe sont gardés. Mode test : rien n'est supprimé. Idempotence. Méta-test : chaque
// table Better Auth a un sort de conservation déclaré (AUTH_TABLE_FATES).
import { randomBytes, randomUUID } from 'node:crypto'

import { createApp, defineEventHandler, toWebHandler, toWebRequest } from 'h3'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createMemoryAuditSink } from '../../server/lib/audit'
import { createAuth, type Auth } from '../../server/lib/auth'
import { AUTH_TABLE_FATES, cancelContractEnd, ContractError, createClosedOrganizationReader, endContract, findContract, runConsoleRetention, type RetentionConfig } from '../../server/lib/conservation'
import { AUTH_SCHEMA, createPool } from '../../server/lib/db'
import { loadIpFilterConfig } from '../../server/lib/ip-filter'
import { createIpFilterHandler } from '../../server/lib/ip-filter-handler'
import { createMemoryMailer } from '../../server/lib/mailer'
import { migrate } from '../../server/scripts/migrate'
import { BASE_URL, Client, type WebHandler } from './helpers'
import { applyRmmMigrations } from './rmm-migrations'

const RUN = randomBytes(4).toString('hex')
const PASSWORD = `Conserv-${randomBytes(9).toString('base64url')}!3`
const CONFIG: RetentionConfig = { historyDays: 365, contractPurgeDays: 30, dryRun: false }

let pool: pg.Pool
let dataPool: pg.Pool
let auth: Auth
const audit = createMemoryAuditSink()
const mailer = createMemoryMailer()
const users: Record<string, string> = {}
const orgs: Record<string, string> = {}
const email = (key: string) => `${key}-${RUN}@conservation.example`
const deps = () => ({ authPool: pool, dataPool, audit })
const cli = { kind: 'system' as const, system: 'cli' }

async function ensureUser(key: string, role = 'user'): Promise<string> {
  const ctx = await auth.$context
  const created = await ctx.internalAdapter.createUser({ email: email(key), name: key, emailVerified: true, role }, { method: 'admin' })
  await ctx.internalAdapter.linkAccount({ userId: created.id, providerId: 'credential', accountId: created.id, password: await ctx.password.hash(PASSWORD) })
  return created.id
}

async function count(sql: string, params: unknown[]): Promise<number> {
  const res = await pool.query<{ n: string }>(`select count(*) as n from ${sql}`, params)
  return Number(res.rows[0]?.n ?? 0)
}

/** Empreinte du contenu de chaque table du schéma `auth` et des fins de contrat : une ligne modifiée, ajoutée
 * ou supprimée change l'empreinte de sa table. */
async function fingerprint(): Promise<Record<string, string>> {
  const tables = await pool.query<{ t: string }>(`select tablename as t from pg_catalog.pg_tables where schemaname = $1 order by 1`, [AUTH_SCHEMA])
  const out: Record<string, string> = {}
  for (const { t } of tables.rows) {
    const res = await pool.query<{ h: string | null; n: string }>(`select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h, count(*) as n from "${t.replaceAll('"', '""')}" x`)
    out[t] = `${res.rows[0]?.n}:${res.rows[0]?.h}`
  }
  const contracts = await dataPool.query<{ h: string | null }>(`select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) as h from rmm.organization_contracts x`)
  out['rmm.organization_contracts'] = contracts.rows[0]?.h ?? ''
  return out
}

beforeAll(async () => {
  const url = process.env.DATABASE_URL as string
  await migrate(url)
  pool = createPool(url, 4)
  dataPool = new pg.Pool({ connectionString: url, max: 2 })
  await applyRmmMigrations(dataPool)
  const config = { baseUrl: BASE_URL, secret: randomBytes(32).toString('base64url'), jwtIssuer: BASE_URL, jwtAudience: 'rmm-server', production: false }
  auth = createAuth({ config, pool, dataPool, mailer, audit: createMemoryAuditSink() })

  users.owner = await ensureUser('owner')
  users.shared = await ensureUser('shared')
  users.instanceAdmin = await ensureUser('instance-admin', 'admin')
  users.payer = await ensureUser('payer')
  users.other = await ensureUser('other')
  users.guest = await ensureUser('guest')
  const create = async (slug: string, owner: string, metadata: Record<string, unknown>) => {
    const org = await auth.api.createOrganization({ body: { name: slug, slug, userId: users[owner], metadata } })
    if (!org) throw new Error(`organisation ${slug} non créée`)
    return org.id
  }
  orgs.x = await create(`resiliee-${RUN}`, 'owner', { rmm: { kind: 'client' } })
  orgs.y = await create(`gardee-${RUN}`, 'other', { rmm: { kind: 'client' } })
  orgs.i = await create(`interne-c-${RUN}`, 'other', { rmm: { kind: 'internal', billing: 'free' } })
  orgs.z = await create(`invitations-${RUN}`, 'other', { rmm: { kind: 'client' } })
  await auth.api.addMember({ body: { userId: users.guest as string, role: 'viewer', organizationId: orgs.y as string } })
  for (const key of ['shared', 'instanceAdmin', 'payer']) await auth.api.addMember({ body: { userId: users[key] as string, role: 'admin', organizationId: orgs.x as string } })
  await auth.api.addMember({ body: { userId: users.shared as string, role: 'technician', organizationId: orgs.y as string } })
  await pool.query(`update "organization" set "stripeCustomerId" = $2 where "id" = $1`, [orgs.x, `cus_x_${RUN}`])
  await pool.query(`update "user" set "stripeCustomerId" = $2 where "id" = $1`, [users.payer, `cus_payer_${RUN}`])
  await pool.query(
    `insert into "subscription" ("id", "plan", "referenceId", "stripeCustomerId", "stripeSubscriptionId", "status", "seats", "cancelAtPeriodEnd")
     values ($1, 'standard', $2, $3, $4, 'canceled', 2, false)`,
    [`sub-${RUN}`, orgs.x, `cus_x_${RUN}`, `sub_stripe_${RUN}`],
  )
  await pool.query(`insert into "billingEvent" ("id", "type", "receivedAt") values ($1, 'invoice.paid', now())`, [`evt_${RUN}`])
  // Contrat signé de l'organisation résiliée (issue #253) : l'archive doit lui SURVIVRE.
  await pool.query(
    `insert into "structureContractArchive" ("id", "onboardingId", "organizationId", "siren", "companyName", "signedPdf", "signedSha256", "auditPdf", "auditSha256", "createdAt")
     values ($1, $2, $3, '552032534', 'Résiliée', 'JVBERi0=', 'aa', 'JVBERi0=', 'bb', now())`,
    [`arc_${RUN}`, `onb_${RUN}`, orgs.x],
  )
})

afterAll(async () => {
  if (pool) {
    const orgIds = Object.values(orgs)
    const userIds = Object.values(users)
    await pool.query(`delete from "structureContractArchive" where "id" = $1`, [`arc_${RUN}`])
    await pool.query(`delete from "subscription" where "id" = $1`, [`sub-${RUN}`])
    await pool.query(`delete from "billingEvent" where "id" = $1`, [`evt_${RUN}`])
    await pool.query(`delete from "invitation" where "organizationId" = any($1)`, [orgIds])
    await pool.query(`delete from "member" where "organizationId" = any($1) or "userId" = any($2)`, [orgIds, userIds])
    await pool.query(`delete from "organization" where "id" = any($1)`, [orgIds])
    await pool.query(`delete from "session" where "userId" = any($1)`, [userIds])
    await pool.query(`delete from "account" where "userId" = any($1)`, [userIds])
    await pool.query(`delete from "user" where "id" = any($1)`, [userIds])
    await pool.end()
  }
  if (dataPool) {
    await dataPool.query(`delete from rmm.organization_contracts where organization_id = any($1)`, [Object.values(orgs)])
    await dataPool.end()
  }
})

describe('chaque table Better Auth a une durée de conservation', () => {
  it('AUTH_TABLE_FATES couvre exactement les tables du schéma auth (garde-fou : liste d’attente, formulaires…)', async () => {
    const res = await pool.query<{ t: string }>(`select tablename as t from pg_catalog.pg_tables where schemaname = $1 order by 1`, [AUTH_SCHEMA])
    expect(res.rows.map((r) => r.t).sort()).toEqual(Object.keys(AUTH_TABLE_FATES).sort())
  })
})

describe('résiliation par l’opérateur de l’instance', () => {
  it('l’organisation interne ne se résilie pas', async () => {
    await expect(endContract(deps(), { organizationId: orgs.i as string, actor: cli, purgeDays: 30 })).rejects.toMatchObject({ code: 'INTERNAL_ORGANIZATION' })
  })

  it('résiliée : fermée tout de suite, échéance à J+30, auditée ; deux fois : refusé ; annulable', async () => {
    const now = new Date()
    const contract = await endContract(deps(), { organizationId: orgs.x as string, actor: cli, purgeDays: 30, reason: 'test', now })
    expect(contract.purgeDueAt.getTime() - contract.endedAt.getTime()).toBe(30 * 86_400_000)
    expect(contract.endedBy).toBe('system:cli')
    expect(audit.entries.at(-1)).toMatchObject({ action: 'organization.contract_ended', organizationId: null, target: { type: 'organization', id: orgs.x } })
    const reader = createClosedOrganizationReader(dataPool)
    expect(await reader.isClosed(orgs.x as string)).toBe(true)
    expect(await reader.isClosed(orgs.y as string)).toBe(false)
    await expect(endContract(deps(), { organizationId: orgs.x as string, actor: cli, purgeDays: 30 })).rejects.toBeInstanceOf(ContractError)

    await cancelContractEnd(deps(), { organizationId: orgs.x as string, actor: cli })
    expect(await reader.isClosed(orgs.x as string)).toBe(false)
    expect(audit.entries.at(-1)?.action).toBe('organization.contract_end_cancelled')
    await expect(cancelContractEnd(deps(), { organizationId: orgs.x as string, actor: cli })).rejects.toMatchObject({ code: 'NOT_ENDED' })

    await endContract(deps(), { organizationId: orgs.x as string, actor: cli, purgeDays: 30 })
  })

  it('un membre ne peut plus rendre active l’organisation résiliée ; l’autre reste ouverte', async () => {
    const shared = new Client(auth)
    await shared.signIn(email('shared'), PASSWORD)
    const refused = await shared.post('/organization/set-active', { organizationId: orgs.x })
    expect(refused.status).toBe(403)
    expect(refused.json.code).toBe('ORGANIZATION_CLOSED')
    expect((await shared.post('/organization/set-active', { organizationId: orgs.y })).status).toBe(200)
  })
})

describe('invitations d’une organisation résiliée (#307)', () => {
  const statuses = async () => (await pool.query<{ status: string }>(`select "status" from "invitation" where "organizationId" = $1`, [orgs.z])).rows.map((r) => r.status)
  const activeOf = async (userId: string) => (await pool.query<{ a: string | null }>(`select "activeOrganizationId" as a from "session" where "userId" = $1`, [userId])).rows.map((r) => r.a)
  const members = () => count(`"member" where "organizationId" = $1`, [orgs.z])
  let owner: Client

  /** Invitation envoyée par le propriétaire de Z : identifiant et clé du lien reçu par courriel. */
  async function invite(key: string): Promise<{ invitationId: string; invitationKey: string }> {
    const res = await owner.post('/organization/invite-member', { email: email(key), role: 'viewer', organizationId: orgs.z })
    expect(res.status, JSON.stringify(res.json)).toBe(200)
    const link = mailer.sent.findLast((m) => m.to === email(key))?.text.match(/\/invitation\/([^?\s]+)\?k=([A-Za-z0-9_-]+)/)
    return { invitationId: link?.[1] ?? '', invitationKey: link?.[2] ?? '' }
  }

  beforeAll(async () => {
    owner = new Client(auth)
    await owner.signIn(email('other'), PASSWORD)
    expect((await owner.post('/organization/set-active', { organizationId: orgs.z })).status).toBe(200)
  })

  it('la résiliation annule les invitations en attente, son annulation ne les rétablit pas', async () => {
    const { invitationId } = await invite('guest')
    await endContract(deps(), { organizationId: orgs.z as string, actor: cli, purgeDays: 30 })
    expect(await statuses()).toEqual(['canceled'])
    expect(audit.entries.at(-1)).toMatchObject({ action: 'organization.contract_ended', details: { invitationsCanceled: '1' } })

    await cancelContractEnd(deps(), { organizationId: orgs.z as string, actor: cli })
    expect(await statuses()).toEqual(['canceled'])
    const guest = new Client(auth)
    await guest.signIn(email('guest'), PASSWORD)
    expect((await guest.post('/organization/accept-invitation', { invitationId })).status).toBe(400)
    expect(await members()).toBe(1)
  })

  /** Résilie Z en laissant l'invitation en attente, comme une résiliation faite avant que celle-ci ne les annule. */
  async function endKeepingPending(invitationId: string): Promise<void> {
    await endContract(deps(), { organizationId: orgs.z as string, actor: cli, purgeDays: 30 })
    await pool.query(`update "invitation" set "status" = 'pending' where "id" = $1`, [invitationId])
  }

  it('invitation restée en attente : acceptation refusée, l’organisation active de la session ne change pas', async () => {
    const { invitationId } = await invite('guest')
    await endKeepingPending(invitationId)
    await pool.query(`delete from "session" where "userId" = $1`, [users.guest])
    const guest = new Client(auth)
    await guest.signIn(email('guest'), PASSWORD)
    expect(await activeOf(users.guest as string)).toEqual([orgs.y])
    const accept = () => guest.post('/organization/accept-invitation', { invitationId })
    const refused = await accept()
    expect([refused.status, refused.json?.code]).toEqual([403, 'ORGANIZATION_CLOSED'])
    expect(await members()).toBe(1)
    expect(await activeOf(users.guest as string)).toEqual([orgs.y])

    // Contrôle positif : l'organisation rouverte, la même requête passe.
    await cancelContractEnd(deps(), { organizationId: orgs.z as string, actor: cli })
    expect((await accept()).status).toBe(200)
    expect(await members()).toBe(2)
    expect(await activeOf(users.guest as string)).toEqual([orgs.z])
  })

  it('invitation restée en attente : aucun compte créé par l’inscription sur invitation', async () => {
    const link = await invite('newcomer')
    await endKeepingPending(link.invitationId)
    const signUp = () => new Client(auth).post('/sign-up/email', { email: email('newcomer'), password: PASSWORD, name: 'Nouveau', ...link })
    const refused = await signUp()
    expect([refused.status, refused.json?.code]).toEqual([403, 'ORGANIZATION_CLOSED'])
    expect(await count(`"user" where "email" = $1`, [email('newcomer')])).toBe(0)

    await cancelContractEnd(deps(), { organizationId: orgs.z as string, actor: cli })
    expect((await signUp()).status).toBe(200)
    users.newcomer = (await pool.query<{ id: string }>(`select "id" from "user" where "email" = $1`, [email('newcomer')])).rows[0]?.id as string
  })
})

describe('le motif « organisation résiliée » n’est donné qu’à qui est concerné (suite de #430 et #437)', () => {
  const UNKNOWN = `absente-${RUN}`
  const slugs = { closed: `fermee-${RUN}`, open: `ouverte-${RUN}` }
  type Link = { invitationId: string; invitationKey: string }
  const links = {} as { closed: Link; open: Link }
  const clients = {} as { anonymous: Client; stranger: Client; member: Client; recipient: Client }
  const reply = (res: { status: number; json: unknown }) => [res.status, res.json]
  const setActive = async (client: Client, body: Record<string, unknown>) => reply(await client.post('/organization/set-active', body))
  const accept = async (client: Client, body: Record<string, unknown>) => reply(await client.post('/organization/accept-invitation', body))
  /** Appel interne sans session : statut et code de l'erreur levée. */
  const internal = async (call: Promise<unknown>) =>
    call.then(
      () => ['accepté'],
      (error: { status?: unknown; body?: { code?: unknown } }) => [error.status, error.body?.code],
    )

  async function invite(key: 'closed' | 'open'): Promise<Link> {
    expect((await clients.member.post('/organization/set-active', { organizationId: orgs[key] })).status).toBe(200)
    const res = await clients.member.post('/organization/invite-member', { email: email('recipient'), role: 'viewer', organizationId: orgs[key] })
    expect(res.status, JSON.stringify(res.json)).toBe(200)
    const link = mailer.sent.findLast((m) => m.to === email('recipient'))?.text.match(/\/invitation\/([^?\s]+)\?k=([A-Za-z0-9_-]+)/)
    return { invitationId: link?.[1] ?? '', invitationKey: link?.[2] ?? '' }
  }

  beforeAll(async () => {
    users.stranger = await ensureUser('stranger')
    users.recipient = await ensureUser('recipient')
    for (const key of ['closed', 'open'] as const) {
      const org = await auth.api.createOrganization({ body: { name: slugs[key], slug: slugs[key], userId: users.other, metadata: { rmm: { kind: 'client' } } } })
      orgs[key] = org?.id as string
    }
    for (const key of ['anonymous', 'stranger', 'member', 'recipient'] as const) clients[key] = new Client(auth)
    await clients.stranger.signIn(email('stranger'), PASSWORD)
    await clients.member.signIn(email('other'), PASSWORD)
    await clients.recipient.signIn(email('recipient'), PASSWORD)
    links.closed = await invite('closed')
    links.open = await invite('open')
    await endContract(deps(), { organizationId: orgs.closed as string, actor: cli, purgeDays: 30 })
    // Invitation restée en attente, pour que seule la résiliation distingue les deux.
    await pool.query(`update "invitation" set "status" = 'pending' where "id" = $1`, [links.closed.invitationId])
  })

  afterAll(async () => {
    await cancelContractEnd(deps(), { organizationId: orgs.closed as string, actor: cli })
  })

  it('set-active, anonyme : la même réponse pour une organisation résiliée, active ou inexistante', async () => {
    const expected = await setActive(clients.anonymous, { organizationId: orgs.open })
    expect(expected[0]).toBe(401)
    for (const body of [{ organizationId: orgs.closed }, { organizationId: UNKNOWN }, { organizationSlug: slugs.closed }, { organizationSlug: slugs.open }, { organizationSlug: UNKNOWN }]) {
      expect(await setActive(clients.anonymous, body), JSON.stringify(body)).toEqual(expected)
    }
  })

  it('set-active, connecté non membre : la même réponse que pour une organisation active', async () => {
    const byId = await setActive(clients.stranger, { organizationId: orgs.open })
    expect(byId).toMatchObject([403, { code: 'USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION' }])
    expect(await setActive(clients.stranger, { organizationId: orgs.closed })).toEqual(byId)
    expect(await setActive(clients.stranger, { organizationId: UNKNOWN })).toEqual(byId)
    expect(await setActive(clients.stranger, { organizationSlug: slugs.closed })).toEqual(await setActive(clients.stranger, { organizationSlug: slugs.open }))
    // Un identifiant ET un identifiant court : seul le premier est lu par Better Auth.
    expect(await setActive(clients.stranger, { organizationId: UNKNOWN, organizationSlug: slugs.closed })).toEqual(byId)
    expect(await setActive(clients.stranger, { organizationId: null, organizationSlug: slugs.closed })).toEqual(await setActive(clients.stranger, { organizationId: null, organizationSlug: slugs.open }))
  })

  it('set-active, membre : le motif reste donné et l’entrée refusée', async () => {
    for (const body of [{ organizationId: orgs.closed }, { organizationSlug: slugs.closed }]) {
      expect(await setActive(clients.member, body), JSON.stringify(body)).toMatchObject([403, { code: 'ORGANIZATION_CLOSED' }])
    }
    expect((await setActive(clients.member, { organizationId: orgs.open }))[0]).toBe(200)
  })

  it('accept-invitation, anonyme : la même réponse pour une invitation résiliée, active ou inconnue', async () => {
    const expected = await accept(clients.anonymous, { invitationId: links.open.invitationId })
    expect(expected[0]).toBe(401)
    for (const body of [{ invitationId: links.closed.invitationId }, { invitationId: UNKNOWN }, { invitationId: UNKNOWN, organizationId: orgs.closed }]) {
      expect(await accept(clients.anonymous, body), JSON.stringify(body)).toEqual(expected)
    }
  })

  it('accept-invitation, destinataire d’une autre adresse (même membre) : la même réponse que pour une organisation active', async () => {
    for (const client of [clients.stranger, clients.member]) {
      const expected = await accept(client, { invitationId: links.open.invitationId })
      expect(expected).toMatchObject([403, { code: 'YOU_ARE_NOT_THE_RECIPIENT_OF_THE_INVITATION' }])
      expect(await accept(client, { invitationId: links.closed.invitationId })).toEqual(expected)
      expect(await accept(client, { invitationId: links.open.invitationId, organizationId: orgs.closed })).toEqual(expected)
    }
  })

  it('accept-invitation, invitation inconnue : une organisation désignée en plus ne change rien', async () => {
    const expected = await accept(clients.stranger, { invitationId: UNKNOWN })
    expect(expected).toMatchObject([400, { code: 'INVITATION_NOT_FOUND' }])
    for (const extra of [{ organizationId: orgs.closed }, { organizationSlug: slugs.closed }, { organizationId: orgs.open }]) {
      expect(await accept(clients.stranger, { invitationId: UNKNOWN, ...extra }), JSON.stringify(extra)).toEqual(expected)
    }
  })

  it('accept-invitation, destinataire : le motif reste donné et l’entrée refusée', async () => {
    expect(await accept(clients.recipient, { invitationId: links.closed.invitationId })).toMatchObject([403, { code: 'ORGANIZATION_CLOSED' }])
    expect(await count(`"member" where "organizationId" = $1 and "userId" = $2`, [orgs.closed, users.recipient])).toBe(0)
  })

  it('accept-invitation, adresses égales pour Better Auth seulement (casse hors ASCII) : l’entrée reste refusée', async () => {
    const address = `\u0130-${RUN}@conservation.example`
    const setEmails = async (invited: string, account: string) => {
      await pool.query(`update "invitation" set "email" = $2 where "id" = $1`, [links.closed.invitationId, invited])
      await pool.query(`update "user" set "email" = $2 where "id" = $1`, [users.recipient, account])
    }
    await setEmails(address, address.toLowerCase())
    try {
      expect(await accept(clients.recipient, { invitationId: links.closed.invitationId })).toMatchObject([403, { code: 'ORGANIZATION_CLOSED' }])
      expect(await count(`"member" where "organizationId" = $1 and "userId" = $2`, [orgs.closed, users.recipient])).toBe(0)
    } finally {
      await setEmails(email('recipient'), email('recipient'))
    }
  })

  it('appel interne sans session : refusé comme pour une organisation active ou inexistante', async () => {
    const active = await internal(auth.api.setActiveOrganization({ body: { organizationId: orgs.open } }))
    expect(active[0]).not.toBe('accepté')
    expect(await internal(auth.api.setActiveOrganization({ body: { organizationId: orgs.closed } }))).toEqual(active)
    expect(await internal(auth.api.setActiveOrganization({ body: { organizationId: UNKNOWN } }))).toEqual(active)
    const invitation = await internal(auth.api.acceptInvitation({ body: { invitationId: links.open.invitationId } }))
    expect(invitation[0]).not.toBe('accepté')
    expect(await internal(auth.api.acceptInvitation({ body: { invitationId: links.closed.invitationId } }))).toEqual(invitation)
  })

  it('inscription sur invitation : sans la clé et l’adresse du lien, la résiliation ne se voit pas', async () => {
    const signUp = async (link: Link, address: string) => reply(await new Client(auth).post('/sign-up/email', { email: address, password: PASSWORD, name: 'Autre', ...link }))
    for (const [link, address] of [[{ invitationKey: 'fausse' }, email('recipient')], [{}, email('autre')]] as const) {
      const expected = await signUp({ ...links.open, ...link }, address)
      expect(expected).toMatchObject([403, { code: 'SIGN_UP_REQUIRES_INVITATION' }])
      expect(await signUp({ ...links.closed, ...link }, address)).toEqual(expected)
    }
  })
})

describe('connexion d’un membre d’une organisation résiliée (#431)', () => {
  /** Better Auth derrière le filtre de la console, qui refuse les requêtes d'une session dont l'organisation active est résiliée. */
  let filtered: WebHandler
  /** Clés de signature laissées par d'autres fichiers, chiffrées par un autre secret : la lecture de session échouerait. */
  let savedJwks: unknown[] = []
  const activeOf = async (key: string) => (await pool.query<{ a: string | null }>(`select "activeOrganizationId" as a from "session" where "userId" = $1 order by "createdAt" desc limit 1`, [users[key]])).rows[0]?.a
  const send = (client: Client, method: 'GET' | 'POST', path: string, body?: unknown) => client.send(filtered, method, `/api/auth${path}`, body)
  const signIn = async (key: string) => {
    const client = new Client(auth)
    await client.signIn(email(key), PASSWORD)
    return client
  }
  const end = (key: string) => endContract(deps(), { organizationId: orgs[key] as string, actor: cli, purgeDays: 30 })
  const reopen = (key: string) => cancelContractEnd(deps(), { organizationId: orgs[key] as string, actor: cli })
  const disable = (key: string, disabled: boolean) => pool.query(`update "member" set "disabledAt" = $3 where "userId" = $1 and "organizationId" = $2`, [users.multi, orgs[key], disabled ? new Date() : null])

  beforeAll(async () => {
    savedJwks = (await pool.query(`select * from "jwks"`)).rows
    await pool.query(`delete from "jwks"`)
    const closedOrganizations = createClosedOrganizationReader(dataPool)
    const app = createApp()
    app.use(createIpFilterHandler({
      config: loadIpFilterConfig({}),
      orgAllowlist: { enabled: true, allowedCidrs: async () => null },
      closedOrganization: (id) => closedOrganizations.isClosed(id),
      activeOrganization: async (event) => ((await auth.api.getSession({ headers: event.headers }))?.session as { activeOrganizationId?: string | null } | undefined)?.activeOrganizationId ?? null,
    }))
    app.use(defineEventHandler((event) => auth.handler(toWebRequest(event))))
    const web = toWebHandler(app)
    filtered = (request) => web(request)

    for (const key of ['lonely', 'multi']) users[key] = await ensureUser(key)
    for (const [key, members] of [['f', ['lonely', 'multi']], ['g', ['multi']]] as const) {
      const org = await auth.api.createOrganization({ body: { name: key, slug: `connexion-${key}-${RUN}`, userId: users.other as string, metadata: { rmm: { kind: 'client' } } } })
      orgs[key] = org?.id as string
      for (const member of members) await auth.api.addMember({ body: { userId: users[member] as string, role: 'viewer', organizationId: orgs[key] as string } })
    }
    await pool.query(`update "member" set "createdAt" = now() - interval '1 day' where "organizationId" = $1`, [orgs.f])
    await end('f')
  })

  afterAll(async () => {
    await pool.query(`delete from "jwks"`)
    await pool.query(`insert into "jwks" select * from json_populate_recordset(null::"jwks", $1::json)`, [JSON.stringify(savedJwks)])
  })

  it('la première organisation non résiliée est choisie, et ses pages s’ouvrent', async () => {
    const multi = await signIn('multi')
    expect(await activeOf('multi')).toBe(orgs.g)
    expect((await send(multi, 'GET', '/organization/get-full-organization')).json?.id).toBe(orgs.g)
  })

  it('résiliée et désactivée se cumulent : aucune organisation ; toutes désactivées : connexion refusée (#315)', async () => {
    await disable('g', true)
    await signIn('multi')
    expect(await activeOf('multi')).toBeNull()
    await disable('f', true)
    const refused = await new Client(auth).post('/sign-in/email', { email: email('multi'), password: PASSWORD })
    expect([refused.status, refused.json?.code]).toEqual([403, 'ACCOUNT_DISABLED'])
    for (const key of ['f', 'g']) await disable(key, false)
  })

  it('seule organisation résiliée : connexion sans organisation active, invitation d’une autre acceptée', async () => {
    const owner = await signIn('other')
    expect((await owner.post('/organization/set-active', { organizationId: orgs.g })).status).toBe(200)
    expect((await owner.post('/organization/invite-member', { email: email('lonely'), role: 'viewer', organizationId: orgs.g })).status).toBe(200)
    const invitationId = mailer.sent.findLast((m) => m.to === email('lonely'))?.text.match(/\/invitation\/([^?\s]+)\?k=/)?.[1]

    const lonely = await signIn('lonely')
    // Ce que lit l'accueil : aucune organisation active n'est pas une erreur, et l'appartenance reste listée.
    const home = await send(lonely, 'GET', '/organization/get-full-organization')
    const list = await send(lonely, 'GET', '/organization/list')
    expect([home.status, home.json, list.json?.map((o: { id: string }) => o.id)]).toEqual([200, null, [orgs.f]])
    const accepted = await send(lonely, 'POST', '/organization/accept-invitation', { invitationId })
    expect([accepted.status, accepted.json?.data?.code ?? null]).toEqual([200, null])
    expect(await activeOf('lonely')).toBe(orgs.g)
    // L'organisation résiliée, elle, ne s'ouvre toujours pas.
    const refused = await send(lonely, 'POST', '/organization/set-active', { organizationId: orgs.f })
    expect([refused.status, refused.json?.code]).toEqual([403, 'ORGANIZATION_CLOSED'])
  })

  it('résiliation annulée : la connexion suivante rend l’organisation', async () => {
    await reopen('f')
    await signIn('lonely')
    expect(await activeOf('lonely')).toBe(orgs.f)
  })

  it('fin de contrat illisible : la connexion aboutit, sans changer l’organisation choisie', async () => {
    const config = { baseUrl: BASE_URL, secret: randomBytes(32).toString('base64url'), jwtIssuer: BASE_URL, jwtAudience: 'rmm-server', production: false }
    const broken = createAuth({ config, pool, dataPool, mailer, audit: createMemoryAuditSink(), closedOrganizations: { isClosed: async () => { throw new Error('base coupée') } } })
    await new Client(broken).signIn(email('multi'), PASSWORD)
    expect(await activeOf('multi')).toBe(orgs.f)
  })
})

describe('suppression à l’échéance', () => {
  it('rien n’est fait côté comptes tant que rmm-server n’a pas supprimé le parc', async () => {
    const report = await runConsoleRetention({ ...deps(), config: CONFIG })
    expect(report?.organizations.map((o) => o.organizationId) ?? []).not.toContain(orgs.x)
    expect(await count(`"organization" where "id" = $1`, [orgs.x])).toBe(1)
  })

  it('mode test : simulation pure, aucune ligne modifiée, résumé de ce qui serait supprimé au journal', async () => {
    await dataPool.query(`update rmm.organization_contracts set purge_due_at = now(), data_purged_at = now() where organization_id = $1`, [orgs.x])
    // Une session expirée depuis plus d'un an et une vérification expirée : le mode test les compte.
    const oldSession = randomUUID()
    await pool.query(
      `insert into "session" ("id", "token", "userId", "expiresAt", "createdAt", "updatedAt", "activeOrganizationId")
       values ($1, $2, $3, now() - interval '400 days', now() - interval '407 days', now(), $4)`,
      [oldSession, `tok-${oldSession}`, users.owner, orgs.x],
    )
    const oldVerification = randomUUID()
    await pool.query(`insert into "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt") values ($1, $2, 'x', now() - interval '1 hour', now(), now())`, [oldVerification, `dry-${RUN}`])

    const before = await fingerprint()
    const auditBefore = audit.entries.length
    const report = await runConsoleRetention({ ...deps(), config: { ...CONFIG, dryRun: true } })
    expect(await fingerprint()).toEqual(before)

    const x = report?.organizations.find((o) => o.organizationId === orgs.x)
    expect(x).toMatchObject({ usersDeleted: 1, usersKept: 3, alreadyGone: false })
    expect(x?.rows).toMatchObject({ organization: 1, member: 4 })
    expect(x?.accountRows).toMatchObject({ user: 1 })
    expect(x?.accountRows.account).toBeGreaterThanOrEqual(1)
    expect(report?.expiredSessions).toBeGreaterThanOrEqual(1)
    expect(report?.expiredVerifications).toBeGreaterThanOrEqual(1)
    // Résumé au journal : ce qui serait supprimé, en compteurs et identifiants.
    const summary = audit.entries.slice(auditBefore).find((e) => e.action === 'instance.retention.purge')
    expect(summary?.target.id).toBe('dry_run')
    expect(summary?.details).toMatchObject({ process: 'console', dryRun: 'true', usersDeleted: expect.stringMatching(/^[1-9]/) })
    expect(summary?.details.organizations).toContain(orgs.x)
    expect(Number(summary?.details.organizationRows)).toBeGreaterThanOrEqual(5)
    expect(audit.entries.slice(auditBefore).some((e) => e.action === 'organization.purged')).toBe(false)
    await pool.query(`delete from "session" where "id" = $1`, [oldSession])
    await pool.query(`delete from "verification" where "id" = $1`, [oldVerification])
    expect(await count(`"organization" where "id" = $1`, [orgs.x])).toBe(1)
    expect(await count(`"user" where "id" = $1`, [users.owner])).toBe(1)
    expect((await findContract(dataPool, orgs.x as string))?.accountsPurgedAt).toBeNull()
  })

  it('supprime l’organisation et ses comptes orphelins, garde la facturation et les comptes à garder', async () => {
    const report = await runConsoleRetention({ ...deps(), config: CONFIG })
    expect(report?.errors).toBe(0)
    expect(report?.organizations.find((o) => o.organizationId === orgs.x)).toMatchObject({ usersDeleted: 1, usersKept: 3, alreadyGone: false })

    expect(await count(`"organization" where "id" = $1`, [orgs.x])).toBe(0)
    expect(await count(`"member" where "organizationId" = $1`, [orgs.x])).toBe(0)
    // Membre de la seule organisation résiliée : compte, identifiants et sessions supprimés.
    expect(await count(`"user" where "id" = $1`, [users.owner])).toBe(0)
    expect(await count(`"account" where "userId" = $1`, [users.owner])).toBe(0)
    // Gardés : membre d'une autre organisation (appartenance conservée là), administrateur de l'instance,
    // porteur d'un client Stripe.
    for (const key of ['shared', 'instanceAdmin', 'payer']) expect(await count(`"user" where "id" = $1`, [users[key]]), key).toBe(1)
    expect(await count(`"member" where "userId" = $1 and "organizationId" = $2`, [users.shared, orgs.y])).toBe(1)
    expect(await count(`"session" where "activeOrganizationId" = $1`, [orgs.x])).toBe(0)
    // Facturation : jamais supprimée ; le client Stripe de l'organisation est détaché, pas perdu.
    expect(await count(`"subscription" where "id" = $1 and "referenceId" = $2`, [`sub-${RUN}`, orgs.x])).toBe(1)
    expect(await count(`"billingEvent" where "id" = $1`, [`evt_${RUN}`])).toBe(1)
    expect(await count(`"user" where "id" = $1 and "stripeCustomerId" = $2`, [users.payer, `cus_payer_${RUN}`])).toBe(1)
    const contract = await findContract(dataPool, orgs.x as string)
    expect(contract?.stripeCustomerId).toBe(`cus_x_${RUN}`)
    expect(contract?.accountsPurgedAt).not.toBeNull()
    const purged = audit.entries.filter((e) => e.action === 'organization.purged' && e.target.id === orgs.x)
    expect(purged).toHaveLength(1)
    expect(JSON.stringify(purged[0])).not.toContain('@conservation.example')
    // L'autre organisation est intacte.
    expect(await count(`"organization" where "id" = $1`, [orgs.y])).toBe(1)
  })

  it('contrat signé : l’archive survit à l’organisation (J+30), conservée 5 ans après la fin du contrat, puis supprimée', async () => {
    // Elle a survécu à la suppression de l'organisation et de ses comptes, avec sa fin de conservation posée.
    expect(await count(`"organization" where "id" = $1`, [orgs.x])).toBe(0)
    const kept = await pool.query<{ retainUntil: Date }>(`select "retainUntil" from "structureContractArchive" where "id" = $1`, [`arc_${RUN}`])
    expect(kept.rows).toHaveLength(1)
    const contract = await findContract(dataPool, orgs.x as string)
    const expected = new Date(contract?.endedAt as Date)
    expected.setUTCFullYear(expected.getUTCFullYear() + 5)
    expect(Math.abs((kept.rows[0]?.retainUntil as Date).getTime() - expected.getTime())).toBeLessThan(2 * 86_400_000)
    // Aucune route ne la sert : seule la purge de la console la supprime, à l'échéance.
    expect(AUTH_TABLE_FATES.structureContractArchive).toBe('archive')

    // Conservation non échue : le mode test et la purge la gardent.
    expect((await runConsoleRetention({ ...deps(), config: { ...CONFIG, dryRun: true } }))?.expiredArchives).toBe(0)
    expect((await runConsoleRetention({ ...deps(), config: CONFIG }))?.expiredArchives).toBe(0)
    expect(await count(`"structureContractArchive" where "id" = $1`, [`arc_${RUN}`])).toBe(1)

    // Échue : comptée en mode test (sans rien supprimer), puis supprimée.
    await pool.query(`update "structureContractArchive" set "retainUntil" = now() - interval '1 day' where "id" = $1`, [`arc_${RUN}`])
    expect((await runConsoleRetention({ ...deps(), config: { ...CONFIG, dryRun: true } }))?.expiredArchives).toBeGreaterThanOrEqual(1)
    expect(await count(`"structureContractArchive" where "id" = $1`, [`arc_${RUN}`])).toBe(1)
    expect((await runConsoleRetention({ ...deps(), config: CONFIG }))?.expiredArchives).toBeGreaterThanOrEqual(1)
    expect(await count(`"structureContractArchive" where "id" = $1`, [`arc_${RUN}`])).toBe(0)
  })

  it('une seule connexion au schéma auth suffit au passage, suppression d’une organisation comprise', async () => {
    const org = await auth.api.createOrganization({ body: { name: `une-${RUN}`, slug: `une-${RUN}`, userId: users.other as string } })
    orgs.single = org?.id as string
    await endContract(deps(), { organizationId: orgs.single, actor: cli, purgeDays: 30 })
    await dataPool.query(`update rmm.organization_contracts set data_purged_at = now() where organization_id = $1`, [orgs.single])
    const single = createPool(process.env.DATABASE_URL as string, 1)
    try {
      const late = new Promise<string>((resolve) => setTimeout(() => resolve('bloqué'), 4000))
      const report = await Promise.race([runConsoleRetention({ ...deps(), authPool: single, config: CONFIG }), late])
      expect(report).toMatchObject({ errors: 0, organizations: [{ organizationId: orgs.single, alreadyGone: false }] })
      expect(await count(`"organization" where "id" = $1`, [orgs.single])).toBe(0)
      // Verrou rendu : le passage suivant n'est pas refusé.
      expect(await runConsoleRetention({ ...deps(), config: CONFIG })).not.toBeNull()
    } finally {
      // Sans attendre : une connexion gardée empêcherait la fin du pool, et l'essai doit alors échouer, pas se bloquer.
      void single.end().catch((error: unknown) => console.error('fermeture du pool', error))
    }
  })

  it('idempotent : relancé, le passage ne trouve plus rien', async () => {
    const before = audit.entries.filter((e) => e.action === 'organization.purged').length
    const report = await runConsoleRetention({ ...deps(), config: CONFIG })
    expect(report?.organizations.map((o) => o.organizationId) ?? []).not.toContain(orgs.x)
    expect(audit.entries.filter((e) => e.action === 'organization.purged').length).toBe(before)
  })
})

describe('historique : sessions et vérifications expirées', () => {
  it('supprime les sessions expirées depuis plus que la rétention et les vérifications expirées, rien d’autre', async () => {
    const insertSession = async (days: number) => {
      const id = randomUUID()
      await pool.query(
        `insert into "session" ("id", "token", "userId", "expiresAt", "createdAt", "updatedAt", "ipAddress")
         values ($1, $2, $3, now() - make_interval(days => $4), now() - make_interval(days => $4 + 7), now(), '192.0.2.1')`,
        [id, `tok-${id}`, users.other, days],
      )
      return id
    }
    const old = await insertSession(400)
    const recent = await insertSession(2)
    const expired = randomUUID()
    const valid = randomUUID()
    await pool.query(
      `insert into "verification" ("id", "identifier", "value", "expiresAt", "createdAt", "updatedAt")
       values ($1, $2, 'x', now() - interval '1 hour', now(), now()), ($3, $4, 'y', now() + interval '1 hour', now(), now())`,
      [expired, `test-${RUN}-1`, valid, `test-${RUN}-2`],
    )

    await runConsoleRetention({ ...deps(), config: { ...CONFIG, dryRun: true } })
    expect(await count(`"session" where "id" = $1`, [old])).toBe(1)

    const report = await runConsoleRetention({ ...deps(), config: CONFIG })
    expect(report?.expiredSessions).toBeGreaterThanOrEqual(1)
    expect(await count(`"session" where "id" = $1`, [old])).toBe(0)
    expect(await count(`"session" where "id" = $1`, [recent])).toBe(1)
    expect(await count(`"verification" where "id" = $1`, [expired])).toBe(0)
    expect(await count(`"verification" where "id" = $1`, [valid])).toBe(1)
    await pool.query(`delete from "verification" where "id" = $1`, [valid])
    expect(audit.entries.some((e) => e.action === 'instance.retention.purge' && e.details.process === 'console')).toBe(true)
  })
})
