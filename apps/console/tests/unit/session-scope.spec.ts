// Portée de l'écran (#290) : un appel à l'API ne part qu'avec un jeton émis pour la personne et
// l'organisation affichées quand il a été lancé. Client typé, cache et portée réels ; seuls le serveur
// d'authentification et le réseau sont simulés.
import { createRmmApiClient } from '@rmm/api-client'
import { describe, expect, it, vi } from 'vitest'

import { abortableRead, createScopedToken, createSessionScope, SessionScopeError } from '../../app/utils/session-scope'
import { createTokenCache, jwtIdentity, type TokenIdentity } from '../../app/utils/token-cache'

const U1_A: TokenIdentity = { userId: 'u1', organizationId: 'A' }
const U1_B: TokenIdentity = { userId: 'u1', organizationId: 'B' }
const U2_A: TokenIdentity = { userId: 'u2', organizationId: 'A' }

function jwt({ userId, organizationId }: TokenIdentity): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${enc({ alg: 'EdDSA' })}.${enc({ sub: userId, org_id: organizationId, iat: 1_800_000_000, exp: 1_800_000_300 })}.signature`
}

/** Un onglet : session du serveur (`server`), portée de l'écran, et appels reçus par l'API. */
function tab(shown: TokenIdentity) {
  const state = { server: shown as TokenIdentity | null, tokenFor: null as TokenIdentity | null, now: 0 }
  const left = vi.fn()
  const fetchToken = vi.fn(async () => jwt(state.tokenFor ?? state.server!))
  const cache = createTokenCache(() => fetchToken(), { now: () => state.now })
  const scope = createSessionScope({ onIdentity: () => cache.invalidate(), onLeave: left })
  const refresh = vi.fn(async () => scope.observe(state.server))
  const tokenAt = createScopedToken({ scope, cache, refresh })
  scope.observe(shown)

  const received: { method: string; path: string; identity: TokenIdentity | null }[] = []
  const send = async (request: Request) => {
    received.push({ method: request.method, path: new URL(request.url).pathname, identity: jwtIdentity(request.headers.get('Authorization')!.slice(7)) })
    return Response.json({ id: 'x' })
  }
  /** Client de l'écran ouvert maintenant (SessionScopeBoundary.vue). */
  const screen = () => {
    const epoch = scope.epoch
    return createRmmApiClient({ baseUrl: 'http://api.test/api/v1', getToken: () => tokenAt(epoch), fetch: send })
  }
  return { state, scope, cache, refresh, fetchToken, tokenAt, received, screen, left, expire: () => { state.now += 300_000 } }
}

const addRange = (client: ReturnType<ReturnType<typeof tab>['screen']>) =>
  client.POST('/ip-allowlist', { body: { cidr: '192.0.2.0/24', label: 'essai' } as never })

describe('usage courant', () => {
  it('jeton gardé puis renouvelé : aucune relecture de la session, aucun changement d’époque', async () => {
    const t = tab(U1_A)
    const client = t.screen()
    await client.GET('/me')
    await client.GET('/me')
    expect(t.fetchToken).toHaveBeenCalledTimes(1)
    t.expire()
    await client.GET('/me')
    expect(t.fetchToken).toHaveBeenCalledTimes(2)
    expect(t.refresh).not.toHaveBeenCalled()
    expect(t.scope.epoch).toBe(0)
    expect(t.left).not.toHaveBeenCalled()
  })

  it('personne sans organisation active : ses appels partent, sans relecture ni boucle', async () => {
    const t = tab({ userId: 'u1', organizationId: null })
    await t.screen().GET('/me')
    await t.screen().GET('/me')
    expect(t.received).toHaveLength(2)
    expect(t.fetchToken).toHaveBeenCalledTimes(1)
    expect(t.refresh).not.toHaveBeenCalled()
  })

  it('même session relue : ni nouvelle époque, ni jeton redemandé', async () => {
    const t = tab(U1_A)
    await t.screen().GET('/me')
    t.scope.observe({ ...U1_A })
    await t.screen().GET('/me')
    expect(t.scope.epoch).toBe(0)
    expect(t.fetchToken).toHaveBeenCalledTimes(1)
  })
})

describe('organisation active changée hors de l’onglet', () => {
  it('au renouvellement du jeton, l’écriture ne part pas et n’est pas rejouée ; l’écran suit', async () => {
    const t = tab(U1_A)
    const old = t.screen()
    await old.GET('/me')
    t.state.server = U1_B
    t.expire()
    await expect(addRange(old)).rejects.toBeInstanceOf(SessionScopeError)
    expect(t.received.filter((r) => r.method === 'POST')).toEqual([])
    expect(t.scope.current).toEqual(U1_B)
    expect(t.scope.epoch).toBe(1)
    expect(t.left).toHaveBeenCalledTimes(1)
    // L'ancien écran reste muet ; le nouveau écrit dans l'organisation qu'il affiche.
    await expect(addRange(old)).rejects.toBeInstanceOf(SessionScopeError)
    await addRange(t.screen())
    expect(t.received.filter((r) => r.method === 'POST').map((r) => r.identity)).toEqual([U1_B])
    expect(t.refresh).toHaveBeenCalledTimes(1)
  })

  it('l’écran a déjà suivi : le jeton de l’organisation quittée n’est plus présenté', async () => {
    const t = tab(U1_A)
    await t.screen().GET('/me')
    t.state.server = U1_B
    t.scope.observe(U1_B)
    await addRange(t.screen())
    expect(t.received.at(-1)!.identity).toEqual(U1_B)
  })

  it('jeton demandé avant le changement et reçu après : non présenté', async () => {
    const t = tab(U1_A)
    let release: (token: string) => void = () => {}
    t.fetchToken.mockImplementationOnce(() => new Promise<string>((resolve) => { release = resolve }))
    const write = addRange(t.screen())
    const refused = expect(write).rejects.toBeInstanceOf(SessionScopeError)
    await vi.waitFor(() => expect(t.fetchToken).toHaveBeenCalled())
    t.state.server = U1_B
    t.scope.observe(U1_B)
    release(jwt(U1_A))
    await refused
    expect(t.received).toEqual([])
  })

  it('aller et retour vers la même organisation : l’écran d’avant reste périmé', async () => {
    const t = tab(U1_A)
    const old = t.screen()
    t.scope.observe(U1_B)
    t.scope.observe(U1_A)
    await expect(addRange(old)).rejects.toBeInstanceOf(SessionScopeError)
  })

  it('jeton toujours étranger après relecture : refusé, sans boucle', async () => {
    const t = tab(U1_A)
    t.state.tokenFor = U1_B
    await expect(addRange(t.screen())).rejects.toThrow()
    expect(t.received).toEqual([])
    expect(t.refresh).toHaveBeenCalledTimes(1)
    expect(t.fetchToken).toHaveBeenCalledTimes(2)
    expect(t.scope.epoch).toBe(0)
  })

  it('appartenance désactivée (jeton sans organisation) : l’API répond elle-même, session relue une fois', async () => {
    const t = tab(U1_A)
    t.state.tokenFor = { userId: 'u1', organizationId: null }
    const client = t.screen()
    await client.GET('/me')
    await client.GET('/me')
    expect(t.received).toHaveLength(2)
    expect(t.refresh).toHaveBeenCalledTimes(1)
    expect(t.fetchToken).toHaveBeenCalledTimes(2)
  })
})

describe('changement de personne', () => {
  it('session terminée : plus rien ne part ; la personne suivante a son propre jeton', async () => {
    const t = tab(U1_A)
    const old = t.screen()
    await old.GET('/me')
    t.scope.observe(null)
    await expect(old.GET('/me')).rejects.toBeInstanceOf(SessionScopeError)
    t.state.server = U2_A
    t.scope.observe(U2_A)
    expect(t.scope.epoch).toBe(1)
    await expect(old.GET('/me')).rejects.toBeInstanceOf(SessionScopeError)
    await t.screen().GET('/me')
    expect(t.received.map((r) => r.identity)).toEqual([U1_A, U2_A])
  })

  it('la même personne se reconnecte : jeton redemandé, écran conservé', async () => {
    const t = tab(U1_A)
    const client = t.screen()
    await client.GET('/me')
    t.scope.observe(null)
    t.scope.observe(U1_A)
    await client.GET('/me')
    expect(t.scope.epoch).toBe(0)
    expect(t.fetchToken).toHaveBeenCalledTimes(2)
  })
})

describe('requêtes déjà ouvertes', () => {
  it('un flux de suivi est coupé au changement d’organisation, une écriture partie ne l’est pas', () => {
    const t = tab(U1_A)
    const url = 'http://api.test/api/v1/executions'
    const stream = abortableRead(new Request(`${url}/1/events`), t.scope.signal)
    const write = abortableRead(new Request(url, { method: 'POST', body: '{}' }), t.scope.signal)
    t.scope.observe(U1_B)
    expect(stream.signal.aborted).toBe(true)
    expect(write.signal.aborted).toBe(false)
    expect(t.scope.signal.aborted).toBe(false)
  })

  it('l’abandon demandé par l’écran coupe toujours sa lecture', () => {
    const own = new AbortController()
    const request = abortableRead(new Request('http://api.test/x', { signal: own.signal }), new AbortController().signal)
    own.abort()
    expect(request.signal.aborted).toBe(true)
  })
})
