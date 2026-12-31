// Cache du jeton de la couture Better Auth ↔ services Rust (CDC C.4) : un jeton obtenu par
// /api/auth/token est réutilisé jusqu'à peu avant son expiration, et une seule demande est en vol à la
// fois.
//
// Expiration mesurée sur l'horloge du navigateur : durée de vie `exp - iat` comptée depuis la réception
// (une horloge de poste en retard ne fait pas présenter un jeton déjà expiré pour le serveur). Marge de
// renouvellement : 30 s par défaut (jeton de 5 min, ADR 0002), bornée à la moitié de la durée de vie
// pour qu'un jeton court soit tout de même réutilisé.

//
// Un jeton désigne une personne et une organisation : le cache est rangé sous cette identité (#290), et un
// jeton émis pour une autre n'est ni gardé ni rendu.

/** Personne et organisation (« aucune » comprise) pour lesquelles un jeton est demandé ou émis. */
export interface TokenIdentity {
  userId: string
  organizationId: string | null
}

export interface TokenCacheGetOptions {
  /**
   * Accepte aussi un jeton de la même personne SANS organisation : le serveur l'émet ainsi quand
   * l'appartenance est désactivée ou que le compte est à sécuriser. Il ne donne accès à aucune organisation.
   */
  withoutOrganization?: boolean
}

export interface TokenCache {
  get(identity: TokenIdentity, options?: TokenCacheGetOptions): Promise<string>
  invalidate(): void
}

/** Le jeton reçu désigne une autre personne ou une autre organisation que celles demandées. */
export class TokenIdentityError extends Error {
  constructor() {
    super('jeton émis pour une autre personne ou une autre organisation')
    this.name = 'TokenIdentityError'
  }
}

/** Renouvellement refusé (401) : la session de la console n'est plus valable. */
export class TokenRefusedError extends Error {
  readonly code = 'unauthenticated'
  constructor(cause: unknown) {
    super('renouvellement du jeton refusé', { cause })
    this.name = 'TokenRefusedError'
  }
}

interface JwtClaims {
  exp?: unknown
  iat?: unknown
  sub?: unknown
  org_id?: unknown
}

function jwtClaims(token: string): JwtClaims | null {
  const payload = token.split('.')[1]
  if (!payload) return null
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '=')
    const json = JSON.parse(atob(base64)) as unknown
    return json && typeof json === 'object' ? (json as JwtClaims) : null
  } catch {
    return null
  }
}

/** `exp` (secondes) d'un JWT compact, sans vérifier la signature (le service Rust la vérifie). */
export function jwtExpiry(token: string): number | null {
  const exp = jwtClaims(token)?.exp
  return typeof exp === 'number' ? exp : null
}

/** Durée de vie (`exp - iat`, en secondes) d'un JWT compact, `null` si l'un manque ou si elle est nulle. */
export function jwtLifetime(token: string): number | null {
  const claims = jwtClaims(token)
  if (typeof claims?.exp !== 'number' || typeof claims.iat !== 'number') return null
  const lifetime = claims.exp - claims.iat
  return lifetime > 0 ? lifetime : null
}

/** Personne (`sub`) et organisation (`org_id`) d'un JWT compact, `null` s'il est illisible. */
export function jwtIdentity(token: string): TokenIdentity | null {
  const claims = jwtClaims(token)
  if (typeof claims?.sub !== 'string' || !claims.sub) return null
  return { userId: claims.sub, organizationId: typeof claims.org_id === 'string' && claims.org_id ? claims.org_id : null }
}

export function sameIdentity(a: TokenIdentity | null | undefined, b: TokenIdentity | null | undefined): boolean {
  return a?.userId === b?.userId && a?.organizationId === b?.organizationId
}

export const DEFAULT_TOKEN_MARGIN_MS = 30_000

export function createTokenCache(fetchToken: () => Promise<string>, options: { now?: () => number; marginMs?: number } = {}): TokenCache {
  const now = options.now ?? (() => Date.now())
  const marginMs = options.marginMs ?? DEFAULT_TOKEN_MARGIN_MS
  let current: { identity: TokenIdentity; token: string; renewAtMs: number } | null = null
  // Demande en vol. Retirée par `invalidate` : son jeton (ancienne organisation active, ancien second
  // facteur) n'est ni gardé, ni partagé avec les appels suivants.
  let inflight: { promise: Promise<string> } | null = null
  /** Dernière demande lancée depuis `invalidate` : la seule dont le jeton est gardé. */
  let latest: { promise: Promise<string> } | null = null

  return {
    async get(identity, { withoutOrganization = false } = {}) {
      if (current && sameIdentity(current.identity, identity) && current.renewAtMs > now()) return current.token
      if (!inflight) {
        const request = { promise: fetchToken() }
        inflight = request
        latest = request
        const done = () => {
          if (inflight === request) inflight = null
        }
        request.promise.then(done, done)
      }
      const request = inflight
      const token = await request.promise
      const issuedFor = jwtIdentity(token)
      const accepted = sameIdentity(issuedFor, identity)
        || (withoutOrganization && issuedFor?.userId === identity.userId && issuedFor.organizationId === null)
      if (!accepted) throw new TokenIdentityError()
      if (latest === request) {
        const entry = cacheEntry(token, now(), marginMs)
        current = entry && { identity, ...entry }
      }
      return token
    },
    invalidate() {
      latest = null
      inflight = null
      current = null
    },
  }
}

/**
 * Instant (horloge locale, ms) où renouveler `token` reçu à `receivedAtMs` ; `null` = ne pas le mettre en
 * cache (jeton sans `exp` lisible).
 */
function cacheEntry(token: string, receivedAtMs: number, marginMs: number): { token: string; renewAtMs: number } | null {
  const lifetime = jwtLifetime(token)
  if (lifetime) {
    const lifetimeMs = lifetime * 1000
    return { token, renewAtMs: receivedAtMs + lifetimeMs - Math.min(marginMs, lifetimeMs / 2) }
  }
  // Sans `iat` : repli sur `exp` lu avec l'horloge locale.
  const exp = jwtExpiry(token)
  return exp ? { token, renewAtMs: exp * 1000 - marginMs } : null
}
