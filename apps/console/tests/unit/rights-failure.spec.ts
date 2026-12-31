// Pourquoi les droits n'ont pas été lus : panne, refus du serveur ou session expirée, avec le vrai client de l'API.
import { createRmmApiClient } from '@rmm/api-client'
import { describe, expect, it } from 'vitest'

import { rightsFailure } from '../../app/utils/rights-failure'
import { TokenRefusedError } from '../../app/utils/token-cache'

async function read(answer: () => Response) {
  const client = createRmmApiClient({ baseUrl: 'https://console.exemple.test/api/v1', getToken: () => 'jeton', fetch: async () => answer() })
  const { error, response } = await client.GET('/me')
  return { code: (error as { code?: string } | undefined)?.code, failure: rightsFailure(error, response.status) }
}

describe('rightsFailure', () => {
  it.each([
    [502, 'server_unavailable'],
    [503, 'server_unavailable'],
    [504, 'server_unavailable'],
    [500, 'unreadable_response'],
  ])('%i sans corps lisible (%s) : une panne, avec « Réessayer », jamais un refus', async (status, code) => {
    const outage = { code, failure: { outage: true, retryable: true, reasonKey: null } }
    expect(await read(() => new Response('', { status }))).toEqual(outage)
    expect(await read(() => new Response(null, { status, headers: { 'Content-Length': '0' } }))).toEqual(outage)
    expect(await read(() => new Response('<html>Bad Gateway</html>', { status, headers: { 'Content-Type': 'text/html' } }))).toEqual(outage)
  })

  it('renouvellement du jeton refusé (exception sans statut) : session expirée, pas une coupure', () => {
    const refused = new TokenRefusedError(Object.assign(new Error('401'), { statusCode: 401 }))
    expect(rightsFailure(refused)).toEqual({ outage: false, retryable: true, reasonKey: 'parc.errors.unauthenticated' })
    expect(rightsFailure(new TypeError('Failed to fetch'))).toEqual({ outage: true, retryable: true, reasonKey: null })
  })
})
