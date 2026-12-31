// Courriel d'une demande d'agent IA en attente (issue #163, ADR 0022) sur PostgreSQL, avec les vraies migrations de
// rmm-server : contenu, destinataire, cloisonnement, envoi unique, regroupement, plafond, panne du courrier.
import { randomBytes, randomUUID } from 'node:crypto'

import { createApp, createRouter, toWebHandler } from 'h3'
import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { createAiActionNotifier, MAX_MAILS_PER_HOUR, type AiActionNotifierDeps } from '../../server/lib/ai-action-mail/notifier'
import { createAiActionMailSettingChangeHandler, createAiActionMailSettingHandler } from '../../server/lib/ai-action-mail/setting'
import { createMemoryAuditSink } from '../../server/lib/audit'
import { createAuth, type Auth } from '../../server/lib/auth'
import { createClosedOrganizationReader, runConsoleRetention } from '../../server/lib/conservation'
import { createPool } from '../../server/lib/db'
import { createMemoryMailer, type MailMessage } from '../../server/lib/mailer'
import { createRmmAuditSink } from '../../server/lib/rmm-schema'
import { migrate } from '../../server/scripts/migrate'
import { BASE_URL, Client, type WebHandler } from './helpers'
import { applyRmmMigrations } from './rmm-migrations'

const RUN = randomBytes(4).toString('hex')
const PASSWORD = `Mail-${randomBytes(9).toString('base64url')}!4`
const SECRETS = { script: `Remove-Item C:\\secret-${RUN}`, reason: `justification-${RUN}`, parameter: `parametre-${RUN}`, machine: `PC-COMPTA-${RUN}` }
const CLIENT = `client-${RUN}`

let pool: pg.Pool
let auth: Auth
let web: WebHandler
let smtpConfigured = true
/** Clés de signature des autres suites : chiffrées avec leur secret, illisibles avec celui-ci. */
let savedJwks: unknown[] = []
const orgs = { a: '', b: '' }
const users: Record<string, string> = {}
const email = (key: string) => `${key}-${RUN}@mail.example`

async function ensureUser(key: string): Promise<string> {
  const ctx = await auth.$context
  const created = await ctx.internalAdapter.createUser({ email: email(key), name: key, emailVerified: true }, { method: 'admin' })
  await ctx.internalAdapter.linkAccount({ userId: created.id, providerId: 'credential', accountId: created.id, password: await ctx.password.hash(PASSWORD) })
  return created.id
}

interface NewRequest {
  org?: string
  user?: string
  client?: string
  kind?: 'execution' | 'desktop_session'
  machines?: number
  /** Âge de la demande, en secondes. */
  age?: number
  status?: string
  expiresIn?: number
}

async function propose(r: NewRequest = {}): Promise<string> {
  const id = randomUUID()
  const age = r.age ?? 20
  await pool.query(
    `insert into rmm.ai_action_request (id, organization_id, requested_by, client_id, kind, reason, shell, context, timeout_secs, script_body, script_sha256, parameters, machine_ids, duration_minutes, status, created_at, expires_at)
     values ($1, $2, $3, $4, $5, $6, 'powershell', 'system', 60, $7, 'aa', $8::jsonb, $9::uuid[], 15, $10, now() - make_interval(secs => $11), now() + make_interval(secs => $12))`,
    [id, r.org ?? orgs.a, r.user ?? users.tech, r.client ?? CLIENT, r.kind ?? 'execution', SECRETS.reason, SECRETS.script, JSON.stringify([{ name: 'CIBLE', value: SECRETS.parameter, secret: false }]), Array.from({ length: r.machines ?? 1 }, () => machineId), r.status ?? 'pending', age, r.expiresIn ?? 880],
  )
  return id
}
const machineId = randomUUID()

function notifier(over: Partial<AiActionNotifierDeps> = {}) {
  const mailer = createMemoryMailer()
  const audit = createMemoryAuditSink()
  const { pass, stop } = createAiActionNotifier({ authPool: pool, dataPool: pool, mailer, audit, baseUrl: BASE_URL, isClosed: async () => false, ...over })
  return { pass, stop, sent: mailer.sent, audit }
}
const enable = (user: string, locale: string | null = 'fr') => pool.query(`update "user" set "aiActionMail" = $2 where "id" = $1`, [users[user], locale])
const notices = async () => (await pool.query<{ id: string }>(`select "id" from "aiActionNotice"`)).rows.map((r) => r.id)

beforeAll(async () => {
  const url = process.env.DATABASE_URL as string
  await migrate(url)
  pool = createPool(url, 6)
  await applyRmmMigrations(pool, true)
  savedJwks = (await pool.query(`select * from "jwks"`)).rows
  await pool.query(`delete from "jwks"`)
  const config = { baseUrl: BASE_URL, secret: randomBytes(32).toString('base64url'), jwtIssuer: BASE_URL, jwtAudience: 'rmm-server', production: false }
  auth = createAuth({ config, pool, mailer: createMemoryMailer(), audit: createMemoryAuditSink() })
  for (const key of ['tech', 'owner', 'other']) users[key] = await ensureUser(key)
  for (const [key, owner] of [['a', 'owner'], ['b', 'other']] as const) {
    const org = await auth.api.createOrganization({ body: { name: `Org ${key} ${RUN}`, slug: `mail-${key}-${RUN}`, userId: users[owner] } })
    if (!org) throw new Error('organisation non créée')
    orgs[key] = org.id
  }
  await auth.api.addMember({ body: { userId: users.tech as string, role: 'technician', organizationId: orgs.a } })
  await (await auth.$context).adapter.create({ model: 'oauthClient', data: { clientId: CLIENT, name: 'Assistant <b>exemple.com</b>', redirectUris: ['http://127.0.0.1/cb'], createdAt: new Date(), updatedAt: new Date() } })

  const deps = { auth: () => auth, pool: () => pool, baseUrl: () => BASE_URL, smtpConfigured: () => smtpConfigured }
  const router = createRouter()
  router.get('/api/console/ai-action-mail', createAiActionMailSettingHandler(deps))
  router.put('/api/console/ai-action-mail', createAiActionMailSettingChangeHandler(deps))
  const app = createApp()
  app.use(router)
  const handler = toWebHandler(app)
  web = (request) => handler(request)
})

beforeEach(async () => {
  smtpConfigured = true
  await pool.query(`delete from rmm.ai_action_request`)
  await pool.query(`delete from "aiActionNotice"`)
  await pool.query(`update "user" set "aiActionMail" = null, "banned" = null, "twoFactorRequired" = null, "emailVerified" = true where "id" = any($1)`, [Object.values(users)])
  await pool.query(`update "member" set "disabledAt" = null where "organizationId" = any($1)`, [Object.values(orgs)])
  await pool.query(`update "member" set "role" = 'technician' where "userId" = $1`, [users.tech])
  await pool.query(`delete from rmm.org_ai_access`)
  await pool.query(`delete from rmm.org_features`)
  await pool.query(`insert into rmm.org_ai_access (org_id, enabled, actions_enabled, desktop_enabled) values ($1, true, true, true), ($2, true, true, true)`, [orgs.a, orgs.b])
})

afterAll(async () => {
  if (!pool) return
  const [orgIds, userIds] = [Object.values(orgs), Object.values(users)]
  await pool.query(`delete from rmm.ai_action_request`)
  await pool.query(`delete from rmm.org_features where organization_id = any($1)`, [orgIds])
  await pool.query(`delete from rmm.org_ai_access where org_id = any($1)`, [orgIds])
  await pool.query(`delete from "aiActionNotice"`)
  await pool.query(`delete from "oauthClient" where "clientId" = $1`, [CLIENT])
  await pool.query(`delete from "member" where "organizationId" = any($1)`, [orgIds])
  await pool.query(`delete from "organization" where "id" = any($1)`, [orgIds])
  for (const table of ['session', 'account']) await pool.query(`delete from "${table}" where "userId" = any($1)`, [userIds])
  await pool.query(`delete from "user" where "id" = any($1)`, [userIds])
  await pool.query(`delete from "jwks"`)
  await pool.query(`insert into "jwks" select * from json_populate_recordset(null::"jwks", $1::json)`, [JSON.stringify(savedJwks)])
  await pool.end()
})

describe('destinataire et contenu', () => {
  it('désactivé par défaut : rien ne part', async () => {
    await propose()
    const { pass, sent } = notifier()
    expect([await pass(), sent]).toEqual([0, []])
  })

  it('activé : la personne visée seule reçoit le type, le nombre, l’échéance et le lien ; aucune donnée de la demande', async () => {
    for (const user of ['tech', 'owner', 'other']) await enable(user)
    const id = await propose({ machines: 3 })
    const { pass, sent, audit } = notifier()
    expect(await pass()).toBe(1)
    expect(sent.map((m) => m.to)).toEqual([email('tech')])
    const mail = sent[0] as MailMessage
    expect(mail.text).toContain('exécution d’un script (appareils visés : 3)')
    expect(mail.text).toMatch(/expire à \d\d:\d\d UTC, 14 min après/)
    expect(mail.text).toContain(`${BASE_URL}/ai-actions/${id}?org=${orgs.a}`)
    const whole = mail.subject + mail.text + mail.html
    for (const secret of [...Object.values(SECRETS), machineId]) expect(whole).not.toContain(secret)
    // Nom de l'agent IA : ni balise, ni adresse qu'une messagerie rendrait cliquable.
    expect(whole).not.toMatch(/<b>|&lt;b|exemple\.com/)
    expect(mail.subject).not.toContain('Assistant')
    // Seuls liens : la demande, la console et son image.
    for (const [, href] of mail.html.matchAll(/href="([^"]*)"/g)) expect(href).toMatch(new RegExp(`^${BASE_URL}(/ai-actions/${id}\\?org=${orgs.a})?/?$`))
    expect(audit.entries).toHaveLength(1)
    expect(audit.entries[0]).toMatchObject({ action: 'ai_action.notified', result: 'success', organizationId: orgs.a, target: { type: 'ai_action_request', id }, details: { channel: 'email', recipient: users.tech, requests: '1' } })
    expect((await pool.query(`select status, decided_by from rmm.ai_action_request where id = $1`, [id])).rows).toEqual([{ status: 'pending', decided_by: null }])
  })

  it('langue choisie à l’activation', async () => {
    await enable('tech', 'en')
    await propose({ kind: 'desktop_session' })
    const { pass, sent } = notifier()
    await pass()
    expect(sent[0]?.subject).toBe('An AI agent request awaits your approval')
    expect(sent[0]?.text).toContain('visual troubleshooting session (target devices: 1)')
  })

  it.each<[string, () => Promise<unknown>]>([
    ['retirée de l’organisation', () => pool.query(`update "member" set "organizationId" = $2 where "userId" = $1`, [users.tech, orgs.b])],
    ['appartenance désactivée', () => pool.query(`update "member" set "disabledAt" = now() where "userId" = $1`, [users.tech])],
    ['devenue lectrice', () => pool.query(`update "member" set "role" = 'viewer' where "userId" = $1`, [users.tech])],
    ['compte bloqué', () => pool.query(`update "user" set "banned" = true where "id" = $1`, [users.tech])],
    ['compte à sécuriser', () => pool.query(`update "user" set "twoFactorRequired" = true where "id" = $1`, [users.tech])],
    ['adresse non vérifiée', () => pool.query(`update "user" set "emailVerified" = false where "id" = $1`, [users.tech])],
    ['actions coupées dans l’organisation', () => pool.query(`update rmm.org_ai_access set actions_enabled = false, desktop_enabled = false where org_id = $1`, [orgs.a])],
    ['demande décidée', () => pool.query(`update rmm.ai_action_request set status = 'refused'`)],
    ['demande retirée', () => pool.query(`update rmm.ai_action_request set status = 'cancelled'`)],
    ['demande échue', () => pool.query(`update rmm.ai_action_request set expires_at = now() - interval '1 second'`)],
  ])('%s : aucun courriel, rien de réservé', async (_case, change) => {
    await enable('tech')
    await propose()
    await change()
    try {
      const { pass, sent } = notifier()
      expect([await pass(), sent, await notices()]).toEqual([0, [], []])
    } finally {
      await pool.query(`update "member" set "organizationId" = $2 where "userId" = $1`, [users.tech, orgs.a])
    }
  })

  it('dépannage visuel coupé : seule la demande d’exécution est signalée', async () => {
    await pool.query(`update rmm.org_ai_access set desktop_enabled = false where org_id = $1`, [orgs.a])
    await enable('tech')
    await propose({ kind: 'desktop_session' })
    const id = await propose()
    await notifier().pass()
    expect(await notices()).toEqual([id])
  })

  // Conditions de rmm-server : RunCommands (« Scripts ») pour toute demande, RemoteControl en plus pour le dépannage visuel.
  it.each([
    ['tout activé', { scripts: true, remote: true }, 2],
    ['« Scripts » coupé : aucune demande ne peut être validée', { scripts: false, remote: true }, 0],
    ['« Prise en main » coupée : seule l’exécution est signalée', { scripts: true, remote: false }, 1],
  ])('fonctionnalités de l’organisation, %s', async (_case, features, expected) => {
    await enable('tech')
    await pool.query(`insert into rmm.org_features (organization_id, scripts, remote_control) values ($1, $2, $3)`, [orgs.a, features.scripts, features.remote])
    const execution = await propose()
    await propose({ kind: 'desktop_session' })
    const { pass } = notifier()
    expect(await pass()).toBe(expected > 0 ? 1 : 0)
    expect(await notices()).toHaveLength(expected)
    if (expected === 1) expect(await notices()).toEqual([execution])
  })

  it('personne retirée pendant la vérification du serveur de courriel : aucun courriel', async () => {
    await enable('tech')
    await propose()
    const send = vi.fn(async () => {})
    const verify = async () => {
      await pool.query(`update "member" set "disabledAt" = now() where "userId" = $1 and "organizationId" = $2`, [users.tech, orgs.a])
    }
    expect(await notifier({ mailer: { send, verify } }).pass()).toBe(0)
    expect([send.mock.calls.length, await notices()]).toEqual([0, []])
  })

  it('organisation résiliée : aucun courriel', async () => {
    await enable('tech')
    await propose()
    await pool.query(`insert into rmm.organization_contracts (organization_id, ended_at, ended_by, purge_due_at) values ($1, now(), 'essai', now() + interval '30 days')`, [orgs.a])
    try {
      const { pass, sent } = notifier({ isClosed: (id) => createClosedOrganizationReader(pool).isClosed(id) })
      expect([await pass(), sent]).toEqual([0, []])
    } finally {
      await pool.query(`delete from rmm.organization_contracts where organization_id = $1`, [orgs.a])
    }
  })

  it('cloisonnement : une demande d’une organisation dont la personne n’est pas membre ne lui est pas signalée', async () => {
    await enable('tech')
    await propose({ org: orgs.b })
    const { pass, sent } = notifier()
    expect([await pass(), sent]).toEqual([0, []])
  })
})

describe('une seule fois, regroupée, plafonnée', () => {
  it('une demande trop récente attend ; les demandes rapprochées partent dans un seul courriel', async () => {
    await enable('tech')
    const recent = await propose({ age: 2, expiresIn: 898 })
    const { pass, sent } = notifier()
    expect(await pass()).toBe(0)
    const first = await propose({ age: 20, expiresIn: 880, machines: 2 })
    expect(await pass()).toBe(1)
    expect(sent[0]?.subject).toBe('2 demandes d’agent IA attendent votre validation')
    expect(sent[0]?.text).toContain(`/ai-actions/${first}?`)
    expect((await notices()).sort()).toEqual([first, recent].sort())
    expect(await pass()).toBe(0)
  })

  it('un redémarrage ou une autre réplique ne renvoie rien, même en parallèle', async () => {
    await enable('tech')
    await propose()
    const replicas = [notifier(), notifier(), notifier()]
    await Promise.all(replicas.map((r) => r.pass()))
    for (const r of [...replicas, notifier()]) await r.pass()
    expect(replicas.flatMap((r) => r.sent)).toHaveLength(1)
  })

  it('plafond par personne sur une heure, puis reprise', async () => {
    await enable('tech')
    await pool.query(`insert into "aiActionNotice" ("id", "userId", "organizationId", "mailId", "createdAt") select 'n' || i, $1, $2, 'm' || i, now() - interval '30 minutes' from generate_series(1, $3) i`, [users.tech, orgs.b, MAX_MAILS_PER_HOUR])
    await propose()
    const { pass } = notifier()
    expect(await pass()).toBe(0)
    await pool.query(`update "aiActionNotice" set "createdAt" = now() - interval '61 minutes' where "id" = 'n1'`)
    expect(await pass()).toBe(1)
  })
})

describe('connexions à la base', () => {
  it('une seule connexion suffit au passage, et aucune n’est gardée pendant l’envoi', async () => {
    const single = createPool(process.env.DATABASE_URL as string, 1)
    try {
      await enable('tech')
      await propose()
      const free: number[] = []
      const send = async () => {
        free.push(single.totalCount - single.idleCount)
        await single.query('select 1')
      }
      const late = new Promise<string>((resolve) => setTimeout(() => resolve('bloqué'), 3000))
      expect(await Promise.race([notifier({ authPool: single, mailer: { send } }).pass(), late])).toBe(1)
      expect(free).toEqual([0])
    } finally {
      // Sans attendre : une connexion gardée empêcherait la fin du pool, et l'essai doit alors échouer, pas se bloquer.
      void single.end().catch((error: unknown) => console.error('fermeture du pool', error))
    }
  })

  it('le plafond tient entre deux répliques simultanées', async () => {
    await enable('tech')
    await pool.query(`insert into "aiActionNotice" ("id", "userId", "organizationId", "mailId", "createdAt") select 'n' || i, $1, $2, 'm' || i, now() - interval '30 minutes' from generate_series(1, $3) i`, [users.tech, orgs.b, MAX_MAILS_PER_HOUR - 1])
    for (let i = 0; i < 4; i++) await propose({ client: `agent-${i}-${RUN}` })
    const replicas = [notifier(), notifier(), notifier()]
    await Promise.all(replicas.map((r) => r.pass()))
    expect(replicas.flatMap((r) => r.sent)).toHaveLength(1)
  })
})

describe('arrêt de la console', () => {
  it('attend le courriel en cours et sa trace, sans réserver la demande suivante', async () => {
    await enable('tech')
    const first = await propose({ age: 30 })
    await propose({ client: `suivant-${RUN}` })
    let deliver = () => {}
    let started = () => {}
    const sending = new Promise<void>((resolve) => (started = resolve))
    const { pass, stop, audit } = notifier({ mailer: { send: () => new Promise<void>((resolve) => ((deliver = resolve), started())) } })
    const running = pass()
    await sending
    let stopped = false
    const stop$ = stop().then(() => (stopped = true))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(stopped).toBe(false)
    deliver()
    await stop$
    expect(audit.entries.map((e) => [e.target.id, e.result])).toEqual([[first, 'success']])
    expect([await running, await notices(), await pass()]).toEqual([1, [first], 0])
  })

  it('arrêt demandé pendant les lectures d’un groupe : rien n’est réservé ni envoyé', async () => {
    await enable('tech')
    await propose()
    let stop: () => Promise<void> = async () => {}
    let stopping: Promise<void> | undefined
    // Le signal arrive après la relecture du destinataire, juste avant la réservation.
    const dataPool = {
      query: (text: string, values?: unknown[]) => {
        if (text.includes('cardinality(r.machine_ids)')) stopping = stop()
        return pool.query(text, values)
      },
    } as unknown as typeof pool
    const run = notifier({ dataPool })
    stop = run.stop
    expect(await run.pass()).toBe(0)
    await stopping
    expect(stopping).toBeDefined()
    expect([run.sent, await notices(), run.audit.entries]).toEqual([[], [], []])
  })
})

describe('panne du courrier', () => {
  it('serveur injoignable : rien de réservé, la demande reste intacte et part au retour du serveur', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await enable('tech')
    const id = await propose()
    const send = vi.fn(async () => {})
    expect(await notifier({ mailer: { send, verify: async () => Promise.reject(new Error('ECONNREFUSED')) } }).pass()).toBe(0)
    expect([send.mock.calls.length, await notices()]).toEqual([0, []])
    expect((await pool.query(`select status from rmm.ai_action_request where id = $1`, [id])).rows[0].status).toBe('pending')
    expect(await notifier().pass()).toBe(1)
    log.mockRestore()
  })

  it.each([
    ['refus temporaire (4xx) : pourra repartir', Object.assign(new Error('greylisted'), { responseCode: 451 }), 0, 0],
    ['refus définitif (5xx) : pas de nouvel essai, échec tracé', Object.assign(new Error('inconnu'), { responseCode: 550 }), 1, 1],
    ['issue inconnue : pas de nouvel essai, échec tracé', new Error('Connection closed'), 1, 1],
  ])('%s', async (_case, error, kept, traced) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await enable('tech')
    await propose()
    const { pass, audit } = notifier({ mailer: { send: async () => Promise.reject(error) } })
    expect(await pass()).toBe(0)
    expect(await notices()).toHaveLength(kept)
    expect(audit.entries.map((e) => [e.result, e.details.error])).toEqual(Array.from({ length: traced }, () => ['failure', 'MAIL_NOT_SENT']))
    log.mockRestore()
  })

  it('serveur muet : l’envoi est abandonné au délai, le passage s’arrête', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await enable('tech')
    await propose()
    const second = await propose({ client: `autre-${RUN}`, age: 16 })
    expect(await notifier({ sendTimeoutMs: 20, mailer: { send: () => new Promise(() => {}) } }).pass()).toBe(0)
    // La demande de l'autre agent n'est pas réservée : elle part au retour du serveur.
    expect(await notices()).toHaveLength(1)
    expect(await notifier().pass()).toBe(1)
    expect(await notices()).toContain(second)
    log.mockRestore()
  })
})

describe('trace et conservation', () => {
  it('écrite dans le journal de l’organisation', async () => {
    await enable('tech')
    const id = await propose()
    await notifier({ audit: createRmmAuditSink(pool, createMemoryAuditSink()) }).pass()
    const res = await pool.query(`select organization_id, actor_kind, outcome from rmm.audit_log where action = 'ai_action.notified' and target_id = $1`, [id])
    expect(res.rows).toEqual([{ organization_id: orgs.a, actor_kind: 'system', outcome: 'success' }])
  })

  it('le registre est purgé après 24 heures', async () => {
    await pool.query(`insert into "aiActionNotice" ("id", "userId", "organizationId", "mailId", "createdAt") values ('vieux', 'u', 'o', 'm', now() - interval '25 hours'), ('jeune', 'u', 'o', 'm', now() - interval '23 hours')`)
    const run = (dryRun: boolean) => runConsoleRetention({ authPool: pool, dataPool: pool, audit: createMemoryAuditSink(), config: { historyDays: 365, contractPurgeDays: 30, dryRun } })
    expect((await run(true))?.aiActionNotices).toBe(1)
    expect((await run(false))?.aiActionNotices).toBe(1)
    expect(await notices()).toEqual(['jeune'])
  })
})

describe('réglage de la personne', () => {
  const PATH = '/api/console/ai-action-mail'

  it('désactivé, activé dans la langue de la console, désactivé ; le compte des autres est intact', async () => {
    const client = new Client(auth)
    expect((await client.send(web, 'GET', PATH)).status).toBe(401)
    expect((await client.send(web, 'PUT', PATH, { enabled: true })).status).toBe(401)
    await client.signIn(email('tech'), PASSWORD)
    expect((await client.send(web, 'GET', PATH)).json).toEqual({ enabled: false, available: true })
    expect((await client.send(web, 'PUT', PATH, { enabled: true, userId: users.owner })).json).toEqual({ enabled: true, available: true })
    const stored = async () => (await pool.query(`select "id", "aiActionMail" as "mail" from "user" where "aiActionMail" is not null`)).rows
    expect(await stored()).toEqual([{ id: users.tech, mail: 'fr' }])
    for (const body of [{}, { enabled: 'true' }]) expect((await client.send(web, 'PUT', PATH, body)).status).toBe(400)
    expect((await client.send(web, 'PUT', PATH, { enabled: false })).json).toEqual({ enabled: false, available: true })
    expect(await stored()).toEqual([])
  })

  it('sans serveur de courriel : activation refusée, désactivation possible', async () => {
    smtpConfigured = false
    await enable('tech')
    const client = new Client(auth)
    await client.signIn(email('tech'), PASSWORD)
    expect((await client.send(web, 'GET', PATH)).json).toEqual({ enabled: true, available: false })
    expect((await client.send(web, 'PUT', PATH, { enabled: false })).status).toBe(200)
    const refused = await client.send(web, 'PUT', PATH, { enabled: true })
    expect([refused.status, refused.json?.data?.code]).toEqual([409, 'MAIL_NOT_CONFIGURED'])
  })

  it('origine étrangère refusée ; la colonne ne sort pas de l’API de Better Auth', async () => {
    await enable('tech')
    const client = new Client(auth)
    await client.signIn(email('tech'), PASSWORD)
    const foreign: WebHandler = (request) => {
      const headers = new Headers(request.headers)
      headers.set('origin', 'https://ailleurs.example')
      return web(new Request(request, { headers }))
    }
    expect((await client.send(foreign, 'PUT', PATH, { enabled: false })).status).toBe(403)
    expect(JSON.stringify((await client.get('/get-session')).json)).not.toContain('aiActionMail')
  })
})
