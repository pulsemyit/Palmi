// Nom d'une personne : la règle unique de toutes les entrées qui l'enregistrent (réglages, inscription libre ou par
// invitation, administration de l'instance, CLI) et des écrans qui le contrôlent avant l'envoi. Elle ne vaut qu'à
// l'écriture : un nom déjà enregistré qui ne la respecte pas reste lisible et n'empêche rien.

/** Longueur maximale, comptée comme `maxlength` d'un champ (unités UTF-16). Citée par `errors.PERSON_NAME_TOO_LONG`. */
export const PERSON_NAME_MAX = 100

/** Caractères de contrôle, séparateurs de ligne, et marques invisibles qui changent le sens de lecture. */
const FORBIDDEN = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u
/** Au moins un caractère visible : des espaces sans largeur s'afficheraient comme un nom vide. */
const VISIBLE = /[^\s\p{Default_Ignorable_Code_Point}]/u

/** Code du refus : celui des réponses 400 de la console, traduit dans `errors.<code>`. */
export type PersonNameProblem = 'PERSON_NAME_REQUIRED' | 'PERSON_NAME_TOO_LONG' | 'PERSON_NAME_INVALID'

/** Nom à enregistrer, espaces autour retirés, ou la raison du refus. */
export function checkPersonName(value: unknown): { name: string; problem?: undefined } | { problem: PersonNameProblem } {
  if (value === undefined || value === null) return { problem: 'PERSON_NAME_REQUIRED' }
  if (typeof value !== 'string') return { problem: 'PERSON_NAME_INVALID' }
  const name = value.trim()
  if (FORBIDDEN.test(name)) return { problem: 'PERSON_NAME_INVALID' }
  if (!VISIBLE.test(name)) return { problem: 'PERSON_NAME_REQUIRED' }
  if (name.length > PERSON_NAME_MAX) return { problem: 'PERSON_NAME_TOO_LONG' }
  return { name }
}
