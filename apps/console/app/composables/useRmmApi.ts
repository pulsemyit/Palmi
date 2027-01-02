// Jeton de l'API Rust de la plateforme (CDC C.4) : obtenu du plugin jwt (/api/auth/token), gardé jusqu'à
// peu avant son expiration, et présenté seulement s'il est émis pour la personne et l'organisation que
// l'écran affiche (#290, utils/session-scope.ts).
import { inject } from 'vue'

import { authClient } from '~/utils/auth-client'
import { RMM_TOKEN_KEY } from '~/utils/rmm-client'
import { createScopedToken, createSessionScope } from '~/utils/session-scope'
import { createTokenCache, TokenRefusedError, type TokenIdentity } from '~/utils/token-cache'

const tokenCache = createTokenCache(async () => {
  try {
    const res = await $fetch<{ token: string }>('/api/auth/token', { credentials: 'include' })
    return res.token
  } catch (error) {
    // Une coupure réseau (sans statut) reste telle quelle.
    if ((error as { statusCode?: number }).statusCode === 401) throw new TokenRefusedError(error)
    throw error
  }
})

/** Personne et organisation affichées par cet onglet. */
export const sessionScope = createSessionScope({ onIdentity: () => tokenCache.invalidate(), onLeave: resetScopedState })

/** Un appel a été retenu pendant un changement de session : l'annonce du changement le dit. */
let heldBack = false

/** Lu une fois par l'annonce du changement (`useSessionScopeFollow`). */
export function takeHeldBack(): boolean {
  const held = heldBack
  heldBack = false
  return held
}

/** Jeton d'un écran ouvert à l'époque `epoch` (SessionScopeBoundary.vue). */
export const rmmApiTokenAt = createScopedToken({
  scope: sessionScope,
  cache: tokenCache,
  refresh: refreshShellSession,
  onMismatch: (pending) => {
    heldBack = pending
  },
})

/** À appeler quand le jeton gardé ne vaut plus : connexion, second facteur, déconnexion, 401. */
export function resetRmmApiToken(): void {
  tokenCache.invalidate()
}

/** Jeton courant, pour ce que la coque elle-même appelle (plugins/rmm-client.ts). */
export const getRmmApiToken = (): Promise<string> => rmmApiTokenAt(sessionScope.epoch)

/** Jeton de l'écran courant : refusé dès que cet écran n'est plus celui de la session. */
export function useRmmToken(): () => Promise<string> {
  return inject(RMM_TOKEN_KEY, getRmmApiToken)
}

interface SessionData {
  user?: { id?: string } | null
  session?: { activeOrganizationId?: string | null } | null
}

export function sessionIdentity(data: unknown): TokenIdentity | null {
  const { user, session } = (data ?? {}) as SessionData
  return user?.id ? { userId: user.id, organizationId: session?.activeOrganizationId ?? null } : null
}

/** État de la session de la coque. Une lecture en cours ou en échec n'apprend rien. */
export function observeShellSession(state: { data?: unknown; error?: unknown; isPending?: boolean } | undefined): boolean {
  if (!state || state.isPending) return false
  if (state.error && (state.error as { status?: number }).status !== 401) return false
  sessionScope.observe(sessionIdentity(state.data))
  return true
}

let refreshing: Promise<boolean> | null = null

/** Relit la session de la coque ; vrai si la portée en a été mise à jour. */
export function refreshShellSession(): Promise<boolean> {
  refreshing ??= (async () => {
    try {
      const session = authClient.$store?.atoms.session
      if (!session) return false
      await session.get().refetch()
      return observeShellSession(session.get())
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

/**
 * Session lue par la garde de navigation. Si elle n'est plus celle de l'écran, la coque est relue d'abord,
 * pour que son affichage et ses appels changent ensemble.
 */
export async function followSession(data: unknown): Promise<void> {
  const identity = sessionIdentity(data)
  if (identity && sessionScope.differs(identity) && (await refreshShellSession())) return
  sessionScope.observe(identity)
}

/** États partagés chargés pour une personne et une organisation : remis à leur valeur de départ. */
function resetScopedState(): void {
  const initial: Record<string, unknown> = {
    'rmm-active-role': null,
    'rmm-me': null,
    'rmm-me-status': 'idle',
    'rmm-me-org': null,
    'rmm-me-failure': null,
    'rmm-groups': [],
    'rmm-groups-status': 'idle',
    'rmm-groups-org': null,
    'rmm-group-editor-open': false,
    'rmm-group-editor-group': null,
    'rmm-billing': null,
    'rmm-billing-state': 'idle',
    'rmm-billing-org': null,
    'rmm-ai-actions-pending': 0,
    'rmm-help-requests-open': 0,
  }
  for (const [key, value] of Object.entries(initial)) useState<unknown>(key).value = value
}
