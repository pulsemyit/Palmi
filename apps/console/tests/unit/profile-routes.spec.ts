// Routes fermées par le profil d'instance certifié (ADR 0049, lot 4) : vrais intergiciels 00.ip-filter.ts et
// 00.profile.ts, dans l'ordre de Nitro, puis un gestionnaire qui note ce qui l'atteint. Le profil est posé à la
// place de `loadProfile`, qui le refuse tant qu'il est incomplet. Essais 26-a, 27-b, 27-c, 27-h, 27-j et IL-c de la note 17.
import { once } from 'node:events'
import { createServer, request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { CSPN_PROFILE, type Profile } from '@rmm/shared/profile'
import { createApp, createRouter, defineEventHandler, toNodeListener } from 'h3'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createAltchaChallenge, createUsedChallenges, verifyAltchaPayload, type AltchaUse } from '../../server/lib/altcha'

const state = vi.hoisted(() => ({ profile: null as unknown }))
vi.mock('../../server/lib/profile', () => ({ loadProfile: () => state.profile }))
// Better Auth, facturation et courriels : 00.ip-filter.ts ne s'en sert que pour une requête munie d'un cookie de session,
// qu'aucun cas n'envoie. Leur chargement prenait l'essentiel du délai du premier cas. Module vide : un usage échouerait.
vi.mock('../../server/utils/auth', () => ({}))

const ADMITTED = '203.0.113.7'
const REFUSED = '192.0.2.9'
const ORIGIN = 'https://site.example.test'
const KEY = 'k'.repeat(32)
const { nitro, betterAuth } = CSPN_PROFILE.definition.console
const { ipExemptions } = CSPN_PROFILE.definition
/** Un chemin concret par exemption retirée. `/mcp` ne passe pas par la console (Caddy l'envoie à rmm-server). */
const REMOVED = ipExemptions.removed
  .filter((path) => path !== '/mcp')
  .map((path) => path.replace('{slug}', 'a'.repeat(32)).replace('{token}', `rmm_apk_${'a'.repeat(43)}`).replace('/*', '/exemple').replace('*', ''))

let server: Server | undefined
let reached: string[] = []

/** Console montée comme par Nitro. Les formulaires du site sont les vrais, clés Brevo et ALTCHA posées. */
async function start(profile: Profile | null): Promise<number> {
  await stop()
  state.profile = profile
  reached = []
  vi.resetModules()
  vi.stubEnv('RMM_TRUSTED_PROXIES', '127.0.0.1/32')
  vi.stubEnv('RMM_CONSOLE_ALLOWED_CIDRS', '203.0.113.0/24')
  vi.stubEnv('BREVO_API_KEY', 'cle-factice')
  vi.stubEnv('ALTCHA_HMAC_KEY', KEY)
  vi.stubEnv('RMM_LEAD_LIST_CONTACT', '1')
  vi.stubEnv('RMM_LEAD_ALLOWED_ORIGINS', ORIGIN)
  const app = createApp()
  app.use((await import('../../server/middleware/00.ip-filter')).default)
  app.use((await import('../../server/middleware/00.profile')).default)
  const router = createRouter()
  router.use('/api/public/lead', (await import('../../server/api/public/lead')).default)
  router.use('/api/public/altcha-challenge', (await import('../../server/api/public/altcha-challenge')).default)
  app.use(router)
  app.use(
    defineEventHandler((event) => {
      reached.push(`${event.method} ${event.path}`)
      return { atteint: true }
    }),
  )
  server = createServer(toNodeListener(app))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as AddressInfo).port
}

async function stop(): Promise<void> {
  if (!server) return
  server.close()
  server.closeAllConnections()
  await once(server, 'close')
  server = undefined
}

/** Chemin envoyé tel quel : `fetch` le normaliserait. */
function call(port: number, method: string, path: string, options: { ip?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, agent: false, headers: { 'x-forwarded-for': options.ip ?? ADMITTED, ...options.headers } }, (res) => {
      let body = ''
      res.on('data', (chunk: Buffer) => (body += chunk.toString()))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
    })
    req.on('error', reject)
    req.end(options.body)
  })
}

const sample = (path: string) => path.replace('/**', '/exemple').replace(/:\w+/g, 'exemple-1')
/** `ANY` : GET et POST. */
function requests(routes: string[]): [string, string][] {
  return routes.flatMap((route) => {
    const [method = '', path = ''] = route.split(' ')
    return (method === 'ANY' ? ['GET', 'POST'] : [method]).map((m): [string, string] => [m, sample(path)])
  })
}
const EXCLUDED: [string, string][] = [...requests(nitro.excluded), ...requests(betterAuth.excluded.map((path) => `ANY ${path}`))]
const INCLUDED: [string, string][] = [...requests(nitro.included.filter((route) => !route.endsWith('/api/auth/**'))), ...requests(betterAuth.included.map((path) => `ANY ${path}`))]
const FORMS = ['/api/public/lead', '/api/public/altcha-challenge']

afterEach(async () => {
  await stop()
  vi.unstubAllEnvs()
})

describe('sans profil : produit inchangé (P-c)', () => {
  it('toute route, incluse ou exclue, atteint son gestionnaire', async () => {
    const port = await start(null)
    const routes = [...INCLUDED, ...EXCLUDED, ['GET', '/api/inconnue'], ['GET', '/.well-known/autre'], ['GET', '/']] as [string, string][]
    for (const [method, path] of routes.filter(([, path]) => !FORMS.includes(path))) {
      expect((await call(port, method, path)).status, `${method} ${path}`).toBe(200)
      expect(reached.pop()).toBe(`${method} ${path}`)
    }
    expect((await call(port, 'GET', '/api/public/altcha-challenge')).status).toBe(200)
    // Vrai formulaire : refus de son propre contrôle, pas un 404.
    expect((await call(port, 'POST', '/api/public/lead', { headers: { 'content-type': 'text/plain' } })).status).toBe(415)
  })
})

describe('exemptions de liste d’IP sans profil : inchangées (P-c)', () => {
  it('chaque chemin exempté reste atteint depuis une adresse non admise, le reste en 403', async () => {
    vi.stubEnv('RMM_MCP_RESOURCE', 'https://console.example.test/mcp')
    const port = await start(null)
    const exempt = [...REMOVED, ...ipExemptions.kept]
    expect(exempt).toHaveLength(ipExemptions.removed.length + ipExemptions.kept.length - 1)
    for (const path of exempt) expect((await call(port, 'GET', path, { ip: REFUSED })).status, path).not.toBe(403)
    // Les formulaires ont leur vrai gestionnaire ; les autres atteignent celui qui note.
    expect(reached).toEqual(exempt.filter((path) => !FORMS.includes(path)).map((path) => `GET ${path}`))
    for (const path of ['/', '/login', '/api/auth/get-session', '/api/auth/stripe/exemple']) expect((await call(port, 'GET', path, { ip: REFUSED })).status, path).toBe(403)
  })
})

describe('profil cspn', () => {
  it('chaque route exclue : 404 avant tout traitement (26-a, 27-b, 27-h)', async () => {
    const port = await start(CSPN_PROFILE)
    expect(EXCLUDED.length).toBeGreaterThan(30)
    for (const [method, path] of EXCLUDED) expect((await call(port, method, path)).status, `${method} ${path}`).toBe(404)
    expect(reached).toEqual([])
  })

  it('chaque route incluse et l’interface restent servies', async () => {
    const port = await start(CSPN_PROFILE)
    const pages: [string, string][] = ['/', '/login', '/inscription', '/devices/1?onglet=x', '/_nuxt/entry.js', '/favicon.svg', '/api/_nuxt_icon/material-symbols.json?icons=x'].map((path) => ['GET', path])
    for (const [method, path] of [...INCLUDED, ...pages, ['HEAD', '/api/console/members'] as [string, string]]) {
      expect((await call(port, method, path)).status, `${method} ${path}`).toBe(200)
      expect(reached.pop()).toBe(`${method} ${path}`)
    }
  })

  it('refus par défaut : route, méthode ou chemin de Better Auth non déclarés', async () => {
    const port = await start(CSPN_PROFILE)
    for (const [method, path] of [
      ['GET', '/api'],
      ['GET', '/api/inconnue'],
      ['GET', '/api/auth'],
      ['GET', '/api/auth/greffon-ajoute'],
      ['DELETE', '/api/console/members'],
      ['GET', '/.well-known/autre'],
    ] as const) {
      expect((await call(port, method, path)).status, `${method} ${path}`).toBe(404)
    }
    expect(reached).toEqual([])
  })

  it('une autre écriture d’un chemin exclu ne passe pas', async () => {
    const port = await start(CSPN_PROFILE)
    for (const path of [
      '/api/public/lead/',
      '/api/public/lead?x=1',
      '//api/public/lead',
      '/api//public/lead',
      '/api/public/%6cead',
      '/api/public/signup/../lead',
      '/api/public/signup/%2e%2e/lead',
      '/api/auth/ok/../oauth2/register',
      '/api/auth/%6fauth2/register',
      '/.well-known/openid-configuration/../../api/console/members',
      '/D/exemple',
      '/d/exemple/',
      '/%64/exemple',
    ]) {
      // 400 : chemin ambigu, déjà refusé par le filtre d'IP (#312).
      expect([400, 404], path).toContain((await call(port, 'POST', path)).status)
    }
    expect(reached).toEqual([])
  })

  it('adresse non admise : 403 sur toute route exclue, webhook Stripe et page Android compris (27-b, 27-c)', async () => {
    const port = await start(CSPN_PROFILE)
    for (const [method, path] of EXCLUDED) {
      expect((await call(port, method, path)).status, `${method} ${path}`).toBe(404)
      expect((await call(port, method, path, { ip: REFUSED })).status, `${method} ${path}`).toBe(403)
    }
    expect(EXCLUDED).toContainEqual(['POST', '/api/auth/stripe/exemple'])
    expect((await call(port, 'POST', '/api/auth/stripe/webhook')).status).toBe(404)
    expect((await call(port, 'POST', '/api/auth/stripe/webhook', { ip: REFUSED })).status).toBe(403)
    expect(reached).toEqual([])
  })

  it('exemptions de liste d’IP : celles que garde la définition, et elles seules, MCP configuré compris (27-j)', async () => {
    vi.stubEnv('RMM_MCP_RESOURCE', 'https://console.example.test/mcp')
    const port = await start(CSPN_PROFILE)
    for (const path of [...REMOVED, '/', '/inscription', '/api/public/signup', '/brand/palmi-logo-email.png/x', '/email/../login']) {
      expect((await call(port, 'GET', path, { ip: REFUSED })).status, path).toBe(403)
    }
    expect(reached).toEqual([])
    for (const path of ipExemptions.kept) expect((await call(port, 'GET', path, { ip: REFUSED })).status, path).toBe(200)
    expect(reached).toEqual(ipExemptions.kept.map((path) => `GET ${path}`))
  })

  it('formulaires du site fermés, clé ALTCHA posée pour l’inscription ; un défi ne sert qu’à son usage (27-h, IL-c)', async () => {
    const port = await start(CSPN_PROFILE)
    const solve = (use: AltchaUse) => Buffer.from(JSON.stringify({ ...createAltchaChallenge(KEY, Date.now(), use, 7), number: 7 })).toString('base64')
    const body = JSON.stringify({ form: 'contact', email: 'a@exemple.test', altcha: solve('signup') })
    const headers = { origin: ORIGIN, 'content-type': 'application/json' }
    for (const path of FORMS) for (const method of ['GET', 'POST', 'OPTIONS']) expect((await call(port, method, path, { headers, ...(method === 'POST' ? { body } : {}) })).status, `${method} ${path}`).toBe(404)
    const verify = (made: AltchaUse, presented: AltchaUse) => verifyAltchaPayload(solve(made), KEY, createUsedChallenges(), Date.now(), presented)
    expect([verify('signup', 'signup'), verify('form', 'signup'), verify('signup', 'form')]).toEqual([true, false, false])
  })
})
