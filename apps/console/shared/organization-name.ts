// Nom et logo d'une organisation modifiés par ses membres (`/organization/update`) : même règle que le nom d'un
// compte (person-name.ts). Elle ne vaut qu'à l'écriture : une valeur déjà enregistrée qui ne la respecte pas (nom
// posé par la CLI, qui en accepte 200 caractères) reste lisible et n'empêche rien.
import { checkPersonName } from './person-name'

/** Texte à enregistrer, espaces autour retirés, ou `null` s'il est refusé. */
export function checkOrganizationText(value: unknown): string | null {
  const checked = checkPersonName(value)
  return checked.problem ? null : checked.name
}
