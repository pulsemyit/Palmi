// Client typé de l'API de la console (`/api/v1`), généré depuis le contrat OpenAPI produit par le Rust
// (CDC §4.7.1). Les types viennent de `schema.ts` ; ne rien écrire à la main ici qui doublonne le
// contrat.

import createClient, { type Client, type Middleware } from 'openapi-fetch'
import type { components, operations, paths } from './schema'

export type { components, operations, paths }

/** Schémas du contrat (`Schemas['MachineDto']`, `Schemas['ErrorBody']`…). */
export type Schemas = components['schemas']

/** Client typé : `client.GET('/machines', { params: { query: { status: 'online' } } })`. */
export type RmmApiClient = Client<paths>

/**
 * Codes posés par ce client, hors du contrat : une réponse en erreur sans corps JSON (relais pendant un
 * redémarrage) n'a rien à dire, et openapi-fetch la rendrait avec une erreur vide ou absente.
 */
const UNAVAILABLE_STATUSES = [502, 503, 504]

async function hasErrorBody(response: Response): Promise<boolean> {
  // openapi-fetch ne lit pas le corps d'une réponse annoncée vide.
  if (response.headers.get('Content-Length') === '0') return false
  const text = await response.clone().text()
  try {
    const body: unknown = JSON.parse(text)
    return typeof body === 'object' && body !== null
  } catch {
    return false
  }
}

/** Même réponse (statut, en-têtes), avec un corps d'erreur que l'appelant peut lire. */
function explicitError(response: Response): Response {
  const code = UNAVAILABLE_STATUSES.includes(response.status) ? 'server_unavailable' : 'unreadable_response'
  const headers = new Headers(response.headers)
  headers.delete('Content-Length')
  headers.delete('Content-Encoding')
  headers.set('Content-Type', 'application/json')
  return new Response(JSON.stringify({ code, message: `HTTP ${response.status}` }), { status: response.status, statusText: response.statusText, headers })
}

export interface RmmApiClientOptions {
  /** Base de l'API, ex. `https://console.exemple.fr/api/v1` (ou `/api/v1` en même origine). */
  baseUrl: string
  /** Jeton Better Auth (`/api/auth/token`), envoyé en `Authorization: Bearer`. */
  getToken: () => string | Promise<string>
  /** Appelé sur une réponse 401 (jeton expiré ou organisation changée) : invalider le cache. */
  onUnauthorized?: () => void
  fetch?: (request: Request) => Promise<Response>
}

export function createRmmApiClient(options: RmmApiClientOptions): RmmApiClient {
  const client = createClient<paths>({ baseUrl: options.baseUrl, fetch: options.fetch })
  const auth: Middleware = {
    async onRequest({ request }) {
      request.headers.set('Authorization', `Bearer ${await options.getToken()}`)
      return request
    },
    async onResponse({ response }) {
      if (response.status === 401) options.onUnauthorized?.()
      return response.status < 400 || (await hasErrorBody(response)) ? response : explicitError(response)
    },
  }
  client.use(auth)
  return client
}
