import { authClient } from '~/utils/auth-client'
import { isOutageStatus } from '~/utils/outage'
import { TokenRefusedError } from '~/utils/token-cache'

type SessionData = Awaited<ReturnType<typeof authClient.getSession>>['data']

/**
 * Session lue au serveur. `unreadable` : aucune réponse exploitable (réseau, 5xx, réponse sans personne), à ne
 * confondre ni avec une session absente (`data` nul), ni avec un refus (401, 403).
 */
export async function readSession(): Promise<{ data: SessionData; answered: boolean; unreadable: boolean }> {
  try {
    const { data, error } = await authClient.getSession()
    if (error) return { data: null, answered: false, unreadable: isOutageStatus(error.status) }
    if (data != null && !data.user) return { data: null, answered: false, unreadable: true }
    return { data: data ?? null, answered: true, unreadable: false }
  } catch (e) {
    // Jeton refusé (401) : la session n'est plus valable, ce n'est pas une coupure.
    return { data: null, answered: false, unreadable: !(e instanceof TokenRefusedError) }
  }
}
