// Portée de l'écran (#290) : la personne et l'organisation que la coque affiche. Un appel à l'API ne part
// qu'avec un jeton émis pour elles.
//
// L'organisation active vit dans la session du serveur, commune à tous les onglets : elle peut changer
// sans que cet onglet l'ait demandé. Chaque changement de personne ou d'organisation ouvre une nouvelle
// ÉPOQUE. Un appel appartient à l'époque de l'écran qui l'a lancé : l'époque passée, il n'est plus envoyé,
// ni rejoué, quel que soit le jeton obtenu entre-temps.
import { shallowRef } from 'vue'

import { sameIdentity, TokenIdentityError, type TokenCache, type TokenIdentity } from './token-cache'

export interface ScopeChange {
  /** Numéro de l'époque : 0 tant que rien n'a changé depuis l'ouverture de l'onglet. */
  epoch: number
  from: TokenIdentity | null
  to: TokenIdentity | null
}

/** Appel non envoyé : l'écran qui l'a lancé n'est plus celui de la personne ou de l'organisation actives. */
export class SessionScopeError extends Error {
  constructor() {
    super('appel non envoyé : la personne ou l’organisation active a changé')
    this.name = 'SessionScopeError'
  }
}

export interface SessionScopeHooks {
  /** L'identité courante n'est plus la même (déconnexion comprise) : le jeton gardé ne vaut plus. */
  onIdentity(): void
  /** L'écran change de personne ou d'organisation : ce qui était chargé pour la précédente est vidé. */
  onLeave(): void
}

export function createSessionScope(hooks: SessionScopeHooks) {
  const change = shallowRef<ScopeChange>({ epoch: 0, from: null, to: null })
  let current: TokenIdentity | null = null
  /** Dernière identité connue, gardée après une déconnexion : ses données sont encore à l'écran. */
  let shown: TokenIdentity | null = null
  let controller = new AbortController()

  return {
    change,
    get epoch() {
      return change.value.epoch
    },
    get current() {
      return current
    },
    /** Coupe, au changement d'époque, les lectures en cours (flux de suivi compris). */
    get signal() {
      return controller.signal
    },
    /** `next` désigne-t-elle une autre personne ou une autre organisation que celles à l'écran ? */
    differs(next: TokenIdentity): boolean {
      return shown !== null && !sameIdentity(shown, next)
    },
    observe(next: TokenIdentity | null): void {
      if (sameIdentity(current, next)) return
      current = next
      hooks.onIdentity()
      if (!next) return
      const from = shown
      shown = next
      // Première identité connue, ou la même personne revenue après une déconnexion : rien à recharger.
      if (!from || sameIdentity(from, next)) return
      const previous = controller
      controller = new AbortController()
      hooks.onLeave()
      change.value = { epoch: change.value.epoch + 1, from, to: next }
      previous.abort()
    },
  }
}

export type SessionScope = ReturnType<typeof createSessionScope>

/**
 * Jeton d'un appel lancé pendant l'époque `epoch`. Un jeton émis pour une autre identité fait relire la
 * session : si elle a changé, l'écran suit et l'appel est abandonné ; sinon le jeton est redemandé une
 * fois, jamais davantage.
 */
export function createScopedToken(options: {
  scope: SessionScope
  cache: TokenCache
  refresh: () => Promise<unknown>
  /** Un appel attend pendant que la session est relue ; rappelé avec `false` si rien n'avait changé ou si la session s'est terminée. */
  onMismatch?: (pending: boolean) => void
}): (epoch: number) => Promise<string> {
  const { scope, cache, refresh, onMismatch } = options

  function identityAt(epoch: number): TokenIdentity {
    if (!scope.current || scope.epoch !== epoch) throw new SessionScopeError()
    return scope.current
  }

  return async (epoch) => {
    const identity = identityAt(epoch)
    let token: string
    try {
      token = await cache.get(identity)
    } catch (error) {
      if (!(error instanceof TokenIdentityError)) throw error
      onMismatch?.(true)
      await refresh()
      // Session terminée entre-temps : rien à annoncer à la prochaine connexion (#433).
      if (!scope.current) onMismatch?.(false)
      const confirmed = identityAt(epoch)
      onMismatch?.(false)
      token = await cache.get(confirmed, { withoutOrganization: true })
    }
    // Jeton demandé avant un changement et reçu après : il n'est pas présenté.
    if (!sameIdentity(identityAt(epoch), identity)) throw new SessionScopeError()
    return token
  }
}

/** Requête coupée par `signal` en plus du sien, si c'est une lecture ; une écriture partie va à son terme. */
export function abortableRead(request: Request, signal: AbortSignal): Request {
  if (request.method !== 'GET' || typeof AbortSignal.any !== 'function') return request
  return new Request(request, { signal: AbortSignal.any([request.signal, signal]) })
}
