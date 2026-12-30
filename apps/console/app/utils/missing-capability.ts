// Pourquoi une action manque (ADR 0026, #500) : le rôle ne la donne pas, ou il la donne et
// l'organisation a coupé la fonctionnalité. Sert au texte seulement : aucun droit n'est décidé ici.
import type { Schemas } from '@rmm/api-client'

/** Texte « désactivée pour l'organisation », celui du refus `feature_disabled` du serveur. */
export const FEATURE_DISABLED_KEY = 'parc.errors.feature_disabled'

/**
 * Clé du texte d'une action que `can` refuse. `canByRole` : capacité au rôle seul (`canStop` de
 * `useRmmMe`) ; `roleKey` : texte de l'écran quand c'est le rôle qui manque.
 */
export function missingCapabilityKey(capability: Schemas['CapabilityDto'], canByRole: (capability: Schemas['CapabilityDto']) => boolean, roleKey: string): string {
  return canByRole(capability) ? FEATURE_DISABLED_KEY : roleKey
}
