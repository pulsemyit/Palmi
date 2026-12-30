// Définition du profil d'instance certifié (`RMM_PROFILE=cspn`, ADR 0049), pour la console et sa CLI.
//
// `profiles/` est une COPIE de `crates/server-core/profiles/` : l'image de la console n'embarque pas
// `crates/`. Ne jamais la modifier ici ; tests/profile.spec.ts refuse tout écart.
import definition from './profiles/cspn.json'
import revisions from './profiles/cspn.revisions.json'

export interface ForbiddenVariable {
  /** Nom vu par le composant. */
  name: string
  /** Nom à corriger dans `.env`, si le Compose le transmet sous un autre. */
  setting?: string
  /** Valeurs admises ; absent : la variable doit être absente ou vide. */
  allowed?: string[]
  variant: string
}

export interface RouteLists {
  /** Routes `MÉTHODE /chemin` ; chemins seuls pour Better Auth. */
  included: string[]
  excluded: string[]
}

export interface ProfileDefinition {
  profile: string
  revision: number
  /** Faux tant qu'une fonction exclue peut encore répondre (ADR 0049 § 10). */
  complete: boolean
  forbiddenVariables: ForbiddenVariable[]
  server: { operator: RouteLists; agent: RouteLists }
  console: { nitro: RouteLists; betterAuth: RouteLists }
  ipExemptions: { removed: string[]; kept: string[] }
  agents: { os: string; arch: string }[]
  allowedDeviations: { id: string; scope: string; recommended: string | null }[]
}

export interface Profile {
  definition: ProfileDefinition
  /** SHA-256 (hexadécimal) du fichier de définition, d'après le registre des révisions. */
  digest: string
}

/** Profil `cspn` de cette version, complet ou non. */
export const CSPN_PROFILE: Profile = {
  definition,
  digest: (revisions as Record<string, string>)[String(definition.revision)] ?? '',
}
