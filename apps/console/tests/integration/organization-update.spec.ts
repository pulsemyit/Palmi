// Modification d'une organisation par ses membres (`/organization/update`, issue #309) : le slug, par lequel la CLI
// d'exploitation et l'amorçage la désignent, est refusé ; nom et logo sont bornés ; l'audit nomme les champs, sans
// leur valeur. Un nom ou un slug déjà enregistré hors de ces règles ne bloque rien.
// Better Auth réel sur PostgreSQL ; la base est relue après chaque refus.
import { randomBytes } from 'node:crypto'

import type pg from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { createMemoryAuditSink } from '../../server/lib/audit'
import { createAuth, type Auth } from '../../server/lib/auth'
import { createPool } from '../../server/lib/db'
import { createMemoryMailer } from '../../server/lib/mailer'
import { migrate } from '../../server/scripts/migrate'
import { BASE_URL, Client } from './helpers'

const RUN = randomBytes(4).toString('hex')
const PASSWORD = `Orga-${randomBytes(9).toString('base64url')}!3`
const NAME = `Organisation ${RUN}`
const SLUG = `organisation-${RUN}`
const email = (key: string) => `${key}-${RUN}@organisation.example`

let pool: pg.Pool
let auth: Auth
let organizationId = ''
const audit = createMemoryAuditSink()
const users: Record<string, string> = {}
const clients: Record<string, Client> = {}

interface Stored {
  name: string
  slug: string
  logo: string | null
}

async function stored(): Promise<Stored | undefined> {
  return (await pool.query<Stored>(`select "name", "slug", "logo" from "organization" where "id" = $1`, [organizationId])).rows[0]
}

const update = (key: string, data: Record<string, unknown>) => (clients[key] as Client).post('/organization/update', { organizationId, data })

beforeAll(async () => {
  const url = process.env.DATABASE_URL as string
  await migrate(url)
  pool = createPool(url, 4)
  const config = { baseUrl: BASE_URL, secret: randomBytes(32).toString('base64url'), jwtIssuer: BASE_URL, jwtAudience: 'rmm-server', production: false }
  auth = createAuth({ config, pool, mailer: createMemoryMailer(), audit })
  const ctx = await auth.$context
  for (const key of ['owner', 'admin']) {
    const created = await ctx.internalAdapter.createUser({ email: email(key), name: key, emailVerified: true, role: 'user' }, { method: 'admin' })
    await ctx.internalAdapter.linkAccount({ userId: created.id, providerId: 'credential', accountId: created.id, password: await ctx.password.hash(PASSWORD) })
    users[key] = created.id
  }
  const org = await auth.api.createOrganization({ body: { name: NAME, slug: SLUG, userId: users.owner as string } })
  if (!org) throw new Error('organisation non créée')
  organizationId = org.id
  await auth.api.addMember({ body: { userId: users.admin as string, role: 'admin', organizationId } })
  for (const key of ['owner', 'admin']) {
    clients[key] = new Client(auth)
    await clients[key].signIn(email(key), PASSWORD)
  }
})

beforeEach(async () => {
  await pool.query(`update "organization" set "name" = $2, "slug" = $3, "logo" = null where "id" = $1`, [organizationId, NAME, SLUG])
})

afterAll(async () => {
  if (!pool) return
  const ids = Object.values(users)
  await pool.query(`delete from "member" where "organizationId" = $1`, [organizationId])
  await pool.query(`delete from "organization" where "id" = $1`, [organizationId])
  for (const table of ['session', 'account']) await pool.query(`delete from "${table}" where "userId" = any($1)`, [ids])
  await pool.query(`delete from "user" where "id" = any($1)`, [ids])
  await pool.end()
})

describe('slug : réservé à l’exploitant de l’instance', () => {
  it.each(['owner', 'admin'])('%s : 403, rien ne change, pas même le nom envoyé avec lui', async (key) => {
    for (const data of [{ slug: `autre-${RUN}` }, { slug: 'Hors Motif\u0007' }, { name: 'Renommée', slug: `autre-${RUN}` }]) {
      const res = await update(key, data)
      expect([res.status, res.json?.code]).toEqual([403, 'ORGANIZATION_SLUG_READ_ONLY'])
      expect(await stored()).toEqual({ name: NAME, slug: SLUG, logo: null })
    }
    expect(audit.entries.at(-1)).toMatchObject({
      action: 'organization.update',
      result: 'denied',
      actor: { userId: users[key] },
      organizationId,
      details: { fields: 'name,slug', error: 'ORGANIZATION_SLUG_READ_ONLY' },
    })
  })
})

describe('nom et logo : bornés', () => {
  it.each<[string, Record<string, unknown>, string]>([
    ['nom vide', { name: '   ' }, 'ORGANIZATION_NAME_INVALID'],
    ['nom de 101 caractères', { name: 'x'.repeat(101) }, 'ORGANIZATION_NAME_INVALID'],
    ['nom sur deux lignes', { name: 'Atelier\nEssai' }, 'ORGANIZATION_NAME_INVALID'],
    ['logo de 101 caractères', { logo: 'x'.repeat(101) }, 'ORGANIZATION_LOGO_INVALID'],
    ['logo avec caractère de contrôle', { logo: 'a\u0000' }, 'ORGANIZATION_LOGO_INVALID'],
  ])('refusé, base inchangée : %s', async (_label, data, code) => {
    const res = await update('owner', data)
    expect([res.status, res.json?.code]).toEqual([400, code])
    expect(await stored()).toEqual({ name: NAME, slug: SLUG, logo: null })
  })

  it('accepté, espaces autour retirés ; l’audit nomme les champs, sans leur valeur', async () => {
    const res = await update('admin', { name: `  ${'x'.repeat(100)}  `, logo: 'https://logo.example/a.png' })
    expect(res.status, JSON.stringify(res.json)).toBe(200)
    expect(await stored()).toEqual({ name: 'x'.repeat(100), slug: SLUG, logo: 'https://logo.example/a.png' })
    const entry = audit.entries.at(-1)
    expect(entry).toMatchObject({ action: 'organization.update', result: 'success', details: { fields: 'logo,name' } })
    expect(JSON.stringify(entry)).not.toContain('logo.example')
  })
})

describe('valeurs déjà enregistrées hors de ces règles', () => {
  it('un autre champ se modifie, et l’écran des paramètres (nom seul) renomme sans toucher au slug', async () => {
    const legacy = { name: 'n'.repeat(180), slug: 'Ancien_Slug Hors Motif' }
    await pool.query(`update "organization" set "name" = $2, "slug" = $3 where "id" = $1`, [organizationId, legacy.name, legacy.slug])
    expect((await update('owner', { logo: 'l' })).status).toBe(200)
    expect(await stored()).toEqual({ ...legacy, logo: 'l' })
    expect((await update('owner', { name: 'Nom court' })).status).toBe(200)
    expect(await stored()).toEqual({ name: 'Nom court', slug: legacy.slug, logo: 'l' })
  })
})
