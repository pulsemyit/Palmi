import { describe, expect, it, vi } from 'vitest'
import { createRmmApiClient } from '../src/index'

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('createRmmApiClient', () => {
  it('envoie le jeton et vise la base donnée', async () => {
    const seen: Request[] = []
    const client = createRmmApiClient({
      baseUrl: 'https://console.rmm.test/api/v1',
      getToken: async () => 'jeton-de-test',
      fetch: async (request) => {
        seen.push(request)
        return jsonResponse(200, { items: [], next_offset: null, total: 0 })
      },
    })
    const { data, error } = await client.GET('/machines', { params: { query: { status: 'online', limit: 25 } } })
    expect(error).toBeUndefined()
    expect(data?.total).toBe(0)
    expect(seen).toHaveLength(1)
    const url = new URL(seen[0]!.url)
    expect(url.pathname).toBe('/api/v1/machines')
    expect(url.searchParams.get('status')).toBe('online')
    expect(seen[0]!.headers.get('Authorization')).toBe('Bearer jeton-de-test')
  })

  it("signale un 401 et rend l'erreur typée", async () => {
    const onUnauthorized = vi.fn()
    const client = createRmmApiClient({
      baseUrl: 'https://console.rmm.test/api/v1',
      getToken: () => 'expiré',
      onUnauthorized,
      fetch: async () => jsonResponse(401, { code: 'unauthenticated', message: 'jeton absent, invalide ou expiré' }),
    })
    const { error } = await client.GET('/me')
    expect(onUnauthorized).toHaveBeenCalledOnce()
    expect(error?.code).toBe('unauthenticated')
  })

  const answering = (response: () => Response, onUnauthorized?: () => void) =>
    createRmmApiClient({ baseUrl: 'https://console.rmm.test/api/v1', getToken: () => 't', onUnauthorized, fetch: async () => response() })

  it.each([
    ['502 `Content-Length: 0`', 502, () => new Response(null, { status: 502, headers: { 'Content-Length': '0' } }), 'server_unavailable'],
    ['502 au corps vide', 502, () => new Response('', { status: 502 }), 'server_unavailable'],
    ['502 en HTML', 502, () => new Response('<html><body>Bad Gateway</body></html>', { status: 502, headers: { 'Content-Type': 'text/html' } }), 'server_unavailable'],
    ['503 sans corps', 503, () => new Response(null, { status: 503 }), 'server_unavailable'],
    ['504 en texte', 504, () => new Response('upstream timeout', { status: 504 }), 'server_unavailable'],
    ['502 `null` en JSON', 502, () => new Response('null', { status: 502 }), 'server_unavailable'],
    ['500 au corps vide', 500, () => new Response('', { status: 500 }), 'unreadable_response'],
    ['404 `Content-Length: 0`', 404, () => new Response(null, { status: 404, headers: { 'Content-Length': '0' } }), 'unreadable_response'],
  ])('erreur sans corps utilisable (%s) : erreur explicite, statut gardé', async (_, status, response, code) => {
    const { data, error, response: received } = await answering(response).GET('/me')
    expect(error).toMatchObject({ code })
    expect(data).toBeUndefined()
    expect(received.status).toBe(status)
  })

  it('401 sans corps : le jeton est invalidé et l’erreur est explicite', async () => {
    const onUnauthorized = vi.fn()
    const { error, response } = await answering(() => new Response(null, { status: 401, headers: { 'Content-Length': '0' } }), onUnauthorized).GET('/me')
    expect(onUnauthorized).toHaveBeenCalledOnce()
    expect(error).toBeTruthy()
    expect(response.status).toBe(401)
  })

  it('erreur avec un corps JSON, et succès sans corps : rendus tels quels', async () => {
    const refused = await answering(() => jsonResponse(503, { code: 'auth_unavailable', message: 'x' })).GET('/me')
    expect(refused.error).toEqual({ code: 'auth_unavailable', message: 'x' })
    const done = await answering(() => new Response(null, { status: 204 })).POST('/machines/{id}/enable', { params: { path: { id: 'm' } } })
    expect(done.error).toBeUndefined()
  })
})
