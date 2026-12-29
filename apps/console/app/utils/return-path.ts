// Retour demandé à la connexion (`?redirect=`), limité aux chemins internes. Un membre sans organisation
// active (toutes résiliées, issue #440) passe d'abord par l'écran de démarrage, qui l'explique et ne suit le
// retour qu'une fois une organisation ouverte.
import { isInstanceAdmin } from '#shared/access'

import { authClient } from '~/utils/auth-client'

/** Barre oblique inverse et caractères de contrôle : `navigateTo` lève une exception sur ces adresses. */
const REFUSED_CHARACTERS = /[\\\p{Cc}]/u

/** Le chemin interne demandé, sinon l'accueil. */
export function internalPath(value: unknown): string {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') && !REFUSED_CHARACTERS.test(value) ? value : '/'
}

/** L'accueil ou l'écran de démarrage, qui expliquent la situation ; casse et barre finale comme le routeur. */
export function explainsItself(path: string): boolean {
  return /^\/(demarrage\/?)?([?#]|$)/i.test(path)
}

/** Pages qui servent sans organisation active : en créer une, régler son compte, lire l'aide. */
const WITHOUT_ORGANIZATION = /^\/(onboarding|settings\/profile|settings\/security|help(\/[^/?#]+)?)\/?([?#]|$)/i

/**
 * Où aller après la connexion. Restent directs : l'accueil et l'écran de démarrage, les pages qui servent sans
 * organisation, et une invitation, qui est le moyen d'en ouvrir une. Sans appartenance, pour
 * l'administrateur de l'instance, ou si l'état ne se lit pas, le retour est suivi tel quel.
 */
export async function afterSignInPath(value: unknown): Promise<string | { path: string; query: { redirect: string } }> {
  const target = internalPath(value)
  if (explainsItself(target) || WITHOUT_ORGANIZATION.test(target) || /^\/(invitation|d)\//.test(target)) return target
  try {
    const { data } = await authClient.getSession({ query: { disableCookieCache: true } })
    const session = data as { user?: { role?: string | null }; session?: { activeOrganizationId?: string | null } } | null
    if (!session || session.session?.activeOrganizationId || isInstanceAdmin(session.user)) return target
    const memberships = (await authClient.organization.list()).data ?? []
    return memberships.length > 0 ? { path: '/demarrage', query: { redirect: target } } : target
  } catch (e) {
    console.error('[connexion] organisation active illisible', e)
    return target
  }
}
