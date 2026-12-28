// Contrôle de tout compte écrit par Better Auth, branché sur `databaseHooks.user` (auth.ts) : réglages, inscription
// par invitation, administration de l'instance et CLI passent tous par là. L'inscription libre, qui écrit en SQL,
// applique la même règle de nom (signup/service.ts).
import { APIError } from 'better-auth/api'

import { checkPersonName, PERSON_NAME_MAX, type PersonNameProblem } from '../../shared/person-name'

const MESSAGES: Record<PersonNameProblem, string> = {
  PERSON_NAME_REQUIRED: 'A name is required',
  PERSON_NAME_TOO_LONG: `The name must be ${PERSON_NAME_MAX} characters or fewer`,
  PERSON_NAME_INVALID: 'The name must be text without line breaks, control characters or text-direction characters',
}

/**
 * Champs à enregistrer, nom nettoyé ; refus 400 sinon. Seuls les champs PRÉSENTS sont contrôlés : une écriture qui ne
 * porte pas le nom (double authentification, rôle, bannissement) passe, quel que soit le nom déjà enregistré.
 * Aucun écran n'affiche d'image de profil : aucune n'est enregistrée, l'effacer (`null`) reste possible.
 * La date d'activation du second facteur (`twoFactorSince`) est posée ici, à chaque activation, et jamais reçue.
 */
export function checkedUserWrite<T extends { name?: unknown; image?: unknown; twoFactorEnabled?: unknown; twoFactorSince?: unknown }>(submitted: T): T {
  if (submitted.twoFactorSince !== undefined) {
    throw new APIError('BAD_REQUEST', { code: 'TWO_FACTOR_DATE_REFUSED', message: 'The two-factor activation date is set by the server' })
  }
  const user = submitted.twoFactorEnabled === undefined ? submitted : { ...submitted, twoFactorSince: submitted.twoFactorEnabled === true ? new Date() : null }
  if (user.image !== undefined && user.image !== null) {
    throw new APIError('BAD_REQUEST', { code: 'PROFILE_IMAGE_REFUSED', message: 'Profile images are not supported' })
  }
  if (user.name === undefined) return user
  const checked = checkPersonName(user.name)
  if (checked.problem) throw new APIError('BAD_REQUEST', { code: checked.problem, message: MESSAGES[checked.problem] })
  return { ...user, name: checked.name }
}
