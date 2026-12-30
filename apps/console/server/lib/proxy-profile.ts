// Divergence entre le profil d'instance de la console et celui de Caddy (ADR 0049 § 3) : même règle que
// rmm-server (crates/server-api/src/proxy_profile.rs). Caddy pose son profil et sa révision dans cet en-tête ;
// il n'est lu que venant d'un proxy de confiance. Comparaison faite à l'ouverture de l'écran « Serveur » ;
// elle ne coupe rien et ne change pas la réponse.
import type { Profile } from '@rmm/shared/profile'
import type { H3Event } from 'h3'

import type { AuditSink } from './audit'
import { inCidrs, parseIp, type Cidr } from './ip-filter'

export const PROXY_PROFILE_HEADER = 'x-rmm-profile'
export const PROFILE_DIVERGED_ACTION = 'instance.profile.diverged'
/** Instance sans profil, comme `profils/aucun.caddy`. */
const NONE = 'aucun'

export function createProxyProfileCheck(options: { profile: Profile | null; trustedProxies: readonly Cidr[]; audit: () => AuditSink }): (event: H3Event) => Promise<void> {
  const own = options.profile ? `${options.profile.definition.profile}/${options.profile.definition.revision}` : NONE
  // En mémoire : une entrée par divergence, une de plus après un redémarrage ou un retour à la normale.
  let noted: string | null = null
  return async (event) => {
    const { headers, socket } = event.node.req
    const peer = parseIp(socket?.remoteAddress ?? '')
    if (!peer || !inCidrs(peer, options.trustedProxies)) return
    const proxy = (headers[PROXY_PROFILE_HEADER]?.toString() ?? NONE).slice(0, 64)
    const diverges = proxy !== own
    if (!diverges || noted === proxy) {
      if (!diverges) noted = null
      return
    }
    noted = proxy
    console.warn(`[profil] profil d'instance ${own}, différent de celui de Caddy : ${JSON.stringify(proxy)}`)
    try {
      await options.audit().record({
        occurredAt: new Date().toISOString(),
        action: PROFILE_DIVERGED_ACTION,
        result: 'failure',
        actor: { userId: null, email: null, kind: 'system', system: 'profile' },
        organizationId: null,
        target: { type: 'instance', id: 'console' },
        ip: null,
        details: { component: 'console', profile: own, proxy },
      })
    } catch (error) {
      // Non inscrite : la prochaine lecture réessaie.
      noted = null
      console.error('[audit] écriture impossible', PROFILE_DIVERGED_ACTION, error)
    }
  }
}
