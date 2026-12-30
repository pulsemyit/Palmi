// Profil d'instance certifié (`RMM_PROFILE`, ADR 0049, issue #65) : mêmes règles et mêmes messages que
// rmm-server (crates/server-core/src/profile.rs), sur la même définition (packages/shared).
//
// Le profil n'est PAS utilisable : tant que la définition porte `complete: false`, `cspn` refuse le
// démarrage. Un test qui a besoin du profil pose `CSPN_PROFILE` dans la configuration (`profile`).
import { CSPN_PROFILE, type Profile } from '@rmm/shared/profile'

import { ConfigError } from './config-error'

type Env = Record<string, string | undefined>

/** Refuse la première variable d'une variante exclue. Le message la nomme, jamais sa valeur. */
export function checkProfileVariables(profile: Profile, env: Env): void {
  for (const { name, setting, allowed = [] } of profile.definition.forbiddenVariables) {
    const value = env[name]?.trim()
    if (!value || allowed.includes(value)) continue
    throw new ConfigError(
      `variable ${setting ? `${name} (${setting} dans .env)` : name} interdite avec RMM_PROFILE=cspn : ` +
        (allowed.length ? `${allowed.join(' ou ')} attendu` : 'la vider'),
    )
  }
}

/** Profil demandé par `RMM_PROFILE` ; `null` si elle est absente ou vide : produit inchangé. */
export function loadProfile(env: Env = process.env): Profile | null {
  const name = env.RMM_PROFILE?.trim()
  if (!name) return null
  if (name !== CSPN_PROFILE.definition.profile) throw new ConfigError('variable RMM_PROFILE invalide : cspn attendu, ou vide')
  checkProfileVariables(CSPN_PROFILE, env)
  if (!CSPN_PROFILE.definition.complete) {
    throw new ConfigError(
      `RMM_PROFILE=cspn refusé : profil incomplet (révision ${CSPN_PROFILE.definition.revision}, empreinte ${CSPN_PROFILE.digest}). ` +
        'Retirer la variable pour démarrer',
    )
  }
  return CSPN_PROFILE
}
