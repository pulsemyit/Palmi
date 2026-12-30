// Préparation de l'instance au profil certifié (ADR 0049 § 4 et § 5 ; essais 26-e, 26-f, P-d, P-e et P-f) :
// Better Auth réel et vraies migrations de rmm-server, dans deux schémas propres à la suite, car la
// préparation ferme TOUTES les sessions de l'instance.
//
// Les essais sur les jetons rejouent la bibliothèque telle qu'elle est : ils échouent si une mise à jour de
// `@better-auth/oauth-provider` change l'ordre de ses contrôles.
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'

import { CSPN_PROFILE, type Profile } from '@rmm/shared/profile'
import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createMemoryAuditSink } from '../../server/lib/audit'
import { createAuth, type Auth } from '../../server/lib/auth'
import { prepareProfile, profileCensus, profileStatus } from '../../server/lib/cli/profile'
import { checkSchemaName, createDataPool, createPool } from '../../server/lib/db'
import { createMemoryMailer } from '../../server/lib/mailer'
import { listMcpConnections } from '../../server/lib/mcp-tokens'
import { checkPreparedInstance, readProfileMark } from '../../server/lib/profile-mark'
import { createAiAccessReader } from '../../server/lib/rmm-schema'
import { migrate } from '../../server/scripts/migrate'
import { BASE_URL, Client, uniqueTestIp } from './helpers'

const RUN = randomBytes(4).toString('hex')
const AUTH = checkSchemaName(`profil_auth_${RUN}`)
const RMM = checkSchemaName(`profil_rmm_${RUN}`)
const PASSWORD = `Profil-${randomBytes(9).toString('base64url')}!7`
const SECRET = randomBytes(32).toString('base64url')
const REDIRECT = 'http://127.0.0.1:53682/callback'
const RESOURCE = `${BASE_URL}/mcp`
const ORG = 'org-profil'
/** Copie complète du profil : celui de la version refuse la préparation tant qu'il est incomplet. */
const PROFILE: Profile = { ...CSPN_PROFILE, definition: { ...CSPN_PROFILE.definition, complete: true } }

let pool: pg.Pool
let dataPool: pg.Pool
/** Console hors du profil, puis dans le profil, sur la même base. */
let auth: Auth
let certified: Auth
const deps = () => ({ pool, dataPool, schema: RMM })
const users: Record<string, string> = {}

beforeAll(async () => {
  const url = process.env.DATABASE_URL as string
  await migrate(url, { target: AUTH, legacy: [] })
  pool = createPool(url, 4, AUTH)
  dataPool = createDataPool(url, 4)
  await dataPool.query(`create schema ${RMM}`)
  const dir = new URL('../../../../crates/server-core/migrations/', import.meta.url)
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.up.sql')).sort()) {
    await dataPool.query(readFileSync(new URL(file, dir), 'utf8').replace(/\brmm\./g, `${RMM}.`))
  }
  const authFor = (profile: Profile | null) =>
    createAuth({
      config: { baseUrl: BASE_URL, secret: SECRET, jwtIssuer: BASE_URL, jwtAudience: 'rmm-server', production: false, mcpEnabled: !profile, profile },
      pool,
      mailer: createMemoryMailer(),
      audit: createMemoryAuditSink(),
      aiAccess: createAiAccessReader(pool, RMM, dataPool),
    })
  auth = authFor(null)
  certified = authFor(PROFILE)
  const ctx = await auth.$context
  for (const key of ['alice', 'bob']) {
    const user = await ctx.internalAdapter.createUser({ email: email(key), name: key, emailVerified: true, role: 'user' }, { method: 'admin' })
    await ctx.internalAdapter.linkAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await ctx.password.hash(PASSWORD) })
    users[key] = user.id
  }
})

afterAll(async () => {
  await pool.query(`drop schema if exists ${AUTH} cascade`)
  await dataPool.query(`drop schema if exists ${RMM} cascade`)
  await pool.end()
  await dataPool.end()
})

beforeEach(async () => {
  for (const table of ['oauthAccessToken', 'oauthRefreshToken', 'oauthConsent', 'session', 'verification']) await pool.query(`delete from "${table}"`)
  await dataPool.query(`delete from ${RMM}.instance_profile_marks`)
})

const email = (key: string) => `${key}-${RUN}@profil.example`

async function signedIn(key: string, on = auth): Promise<Client> {
  const client = new Client(on)
  await client.signIn(email(key), PASSWORD)
  return client
}

type Resp = { status: number; json: any; location: string | null }

async function anonymous(on: Auth, method: 'GET' | 'POST', path: string, body?: URLSearchParams | object, bearer?: string): Promise<Resp> {
  const headers = new Headers({ 'x-rmm-client-ip': uniqueTestIp() })
  if (bearer) headers.set('authorization', `Bearer ${bearer}`)
  if (body) headers.set('content-type', body instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'application/json')
  const payload = body instanceof URLSearchParams ? body.toString() : body && JSON.stringify(body)
  const res = await on.handler(new Request(`${BASE_URL}/api/auth${path}`, { method, headers, body: payload }))
  const text = await res.text()
  return { status: res.status, json: text.startsWith('{') ? JSON.parse(text) : text, location: res.headers.get('location') }
}

async function registerClient(): Promise<string> {
  const res = await anonymous(auth, 'POST', '/oauth2/register', {
    client_name: `Client ${RUN}`,
    redirect_uris: [REDIRECT],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
  })
  expect(res.status, JSON.stringify(res.json)).toBeLessThan(300)
  return res.json.client_id
}

/** `resource` absent : le jeton d'accès est opaque, donc enregistré en base ; présent : c'est un JWT. */
async function askAuthorization(client: Client, clientId: string, resource?: string) {
  const verifier = randomBytes(32).toString('base64url')
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    scope: 'openid profile email offline_access',
    state: 'etat',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    ...(resource ? { resource } : {}),
  })
  const res = await client.get(`/oauth2/authorize?${query}`)
  return { verifier, resource, to: new URL(res.headers.get('location') ?? res.json.url, BASE_URL) }
}

async function consentCode(client: Client, clientId: string, resource?: string) {
  const asked = await askAuthorization(client, clientId, resource)
  expect(asked.to.pathname).toBe('/consent')
  const decided = await client.post('/oauth2/consent', { accept: true, oauth_query: asked.to.search.slice(1) })
  expect(decided.status, JSON.stringify(decided.json)).toBe(200)
  const back = new URL(decided.headers.get('location') ?? decided.json.url, BASE_URL)
  return { ...asked, code: back.searchParams.get('code') as string }
}

const exchange = (on: Auth, clientId: string, grant: { code: string; verifier: string; resource?: string }) =>
  anonymous(
    on,
    'POST',
    '/oauth2/token',
    new URLSearchParams({ grant_type: 'authorization_code', code: grant.code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: grant.verifier, ...(grant.resource ? { resource: grant.resource } : {}) }),
  )
const refresh = (on: Auth, clientId: string, token: string) => anonymous(on, 'POST', '/oauth2/token', new URLSearchParams({ grant_type: 'refresh_token', refresh_token: token, client_id: clientId }))
const userinfo = (on: Auth, token: string) => anonymous(on, 'GET', '/oauth2/userinfo', undefined, token)

async function connect(client: Client, clientId: string, resource?: string) {
  const res = await exchange(auth, clientId, await consentCode(client, clientId, resource))
  expect(res.status, JSON.stringify(res.json)).toBe(200)
  return res.json as { access_token: string; refresh_token: string }
}

const AUTH_TABLES = ['user', 'account', 'session', 'verification', 'oauthClient', 'oauthAccessToken', 'oauthRefreshToken', 'oauthConsent']
const FLEET_TABLES = ['machine_groups', 'machines', 'ai_action_request', 'command_jobs', 'command_results', 'agent_releases', 'agent_update_campaigns', 'agent_update_targets', 'agent_download_links']

/** Identifiants de toutes les lignes, table par table. */
async function rows(): Promise<Record<string, string[]>> {
  const found: Record<string, string[]> = {}
  for (const table of AUTH_TABLES) found[table] = (await pool.query<{ id: string }>(`select "id"::text as id from "${table}" order by 1`)).rows.map((r) => r.id)
  for (const table of FLEET_TABLES) {
    const id = table === 'agent_update_targets' ? 'campaign_id::text || machine_id::text' : table === 'command_results' ? 'job_id::text || machine_id::text' : 'id::text'
    found[table] = (await dataPool.query<{ id: string }>(`select ${id} as id from ${RMM}.${table} order by 1`)).rows.map((r) => r.id)
  }
  return found
}

/** Un parc avec tout ce que la préparation ferme, et un appareil hors profil. */
async function seedFleet() {
  const [group, windows, linux, release, campaign, link, job] = Array.from({ length: 7 }, () => randomUUID())
  const requests = { pending: randomUUID(), approving: randomUUID(), session: randomUUID(), closed: randomUUID() }
  const q = (sql: string, params: unknown[] = []) => dataPool.query(sql.replaceAll('rmm.', `${RMM}.`), params)
  await q(`insert into rmm.machine_groups (id, organization_id, name) values ($1, $2, $3)`, [group, ORG, `Postes ${group}`])
  for (const [id, os] of [[windows, 'windows'], [linux, 'linux']]) {
    await q(
      `insert into rmm.machines (id, organization_id, group_id, agent_id, public_key, hostname, os_family, arch, agent_version) values ($1, $2, $3, $4, $4, $5, $6, 'x86_64', '0.1.0')`,
      [id, ORG, group, randomBytes(32), `PC-${os}`, os],
    )
  }
  await q(
    `insert into rmm.ai_action_request (id, organization_id, requested_by, client_id, kind, reason, shell, context, timeout_secs, script_body, script_sha256, machine_ids, expires_at)
     values ($1, $2, 'u', 'c', 'execution', 'motif', 'powershell', 'system', 60, 'hostname', 'x', array[$3::uuid], now() + interval '10 minutes')`,
    [requests.pending, ORG, windows],
  )
  for (const [id, status, closed] of [[requests.approving, 'approving', null], [requests.session, 'approved', null], [requests.closed, 'approved', new Date(0)]] as const) {
    await q(
      `insert into rmm.ai_action_request (id, organization_id, requested_by, client_id, kind, reason, machine_ids, duration_minutes, expires_at, status, decided_by, decided_at, session_closed_at)
       values ($1, $2, 'u', 'c', 'desktop_session', 'motif', array[$3::uuid], 30, now() + interval '10 minutes', $4, 'u', now(), $5)`,
      [id, ORG, windows, status, closed],
    )
  }
  await q(
    `insert into rmm.command_jobs (id, organization_id, author, shell, context, script, timeout_secs, max_output_bytes, ai_action_request_id) values ($1, $2, 'u', 'powershell', 'system', 'hostname', 60, 1000, $3)`,
    [job, ORG, requests.closed],
  )
  await q(`insert into rmm.command_results (job_id, machine_id, organization_id, status) values ($1, $2, $3, 'running')`, [job, windows, ORG])
  await q(`insert into rmm.agent_releases (id, version, os_family, arch, file_name, sha256, size_bytes, published_by) values ($1, $2, 'windows', 'x86_64', 'a.exe', $3, 1, 'u')`, [release, `9.${release!.slice(0, 8)}`, randomBytes(32)])
  await q(
    `insert into rmm.agent_update_campaigns (id, organization_id, name, version, batch_size, failure_threshold_percent, rollback_after_secs, created_by, deadline_at) values ($1, $2, 'C', '9.0.0', 1, 10, 60, 'u', now() + interval '1 day')`,
    [campaign, ORG],
  )
  await q(`insert into rmm.agent_update_targets (campaign_id, machine_id, organization_id, release_id) values ($1, $2, $3, $4)`, [campaign, windows, ORG, release])
  await q(`insert into rmm.agent_download_links (id, organization_id, release_id, token_hash, created_by, expires_at) values ($1, $2, $3, $4, 'u', now() + interval '1 day')`, [link, ORG, release, randomBytes(32)])
  return { requests, campaign: campaign!, link: link!, release: release! }
}

const fleetRow = async (table: string, id: string) => (await dataPool.query(`select * from ${RMM}.${table} where id = $1`, [id])).rows[0]
const counts = (lines: { key: string; count: number }[]) => Object.fromEntries(lines.map((l) => [l.key, l.count]))
const instanceEvents = async () => (await dataPool.query<{ n: number }>(`select count(*)::int as n from ${RMM}.instance_audit_log`)).rows[0]!.n

describe('accès OAuth accordés avant le profil (26-e)', () => {
  it('jeton d’accès, rafraîchissement et consentement refusés dans le profil puis hors du profil, sans ligne supprimée', async () => {
    const clientId = await registerClient()
    const alice = await signedIn('alice')
    const tokens = await connect(alice, clientId)
    expect(tokens.access_token.split('.'), 'jeton opaque attendu').toHaveLength(1)
    expect((await userinfo(auth, tokens.access_token)).status).toBe(200)
    // Rotation : l'ancien jeton de rafraîchissement est déjà `revoked`, sans être expiré.
    const rotated = await refresh(auth, clientId, tokens.refresh_token)
    expect(rotated.status, JSON.stringify(rotated.json)).toBe(200)
    // Code délivré, pas encore échangé (jeton pour /mcp : l'échange resterait possible sans la préparation).
    const bob = await signedIn('bob')
    const pending = await consentCode(bob, clientId, RESOURCE)
    expect(await listMcpConnections(pool, users.alice!)).toHaveLength(1)

    const before = await rows()
    await prepareProfile(PROFILE, deps(), 'essai 26-e')
    expect(await rows()).toEqual(before)

    // Dans le profil : le serveur d'autorisation n'existe plus.
    expect((await refresh(certified, clientId, rotated.json.refresh_token)).status).toBe(404)
    expect((await userinfo(certified, rotated.json.access_token)).status).toBe(404)

    // Hors du profil, la bibliothèque est de nouveau montée : elle refuse, et ne supprime aucun jeton.
    for (const token of [tokens.refresh_token, rotated.json.refresh_token]) {
      const replayed = await refresh(auth, clientId, token)
      expect([replayed.status, replayed.json.error]).toEqual([400, 'invalid_grant'])
    }
    for (const token of [tokens.access_token, rotated.json.access_token]) expect((await userinfo(auth, token)).status).toBeGreaterThanOrEqual(400)
    const kept = await rows()
    for (const table of ['oauthAccessToken', 'oauthRefreshToken', 'oauthConsent', 'oauthClient']) expect([table, kept[table]]).toEqual([table, before[table]])
    expect((await exchange(auth, clientId, pending)).status).toBeGreaterThanOrEqual(400)

    // Le consentement ne vaut plus : la personne reconnectée doit de nouveau donner son accord.
    expect(await listMcpConnections(pool, users.alice!)).toEqual([])
    const back = await signedIn('alice')
    expect((await askAuthorization(back, clientId)).to.pathname).toBe('/consent')
    const fresh = await connect(back, clientId)
    expect(await listMcpConnections(pool, users.alice!)).toHaveLength(1)
    // Un ancien jeton rejoué ne coupe pas l'accès neuf.
    expect((await refresh(auth, clientId, tokens.refresh_token)).status).toBe(400)
    expect((await userinfo(auth, fresh.access_token)).status).toBe(200)
  })

  it('limite connue (§ 5) : hors du profil, révoquer soi-même un ancien jeton retire aussi les jetons neufs', async () => {
    const clientId = await registerClient()
    const old = await connect(await signedIn('alice'), clientId)
    await prepareProfile(PROFILE, deps(), 'essai')
    const fresh = await connect(await signedIn('alice'), clientId)
    await anonymous(auth, 'POST', '/oauth2/revoke', new URLSearchParams({ token: old.refresh_token, token_type_hint: 'refresh_token', client_id: clientId }))
    // Des accès sont retirés, jamais rendus : ni l'ancien ni le neuf ne se rafraîchit.
    for (const token of [old.refresh_token, fresh.refresh_token]) expect((await refresh(auth, clientId, token)).status).toBe(400)
    expect((await rows()).oauthRefreshToken).toEqual([])
  })
})

describe('sessions et parc', () => {
  it('P-e : toutes les sessions sont fermées, la reconnexion reste possible', async () => {
    const clients = [await signedIn('alice'), await signedIn('alice'), await signedIn('bob')]
    for (const client of clients) expect((await client.get('/get-session')).json?.user).toBeTruthy()
    const { lines } = await prepareProfile(PROFILE, deps(), 'essai P-e')
    expect(counts(lines).sessions).toBe(3)
    for (const client of clients) expect((await client.get('/get-session')).json).toBeNull()
    const back = await signedIn('alice', certified)
    expect((await back.get('/get-session')).json.user.id).toBe(users.alice)
  })

  it('26-f et P-f : demandes, session visuelle, campagne et lien clos et tracés ; aucune ligne supprimée', async () => {
    const fleet = await seedFleet()
    await signedIn('alice')
    const before = await rows()
    const events = await instanceEvents()

    const census = await profileCensus(PROFILE, deps())
    expect(counts(census.lines)).toMatchObject({ sessions: 1, aiPending: 1, aiApproving: 1, aiSessions: 1, campaigns: 1, links: 1 })
    expect(census.aiExecutions).toBe(1)
    expect(census.offProfileMachines).toEqual([{ organizationId: ORG, hostname: 'PC-linux', os: 'linux', arch: 'x86_64' }])
    // À blanc : rien n'a bougé.
    expect((await fleetRow('ai_action_request', fleet.requests.pending)).status).toBe('pending')
    expect(await instanceEvents()).toBe(events)
    expect(await readProfileMark(dataPool, RMM)).toBeNull()

    const done = await prepareProfile(PROFILE, deps(), 'essai 26-f')
    expect(done.lines).toEqual(census.lines)
    expect(await rows()).toEqual(before)

    // `cancelled` et `refused` sont définitifs : rmm-server ne réserve qu'une demande `pending`.
    expect(await fleetRow('ai_action_request', fleet.requests.pending)).toMatchObject({ status: 'cancelled', decided_by: 'system:cli', execution_id: null })
    expect(await fleetRow('ai_action_request', fleet.requests.approving)).toMatchObject({ status: 'refused', execution_id: null })
    expect((await fleetRow('ai_action_request', fleet.requests.session)).session_closed_at).toBeInstanceOf(Date)
    expect((await fleetRow('ai_action_request', fleet.requests.closed)).session_closed_at).toEqual(new Date(0))
    expect(await fleetRow('agent_update_campaigns', fleet.campaign)).toMatchObject({ status: 'cancelled', finished_at: expect.any(Date) })
    const target = await dataPool.query(`select status, reason from ${RMM}.agent_update_targets where campaign_id = $1`, [fleet.campaign])
    expect(target.rows).toEqual([{ status: 'cancelled', reason: 'campagne annulée' }])
    expect(await fleetRow('agent_download_links', fleet.link)).toMatchObject({ revoked_by: 'system:cli', revoked_at: expect.any(Date) })

    const trace = await dataPool.query(`select action, target_id, details->>'reason' as reason from ${RMM}.audit_log where organization_id = $1 and actor_id = 'system:cli' order by action, target_id`, [ORG])
    expect(trace.rows).toEqual(
      [
        ['agent_release.link_revoke', fleet.release],
        ['agent_update.campaign.cancel', fleet.campaign],
        ['ai_action.cancelled', fleet.requests.pending],
        ['ai_action.refused', fleet.requests.approving],
        ['desktop.ai_session.close', fleet.requests.session],
      ].map(([action, target_id]) => ({ action, target_id, reason: 'essai 26-f' })),
    )
    const summary = await dataPool.query(`select actor_id, target_kind, details from ${RMM}.instance_audit_log where action = 'instance.profile.prepared' and details->>'mark_id' = $1`, [done.markId])
    expect(summary.rows).toEqual([
      { actor_id: 'system:cli', target_kind: 'instance', details: expect.objectContaining({ revision: PROFILE.definition.revision, digest: PROFILE.digest, reason: 'essai 26-f', invalidated: counts(done.lines) }) },
    ])

    // Rejouable : plus rien à fermer, une marque neuve remplace la précédente.
    const again = await prepareProfile(PROFILE, deps(), 'essai')
    expect(again.lines.filter((l) => l.count > 0)).toEqual([])
    expect((await readProfileMark(dataPool, RMM))?.id).toBe(again.markId)
  })
})

describe('entrées d’audit en attente d’envoi au collecteur', () => {
  it('comptées et inscrites, sans être retirées de la file ni du journal ; la préparation continue', async () => {
    const queue = async () => (await dataPool.query(`select position, entry_id from ${RMM}.audit_export_queue order by position`)).rows
    const ranges = async () => (await dataPool.query(`select next_id, to_id from ${RMM}.audit_export_ranges order by id`)).rows
    const journal = async () => (await dataPool.query<{ id: string }>(`select id from ${RMM}.instance_audit_log order by id`)).rows.map((r) => r.id)
    await dataPool.query(`insert into ${RMM}.audit_export_queue (journal, entry_id, event_id) values ('instance', 900001, gen_random_uuid()), ('instance', 900002, gen_random_uuid())`)
    await dataPool.query(`insert into ${RMM}.audit_export_ranges (journal, next_id, to_id) values ('organization', 11, 15)`)
    const [queued, ranged, entries] = [await queue(), await ranges(), await journal()]
    try {
      expect((await profileCensus(PROFILE, deps())).auditNotExported).toBe(7)
      const done = await prepareProfile(PROFILE, deps(), 'essai')
      expect(done.auditNotExported).toBe(7)
      const trace = await dataPool.query(`select details->'audit_entries_not_exported' as n from ${RMM}.instance_audit_log where details->>'mark_id' = $1`, [done.markId])
      expect(trace.rows).toEqual([{ n: 7 }])
      expect([await queue(), await ranges()]).toEqual([queued, ranged])
      expect((await journal()).slice(0, entries.length)).toEqual(entries)
      await checkPreparedInstance(PROFILE, deps())
    } finally {
      await dataPool.query(`delete from ${RMM}.audit_export_queue`)
      await dataPool.query(`delete from ${RMM}.audit_export_ranges`)
    }
  })
})

describe('marque et démarrage de la console', () => {
  it('P-d : refus sans marque, autre définition ou jeton actif ; la sortie ne rétablit rien', async () => {
    const clientId = await registerClient()
    const tokens = await connect(await signedIn('alice'), clientId)
    await expect(checkPreparedInstance(PROFILE, deps())).rejects.toThrow(/instance non préparée.*console-admin profile prepare/)

    await prepareProfile(PROFILE, deps(), 'essai P-d')
    expect(await checkPreparedInstance(PROFILE, deps())).toMatchObject({ profile: 'cspn', revision: PROFILE.definition.revision, enteredAt: null })
    expect((await profileStatus(PROFILE, deps())).join('\n')).toContain('préparée pour cette définition')
    await expect(checkPreparedInstance({ ...PROFILE, digest: '0'.repeat(64) }, deps())).rejects.toThrow('autre définition')
    await expect(checkPreparedInstance({ ...PROFILE, definition: { ...PROFILE.definition, revision: PROFILE.definition.revision + 1 } }, deps())).rejects.toThrow('autre définition')

    // Sortie, comme rmm-server la fait : la marque est fermée, l'ancien accès reste refusé.
    await dataPool.query(`update ${RMM}.instance_profile_marks set closed_at = now()`)
    expect((await refresh(auth, clientId, tokens.refresh_token)).status).toBe(400)
    await expect(checkPreparedInstance(PROFILE, deps())).rejects.toThrow('instance non préparée')

    // Accès accordé hors du profil, puis marque ramenée telle quelle : le jeton actif bloque la console.
    await connect(await signedIn('alice'), clientId)
    await dataPool.query(`update ${RMM}.instance_profile_marks set closed_at = null`)
    await expect(checkPreparedInstance(PROFILE, deps())).rejects.toThrow('jeton(s) OAuth encore actif(s)')
  })

  it('profil incomplet : la préparation est refusée sans rien écrire, le recensement reste possible', async () => {
    const alice = await signedIn('alice')
    const incomplete = { ...PROFILE, definition: { ...PROFILE.definition, complete: false } }
    await expect(prepareProfile(incomplete, deps(), 'essai')).rejects.toThrow('profil incomplet')
    expect(counts((await profileCensus(incomplete, deps())).lines).sessions).toBe(1)
    expect((await alice.get('/get-session')).json?.user).toBeTruthy()
    expect(await readProfileMark(dataPool, RMM)).toBeNull()
  })

  it('panne après la validation des comptes : aucune marque, parc intact, et la commande se relance', async () => {
    const fleet = await seedFleet()
    const alice = await signedIn('alice')
    // La marque est refusée par la base : dernière étape, comptes déjà validés.
    await dataPool.query(`alter table ${RMM}.instance_profile_marks add constraint panne check (revision < 0) not valid`)
    try {
      await expect(prepareProfile(PROFILE, deps(), 'panne')).rejects.toThrow(/panne/)
    } finally {
      await dataPool.query(`alter table ${RMM}.instance_profile_marks drop constraint panne`)
    }
    expect((await alice.get('/get-session')).json).toBeNull()
    expect((await fleetRow('ai_action_request', fleet.requests.pending)).status).toBe('pending')
    await expect(checkPreparedInstance(PROFILE, deps())).rejects.toThrow('instance non préparée')
    await prepareProfile(PROFILE, deps(), 'relance')
    expect((await fleetRow('ai_action_request', fleet.requests.pending)).status).toBe('cancelled')
    await checkPreparedInstance(PROFILE, deps())
  })

  it('panne dans le parc : rien n’est validé, les sessions restent ouvertes', async () => {
    const fleet = await seedFleet()
    const alice = await signedIn('alice')
    await dataPool.query(`alter table ${RMM}.audit_log add constraint panne check (action <> 'ai_action.cancelled') not valid`)
    try {
      await expect(prepareProfile(PROFILE, deps(), 'panne')).rejects.toThrow(/panne/)
    } finally {
      await dataPool.query(`alter table ${RMM}.audit_log drop constraint panne`)
    }
    expect((await alice.get('/get-session')).json?.user).toBeTruthy()
    expect((await fleetRow('ai_action_request', fleet.requests.pending)).status).toBe('pending')
  })
})
