// Configuration de l'inscription libre (docs/exploitation/inscription-libre.md). Deux lectures, selon le mode
// d'exploitation, qui ne se mélangent pas :
// - mode hébergé (ADR 0035, lot L3) : `loadSignupConfig`, ouverte par `RMM_SIGNUP_MODE` ;
// - auto-hébergement (ADR 0046) : `loadOpenSignup`, réglages exigés avant qu'un administrateur l'ouvre.
//
// Mode hébergé. Fermée par défaut : sans `RMM_SIGNUP_MODE=self-service`, `null`, et la console se comporte comme avant
// (un compte se crée sur invitation, routes d'inscription en 404, aucun écran). Ouverte, chaque réglage qui
// engage l'exploitant (versions des textes acceptés, plafonds) est EXIGÉ : aucune valeur n'est choisie ici.
import { ALTCHA_MIN_KEY_LENGTH } from '../altcha'
import { ConfigError } from '../config-error'
import { CidrError, parseCidrList, type Cidr } from '../ip-filter'
import { LEGAL_DOCUMENTS, OPEN_SIGNUP_DOCUMENTS, OPEN_SIGNUP_REQUIRED_DOCUMENTS, type LegalDocument, type SignupSettingProblem } from '../../../shared/signup'
import { legalDocumentLinks } from '../../../shared/legal-links'

type Env = Record<string, string | undefined>

export type SignupMode = 'invitation' | 'self-service'

interface CommonSignupConfig {
  /** Clé HMAC des défis ALTCHA (`ALTCHA_HMAC_KEY`), la même que celle des formulaires du site. */
  altchaKey: string
  /** Version acceptée de chaque document, écrite dans la preuve de consentement. */
  legalVersions: Readonly<Partial<Record<LegalDocument, string>>>
  /** Adresse publique de chacun de ces documents. */
  legalUrls: Readonly<Partial<Record<LegalDocument, string>>>
  /** Inscriptions par adresse (préfixe /64 en IPv6) sur 24 heures. */
  maxPerIpPerDay: number
  /** Inscriptions de toute l'instance sur 24 heures. */
  maxPerDay: number
  /** Domaines d'adresse refusés (adresses jetables), sous-domaines compris ; vide : aucun. */
  blockedDomains: readonly string[]
}

/** Mode hébergé : versions de `RMM_LEGAL_VERSIONS`, documents sous `NUXT_PUBLIC_LEGAL_BASE_URL`. */
export interface HostedSignupConfig extends CommonSignupConfig {
  /** Organisations en essai simultanées sur l'instance, inscriptions en attente comprises. */
  maxTrialOrgs: number
}

/** Auto-hébergement : ni essai, ni facturation ; textes de `RMM_SIGNUP_DOCUMENTS`. */
export interface OpenSignupConfig extends CommonSignupConfig {
  /** Organisations nées de l'inscription qui existent sur l'instance, inscriptions en attente comprises. */
  maxOrgs: number
}

export type SignupConfig = HostedSignupConfig | OpenSignupConfig

export function isOpenSignupConfig(config: SignupConfig): config is OpenSignupConfig {
  return 'maxOrgs' in config
}

/** `RMM_SIGNUP_MODE` : `invitation` par défaut. Une valeur inconnue est une erreur, jamais le défaut. */
export function loadSignupMode(env: Env = process.env): SignupMode {
  const mode = env.RMM_SIGNUP_MODE?.trim() || 'invitation'
  if (mode !== 'invitation' && mode !== 'self-service') throw new ConfigError('RMM_SIGNUP_MODE doit valoir invitation ou self-service')
  return mode
}

function parseCap(raw: string, name: string): number {
  if (!/^[1-9]\d{0,6}$/.test(raw)) throw new ConfigError(`${name} doit être un entier de 1 à 9999999`)
  return Number(raw)
}

function cap(env: Env, name: string): number {
  const raw = env[name]?.trim()
  if (!raw) throw new ConfigError(`RMM_SIGNUP_MODE=self-service : ${name} manquante (aucun plafond par défaut)`)
  return parseCap(raw, name)
}

const VERSION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/

/** Versions des documents : objet JSON qui porte exactement les documents de `LEGAL_DOCUMENTS`. */
export function parseLegalVersions(raw: string | undefined): Record<LegalDocument, string> {
  const expected = LEGAL_DOCUMENTS.join(', ')
  if (!raw?.trim()) throw new ConfigError(`RMM_SIGNUP_MODE=self-service : RMM_LEGAL_VERSIONS manquante (objet JSON : ${expected})`)
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new ConfigError('RMM_LEGAL_VERSIONS doit être un objet JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ConfigError('RMM_LEGAL_VERSIONS doit être un objet JSON')
  const values = parsed as Record<string, unknown>
  const unknown = Object.keys(values).filter((k) => !(LEGAL_DOCUMENTS as readonly string[]).includes(k))
  if (unknown.length) throw new ConfigError(`RMM_LEGAL_VERSIONS : document(s) inconnu(s) ${unknown.join(', ')} (attendus : ${expected})`)
  const versions = {} as Record<LegalDocument, string>
  for (const document of LEGAL_DOCUMENTS) {
    const version = values[document]
    if (typeof version !== 'string' || !VERSION.test(version)) throw new ConfigError(`RMM_LEGAL_VERSIONS : version de « ${document} » manquante ou invalide`)
    versions[document] = version
  }
  return versions
}

const DOMAIN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/

export function parseBlockedDomains(raw: string | undefined): string[] {
  const domains = (raw ?? '').split(',').map((v) => v.trim().toLowerCase()).filter(Boolean)
  for (const domain of domains) if (!DOMAIN.test(domain)) throw new ConfigError(`RMM_SIGNUP_BLOCKED_DOMAINS : « ${domain} » n'est pas un nom de domaine`)
  return [...new Set(domains)]
}

/** Réglages de l'inscription en auto-hébergement, sans effet en mode hébergé. */
const OPEN_ONLY = ['RMM_SIGNUP_MAX_ORGS', 'RMM_SIGNUP_DOCUMENTS'] as const

/**
 * Inscription libre du mode hébergé, ou `null` si elle est fermée. La demander sur une instance auto-hébergée,
 * ou sans l'un de ses réglages, empêche le démarrage plutôt que d'ouvrir à moitié ou de fermer en silence : en
 * auto-hébergement, une seule voie d'ouverture, le bouton de l'écran « Serveur » (ADR 0046).
 */
export function loadSignupConfig(env: Env, context: { hosted: boolean; production: boolean; smtp: boolean }): HostedSignupConfig | null {
  if (loadSignupMode(env) === 'invitation') return null
  if (!context.hosted) {
    throw new ConfigError('RMM_SIGNUP_MODE=self-service exige RMM_HOSTING_MODE=hosted. Instance auto-hébergée : laisser invitation ; un administrateur de l’instance ouvre l’inscription dans la console, écran « Serveur »')
  }
  const misplaced = OPEN_ONLY.find((name) => env[name]?.trim())
  if (misplaced) throw new ConfigError(`${misplaced} est réservée à une instance auto-hébergée : la retirer en mode hébergé`)
  // Sans courriel, aucune adresse ne se vérifie : chaque inscription resterait sans suite.
  if (context.production && !context.smtp) throw new ConfigError('RMM_SIGNUP_MODE=self-service exige SMTP_HOST et SMTP_PORT')
  const altchaKey = env.ALTCHA_HMAC_KEY?.trim() ?? ''
  if (altchaKey.length < ALTCHA_MIN_KEY_LENGTH) throw new ConfigError(`RMM_SIGNUP_MODE=self-service : ALTCHA_HMAC_KEY manquante ou trop courte (${ALTCHA_MIN_KEY_LENGTH} caractères au moins)`)
  const legalUrls = legalDocumentLinks(env.NUXT_PUBLIC_LEGAL_BASE_URL)
  if (!legalUrls) throw new ConfigError('RMM_SIGNUP_MODE=self-service exige NUXT_PUBLIC_LEGAL_BASE_URL (documents à accepter)')
  return {
    altchaKey,
    legalVersions: parseLegalVersions(env.RMM_LEGAL_VERSIONS),
    legalUrls,
    maxPerIpPerDay: cap(env, 'RMM_SIGNUP_MAX_PER_IP_PER_DAY'),
    maxPerDay: cap(env, 'RMM_SIGNUP_MAX_PER_DAY'),
    maxTrialOrgs: cap(env, 'RMM_SIGNUP_MAX_TRIAL_ORGS'),
    blockedDomains: parseBlockedDomains(env.RMM_SIGNUP_BLOCKED_DOMAINS),
  }
}

/** Ce que le serveur permet d'ouvrir : rien tant que `problems` n'est pas vide. */
export interface OpenSignupSettings {
  /** Réglages absents ou refusés. */
  problems: readonly SignupSettingProblem[]
  config: OpenSignupConfig | null
  /** Plages autorisées, sous leur forme normalisée. */
  networks: readonly string[]
}

/** Plage la plus large admise, comme la règle N2 du contrôle d'installation : au-delà, elle ne restreint rien. */
const WIDEST = { ipv4: 8, ipv6: 16 } as const

/** Liste qui nomme au moins une plage : `,` seule ne restreint rien. */
function parseNetworks(raw: string): Cidr[] {
  const list = parseCidrList(raw)
  if (!list.length) throw new CidrError('aucune plage CIDR')
  return list
}

function parseSignupDocument(value: unknown): { url: string; version: string } {
  const { url, version, ...others } = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
  if (Object.keys(others).length) throw new ConfigError('RMM_SIGNUP_DOCUMENTS : url et version attendues, rien d’autre')
  if (typeof version !== 'string' || !VERSION.test(version)) throw new ConfigError('RMM_SIGNUP_DOCUMENTS : version manquante ou invalide')
  const parsed = typeof url === 'string' && URL.canParse(url) ? new URL(url) : null
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new ConfigError('RMM_SIGNUP_DOCUMENTS : adresse HTTPS attendue')
  return { url: parsed.href, version }
}

/** Textes de l'exploitant : objet JSON, `{ "cgu": { "url": …, "version": … }, "privacy": …, "dpa": … }`. */
export function parseSignupDocuments(raw: string): Pick<OpenSignupConfig, 'legalUrls' | 'legalVersions'> {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new ConfigError('RMM_SIGNUP_DOCUMENTS doit être un objet JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new ConfigError('RMM_SIGNUP_DOCUMENTS doit être un objet JSON')
  const values = parsed as Record<string, unknown>
  if (Object.keys(values).some((k) => !(OPEN_SIGNUP_DOCUMENTS as readonly string[]).includes(k))) throw new ConfigError(`RMM_SIGNUP_DOCUMENTS : documents attendus : ${OPEN_SIGNUP_DOCUMENTS.join(', ')}`)
  if (OPEN_SIGNUP_REQUIRED_DOCUMENTS.some((k) => !(k in values))) throw new ConfigError(`RMM_SIGNUP_DOCUMENTS : documents obligatoires : ${OPEN_SIGNUP_REQUIRED_DOCUMENTS.join(', ')}`)
  const documents = OPEN_SIGNUP_DOCUMENTS.filter((k) => k in values).map((k) => [k, parseSignupDocument(values[k])] as const)
  return {
    legalUrls: Object.fromEntries(documents.map(([k, d]) => [k, d.url])),
    legalVersions: Object.fromEntries(documents.map(([k, d]) => [k, d.version])),
  }
}

/**
 * Réglages de l'inscription d'une instance auto-hébergée (ADR 0046 § 1). Rien n'arrête la console : elle doit
 * rester joignable pour que l'administrateur lise ce qui manque, ou ferme l'inscription. Chaque problème nomme
 * la variable, jamais sa valeur.
 */
export function loadOpenSignup(env: Env, context: { production: boolean; smtp: boolean }): OpenSignupSettings {
  const problems: SignupSettingProblem[] = []
  const read = <T>(variable: string, parse: (raw: string) => T, optional = false): T | null => {
    const raw = env[variable]?.trim()
    if (!raw) {
      if (!optional) problems.push({ variable, problem: 'missing' })
      return null
    }
    try {
      return parse(raw)
    } catch (error) {
      if (!(error instanceof ConfigError) && !(error instanceof CidrError)) throw error
      problems.push({ variable, problem: 'invalid' })
      return null
    }
  }

  // Sans courriel, aucune adresse ne se vérifie ; sans proxy déclaré, tous les clients partagent un plafond.
  if (context.production && !context.smtp) for (const name of ['SMTP_HOST', 'SMTP_PORT']) read(name, (raw) => raw)
  const altchaKey = read('ALTCHA_HMAC_KEY', (raw) => {
    if (raw.length < ALTCHA_MIN_KEY_LENGTH) throw new ConfigError(`ALTCHA_HMAC_KEY : ${ALTCHA_MIN_KEY_LENGTH} caractères au moins`)
    return raw
  })
  if (context.production) read('RMM_TRUSTED_PROXIES', parseNetworks)
  const networks = read('RMM_CONSOLE_ALLOWED_CIDRS', parseNetworks) ?? []
  if (networks.some(([address, bits]: Cidr) => bits < WIDEST[address.kind()])) problems.push({ variable: 'RMM_CONSOLE_ALLOWED_CIDRS', problem: 'too_wide' })
  const caps = (['RMM_SIGNUP_MAX_PER_IP_PER_DAY', 'RMM_SIGNUP_MAX_PER_DAY', 'RMM_SIGNUP_MAX_ORGS'] as const).map((name) => read(name, (raw) => parseCap(raw, name)))
  const documents = read('RMM_SIGNUP_DOCUMENTS', parseSignupDocuments)
  const blockedDomains = read('RMM_SIGNUP_BLOCKED_DOMAINS', parseBlockedDomains, true) ?? []

  const [maxPerIpPerDay, maxPerDay, maxOrgs] = caps
  const complete = problems.length === 0 && altchaKey && documents && maxPerIpPerDay && maxPerDay && maxOrgs
  return {
    problems,
    config: complete ? { altchaKey, ...documents, maxPerIpPerDay, maxPerDay, maxOrgs, blockedDomains } : null,
    networks: networks.map(([address, bits]) => `${address.toString()}/${bits}`),
  }
}
