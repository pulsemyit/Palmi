// Pourquoi `GET /me` n'a pas rendu les droits. Sert au texte seulement : aucun droit n'est accordé dans les deux cas.
import { apiErrorCode } from '~/utils/api-errors'
import { isOutageStatus } from '~/utils/outage'
import { TokenRefusedError } from '~/utils/token-cache'

export interface RightsFailure {
  /** Panne : aucune réponse exploitable. Sinon le serveur a répondu par un refus. */
  outage: boolean
  /** Une nouvelle lecture peut réussir : panne, ou session expirée (401), car elle reprend un jeton. */
  retryable: boolean
  /** Motif connu d'un refus (`parc.errors.*`). */
  reasonKey: string | null
}

/**
 * Réponse en erreur de l'API (`error`, `status`), ou exception levée avant elle (réseau, jeton refusé par la console).
 * Une réponse sans corps lisible porte un code posé par le client, pas un motif du serveur : le statut décide.
 */
export function rightsFailure(error: unknown, status?: number): RightsFailure {
  const thrown = (error ?? {}) as { statusCode?: number; data?: { data?: { code?: unknown } } }
  // Renouvellement du jeton refusé : une exception sans statut, mais pas une coupure.
  const answered = status ?? (error instanceof TokenRefusedError ? 401 : thrown.statusCode)
  if (isOutageStatus(answered)) return { outage: true, retryable: true, reasonKey: null }
  if (answered === 401) return { outage: false, retryable: true, reasonKey: 'parc.errors.unauthenticated' }
  // La console écrit ses codes en majuscules (`IP_NOT_ALLOWED`), l'API en minuscules.
  const consoleCode = thrown.data?.data?.code
  const code = apiErrorCode(error) ?? apiErrorCode({ code: typeof consoleCode === 'string' ? consoleCode.toLowerCase() : null })
  return { outage: false, retryable: false, reasonKey: code ? `parc.errors.${code}` : null }
}
