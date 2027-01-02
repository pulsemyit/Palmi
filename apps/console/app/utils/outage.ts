/**
 * Le serveur n'a pas pu répondre : aucune réponse (réseau coupé, pas de statut), délai dépassé, trop de
 * demandes ou erreur 5xx. Tout autre statut est une réponse du serveur, refus compris : réessayer n'y change rien.
 */
export function isOutageStatus(status: number | null | undefined): boolean {
  return !status || status === 408 || status === 429 || status >= 500
}
