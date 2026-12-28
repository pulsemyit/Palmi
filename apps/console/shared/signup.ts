// Inscription libre : ce que la page et le serveur partagent. Deux formes, selon le mode d'exploitation :
// l'abonnement en libre-service du mode hébergé (ADR 0035, lot L3), et l'inscription d'une instance
// auto-hébergée, sans commerce, qu'un administrateur ouvre depuis l'écran « Serveur » (ADR 0046).

/** Documents acceptés à la création de l'organisation ; chaque acceptation est une ligne de `legalAcceptance`. */
export const LEGAL_DOCUMENTS = ['cgu', 'cgv', 'privacy', 'dpa'] as const
export type LegalDocument = (typeof LEGAL_DOCUMENTS)[number]

/** Cases du formulaire, jamais pré-cochées, et documents que chacune accepte (ADR 0035 § 1). */
export const SIGNUP_CONSENTS = {
  terms: ['cgu', 'cgv'],
  privacy: ['privacy', 'dpa'],
} as const satisfies Record<string, readonly LegalDocument[]>

/** Textes de l'exploitant d'une instance auto-hébergée : rien n'y est vendu, donc pas de conditions de vente. */
export const OPEN_SIGNUP_DOCUMENTS = ['cgu', 'privacy', 'dpa'] as const satisfies readonly LegalDocument[]
/** Ceux sans lesquels elle ne s'ouvre pas ; le contrat de sous-traitance est facultatif. */
export const OPEN_SIGNUP_REQUIRED_DOCUMENTS = ['cgu', 'privacy'] as const satisfies readonly LegalDocument[]

export const ORGANIZATION_NAME_MAX = 100

/** Origine d'une organisation créée par inscription libre (`metadata.rmm.origin`), non modifiable par l'API. */
export const SELF_SERVICE_ORIGIN = 'self_service'
/** La même en auto-hébergement : distincte, pour que l'entretien du mode hébergé n'y pose jamais un essai. */
export const OPEN_SIGNUP_ORIGIN = 'open_signup'

/** Validité du lien d'inscription, en heures. */
export const SIGNUP_LINK_HOURS = 24

/** Délai entre deux envois du lien, côté page comme côté serveur (secondes). */
export const SIGNUP_RESEND_SECONDS = 60

const LINK_FRAGMENT = 'jeton'

/** Page du lien d'inscription. Le jeton est dans le fragment, que le navigateur n'envoie à aucun serveur. */
export function signupLinkPath(token: string): string {
  return `/inscription#${LINK_FRAGMENT}=${token}`
}

/** Jeton porté par le fragment d'une adresse (`#jeton=…`), ou `null`. */
export function signupLinkToken(hash: string): string | null {
  return new URLSearchParams(hash.replace(/^#/, '')).get(LINK_FRAGMENT) || null
}

/** Réponse de `GET /api/public/signup` et `GET /api/console/signup` (404 quand rien n'est proposé). */
export interface SignupInfo {
  /** Adresse de chaque document à accepter ; un document absent n'est pas demandé. */
  documents: Partial<Record<LegalDocument, string>>
  /** La case facultative « nouvelles par e-mail » a une liste où inscrire la personne. */
  newsletter: boolean
}

/** Origine inscrite dans les métadonnées d'une organisation (objet, ou JSON stocké). */
function originOf(metadata: unknown): unknown {
  let value = metadata
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  const rmm = value && typeof value === 'object' ? (value as { rmm?: unknown }).rmm : null
  return rmm && typeof rmm === 'object' ? (rmm as { origin?: unknown }).origin : null
}

/** Vient-elle de l'inscription libre du mode hébergé, avec son état commercial ? */
export function isSelfServiceOrganization(metadata: unknown): boolean {
  return originOf(metadata) === SELF_SERVICE_ORIGIN
}

/** Vient-elle de l'inscription libre d'une instance auto-hébergée ? */
export function isOpenSignupOrganization(metadata: unknown): boolean {
  return originOf(metadata) === OPEN_SIGNUP_ORIGIN
}

/** Vient-elle d'une inscription libre, quel que soit le mode ? */
export function isSignupOrganization(metadata: unknown): boolean {
  return isSelfServiceOrganization(metadata) || isOpenSignupOrganization(metadata)
}

/** Réglage du serveur qui empêche d'ouvrir l'inscription : son nom et la raison, jamais sa valeur. */
export interface SignupSettingProblem {
  variable: string
  problem: 'missing' | 'invalid' | 'too_wide'
}

/** Réponse de `/api/console/instance/signup` : l'inscription libre, vue par l'administrateur de l'instance. */
export interface InstanceSignupStatus {
  /** `suspended` : ouverte par un administrateur, mais fermée de fait tant qu'un réglage manque. */
  state: 'closed' | 'open' | 'suspended'
  /** Dernière ouverture ou fermeture. */
  changedAt: string | null
  /**
   * Adresses des administrateurs que le courriel d'ouverture n'a pas atteints, tant qu'elle reste ouverte ; `null` :
   * rien ne confirme qu'ils sont prévenus (envoi en cours, interrompu, ou liste illisible).
   */
  unnotified: string[] | null
  problems: SignupSettingProblem[]
  /** Ce qui est, ou serait, proposé ; `null` tant qu'un réglage manque. */
  offer: {
    networks: string[]
    maxPerIpPerDay: number
    maxPerDay: number
    maxOrgs: number
    documents: { document: LegalDocument; url: string; version: string }[]
  } | null
  /** Le compte connecté a un second facteur actif : exigé pour ouvrir. */
  twoFactorEnabled: boolean
  /** Actif depuis moins de 24 heures : moment à partir duquel ce compte pourra ouvrir ; `null` sinon. */
  twoFactorReadyAt: string | null
}
