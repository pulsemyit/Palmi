// Contexte de l'utilisateur vu par l'API Rust (`GET /me`) : rôle, capacités et IP du client. La console
// s'en sert pour masquer les actions refusées (le serveur revérifie chaque appel, CDC §4.3 mécanisme 4)
// et pour les garde-fous de la liste d'IP (R11). Une seule requête par organisation active.
// Lecture en échec : aucun droit, `status` à `error` (`RightsUnreadable.vue`), et relecture à la navigation
// (`ready`, appelé par la coque). Pas au montage d'un composant : celui qui affiche l'erreur la relancerait sans fin.
import type { Schemas } from '@rmm/api-client'

import { rightsFailure, type RightsFailure } from '~/utils/rights-failure'

type Capability = Schemas['CapabilityDto']
export type RmmMe = Schemas['MeDto']

let inflight: { org: string; epoch: number; promise: Promise<void> } | null = null

export function useRmmMe() {
  const { activeOrganizationId } = useConsole()
  const api = useRmmClient()
  const me = useState<RmmMe | null>('rmm-me', () => null)
  const status = useState<'idle' | 'pending' | 'success' | 'error'>('rmm-me-status', () => 'idle')
  const loadedFor = useState<string | null>('rmm-me-org', () => null)
  /** Avec `status` à `error` : panne ou refus du serveur (texte seulement). */
  const failure = useState<RightsFailure | null>('rmm-me-failure', () => null)

  async function load(force = false): Promise<void> {
    const org = activeOrganizationId.value
    if (!org) {
      me.value = null
      status.value = 'idle'
      loadedFor.value = null
      return
    }
    if (!force && loadedFor.value === org && status.value === 'success') return
    // Organisation quittée ou personne changée entre-temps : la réponse est ignorée.
    const epoch = sessionScope.epoch
    if (!force && inflight?.org === org && inflight.epoch === epoch) return inflight.promise
    const left = () => activeOrganizationId.value !== org || sessionScope.epoch !== epoch
    // Les droits lus pour une autre organisation ne valent pas pendant la lecture.
    if (loadedFor.value !== org) me.value = null
    const promise = (async () => {
      status.value = 'pending'
      try {
        const { data, error, response } = await api.GET('/me')
        if (left()) return
        me.value = error || !data ? null : data
        failure.value = error || !data ? rightsFailure(error, response?.status) : null
        status.value = error || !data ? 'error' : 'success'
        loadedFor.value = org
      } catch (e) {
        if (left()) return
        // API injoignable (réseau, proxy) : aucune capacité, l'écran affiche son état d'erreur.
        me.value = null
        failure.value = rightsFailure(e)
        status.value = 'error'
        loadedFor.value = org
      } finally {
        if (inflight?.org === org && inflight.epoch === epoch) inflight = null
      }
    })()
    inflight = { org, epoch, promise }
    return promise
  }

  // Chargé dès que l'organisation active est connue (au chargement direct d'une page, la session arrive
  // après le premier rendu) et rechargé quand elle change. `inflight` évite la double requête quand
  // plusieurs composants appellent ce composable en même temps.
  watch(
    activeOrganizationId,
    (org) => {
      if (loadedFor.value !== org || status.value === 'idle') void load()
    },
    { immediate: true },
  )

  const can = (capability: Capability): boolean => me.value?.capabilities.includes(capability) ?? false
  // Capacité du rôle seul, fonctionnalité coupée ou non : réservée à ce qui arrête ou suit ce qui tourne
  // déjà (ADR 0026, #311). Le serveur l'accepte sur ces seules routes. Les capacités accordées en font
  // partie : une réponse sans `role_capabilities` (serveur plus ancien) garde le comportement d'avant.
  const canStop = (capability: Capability): boolean =>
    can(capability) || (me.value?.role_capabilities?.includes(capability) ?? false)

  return { me, status, failure, can, canStop, reload: () => load(true), ready: () => load() }
}
