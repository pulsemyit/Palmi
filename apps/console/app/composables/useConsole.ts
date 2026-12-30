// État partagé de la coque : session, organisations, organisation active et rôle dans celle-ci.

import { can, isInstanceAdmin as hasInstanceAdminRole, type Action, type Resource } from '#shared/access'

import { authClient } from '~/utils/auth-client'
import { authErrorKey, authExceptionKey } from '~/utils/auth-errors'

export interface OrganizationSummary {
  id: string
  name: string
  slug: string
}

/** Au-delà, la session n'a pas été relue (réseau coupé) : le changement est donné pour manqué. */
const SHELL_FOLLOW_TIMEOUT_MS = 10_000

export function useConsole() {
  const session = authClient.useSession()
  const { $i18n } = useNuxtApp()
  const toast = useToast()
  const organizations = authClient.useListOrganizations()
  const loadedOrganization = authClient.useActiveOrganization()
  const role = useState<string | null>('rmm-active-role', () => null)

  const user = computed(() => session.value.data?.user ?? null)
  // Organisations que le serveur a refusé d'ouvrir parce qu'elles sont résiliées : refus définitif (#442).
  // Retenues avec la personne refusée : une autre, dans le même onglet, n'en hérite pas, quelle que soit la
  // façon dont la session a changé.
  const refusals = useState<{ user: string | null; ids: string[] }>('rmm-closed-organizations', () => ({ user: null, ids: [] }))
  const closedOrganizations = computed(() => refusals.value.user === (user.value?.id ?? null) ? refusals.value.ids : [])

  const isInstanceAdmin = computed(() => hasInstanceAdminRole(user.value as { role?: string | null } | null))
  const activeOrganizationId = computed(() => (session.value.data?.session as { activeOrganizationId?: string | null } | undefined)?.activeOrganizationId ?? null)

  // Le détail de l'organisation est lu à part de la session : celui de l'organisation quittée n'est pas
  // montré comme l'organisation active (#290).
  const activeOrganization = computed(() => {
    const state = loadedOrganization.value
    if (!session.value.data || !state.data || state.data.id === activeOrganizationId.value) return state
    return { ...state, data: null }
  })

  async function refreshRole() {
    if (!activeOrganizationId.value) {
      role.value = null
      return
    }
    const epoch = sessionScope.epoch
    const { data } = await authClient.organization.getActiveMemberRole()
    if (epoch !== sessionScope.epoch) return
    role.value = data?.role ?? null
  }

  function allowed<R extends Resource>(resource: R, action: Action<R>): boolean {
    return can(role.value, resource, action)
  }

  /** Attend que la session de la coque porte `organizationId` : le client Better Auth la relit de lui-même. */
  function shellFollows(organizationId: string): Promise<boolean> {
    return new Promise((resolve) => {
      if (activeOrganizationId.value === organizationId) return resolve(true)
      const finish = (followed: boolean) => {
        clearTimeout(timer)
        stop()
        resolve(followed)
      }
      const timer = setTimeout(() => finish(false), SHELL_FOLLOW_TIMEOUT_MS)
      const stop = watch(activeOrganizationId, (active) => {
        if (active === organizationId) finish(true)
      }, { flush: 'sync' })
    })
  }

  function rememberClosed(organizationId: string, closed: boolean) {
    const others = closedOrganizations.value.filter((id) => id !== organizationId)
    refusals.value = { user: user.value?.id ?? null, ids: closed ? [...others, organizationId] : others }
  }

  /**
   * Change l'organisation active. Rend `null`, ou la clé du message à afficher si le changement n'a pas eu
   * lieu : le motif du serveur s'il est connu (utils/auth-errors.ts), sinon « réessayez ». L'écran est ensuite
   * remonté pour l'organisation choisie.
   */
  async function switchOrganization(organizationId: string): Promise<string | null> {
    const { error } = await authClient.organization.setActive({ organizationId })
    if (error) {
      if (error.code === 'ORGANIZATION_CLOSED') rememberClosed(organizationId, true)
      return error.code && authErrorKey(error) === `errors.${error.code}` ? `errors.${error.code}` : 'org.switchError'
    }
    // Ouverte par le serveur : une résiliation annulée n'est plus annoncée.
    rememberClosed(organizationId, false)
    if (!(await shellFollows(organizationId))) return 'org.switchError'
    await refreshRole()
    return null
  }

  async function signOut() {
    try {
      await authClient.signOut()
    } catch (e) {
      // Réseau coupé : la session est toujours ouverte, on le dit et on reste sur la page.
      toast.add({ title: $i18n.t(authExceptionKey(e)), color: 'error' })
      return
    }
    resetRmmApiToken()
    role.value = null
    await navigateTo('/login')
  }

  return { session, user, isInstanceAdmin, organizations, activeOrganization, activeOrganizationId, role, refreshRole, allowed, closedOrganizations, switchOrganization, signOut }
}
