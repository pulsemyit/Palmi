// Instance Better Auth de la console (CDC §4.6, §11, annexe C.4).
//
// Module sans dépendance à Nuxt : le gestionnaire Nitro, le script de migration, le script d'amorçage
// et les tests d'intégration construisent tous l'instance par `createAuth`.
//
// - Comptes locaux par défaut (§12.2), vérification d'adresse exigée.
// - Plugins `organization` (rôles owner/admin/technician/viewer, `shared/access.ts`), `admin`,
//   `twoFactor` (TOTP et codes de secours, écran de la maquette) et `jwt` (couture vers les services
//   Rust, contrat de l'ADR 0002). `@better-auth/stripe` (facturation par organisation, lot 12)
//   seulement si Stripe est configuré : voir `billing.ts`.
// - `oauthProvider` (`@better-auth/oauth-provider`) : serveur d'autorisation OAuth 2.1 du serveur MCP
//   (spec 2026-11-30-mcp-design §4.1). Jeton d'accès JWT signé par le plugin `jwt` (mêmes clés), `aud` =
//   `<baseUrl>/mcp`, 5 minutes ; gardes de l'inscription et des routes de gestion dans `mcp-oauth.ts`.
// - Pas d'inscription libre ici : `/sign-up/email` exige toujours l'identifiant d'une invitation. L'inscription
//   libre (ADR 0035, `signup/`), fermée par défaut, a ses propres routes et ne crée un compte qu'une fois
//   l'adresse vérifiée.
// - Une requête ne vise que l'organisation active (liste d'IP de l'organisation, S14).
// - Toute action sensible produit une entrée d'audit (S8), réussite comme échec ; un échec visant une
//   organisation dont l'acteur n'est pas membre va au journal de l'instance (C5).

import { AsyncLocalStorage } from 'node:async_hooks'

import { oauthProvider, verifyOAuthQueryParams } from '@better-auth/oauth-provider'
import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { APIError, createAuthMiddleware, getSessionFromCtx, isAPIError } from 'better-auth/api'
import { admin, jwt, organization, twoFactor } from 'better-auth/plugins'
import type { Pool } from 'pg'

import { ac, assignableRoles, can, CREATOR_ROLE, hasRole, isInstanceAdmin, roles } from '../../shared/access'
import { pendingAccountRequirements, type RequirementFields } from '../../shared/account-requirements'
import { PRODUCT_NAME } from '../../shared/brand'
import { checkOrganizationText } from '../../shared/organization-name'
import { ORGANIZATION_NAME_MAX } from '../../shared/signup'
import { AI_SESSION_REFUSAL_CODES, describeAiSessionRefusal, describeAuthAction, describeConsentIpRefusal, describeImpersonationRefusal, isAuditedAdminAction, OWN_ACCOUNT_PATHS, type AuditResult, type AuditSink } from './audit'
import { billingPlugins, billingReference, billingSchemaPlugin, isOrganizationBillingPath, noteAuthLog, noteBillingFailure, runInWebhookScope, sameRmmMarker, type BillingRuntime } from './billing'
import { DEFAULT_MCP_REDIRECT_ORIGINS, mcpResourceUrl, type ConsoleConfig } from './config'
import { createClosedOrganizationReader, type ClosedOrganizationReader } from './conservation'
import { impersonatorOf, sessionActor } from './session-actor'
import { invitationKey, isInvitationKey } from './invitation-key'
import type { OrgIpAllowlist } from './ip-filter'
import { CLIENT_IP_HEADER } from './ip-filter-handler'
import type { Mailer } from './mailer'
import { assertConsentAddressAllowed, authorizationCodeUser, MCP_CONSENT_IP_REFUSAL_CODES } from './mcp-consent-ip'
import { revokeOAuthTokensOfUser } from './mcp-tokens'
import { assertMcpRegistration, isOpenOAuthPath, MCP_ACCESS_TOKEN_TTL_SECONDS, MCP_OAUTH_SCOPES, MCP_RATE_LIMITS, MCP_REFRESH_TOKEN_TTL_SECONDS, normalizeMcpRegistration } from './mcp-oauth'
import { aiActionMailSchemaPlugin } from './ai-action-mail/schema'
import { onboardingSchemaPlugin } from './onboarding/schema'
import { isInvitationEmail } from './invitation-email'
import { createRateLimiter } from './rate-limit'
import { sendPublicMail, type PublicMailGate } from './signup/mail-limit'
import { signupSchemaPlugin } from './signup/schema'
import { createAiAccessReader, createAiSessionReader, createOrgRemnantsReader, createRmmOrgIpAllowlist, type AiAccessReader, type AiSessionReader, type OrgRemnantsReader } from './rmm-schema'
import { checkedUserWrite } from './user-write'

// Courriels chargés à l'envoi, jamais avec ce module : `db:migrate` l'importe, et les fichiers qu'il lit
// entrent dans l'empreinte de toutes les étapes de la CI (#358, tests/unit/migrate-imports.spec.ts).
const mailTemplates = () => import('./mail-templates')

/** Nom Better Auth, émetteur TOTP et nom de la ressource MCP (« PALMI MCP ») : le nom affiché du produit. */
export const APP_NAME = PRODUCT_NAME
/** Durée de validité d'une invitation : 7 jours. */
export const INVITATION_TTL_SECONDS = 7 * 24 * 3600
/**
 * Courriels d'invitation vers une même adresse, pour une même organisation (issue #501) : au plus `max` par
 * fenêtre, premier envoi et renvois confondus. Compté par organisation : une organisation n'en bloque pas une
 * autre, et n'apprend pas qu'elle a invité la même personne. En mémoire du processus, comme `RATE_LIMIT`.
 */
export const INVITATION_MAIL_LIMIT = { max: 3, windowMs: 10 * 60 * 1000 } as const
/** Durée de validité d'un lien de réinitialisation : 30 minutes (texte de la maquette). */
export const RESET_TTL_SECONDS = 30 * 60
/**
 * Durée de validité du JWT de la couture vers les services Rust (ADR 0002) : 5 minutes. `org_role` y est
 * figé à l'émission et les services Rust ne relisent pas `member` : un membre retiré ou rétrogradé garde
 * ses droits côté API jusqu'à l'expiration du jeton déjà émis (plus la tolérance d'horloge du
 * vérificateur). Fenêtre résiduelle documentée dans l'ADR 0002. rmm-server refuse un jeton plus long :
 * relever d'abord `MAX_TOKEN_LIFETIME` (`crates/server-auth`, ADR 0040).
 */
export const API_TOKEN_TTL_SECONDS = 5 * 60
/** Rotation automatique des clés de signature des jetons (API et MCP) : 90 jours (ADR 0040). */
export const JWKS_ROTATION_SECONDS = 90 * 24 * 3600
/**
 * Une clé remplacée reste publiée 1 jour : bien plus que la vie d'un jeton (5 min) et du cache de
 * rmm-server. Ce délai ne sert qu'à la rotation : une clé compromise se SUPPRIME de la table `jwks`
 * (docs/exploitation/cles-de-jetons.md), l'expirer la laisserait publiée.
 */
export const JWKS_GRACE_SECONDS = 24 * 3600

/**
 * Limitation des requêtes de Better Auth, explicite : sans clé `rateLimit`, Better Auth ne l'active que
 * si NODE_ENV=production. Règles de Better Auth conservées : connexion, inscription, changement de mot
 * de passe ou d'adresse et double authentification à 3 requêtes par 10 s ; demande de réinitialisation
 * ou de courriel de vérification à 3 par minute ; tout autre chemin à `max` requêtes par `window`
 * secondes. Clé : adresse du client (`x-rmm-client-ip`, réécrite par le filtre IP) et chemin.
 *
 * Stockage en mémoire du processus : la console tourne en une seule instance (pile compose), et un
 * compteur perdu au redémarrage ne fait que rouvrir une fenêtre de 10 s. Plusieurs instances derrière
 * un répartiteur exigeraient un stockage partagé (`database` : table `rateLimit` à migrer).
 */
export const RATE_LIMIT = { enabled: true, storage: 'memory', window: 10, max: 100 } as const

export interface AuthDeps {
  /**
   * `mcpEnabled` : serveur MCP servi (`RMM_MCP_RESOURCE` posée, ADR 0018). Absent ou faux : le serveur
   * d'autorisation OAuth (`/oauth2/*`, documents `.well-known`) répond 404, inscription comprise.
   * `profile` : profil d'instance certifié (ADR 0049) ; ni serveur d'autorisation ni facturation montés.
   */
  config: Pick<ConsoleConfig, 'baseUrl' | 'secret' | 'jwtIssuer' | 'jwtAudience' | 'production'> & Partial<Pick<ConsoleConfig, 'mcpRedirectOrigins' | 'mcpEnabled' | 'profile'>>
  /** Rôle `rmm` : schéma `auth` (Better Auth). Jamais utilisé pour le schéma `rmm` (issue #22). */
  pool: Pool
  /**
   * Rôle `rmm_console_data` : tables du parc (schéma `rmm`), sans droit sur `auth` (issue #22, ADR 0031).
   * Absent : `pool` (tests, où un seul rôle tient les deux schémas).
   */
  dataPool?: Pool
  /** Réglage « Accès des agents IA » (`rmm.org_ai_access`) ; un autre schéma n'est donné que par les tests. */
  aiAccess?: AiAccessReader
  /**
   * Listes d'IP par organisation (`rmm.ip_allowlist_entries`), appliquées au consentement MCP à TOUTES les
   * organisations que le jeton portera (issue #150) ; une autre source n'est donnée que par les tests.
   */
  orgAllowlist?: OrgIpAllowlist
  /** Ce qui reste du parc d'une organisation (schéma `rmm`) ; un autre schéma n'est donné que par les tests. */
  orgRemnants?: OrgRemnantsReader
  /** Sessions de dépannage visuel d'un agent IA (schéma `rmm`) ; un autre schéma n'est donné que par les tests. */
  aiSessions?: AiSessionReader
  /** Organisations résiliées (`rmm.organization_contracts`, issue #234) ; un autre schéma n'est donné que par les tests. */
  closedOrganizations?: ClosedOrganizationReader
  mailer: Mailer
  audit: AuditSink
  /** Facturation SaaS : absente (auto-hébergement) = aucune route ni écran de facturation. */
  billing?: BillingRuntime | null
  /**
   * Plafond des courriels demandés sans session vers une même adresse (signup/mail-limit.ts). Donné quand
   * l'inscription libre est ouverte. Absent : aucun plafond. La réponse à une demande de réinitialisation
   * n'attend l'envoi dans aucun des deux cas.
   */
  publicMail?: PublicMailGate | null
}

/**
 * L'invitation `invitationId` permet-elle de créer le compte `email` ? Elle doit exister, viser cette
 * adresse, être en attente et non expirée, et `key` doit être sa clé (`invitation-key.ts`). L'identifiant
 * est connu de celui qui invite ; la clé n'est que dans le lien du courriel : c'est elle, et non
 * l'identifiant ni l'adresse, qui prouve la possession de la boîte (issue #8).
 */
export async function isValidSignUpInvitation(pool: Pool, secret: string, invitationId: string, key: unknown, email: string): Promise<boolean> {
  if (!isInvitationKey(secret, invitationId, key)) return false
  const res = await pool.query(
    `select 1 from "invitation"
      where "id" = $1 and lower("email") = lower($2) and "status" = 'pending' and "expiresAt" > now() limit 1`,
    [invitationId, email],
  )
  return (res.rowCount ?? 0) > 0
}

async function memberRole(pool: Pool, userId: string, organizationId: string): Promise<string | null> {
  const res = await pool.query<{ role: string }>(
    `select "role" from "member" where "userId" = $1 and "organizationId" = $2 limit 1`,
    [userId, organizationId],
  )
  return res.rows[0]?.role ?? null
}

async function memberById(pool: Pool, memberId: string): Promise<{ role: string; organizationId: string } | null> {
  const res = await pool.query<{ role: string; organizationId: string }>(
    `select "role", "organizationId" from "member" where "id" = $1 limit 1`,
    [memberId],
  )
  return res.rows[0] ?? null
}

async function memberByEmail(pool: Pool, organizationId: string, email: string): Promise<{ role: string; organizationId: string } | null> {
  const res = await pool.query<{ role: string; organizationId: string }>(
    `select m."role", m."organizationId" from "member" m join "user" u on u."id" = m."userId"
      where m."organizationId" = $1 and lower(u."email") = lower($2) limit 1`,
    [organizationId, email],
  )
  return res.rows[0] ?? null
}

async function organizationIdBySlug(pool: Pool, slug: string): Promise<string | null> {
  const res = await pool.query<{ id: string }>(`select "id" from "organization" where "slug" = $1 limit 1`, [slug])
  return res.rows[0]?.id ?? null
}

/** Métadonnées enregistrées d'une organisation (JSON stocké), `null` si absente. */
async function organizationMetadata(pool: Pool, organizationId: string): Promise<string | null> {
  const res = await pool.query<{ metadata: string | null }>(`select "metadata" from "organization" where "id" = $1 limit 1`, [organizationId])
  return res.rows[0]?.metadata ?? null
}

async function invitationOrganization(pool: Pool, invitationId: string): Promise<string | null> {
  const res = await pool.query<{ organizationId: string }>(`select "organizationId" from "invitation" where "id" = $1 limit 1`, [invitationId])
  return res.rows[0]?.organizationId ?? null
}

/**
 * Organisation de l'invitation, seulement si elle est adressée à `email`. Adresses comparées ici et non par
 * `lower()` de PostgreSQL, qui dépend de la locale de la base : même comparaison que Better Auth.
 */
async function invitationOrganizationFor(pool: Pool, invitationId: string, email: string): Promise<string | null> {
  const res = await pool.query<{ organizationId: string; email: string }>(`select "organizationId", "email" from "invitation" where "id" = $1 limit 1`, [invitationId])
  const invitation = res.rows[0]
  return invitation && invitation.email.toLowerCase() === email.toLowerCase() ? invitation.organizationId : null
}

/** Clôt les invitations EXPIRÉES de la même organisation à la même adresse, une fois `invitation` créée. */
async function closeExpiredInvitations(pool: Pool, invitation: { id: string; organizationId: string; email: string }): Promise<void> {
  await pool.query(
    `update "invitation" set "status" = 'canceled'
      where "organizationId" = $1 and "email" = $2 and "id" <> $3 and "status" = 'pending' and "expiresAt" <= now()`,
    [invitation.organizationId, invitation.email, invitation.id],
  )
}

/** Organisations dont `userId` est membre (journal de chaque organisation d'un membre usurpé). */
async function organizationsOf(pool: Pool, userId: string): Promise<string[]> {
  const res = await pool.query<{ organizationId: string }>(`select "organizationId" from "member" where "userId" = $1 order by "organizationId"`, [userId])
  return res.rows.map((r) => r.organizationId)
}

/**
 * Rôle d'un membre ACTIF (appartenance non désactivée, issue #315) : celui que porte le jeton de la
 * couture. Une appartenance désactivée ne donne aucun rôle, donc aucun droit côté services Rust.
 */
async function activeMemberRole(pool: Pool, userId: string, organizationId: string): Promise<string | null> {
  const res = await pool.query<{ role: string }>(
    `select "role" from "member" where "userId" = $1 and "organizationId" = $2 and "disabledAt" is null limit 1`,
    [userId, organizationId],
  )
  return res.rows[0]?.role ?? null
}

/** Appartenance désactivée par un administrateur de l'organisation (issue #315). */
async function isMembershipDisabled(pool: Pool, userId: string, organizationId: string): Promise<boolean> {
  const res = await pool.query(`select 1 from "member" where "userId" = $1 and "organizationId" = $2 and "disabledAt" is not null limit 1`, [userId, organizationId])
  return (res.rowCount ?? 0) > 0
}

/**
 * Organisation active d'une nouvelle session : la première appartenance NON désactivée dont l'organisation
 * n'est pas résiliée (issue #431). Toutes les appartenances désactivées : `disabled` (connexion refusée) ;
 * aucune appartenance, ou plus que des organisations résiliées : `null`.
 */
async function firstOrganization(pool: Pool, closedOrganizations: ClosedOrganizationReader, userId: string): Promise<{ organizationId: string | null; disabled: boolean }> {
  const res = await pool.query<{ organizationId: string; disabled: boolean }>(
    `select "organizationId", ("disabledAt" is not null) as "disabled" from "member" where "userId" = $1 order by "createdAt" asc`,
    [userId],
  )
  const enabled = res.rows.filter((r) => !r.disabled)
  for (const { organizationId } of enabled) {
    try {
      if (await closedOrganizations.isClosed(organizationId)) continue
    } catch (error) {
      // État illisible : la connexion aboutit quand même. Rien ne s'ouvre pour autant, le filtre de la console
      // relit l'état à chaque requête et refuse tant qu'il est illisible.
      console.error('[auth] fin de contrat illisible', organizationId, error)
    }
    return { organizationId, disabled: false }
  }
  return { organizationId: null, disabled: res.rows.length > 0 && enabled.length === 0 }
}

/** Rôle d'instance du compte (`admin` = administrateur de l'instance). */
async function instanceRoleOf(pool: Pool, userId: string): Promise<string | null> {
  const res = await pool.query<{ role: string | null }>(`select "role" from "user" where "id" = $1`, [userId])
  return res.rows[0]?.role ?? null
}

/**
 * Issue #315 : l'opération de Better Auth retirerait-elle le dernier propriétaire ACTIF de l'organisation ?
 * Better Auth compte aussi les propriétaires désactivés : sans ce contrôle, un propriétaire qui en a
 * désactivé un autre pourrait partir ou se rétrograder et laisser l'organisation sans propriétaire actif.
 * `target` désigne le membre par identifiant, par adresse (retrait) ou par compte (départ).
 */
async function removesLastActiveOwner(pool: Pool, organizationId: string, target: { memberIdOrEmail?: string | null; userId?: string | null }): Promise<boolean> {
  const res = await pool.query<{ id: string; userId: string; email: string; role: string; disabledAt: Date | null }>(
    `select m."id", m."userId", lower(u."email") as "email", m."role", m."disabledAt" from "member" m join "user" u on u."id" = m."userId" where m."organizationId" = $1`,
    [organizationId],
  )
  const key = target.memberIdOrEmail?.toLowerCase() ?? null
  const member = res.rows.find((m) => (target.userId ? m.userId === target.userId : m.id === target.memberIdOrEmail || m.email === key))
  if (!member || member.disabledAt !== null || !hasRole(member.role, 'owner')) return false
  return !res.rows.some((m) => m.id !== member.id && m.disabledAt === null && hasRole(m.role, 'owner'))
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function textList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length > 0) : []
}

/** Adresse du client résolue par le filtre IP (`x-rmm-client-ip`), `null` si inconnue. */
function clientIpOf(ctx: { headers?: Headers; request?: Request }): string | null {
  return ctx.headers?.get(CLIENT_IP_HEADER) || ctx.request?.headers.get(CLIENT_IP_HEADER) || null
}

/**
 * Points du protocole OAuth où la personne autorise un client MCP : la liste d'IP de chaque organisation
 * que le jeton portera y est appliquée (issue #150, `mcp-consent-ip.ts`).
 */
const CONSENT_IP_CHECKED_PATHS: ReadonlySet<string> = new Set(['/oauth2/authorize', '/oauth2/continue', '/oauth2/consent'])

/**
 * Chemins où une organisation autre que l'active peut être désignée : changer d'organisation, et les
 * actions du DESTINATAIRE d'une invitation (il n'est pas encore membre de l'organisation qui l'invite).
 */
const ORGANIZATION_SWITCH_PATHS = new Set(['/organization/set-active', '/organization/accept-invitation', '/organization/reject-invitation', '/organization/get-invitation'])

type SessionLike = { user: { id: string; email: string }; session: Record<string, unknown> }

function activeOrganizationOf(session: SessionLike | null): string | null {
  const value = session?.session.activeOrganizationId
  return typeof value === 'string' && value ? value : null
}

function requestedRoles(role: unknown): string[] {
  // Comme Better Auth (`parseRoleList`) : une entrée de tableau peut elle-même porter plusieurs rôles.
  const entries = Array.isArray(role) ? role.filter((r): r is string => typeof r === 'string') : typeof role === 'string' ? [role] : []
  return entries.flatMap((r) => r.split(',')).map((r) => r.trim())
}

/**
 * Secondes UNIX d'un instant de la session (`createdAt`, `stepUpAt`) : `Date` de l'adaptateur, ou chaîne
 * ISO d'une session relue d'un cache : les deux sont acceptées. Valeur illisible : `null`.
 */
export function authTimeOf(createdAt: unknown): number | null {
  if (createdAt == null) return null
  const date = createdAt instanceof Date ? createdAt : new Date(typeof createdAt === 'number' ? createdAt : String(createdAt))
  const ms = date.getTime()
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

/**
 * Revendication `auth_time` du jeton de la couture (spec 2026-11-30-mcp-v2-actions §4.6) : secondes UNIX
 * de la dernière preuve d'identité de la session, c'est-à-dire sa CRÉATION (mot de passe et second
 * facteur) ou, plus récente, sa dernière confirmation par un code TOTP (`stepUpAt`, « mode sudo » :
 * `/two-factor/verify-totp` sur une session ouverte). rmm-server exige une preuve de moins de 15 minutes
 * pour valider une action d'un agent IA ; un jeton gardé en cache ne la rajeunit pas. Aucune valeur
 * lisible : `null`, et rmm-server refuse la validation (`reauth_required`).
 */
export function sessionAuthTime(session: { createdAt?: unknown; stepUpAt?: unknown }): number | null {
  const times = [authTimeOf(session.createdAt), authTimeOf(session.stepUpAt)].filter((t): t is number => t !== null)
  return times.length ? Math.max(...times) : null
}

/**
 * Codes TOTP faux tolérés sur une même session ouverte avant de la fermer. Better Auth ne verrouille le
 * second facteur qu'à la connexion ; sans ce plafond, un cookie de session volé permettrait d'essayer
 * des codes sans fin (3 par 10 s) jusqu'à rouvrir la validation des actions d'agent IA.
 */
export const STEP_UP_MAX_FAILURES = 5

/**
 * Âge maximal de la preuve d'identité (`sessionAuthTime`) pour une action d'administration sensible sur un
 * membre (issue #315, #68) : la fenêtre de rmm-server pour valider une action d'agent IA.
 */
export const MEMBER_ADMIN_REAUTH_SECONDS = 15 * 60

/** Opération de Better Auth sur les membres qui exige cette preuve : retirer, changer un rôle, inviter un administrateur ou un propriétaire. */
function needsRecentIdentity(path: string, body: Record<string, unknown>): boolean {
  if (path === '/organization/remove-member' || path === '/organization/update-member-role') return true
  return path === '/organization/invite-member' && requestedRoles(body.role).some((r) => r === 'admin' || r === 'owner')
}

/** Compte banni (plugin admin), bannissement non échu. */
export function isBanned(user: { banned?: unknown; banExpires?: unknown }): boolean {
  if (user.banned !== true) return false
  if (user.banExpires == null) return true
  const until = user.banExpires instanceof Date ? user.banExpires : new Date(String(user.banExpires))
  return Number.isNaN(until.getTime()) || until > new Date()
}

/**
 * Actions après lesquelles TOUS les accès OAuth (MCP) d'un compte sont coupés : un jeton de
 * rafraîchissement (`offline_access`) n'est pas lié à la session et survivrait sinon au changement de
 * mot de passe, au bannissement ou à la révocation des sessions (issue #85). Valeur : où lire le compte
 * visé. `session-token` : compte de la session désignée, lu AVANT.
 *
 * `/sign-out` n'y est pas, par décision (ADR 0018, 2026-12-07) : un agent branché survit à la fermeture
 * du navigateur, comme le prévoit OIDC Back-Channel Logout 1.0 §2.7 pour `offline_access`. La connexion
 * reste visible et révocable dans « Mes connexions ».
 */
const OAUTH_REVOKING_PATHS: Record<string, 'body.userId' | 'session' | 'session-token' | 'reset-token'> = {
  '/reset-password': 'reset-token',
  '/change-password': 'session',
  '/revoke-session': 'session',
  '/revoke-sessions': 'session',
  '/revoke-other-sessions': 'session',
  '/admin/ban-user': 'body.userId',
  '/admin/revoke-user-session': 'session-token',
  '/admin/revoke-user-sessions': 'body.userId',
  '/admin/remove-user': 'body.userId',
  '/admin/set-user-password': 'body.userId',
}

/**
 * Chemins refusés à une session d'usurpation (`impersonatedBy`, plugin admin ; issues #6 et #95) : elle
 * ne crée aucun accès qui lui survive ni ne parle à l'API Rust au nom du membre. `/token` : jeton de la
 * couture (ADR 0002), dont les services Rust ne savent pas qu'il est usurpé ; `/oauth2/*` : accès MCP
 * de 14 jours, non lié à la session.
 */
const IMPERSONATION_FORBIDDEN_PATHS: ReadonlySet<string> = new Set(['/token', '/oauth2/authorize', '/oauth2/consent', '/oauth2/continue'])

/**
 * Requêtes hors lecture permises sous l'identité d'un membre (#72) : en sortir, se connecter à son propre compte,
 * changer d'organisation active, et les lectures que Better Auth sert en POST. Aucune ne modifie le compte du
 * membre ni une organisation, seulement la session de l'administrateur. Tout le reste est refusé par défaut
 * (`refuseWhileImpersonating`) : membres, rôles, invitations, réglages, facturation, compte du membre. Seule
 * modification permise, hors de Better Auth : `IMPERSONATION_PERMITTED_CONSOLE_ROUTES` (impersonation-guard.ts).
 */
export const PERMITTED_WHILE_IMPERSONATING: ReadonlySet<string> = new Set([
  '/admin/stop-impersonating',
  '/sign-out',
  '/sign-in/email',
  '/organization/set-active',
  '/get-session',
  '/organization/has-permission',
  '/organization/check-slug',
  '/admin/has-permission',
])

/** Requête HTTP d'écriture refusée sous l'identité d'un membre. Un appel interne (`auth.api.*`) n'y est pas soumis. */
export function isImpersonationGuarded(method: string | undefined | null, path: string): boolean {
  return !!method && !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase()) && !PERMITTED_WHILE_IMPERSONATING.has(path)
}

/**
 * Chemins ouverts à un compte qui a une exigence en attente (issue #315) : ceux qui la remplissent
 * (changer le mot de passe, activer la 2FA), lire sa session, se connecter ou se déconnecter, couper ses
 * sessions, réinitialiser son mot de passe, finir une usurpation. Tout le reste : `ACCOUNT_SETUP_REQUIRED`.
 */
export const ACCOUNT_SETUP_PATHS: ReadonlySet<string> = new Set([
  '/get-session',
  '/sign-in/email',
  '/sign-out',
  '/change-password',
  '/two-factor/enable',
  '/two-factor/get-totp-uri',
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
  '/request-password-reset',
  '/reset-password',
  '/reset-password/:token',
  '/revoke-session',
  '/revoke-sessions',
  '/revoke-other-sessions',
  '/admin/stop-impersonating',
])

/**
 * Chemins de Better Auth qui modifient un état et restent permis pendant une session de dépannage visuel
 * d'un agent IA pour la personne (issue #105, garde par défaut de `refuseWhileAiSession`) : se
 * déconnecter, couper ses sessions, changer d'organisation active (les services Rust refusent de leur côté
 * toute écriture, dans toutes les organisations), refuser une invitation, finir une usurpation. Rien qui
 * crée un accès, un compte, un rôle ou un secret.
 *
 * Se connecter aussi (issue #49) : la connexion ne donne aucun droit que la personne n'a déjà, et sans
 * cookie de session elle n'était déjà pas gardée (aucune session à lire) ; avec un cookie encore valide,
 * la refuser empêcherait seulement de se reconnecter. La reconfirmation d'une session OUVERTE par un code
 * TOTP (`/two-factor/verify-totp`, « mode sudo ») reste refusée : elle rajeunit `auth_time`. Le second
 * facteur de la connexion n'est pas concerné : Better Auth retire alors le cookie de session.
 */
export const PERMITTED_DURING_AI_SESSION: ReadonlySet<string> = new Set([
  '/sign-in/email',
  '/sign-out',
  '/revoke-session',
  '/revoke-sessions',
  '/revoke-other-sessions',
  '/organization/set-active',
  '/organization/reject-invitation',
  '/admin/stop-impersonating',
  // Lectures servies en POST par Better Auth.
  '/organization/has-permission',
  '/admin/has-permission',
])

/**
 * La requête est-elle soumise à la garde des sessions d'agent IA ? Toute requête HTTP autre qu'une lecture
 * (`GET`, `HEAD`, `OPTIONS`), et tout le serveur d'autorisation OAuth du MCP, lecture comprise : un
 * `GET /oauth2/authorize` d'un client déjà autorisé délivre un code sans écran de consentement, et l'agent
 * qui tient le poste peut le recevoir sur une URL de retour en boucle locale de ce poste. Un appel interne
 * (`auth.api.*`, sans requête HTTP) n'y est pas soumis : il ne vient pas du navigateur.
 */
export function isAiSessionGuarded(method: string | undefined, path: string): boolean {
  if (!method) return false
  if (path.startsWith('/oauth2/')) return true
  if (PERMITTED_DURING_AI_SESSION.has(path)) return false
  return !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())
}

/** Chemins du serveur d'autorisation OAuth du MCP, fermés quand le MCP n'est pas servi (issue #56). */
function isMcpAuthorizationPath(path: string): boolean {
  return path.startsWith('/oauth2/') || path.startsWith('/admin/oauth2') || path.startsWith('/.well-known/')
}

/** Refus d'autorisation (401, 403) : `denied` dans l'audit, quel que soit le code métier (issue #32). */
function isDenial(error: { status?: unknown; statusCode?: unknown }): boolean {
  return error.statusCode === 401 || error.statusCode === 403 || error.status === 'UNAUTHORIZED' || error.status === 'FORBIDDEN'
}

/**
 * Greffon exclu du profil certifié (ADR 0049) : réduit à son schéma, pour que les tables et leurs données restent
 * les mêmes avec et sans le profil. Le type reste celui du greffon : ses endpoints n'existent alors pas, et les
 * routes qui les appellent sont fermées avant (`profile-routes.ts`).
 */
function mountedUnlessCertified<T extends { schema?: unknown }>(profile: ConsoleConfig['profile'] | undefined, plugin: T): T {
  return profile ? ({ id: 'rmm-oauth-schema', schema: plugin.schema } as unknown as T) : plugin
}

export function buildAuthOptions(deps: AuthDeps) {
  const { config, pool, mailer, audit } = deps
  const mcpResource = mcpResourceUrl(config.baseUrl)
  const mcpRedirectOrigins = config.mcpRedirectOrigins ?? [...DEFAULT_MCP_REDIRECT_ORIGINS]
  const dataPool = deps.dataPool ?? pool
  const aiAccess = deps.aiAccess ?? createAiAccessReader(pool, 'rmm', dataPool)
  const orgRemnants = deps.orgRemnants ?? createOrgRemnantsReader(dataPool)
  const aiSessions = deps.aiSessions ?? createAiSessionReader(dataPool)
  const closedOrganizations = deps.closedOrganizations ?? createClosedOrganizationReader(dataPool)
  const consentIp = { aiAccess, orgAllowlist: deps.orgAllowlist ?? createRmmOrgIpAllowlist(dataPool) }
  const mcpEnabled = config.mcpEnabled === true
  /**
   * Compte visé par une réinitialisation de mot de passe, lu AVANT (le jeton est consommé par l'endpoint),
   * par requête : repris par les étapes du crochet `after`. Pas par jeton : une tentative refusée avec le même
   * lien, au même moment, ferait oublier le compte à celle qui réussit.
   */
  const resetTargets = new WeakMap<Request, string>()
  /**
   * Compte d'une session révoquée par l'administrateur (`/admin/revoke-user-session`), lu AVANT. Par requête, pas
   * par jeton, pour la même raison que `resetTargets`.
   */
  const revokedSessionTargets = new WeakMap<Request, string>()
  /**
   * Fin d'une usurpation : membre usurpé et administrateur, lus AVANT (la session usurpée est supprimée
   * par l'endpoint), par requête, pour l'audit du crochet `after`.
   */
  const stopImpersonations = new WeakMap<Request, { userId: string; impersonatedBy: string }>()
  const invitationMails = createRateLimiter(INVITATION_MAIL_LIMIT.max, INVITATION_MAIL_LIMIT.windowMs)
  /** Requêtes d'invitation dont le courriel n'est pas parti : Better Auth attend l'envoi, mais en tait l'échec. */
  const unsentInvitations = new WeakSet<Request>()
  /** Courriel non parti : la réponse et l'audit le disent. */
  const invitationNotSent = (request: Request) => {
    unsentInvitations.add(request)
  }
  /** Refus déjà audités par le crochet de base `verification` (issue #150) : pas de seconde entrée. */
  const auditedRefusals = new WeakSet<object>()
  // Le schéma de la facturation existe toujours (migration stable) ; ses routes, seulement si configurée.
  // Le profil certifié prime sur la configuration (ADR 0049).
  const billing = deps.billing && !config.profile
    ? billingPlugins({ billing: deps.billing, pool, audit, recordAudit: (ctx, returned) => recordAudit(ctx as HookCtx, returned) })
    : [billingSchemaPlugin()]

  // Contexte d'un crochet (celui que reçoit `getSessionFromCtx`).
  type HookCtx = Parameters<typeof getSessionFromCtx>[0]

  const resetTargetOf = (ctx: HookCtx): string | null => (ctx.request && resetTargets.get(ctx.request)) ?? null
  const revokedSessionTargetOf = (ctx: HookCtx): string | null => (ctx.request && revokedSessionTargets.get(ctx.request)) ?? null

  async function sessionOf(ctx: HookCtx): Promise<SessionLike | null> {
    if (ctx.context.session) return ctx.context.session as unknown as SessionLike
    // La réponse ouvre déjà une session (connexion, second facteur) : le cookie de la requête ne compte plus. Le
    // relire ferait renvoyer par Better Auth l'expiration ou la prolongation de cet ANCIEN cookie, à la place de
    // celui de la session neuve, et l'audit nommerait l'ancien compte.
    if (ctx.context.newSession) return null
    try {
      return ((await getSessionFromCtx(ctx)) as unknown as SessionLike | null) ?? null
    } catch (error) {
      console.warn('[auth] session illisible', ctx.path, error)
      return null
    }
  }

  /** Organisations désignées explicitement par la requête (corps ou paramètres). */
  async function designatedOrganizations(ctx: HookCtx, input: Record<string, unknown>): Promise<string[]> {
    const ids = new Set<string>()
    const id = text(input.organizationId)
    if (id) ids.add(id)
    const slug = text(input.organizationSlug)
    // Un identifiant introuvable n'est égal à aucune organisation active : refusé plus bas.
    if (slug) ids.add((await organizationIdBySlug(pool, slug)) ?? `slug:${slug}`)
    // Facturation (lot 12) : l'organisation est le `referenceId`, lu comme le lit le plugin Stripe (corps,
    // sinon chaîne de requête) ; vide ou divergent entre les deux : refusé (issue #100).
    const reference = isOrganizationBillingPath(ctx.path) ? billingReference(ctx.body, ctx.query).referenceId : null
    if (reference) ids.add(reference)
    // Annuler une invitation agit sur l'organisation de l'invitation, que la requête ne nomme pas.
    const invitationId = ctx.path === '/organization/cancel-invitation' ? text(input.invitationId) : null
    if (invitationId) ids.add((await invitationOrganization(pool, invitationId)) ?? `invitation:${invitationId}`)
    return [...ids]
  }

  /** Organisation résiliée (issue #234) : on n'y entre plus (`ORGANIZATION_CLOSED`). État illisible : refus. */
  async function refuseClosedOrganization(organizationId: string): Promise<void> {
    let closed: boolean
    try {
      closed = await closedOrganizations.isClosed(organizationId)
    } catch (error) {
      console.error('[auth] fin de contrat illisible', organizationId, error)
      throw new APIError('SERVICE_UNAVAILABLE', { code: 'ORGANIZATION_STATE_UNAVAILABLE', message: 'Cannot check whether the organization is closed; try again later' })
    }
    if (closed) throw new APIError('FORBIDDEN', { code: 'ORGANIZATION_CLOSED', message: 'This organization has been closed by the instance operator' })
  }

  /**
   * Entrée dans une organisation résiliée, par `set-active` ou `accept-invitation` (suite de #430 et #437). Le
   * motif n'est donné qu'à une personne connectée et membre de l'organisation, ou destinataire de
   * l'invitation. Toute autre demande est laissée à Better Auth, qui répond sans regarder la résiliation.
   */
  async function refuseEntryIntoClosedOrganization(ctx: HookCtx, input: Record<string, unknown>): Promise<void> {
    const session = await sessionOf(ctx)
    if (!session) {
      // Refusé ici pour une requête HTTP : une session illisible à l'instant ne doit pas sauter le contrôle.
      // Appel interne sans requête : l'endpoint exige lui-même ses en-têtes et une session.
      if (ctx.request) throw new APIError('UNAUTHORIZED', { code: 'UNAUTHORIZED', message: 'Unauthorized' })
      return
    }
    if (ctx.path === '/organization/accept-invitation') {
      // Seule l'organisation de l'invitation compte : l'endpoint ignore toute autre désignation.
      const invitationId = text(input.invitationId)
      const organizationId = invitationId ? await invitationOrganizationFor(pool, invitationId, session.user.email) : null
      if (organizationId) await refuseClosedOrganization(organizationId)
      return
    }
    for (const organizationId of await designatedOrganizations(ctx, input)) {
      if ((await memberRole(pool, session.user.id, organizationId)) !== null) await refuseClosedOrganization(organizationId)
    }
  }

  /**
   * Issue #105 (variante console de #49) : tant qu'un agent IA tient le clavier et la souris d'un poste
   * pour la personne, sa console ne modifie rien. Le serveur ne sait pas d'où la console est utilisée : si
   * c'est du poste piloté, l'agent pourrait inviter un administrateur, changer un rôle, autoriser un autre
   * client MCP ou, pour un administrateur de l'instance, créer un compte ou poser un mot de passe, et ces
   * accès lui survivraient. Refus par défaut (`isAiSessionGuarded`) : une route de Better Auth ajoutée
   * plus tard est couverte sans rien écrire. Les routes Nitro (`/api/console/**`) ont leur propre garde, même
   * règle (`server/middleware/01.ai-session-guard.ts`, issue #298). État illisible : refus (échec fermé), sauf les chemins toujours permis.
   */
  async function refuseWhileAiSession(ctx: HookCtx): Promise<void> {
    if (!isAiSessionGuarded(ctx.request?.method, ctx.path ?? '')) return
    const session = await sessionOf(ctx)
    if (!session) return
    let open: boolean
    try {
      open = await aiSessions.openFor(session.user.id)
    } catch (error) {
      console.error('[auth] état des sessions d’agent IA illisible', ctx.path, error)
      throw new APIError('SERVICE_UNAVAILABLE', { code: 'AI_SESSION_STATE_UNAVAILABLE', message: 'Cannot check for an open AI agent session; try again later' })
    }
    if (open) {
      throw new APIError('CONFLICT', {
        code: 'AI_SESSION_OPEN',
        message: 'An AI agent visual troubleshooting session is open for you: stop it before acting from the console',
      })
    }
  }

  /** Session ouverte sous l'identité d'un membre : ni jeton d'API, ni accès MCP (issues #6, #95), ni aucune écriture (#72). */
  async function refuseWhileImpersonating(ctx: HookCtx): Promise<void> {
    const path = ctx.path ?? ''
    if (!IMPERSONATION_FORBIDDEN_PATHS.has(path) && !isImpersonationGuarded(ctx.request?.method, path)) return
    if (!impersonatorOf((await sessionOf(ctx))?.session)) return
    throw new APIError('FORBIDDEN', { code: 'IMPERSONATION_FORBIDDEN', message: 'Not available while impersonating a user' })
  }

  /**
   * Issue #315 (ADR 0038), avant l'endpoint :
   * - exigence en attente sur le compte (mot de passe à changer, 2FA à activer) : seuls les chemins qui
   *   la remplissent, la session et la déconnexion restent ouverts (`ACCOUNT_SETUP_PATHS`), 403
   *   `ACCOUNT_SETUP_REQUIRED` sinon. Le jeton de la couture ne porte alors aucune organisation ;
   * - 2FA exigée : la désactiver est refusé (`TWO_FACTOR_REQUIRED`) ;
   * - appartenance désactivée : l'organisation ne se rend pas active (`MEMBERSHIP_DISABLED`) ;
   * - retrait d'un membre, changement de rôle, invitation d'un administrateur ou d'un propriétaire :
   *   preuve d'identité de moins de 15 minutes (`REAUTH_REQUIRED`, issue #68).
   * Seulement pour une requête HTTP portant une session : les appels internes (`auth.api.*`) n'en ont pas.
   */
  async function guardMemberAdministration(ctx: HookCtx, body: Record<string, unknown>): Promise<void> {
    const path = ctx.path ?? ''
    if (!ctx.request || ACCOUNT_SETUP_PATHS.has(path)) return
    const session = await sessionOf(ctx)
    if (!session) return
    if (pendingAccountRequirements(session.user as RequirementFields).length > 0) {
      throw new APIError('FORBIDDEN', { code: 'ACCOUNT_SETUP_REQUIRED', message: 'Secure your account first: change your password or set up two-factor authentication' })
    }
    if (path === '/two-factor/disable' && (session.user as RequirementFields).twoFactorRequired === true) {
      throw new APIError('FORBIDDEN', { code: 'TWO_FACTOR_REQUIRED', message: 'An administrator of your organization requires two-factor authentication on your account' })
    }
    if (path === '/organization/set-active') {
      const organizationId = text(body.organizationId) ?? (text(body.organizationSlug) ? await organizationIdBySlug(pool, text(body.organizationSlug) as string) : null)
      if (organizationId && (await isMembershipDisabled(pool, session.user.id, organizationId))) {
        throw new APIError('FORBIDDEN', { code: 'MEMBERSHIP_DISABLED', message: 'Your access to this organization has been disabled by one of its administrators' })
      }
    }
    const active = activeOrganizationOf(session)
    // Défense en profondeur : une appartenance désactivée ne fait plus rien dans son organisation, même par
    // une session qui y serait encore active (les requêtes n'agissent que sur l'organisation active, S14).
    if (path.startsWith('/organization/') && path !== '/organization/set-active' && active && (await isMembershipDisabled(pool, session.user.id, active))) {
      throw new APIError('FORBIDDEN', { code: 'MEMBERSHIP_DISABLED', message: 'Your access to this organization has been disabled by one of its administrators' })
    }
    if (needsRecentIdentity(path, body)) {
      const authTime = sessionAuthTime(session.session as { createdAt?: unknown; stepUpAt?: unknown })
      if (authTime === null || Math.floor(Date.now() / 1000) - authTime > MEMBER_ADMIN_REAUTH_SECONDS) {
        throw new APIError('FORBIDDEN', { code: 'REAUTH_REQUIRED', message: 'Confirm your identity (sign in again or enter a two-factor code) to manage members' })
      }
    }
  }

  /**
   * Nouveau mot de passe exigé par un administrateur (issue #315) : le mot de passe en vigueur n'en est pas un.
   * Comparé au condensat du compte, AVANT l'endpoint : ni l'exigence ni le jeton de réinitialisation ne sont
   * consommés. Sans exigence, le comportement de Better Auth est inchangé.
   */
  async function refuseUnchangedPassword(ctx: HookCtx, userId: string, newPassword: unknown): Promise<void> {
    // Au-delà de la longueur maximale, l'endpoint refuse de lui-même : rien à condenser.
    if (typeof newPassword !== 'string' || newPassword.length > ctx.context.password.config.maxPasswordLength) return
    const res = await pool.query<{ password: string | null }>(
      `select a."password" from "user" u join "account" a on a."userId" = u."id" and a."providerId" = 'credential' where u."id" = $1 and u."passwordChangeRequired" is true`,
      [userId],
    )
    const hash = res.rows[0]?.password
    if (hash && (await ctx.context.password.verify({ hash, password: newPassword }))) {
      throw new APIError('BAD_REQUEST', { code: 'PASSWORD_UNCHANGED', message: 'Choose a password different from the current one' })
    }
  }

  /**
   * Issue #315 : l'organisation garde au moins un propriétaire ACTIF (départ, retrait, rétrogradation).
   * Appelée en DERNIER par `guard` : l'organisation visée est alors l'active, la référence du membre n'est
   * pas ambiguë (#21) et l'acteur a le droit de toucher un propriétaire ; ces refus passent d'abord.
   */
  async function guardLastActiveOwner(ctx: HookCtx, body: Record<string, unknown>): Promise<void> {
    const path = ctx.path ?? ''
    const leaving = path === '/organization/leave'
    const removing = path === '/organization/remove-member'
    const changingRole = path === '/organization/update-member-role'
    if (!leaving && !removing && !changingRole) return
    if (changingRole && requestedRoles(body.role).includes('owner')) return
    const session = await sessionOf(ctx)
    const active = activeOrganizationOf(session)
    if (!session || !active) return
    const target = leaving ? { userId: session.user.id } : { memberIdOrEmail: text(removing ? body.memberIdOrEmail : body.memberId) }
    if (await removesLastActiveOwner(pool, active, target)) {
      throw new APIError('BAD_REQUEST', { code: 'LAST_OWNER', message: 'The organization must keep at least one active owner' })
    }
  }

  async function guard(ctx: HookCtx): Promise<{ context: { body: Record<string, unknown> } } | undefined> {
    const body = (ctx.body && typeof ctx.body === 'object' ? ctx.body : {}) as Record<string, unknown>
    const query = (ctx.query && typeof ctx.query === 'object' ? ctx.query : {}) as Record<string, unknown>

    // Avant tout le reste : une session d'agent IA ouverte pour la personne gèle sa console (issue #105).
    await refuseWhileAiSession(ctx)

    await refuseWhileImpersonating(ctx)

    // Option non prise en charge (issue #501) : renvoyer une invitation, c'est en refaire une, avec son rôle,
    // par les mêmes contrôles que la première.
    if (ctx.path === '/organization/invite-member' && body.resend !== undefined) {
      throw new APIError('BAD_REQUEST', { code: 'INVITATION_OPTION_UNSUPPORTED', message: 'The resend option is not supported; invite the person again' })
    }

    // Actions d'administration sur les membres (issue #315).
    await guardMemberAdministration(ctx, body)
    if (ctx.path === '/change-password') {
      const session = await sessionOf(ctx)
      if (session) await refuseUnchangedPassword(ctx, session.user.id, body.newPassword)
    }

    // Réinitialisation du mot de passe : le compte visé, pour couper ses accès OAuth après (crochet `after`).
    if (ctx.path === '/reset-password') {
      const token = text(body.token) ?? text(query.token)
      const verification = token ? await ctx.context.internalAdapter.findVerificationValue(`reset-password:${token}`) : null
      if (verification && typeof verification.value === 'string') {
        await refuseUnchangedPassword(ctx, verification.value, body.newPassword)
        if (ctx.request) resetTargets.set(ctx.request, verification.value)
      }
      return undefined
    }

    // Révocation d'une session par l'administrateur : le compte qu'elle porte, pour l'audit et pour couper ses accès OAuth.
    if (ctx.path === '/admin/revoke-user-session') {
      const token = text(body.sessionToken)
      const found = token ? await ctx.context.internalAdapter.findSession(token) : null
      if (found && ctx.request) revokedSessionTargets.set(ctx.request, found.session.userId)
    }

    // Fournisseur OAuth du MCP : seuls les points du protocole existent ; la gestion des clients
    // (création, changement des URL de retour, secrets, `/admin/oauth2/*`) n'existe pas (404).
    if (!isOpenOAuthPath(ctx.path ?? '')) throw new APIError('NOT_FOUND', { message: 'Not Found' })

    // Autorisation MCP : la liste d'IP de CHAQUE organisation que le jeton portera doit admettre l'adresse,
    // pas seulement celle de l'organisation active (issue #150). Avant l'endpoint : aucun consentement
    // n'est enregistré. Refuser (`accept: false`) n'accorde rien et reste possible. Les codes émis par un
    // autre chemin (connexion avec `oauth_query`) sont contrôlés à leur création (`databaseHooks`).
    if (CONSENT_IP_CHECKED_PATHS.has(ctx.path ?? '') && !(ctx.path === '/oauth2/consent' && body.accept === false)) {
      const session = await sessionOf(ctx)
      if (session) await assertConsentAddressAllowed(consentIp, session.user.id, clientIpOf(ctx))
    }
    if (ctx.path === '/admin/stop-impersonating' && ctx.request) {
      const session = await sessionOf(ctx)
      const impersonatedBy = impersonatorOf(session?.session)
      if (session && impersonatedBy) stopImpersonations.set(ctx.request, { userId: session.user.id, impersonatedBy })
    }
    // Inscription dynamique publique, bornée : URL de retour en boucle locale ou origine déclarée.
    if (ctx.path === '/oauth2/register') {
      assertMcpRegistration(ctx.body, mcpRedirectOrigins)
      const normalized = normalizeMcpRegistration(ctx.body)
      return normalized ? { context: { body: normalized } } : undefined
    }

    // Pas d'inscription libre : seulement avec l'identifiant d'une invitation en attente, non expirée,
    // adressée à cette adresse, et la clé du lien du courriel (connaître l'adresse d'un invité, ou
    // l'identifiant de l'invitation comme celui qui invite, ne suffit pas).
    if (ctx.path === '/sign-up/email') {
      const email = text(body.email)
      const invitationId = text(body.invitationId)
      if (!email || !invitationId || !(await isValidSignUpInvitation(pool, config.secret, invitationId, body.invitationKey, email))) {
        throw new APIError('FORBIDDEN', { code: 'SIGN_UP_REQUIRES_INVITATION', message: 'Sign-up requires a pending invitation' })
      }
      // Aucun compte n'est créé pour entrer dans une organisation résiliée (issue #307).
      const organizationId = await invitationOrganization(pool, invitationId)
      if (organizationId) await refuseClosedOrganization(organizationId)
      return undefined
    }

    // Une requête n'agit que sur l'organisation ACTIVE (S14, C1) : la liste d'IP appliquée par le
    // middleware est celle de l'organisation active ; désigner une autre organisation par
    // `organizationId`, `organizationSlug` ou `referenceId` la contournerait. Changer d'organisation
    // passe par `set-active`, qui exige d'en être membre ; la requête suivante subit sa liste.
    if (!ORGANIZATION_SWITCH_PATHS.has(ctx.path ?? '')) {
      const designated = await designatedOrganizations(ctx, { ...query, ...body })
      if (designated.length > 0) {
        const session = await sessionOf(ctx)
        // Sans session (appels internes `auth.api.*` de l'amorçage et de la CLI), rien à comparer :
        // les endpoints de Better Auth exigent eux-mêmes une session pour une requête HTTP.
        if (session) {
          const active = activeOrganizationOf(session)
          if (designated.some((id) => id !== active)) {
            throw new APIError('FORBIDDEN', { code: 'ORGANIZATION_NOT_ACTIVE', message: 'Only the active organization can be targeted; switch organization first' })
          }
        }
      }
    }

    // Organisation résiliée (issue #234) : on n'y entre plus, ni en la rendant active, ni en acceptant une
    // invitation. Les autres chemins sont fermés par le filtre de la console (organisation active résiliée).
    if (ctx.path === '/organization/set-active' || ctx.path === '/organization/accept-invitation') {
      await refuseEntryIntoClosedOrganization(ctx, { ...query, ...body })
    }

    // Supprimer une organisation : seulement une fois son parc vidé (issue #90, écart E25). Sinon ses
    // machines resteraient admises, ses déploiements et campagnes s'exécuteraient et ses liens d'enrôlement
    // resteraient valides, sans plus personne pour les arrêter. Contrôlé ici, AVANT l'endpoint : Better Auth
    // retire l'organisation active de la session avant même son propre crochet de suppression.
    // Rôle insuffisant : rien n'est lu du parc, l'endpoint refuse lui-même (403), parc vide ou non.
    if (ctx.path === '/organization/delete') {
      const session = await sessionOf(ctx)
      const organizationId = text(body.organizationId) ?? activeOrganizationOf(session)
      if (session && organizationId && can(await memberRole(pool, session.user.id, organizationId), 'organization', 'delete')) {
        const remaining = await orgRemnants.remnants(organizationId)
        if (remaining.length > 0) {
          throw new APIError('CONFLICT', { code: 'ORGANIZATION_NOT_EMPTY', message: 'Empty the fleet of this organization before deleting it', remaining })
        }
      }
    }

    // Le marqueur « organisation interne » (`metadata.rmm`, posé par la CLI d'amorçage) ne change jamais
    // par l'API : Better Auth laisse tout rôle ayant `organization:update` réécrire `metadata`, ce qui
    // permettrait à un client de se déclarer interne (non facturé) ou à l'organisation interne de perdre
    // son marqueur (issue #25). Les autres clés de `metadata` restent libres.
    if (ctx.path === '/organization/update') {
      const data = body.data && typeof body.data === 'object' ? (body.data as Record<string, unknown>) : null
      // Le slug désigne l'organisation dans la CLI d'exploitation et l'amorçage : seul l'exploitant de
      // l'instance le change, jamais l'API (issue #309).
      if (data && data.slug !== undefined) {
        throw new APIError('FORBIDDEN', { code: 'ORGANIZATION_SLUG_READ_ONLY', message: 'The identifier of an organization is set by the instance and cannot be changed' })
      }
      if (data && data.metadata !== undefined) {
        const session = await sessionOf(ctx)
        const organizationId = text(body.organizationId) ?? activeOrganizationOf(session)
        const current = organizationId ? await organizationMetadata(pool, organizationId) : null
        if (!sameRmmMarker(current, data.metadata)) {
          throw new APIError('FORBIDDEN', { code: 'ORGANIZATION_MARKER_READ_ONLY', message: 'The rmm metadata of an organization is set by the instance and cannot be changed' })
        }
      }
      // Seuls les champs présents sont contrôlés : un nom déjà enregistré hors de ces bornes ne bloque rien.
      const bounded: Record<string, string> = {}
      if (data && data.name !== undefined) {
        const name = checkOrganizationText(data.name)
        if (name === null) throw new APIError('BAD_REQUEST', { code: 'ORGANIZATION_NAME_INVALID', message: `The name must be 1 to ${ORGANIZATION_NAME_MAX} printable characters` })
        bounded.name = name
      }
      // Logo : vide ou `null`, il s'efface.
      if (data && data.logo !== undefined && data.logo !== null && data.logo !== '') {
        const logo = checkOrganizationText(data.logo)
        if (logo === null) throw new APIError('BAD_REQUEST', { code: 'ORGANIZATION_LOGO_INVALID', message: `The logo must be at most ${ORGANIZATION_NAME_MAX} printable characters` })
        bounded.logo = logo
      }
      return Object.keys(bounded).length > 0 ? { context: { body: { ...body, data: { ...data, ...bounded } } } } : undefined
    }

    // Seul un propriétaire nomme un propriétaire, et seul un propriétaire modifie ou retire un
    // propriétaire (Better Auth laisse un administrateur attribuer n'importe quel rôle).
    if (ctx.path === '/organization/invite-member' || ctx.path === '/organization/update-member-role' || ctx.path === '/organization/remove-member') {
      const session = await sessionOf(ctx)
      if (!session) return undefined
      let organizationId = text(body.organizationId) ?? activeOrganizationOf(session)
      let targetRole: string | null = null
      if (ctx.path !== '/organization/invite-member') {
        // Le champ que Better Auth LIT : `memberIdOrEmail` pour le retrait, `memberId` pour le changement
        // de rôle. L'autre champ présent : requête ambiguë, refusée (issue #21).
        const removing = ctx.path === '/organization/remove-member'
        if (body[removing ? 'memberId' : 'memberIdOrEmail'] !== undefined) {
          throw new APIError('BAD_REQUEST', { code: 'AMBIGUOUS_MEMBER_REFERENCE', message: 'Use only memberIdOrEmail to remove a member, memberId to change a role' })
        }
        const ref = removing ? text(body.memberIdOrEmail) : text(body.memberId)
        if (ref) {
          // La cible se résout par identifiant OU par adresse (insensible à la casse) dans
          // l'organisation visée ; une référence fournie mais introuvable est refusée.
          const target = ref.includes('@') ? (organizationId ? await memberByEmail(pool, organizationId, ref) : null) : await memberById(pool, ref)
          if (!target || (organizationId && target.organizationId !== organizationId)) {
            throw new APIError('BAD_REQUEST', { code: 'MEMBER_NOT_FOUND', message: 'Member not found' })
          }
          targetRole = target.role
          organizationId = organizationId ?? target.organizationId
        }
      }
      if (!organizationId) return undefined
      const actorRole = await memberRole(pool, session.user.id, organizationId)
      const allowed = assignableRoles(actorRole)
      const wanted = requestedRoles(body.role)
      const touchesOwner = wanted.includes('owner') || requestedRoles(targetRole).includes('owner')
      if (touchesOwner && !allowed.includes('owner')) {
        throw new APIError('FORBIDDEN', { code: 'ONLY_OWNER_MANAGES_OWNERS', message: 'Only an owner can grant, change or remove the owner role' })
      }
      // Débit des courriels d'invitation, compté seulement pour qui peut inviter. Refusé ici, avant l'endpoint :
      // Better Auth annule l'invitation en cours avant d'écrire la nouvelle, un refus plus tardif la perdrait.
      const invitee = ctx.path === '/organization/invite-member' ? text(body.email) : null
      if (invitee && can(actorRole, 'invitation', 'create')) {
        // Seule une adresse valide et bornée sert de clé au compteur ; les autres ont le refus de Better Auth.
        if (!isInvitationEmail(invitee)) throw new APIError('BAD_REQUEST', { code: 'INVALID_EMAIL', message: 'Invalid email' })
        // Comptée avant l'envoi : des demandes en parallèle ne dépassent pas la limite.
        const slot = { key: `${organizationId}:${invitee.toLowerCase()}`, at: Date.now() }
        if (invitationMails.hit(slot.key, slot.at) !== null) {
          throw new APIError('TOO_MANY_REQUESTS', { code: 'INVITATION_RATE_LIMITED', message: 'Too many invitations sent to this address; try again in a few minutes' })
        }
        const scope = invitationScope.getStore()
        if (scope) scope.giveBack = () => invitationMails.release(slot.key, slot.at)
      }
    }
    await guardLastActiveOwner(ctx, body)
    // Changement de mot de passe : les autres sessions du compte tombent toujours, quoi qu'envoie le client
    // (décision D1, ADR 0043). Better Auth les ferme et en ouvre une neuve pour l'appelant.
    if (ctx.path === '/change-password') return { context: { body: { ...body, revokeOtherSessions: true } } }
    return undefined
  }

  /**
   * Entrée d'audit (S8) d'un appel à l'API de Better Auth, réussi ou refusé. `returned` est la réponse
   * de l'endpoint, ou l'`APIError` du refus.
   */
  async function recordAudit(ctx: HookCtx, returned: unknown) {
    const body = (ctx.body ?? undefined) as Record<string, unknown> | undefined
    // `isAPIError`, pas `instanceof APIError` : les plugins lèvent aussi l'`APIError` de better-call
    // (`ctx.error(...)`, dont le plugin Stripe), classe parente de celle de Better Auth. Avec
    // `instanceof`, ces échecs (ex. refus de Stripe, 400) étaient audités comme des réussites.
    const error = isAPIError(returned) ? returned : null
    if (error && auditedRefusals.has(error)) return
    // Refus de la garde des sessions d'agent IA : toujours audité, chemin décrit ou non (issue #49).
    const errorCode = (error?.body as { code?: unknown } | undefined)?.code
    const aiRefusal = typeof errorCode === 'string' && AI_SESSION_REFUSAL_CODES.has(errorCode) ? errorCode : null
    // Refus du contrôle des listes d'IP au consentement MCP : toujours audité (issue #150), au journal de
    // chaque organisation dont la liste refuse l'adresse.
    const ipRefusal = typeof errorCode === 'string' && MCP_CONSENT_IP_REFUSAL_CODES.has(errorCode) ? errorCode : null
    const refusedOrganizations = ipRefusal ? textList((error?.body as { refusedOrganizations?: unknown } | undefined)?.refusedOrganizations) : []
    const described = describeAuthAction(ctx.path ?? '', body, error ? undefined : returned)
    const method = ctx.request?.method ?? null
    const description = aiRefusal
      ? describeAiSessionRefusal(ctx.path ?? '', method, described)
      : ipRefusal
        ? describeConsentIpRefusal(ctx.path ?? '', method, described)
        : errorCode === 'IMPERSONATION_FORBIDDEN' && isImpersonationGuarded(method, ctx.path ?? '')
          ? describeImpersonationRefusal(ctx.path ?? '', method, described)
          : described
    if (!description) return
    // Consentement : le client n'est cru que d'une demande dont la signature est vérifiée.
    if (ctx.path === '/oauth2/consent') {
      const oauthQuery = text(body?.oauth_query)
      const verified = oauthQuery ? await verifyOAuthQueryParams(oauthQuery, ctx.context.secret).catch(() => false) : false
      description.targetId = verified && oauthQuery ? new URLSearchParams(oauthQuery).get('client_id') : null
    }
    const failed = error !== null || returned === undefined
    // Une session d'agent IA ouverte est un refus d'autorisation (409) ; un état illisible (503), un échec.
    const result: AuditResult = !failed ? 'success' : error && (isDenial(error) || aiRefusal === 'AI_SESSION_OPEN') ? 'denied' : 'failure'
    const openSession = await sessionOf(ctx)
    // Lien de réinitialisation : il prouve l'accès à une boîte aux lettres, pas une identité, et il vaut pour SON
    // compte, quelle que soit la session de ce navigateur. Acteur inconnu, journal de l'instance ; la session ouverte
    // n'est qu'un détail (choix de l'humain, carte c_doy7rj). Le compte visé, lu par la garde, n'est nommé que si le
    // mot de passe a changé : un lien inconnu, expiré ou déjà utilisé n'établit rien.
    const byResetLink = description === described && ctx.path === '/reset-password'
    const session = byResetLink ? null : openSession
    if (byResetLink && !failed) description.targetId = resetTargetOf(ctx)
    const returnedUser = !failed && returned && typeof returned === 'object' ? (returned as { user?: { id?: string; email?: string } }).user : undefined
    const ip = ctx.headers?.get(CLIENT_IP_HEADER) || ctx.request?.headers.get(CLIENT_IP_HEADER) || null
    const details: Record<string, string | null> = {
      ...description.details,
      ...(error ? { error: String((error.body as { code?: string } | undefined)?.code ?? error.status) } : {}),
      ...(byResetLink && openSession ? { sessionUserId: openSession.user.id } : {}),
      ...(ctx.request && unsentInvitations.has(ctx.request) ? { notified: 'false' } : {}),
    }
    // Fin d'une usurpation : la session usurpée vient d'être supprimée, lue par la garde.
    const stopped = ctx.path === '/admin/stop-impersonating' && ctx.request ? stopImpersonations.get(ctx.request) : undefined
    if (stopped) description.targetId = stopped.userId
    if (ctx.path === '/admin/revoke-user-session' && !failed) description.targetId = revokedSessionTargetOf(ctx)
    // Sans cible connue, seule une action qui porte sur le compte connecté le désigne ; ailleurs la cible reste vide
    // (création ou invitation refusée, client MCP non vérifié, administration, connexion en échec…).
    const ownAccountId = OWN_ACCOUNT_PATHS.has(ctx.path ?? '') ? (session?.user.id ?? null) : null
    // Action faite en se faisant passer pour un membre (plugin admin) : l'ACTEUR est l'administrateur réel,
    // le membre usurpé est en détail (issue #6). Le membre reste la personne dont l'appartenance compte.
    const impersonatedBy = impersonatorOf(session?.session)
    const memberId = session?.user.id ?? returnedUser?.id ?? null
    let actorId = memberId
    let actorEmail = session?.user.email ?? returnedUser?.email ?? null
    try {
      if (impersonatedBy && session) {
        const real = await sessionActor(pool, session)
        actorId = real.actor.userId
        actorEmail = real.actor.email
        Object.assign(details, real.details)
      }
      let organizationId = description.organizationId ?? activeOrganizationOf(session)
      // C5 : un ÉCHEC n'entre dans le journal d'une organisation que si l'acteur (ou le membre usurpé)
      // en est membre ; sinon il va au journal de l'instance (organisation nulle), l'organisation visée en
      // détail. Une réussite vaut appartenance (ou vient de la quitter : `leave`, retrait de soi-même).
      if (failed && organizationId && (!memberId || !(await memberRole(pool, memberId, organizationId)))) {
        details.requestedOrganizationId = organizationId
        organizationId = null
      }
      const entry = {
        occurredAt: new Date().toISOString(),
        action: description.action,
        result,
        actor: { userId: actorId, email: actorEmail },
        organizationId,
        target: { type: description.targetType, id: description.targetId ?? ownAccountId },
        ip,
        details,
      }
      // Refus d'adresse au consentement MCP : une entrée au journal de chaque organisation qui refuse.
      for (const org of refusedOrganizations.length > 0 ? refusedOrganizations : [organizationId]) {
        await audit.record({ ...entry, organizationId: org })
      }
      // Début et fin d'une usurpation réussie : aussi au journal de CHAQUE organisation du membre usurpé,
      // que l'organisation lit (le journal de l'instance lui est fermé ; issues #6, #95).
      const impersonated = result === 'success' ? (ctx.path === '/admin/impersonate-user' ? text(body?.userId) : stopped?.userId) : null
      if (impersonated) {
        for (const org of await organizationsOf(pool, impersonated)) {
          await audit.record({ ...entry, organizationId: org, target: { type: 'user', id: impersonated }, details: { ...details, impersonatedUserId: impersonated } })
        }
      }
    } catch (writeError) {
      // L'action a eu lieu : l'échec d'écriture de l'audit doit se voir dans le journal du serveur.
      console.error('[audit] écriture impossible', description.action, writeError)
      // Action d'administration de l'instance réussie sans trace : l'appelant reçoit une erreur (issue
      // #24). L'action n'est pas annulée (Better Auth ne la met pas dans notre transaction, ADR 0011).
      if (result === 'success' && isAuditedAdminAction(ctx.path ?? '')) {
        throw new APIError('INTERNAL_SERVER_ERROR', { code: 'AUDIT_WRITE_FAILED', message: 'The action was applied but could not be audited' })
      }
    }
  }

  /**
   * Coupe les accès OAuth du compte visé après une action RÉUSSIE de `OAUTH_REVOKING_PATHS`. Un échec de
   * suppression est journalisé et remonte : l'action a eu lieu, mais l'appelant doit le voir.
   */
  async function revokeOAuthAfter(ctx: HookCtx, returned: unknown) {
    const where = OAUTH_REVOKING_PATHS[ctx.path ?? '']
    if (!where) return
    const body = (ctx.body && typeof ctx.body === 'object' ? ctx.body : {}) as Record<string, unknown>
    if (returned === undefined || isAPIError(returned)) return
    let userId: string | null = null
    if (where === 'body.userId') userId = text(body.userId)
    else if (where === 'reset-token') userId = resetTargetOf(ctx)
    else if (where === 'session-token') userId = revokedSessionTargetOf(ctx)
    else userId = (await sessionOf(ctx))?.user.id ?? null
    if (!userId) return
    try {
      await revokeOAuthTokensOfUser(pool, userId)
    } catch (error) {
      console.error('[auth] accès OAuth non coupés', ctx.path, userId, error)
      throw error
    }
  }

  /**
   * Compte dont le mot de passe vient d'être changé par la personne (`/change-password`) ou réinitialisé
   * (`/reset-password`, compte lu AVANT par la garde) ; `null` pour toute autre action ou un échec.
   */
  async function renewedPasswordAccount(ctx: HookCtx, returned: unknown): Promise<string | null> {
    if (returned === undefined || isAPIError(returned)) return null
    if (ctx.path === '/reset-password') return resetTargetOf(ctx)
    if (ctx.path !== '/change-password') return null
    return (await sessionOf(ctx))?.user.id ?? text((returned as { user?: { id?: unknown } } | null)?.user?.id)
  }

  /** Changement de mot de passe exigé par un administrateur (issue #315) : levé par un mot de passe renouvelé. */
  async function clearPasswordRequirementAfter(ctx: HookCtx, returned: unknown) {
    const userId = await renewedPasswordAccount(ctx, returned)
    if (userId) await pool.query(`update "user" set "passwordChangeRequired" = false where "id" = $1 and "passwordChangeRequired" is true`, [userId])
  }

  /**
   * Mot de passe renouvelé par la personne, ou imposé par l'administrateur de l'instance : les liens de
   * réinitialisation en attente du compte sont annulés, demandés par la personne ou par un administrateur. Better
   * Auth ne consomme que celui qui a servi (une ligne `reset-password:<jeton>` par lien, dont la valeur est le
   * compte). Un échec est journalisé et remonte, comme pour les accès OAuth.
   */
  async function revokeResetLinksAfter(ctx: HookCtx, returned: unknown) {
    const imposed = ctx.path === '/admin/set-user-password' && returned !== undefined && !isAPIError(returned)
    const userId = imposed ? text((ctx.body as Record<string, unknown> | undefined)?.userId) : await renewedPasswordAccount(ctx, returned)
    if (!userId) return
    try {
      await pool.query(`delete from "verification" where "identifier" like 'reset-password:%' and "value" = $1`, [userId])
    } catch (error) {
      console.error('[auth] liens de réinitialisation non annulés', ctx.path, userId, error)
      throw error
    }
  }

  /** Codes TOTP faux par session ouverte (mémoire du processus, une seule instance : voir `RATE_LIMIT`). */
  const stepUpFailures = new Map<string, number>()

  /**
   * « Mode sudo » : un code TOTP vérifié sur une session OUVERTE (pas l'étape de connexion) la reconfirme
   * (`stepUpAt`, repris par `auth_time`). Seulement pour un compte dont la double authentification est
   * déjà active : à l'activation, Better Auth remplace la session. Au `STEP_UP_MAX_FAILURES`-ième code
   * faux, la session est fermée : il faut se reconnecter.
   */
  async function stepUpAfter(ctx: HookCtx, returned: unknown) {
    if (ctx.path !== '/two-factor/verify-totp' || returned === undefined) return
    const session = await sessionOf(ctx)
    if (!session || (session.user as { twoFactorEnabled?: unknown }).twoFactorEnabled !== true) return
    const id = text(session.session.id)
    const token = text(session.session.token)
    if (!id || !token) return
    if (!isAPIError(returned)) {
      stepUpFailures.delete(id)
      await ctx.context.internalAdapter.updateSession(token, { stepUpAt: new Date() })
      return
    }
    if ((returned.body as { code?: unknown } | undefined)?.code !== 'INVALID_CODE') return
    const failures = (stepUpFailures.get(id) ?? 0) + 1
    if (failures < STEP_UP_MAX_FAILURES) {
      stepUpFailures.set(id, failures)
      return
    }
    stepUpFailures.delete(id)
    await ctx.context.internalAdapter.deleteSession(token)
  }

  return {
    appName: APP_NAME,
    baseURL: config.baseUrl,
    secret: config.secret,
    database: pool,
    trustedOrigins: [config.baseUrl],
    telemetry: { enabled: false },
    rateLimit: { ...RATE_LIMIT },
    // Journal de Better Auth : affiché comme le journal par défaut (avertissements et erreurs), et
    // noté dans la portée de la requête — le webhook Stripe y lit les erreurs que le plugin avale
    // (billing.ts, `onEvent`). `info` est noté (motif d'un événement sans effet) mais pas affiché.
    logger: {
      level: 'info',
      log: (level, message, ...args) => {
        noteAuthLog(level, message)
        if (level === 'error') console.error(`[Better Auth] ${message}`, ...args)
        else if (level === 'warn') console.warn(`[Better Auth] ${message}`, ...args)
      },
    },
    advanced: {
      // L'adresse du client est résolue par le filtre IP (proxys de confiance seulement) : Better Auth
      // ne lit jamais X-Forwarded-For lui-même.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
      useSecureCookies: config.baseUrl.startsWith('https://'),
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 12,
      resetPasswordTokenExpiresIn: RESET_TTL_SECONDS,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url }, request) => {
        const delivery = resetDelivery.getStore()
        const send = async () => {
          const { localeFromHeaders, resetPasswordMail } = await mailTemplates()
          await mailer.send(resetPasswordMail(localeFromHeaders(request?.headers ?? delivery?.headers), user.email, user.name, url))
        }
        // « Mot de passe oublié » : jamais attendu, la durée de la réponse ne dit pas si l'adresse a un compte.
        if (!delivery) {
          sendPublicMail(deps.publicMail ?? null, 'reset', user.email, send)
          return
        }
        // Lien demandé par un administrateur : ni plafonné ni mis en arrière-plan, son résultat est relevé.
        await send()
        delivery.sent = true
      },
    },
    emailVerification: {
      // Les comptes naissent d'une invitation (adresse déjà prouvée) ou de l'amorçage (adresse vérifiée).
      sendOnSignUp: false,
      sendOnSignIn: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }, request) => {
        const { localeFromHeaders, verifyEmailMail } = await mailTemplates()
        const message = verifyEmailMail(localeFromHeaders(request?.headers), user.email, user.name, url)
        if (deps.publicMail) sendPublicMail(deps.publicMail, 'verify', user.email, () => mailer.send(message))
        else await mailer.send(message)
      },
    },
    session: {
      // Dernière confirmation de la session par un code TOTP (`stepUpAfter`) ; jamais saisie par le client.
      additionalFields: { stepUpAt: { type: 'date', required: false, input: false } },
    },
    user: {
      // Exigences posées par un administrateur d'organisation (issue #315, shared/account-requirements.ts) ;
      // jamais saisies par le client, lues dans la session par la garde et par la console.
      additionalFields: {
        passwordChangeRequired: { type: 'boolean', required: false, input: false },
        twoFactorRequired: { type: 'boolean', required: false, input: false },
        // Dernière activation du second facteur, posée par `checkedUserWrite` (two-factor-date.ts).
        twoFactorSince: { type: 'date', required: false, input: false, returned: false },
      },
    },
    databaseHooks: {
      verification: {
        create: {
          // Filet de l'issue #150 : AUCUN code d'autorisation OAuth n'est émis si la liste d'IP d'une
          // organisation que le jeton portera refuse l'adresse, quel que soit le chemin qui l'émet
          // (`/oauth2/authorize`, `/oauth2/consent`, `/oauth2/continue`, ou le crochet du fournisseur après
          // une connexion qui porte `oauth_query`). Une erreur (et non `false`) : le fournisseur
          // redirigerait sinon vers le client avec un code inexistant.
          before: async (verification, ctx) => {
            const userId = authorizationCodeUser((verification as { value?: unknown }).value)
            if (userId === null) return
            if (!userId) throw new APIError('FORBIDDEN', { code: 'AUTHORIZATION_CODE_WITHOUT_USER', message: 'Authorization code without a user' })
            // Sans requête (appel interne), adresse inconnue : refusée par toute organisation restreinte.
            try {
              await assertConsentAddressAllowed(consentIp, userId, ctx ? clientIpOf(ctx) : null)
            } catch (error) {
              // Audité ici : après une connexion, c'est le crochet `after` du FOURNISSEUR qui émet le code,
              // après le nôtre. `auditedRefusals` évite une seconde entrée quand notre crochet `after` voit
              // aussi l'erreur (endpoints du protocole).
              if (ctx && isAPIError(error)) {
                await recordAudit(ctx as unknown as HookCtx, error)
                auditedRefusals.add(error)
              }
              throw error
            }
          },
        },
      },
      user: {
        create: {
          // Un compte créé depuis une invitation : la clé du lien, reçue par courriel à cette adresse,
          // vaut vérification de l'adresse (revérifiée ici, pas seulement dans la garde).
          before: async (submitted, ctx) => {
            const user = checkedUserWrite(submitted)
            const input = (ctx?.body as Record<string, unknown> | undefined) ?? {}
            const invitationId = text(input.invitationId)
            if (ctx?.path === '/sign-up/email' && invitationId && (await isValidSignUpInvitation(pool, config.secret, invitationId, input.invitationKey, user.email))) {
              return { data: { ...user, emailVerified: true } }
            }
            return { data: user }
          },
        },
        update: { before: async (user) => ({ data: checkedUserWrite(user) }) },
      },
      session: {
        create: {
          // Toute session porte une organisation active dès la connexion (le jeton de la couture en
          // dépend, C1) : la première organisation non résiliée dont l'utilisateur est membre, s'il en a une.
          // Une appartenance désactivée n'est jamais choisie ; si toutes le sont, la connexion est refusée
          // (issue #315). La session neuve d'un changement de mot de passe garde celle de la session qu'elle remplace,
          // si la personne en est toujours membre.
          before: async (session, ctx) => {
            const replaced = ctx?.path === '/change-password' ? activeOrganizationOf(ctx.context.session as unknown as SessionLike | null) : null
            const kept = replaced && (await memberRole(pool, session.userId, replaced)) ? replaced : null
            const current = (session as { activeOrganizationId?: string | null }).activeOrganizationId ?? kept
            if (current && !(await isMembershipDisabled(pool, session.userId, current))) return { data: { ...session, activeOrganizationId: current } }
            const first = await firstOrganization(pool, closedOrganizations, session.userId)
            if (first.disabled) {
              // L'administrateur de l'instance garde son accès à l'instance : un propriétaire d'organisation ne
              // le verrouille pas dehors. Sa session n'a alors aucune organisation active.
              if (isInstanceAdmin({ role: await instanceRoleOf(pool, session.userId) })) return { data: { ...session, activeOrganizationId: null } }
              throw new APIError('FORBIDDEN', { code: 'ACCOUNT_DISABLED', message: 'Your access has been disabled by an administrator of your organization' })
            }
            return { data: { ...session, activeOrganizationId: first.organizationId } }
          },
        },
      },
    },
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        // MCP coupé (ADR 0018, interrupteur unique `RMM_MCP_RESOURCE`) : le serveur d'autorisation n'existe
        // pas, ni inscription anonyme, ni autorisation, ni découverte (issue #56). Hors audit : un anonyme
        // ne remplit pas le journal de l'instance sur une installation qui n'a pas allumé le MCP.
        if (!mcpEnabled && isMcpAuthorizationPath(ctx.path ?? '')) throw new APIError('NOT_FOUND', { message: 'Not Found' })
        try {
          // Corps d'inscription normalisé (client natif) : rendu au fournisseur par le contexte.
          return await guard(ctx)
        } catch (error) {
          // Un refus d'un crochet `before` court-circuite le crochet `after` (Better Auth) : audité ici.
          if (isAPIError(error)) await recordAudit(ctx, error)
          throw error
        }
      }),
      after: createAuthMiddleware(async (ctx) => {
        // Erreur de Stripe relayée par le plugin : code de la console et journal (avant l'audit, qui
        // reprend ce code).
        noteBillingFailure(ctx.path, ctx.context.returned)
        // Chaque étape s'exécute même si une précédente échoue (un audit impossible ne doit pas laisser
        // les accès OAuth d'un compte banni) ; la première erreur remonte ensuite.
        let firstError: unknown = null
        for (const step of [recordAudit, clearPasswordRequirementAfter, revokeResetLinksAfter, revokeOAuthAfter, stepUpAfter]) {
          try {
            await step(ctx, ctx.context.returned)
          } catch (error) {
            firstError ??= error
          }
        }
        if (firstError) throw firstError
        // Invitation créée sans courriel parti (issue #501) : la réponse le dit, l'invitation reste.
        const returned = ctx.context.returned
        if (ctx.request && unsentInvitations.has(ctx.request) && returned && typeof returned === 'object' && !isAPIError(returned)) {
          return { ...returned, mailSent: false }
        }
      }),
    },
    plugins: [
      organization({
        ac,
        roles,
        creatorRole: CREATOR_ROLE,
        // Créer une organisation (un client) est un acte d'administration de l'instance.
        // Rôles multiples (« user,admin ») acceptés, comme le fait le plugin `admin`.
        allowUserToCreateOrganization: async (user) => isInstanceAdmin(user as { role?: string | null }),
        invitationExpiresIn: INVITATION_TTL_SECONDS,
        cancelPendingInvitationsOnReInvite: true,
        organizationHooks: {
          // L'option ci-dessus n'annule que l'invitation encore valable : une invitation expirée resterait en
          // attente à côté de la nouvelle (issue #501).
          afterCreateInvitation: async ({ invitation }) => {
            try {
              await closeExpiredInvitations(pool, invitation)
            } catch (error) {
              // La nouvelle invitation est faite et envoyée : la ligne expirée ne donne aucun accès.
              console.error('[auth] invitations expirées non closes', invitation.organizationId, error)
            }
          },
        },
        // Appartenance désactivée par un administrateur de l'organisation (issue #315, member-admin.ts).
        schema: { member: { additionalFields: { disabledAt: { type: 'date', required: false, input: false } } } },
        sendInvitationEmail: async (data, request) => {
          // La clé n'est que dans ce lien : elle prouve la réception du courriel (invitation-key.ts).
          const url = `${config.baseUrl}/invitation/${data.id}?k=${invitationKey(config.secret, data.id)}`
          // L'envoi est tenté : la place reste comptée, sauf s'il échoue.
          const giveBack = takeInvitationSlot()
          try {
            const { invitationMail, localeFromHeaders } = await mailTemplates()
            await mailer.send(
              invitationMail(localeFromHeaders(request?.headers), data.email, data.inviter.user.name, data.organization.name, data.role, url),
            )
            if (mailer.delivers === false) {
              giveBack?.()
              if (request) invitationNotSent(request)
            }
          } catch (error) {
            giveBack?.()
            if (request) invitationNotSent(request)
            console.error('[auth] courriel d’invitation non envoyé', data.id, error)
          }
        },
      }),
      admin(),
      twoFactor({ issuer: APP_NAME }),
      jwt({
        jwks: { rotationInterval: JWKS_ROTATION_SECONDS, gracePeriod: JWKS_GRACE_SECONDS },
        jwt: {
          issuer: config.jwtIssuer,
          audience: config.jwtAudience,
          expirationTime: `${API_TOKEN_TTL_SECONDS}s`,
          // Contrat de l'ADR 0002 : `sub` (ajouté par le plugin), `email`, `role` (rôle global du plugin
          // admin), `org_id` (organisation active) et `org_role` (rôle dans cette organisation) ; plus
          // `auth_time` (MCP v2, ajout compatible) : âge de la connexion, exigé par rmm-server pour
          // valider une action d'un agent IA.
          definePayload: async ({ user, session }) => {
            // Session d'usurpation : `/token` est refusé (garde) ; l'en-tête `set-auth-jwt` de
            // `/get-session` porte alors un jeton sans organisation ni rôle, que les services Rust refusent
            // partout (issue #6).
            if (impersonatorOf(session as { impersonatedBy?: unknown })) {
              return { email: user.email, role: null, org_id: null, org_role: null, auth_time: null }
            }
            // Exigence en attente (mot de passe à changer, 2FA à activer, issue #315) : jeton sans
            // organisation ni rôle, refusé partout par les services Rust, jusqu'à ce qu'elle soit remplie.
            if (pendingAccountRequirements(user as RequirementFields).length > 0) {
              return { email: user.email, role: null, org_id: null, org_role: null, auth_time: null }
            }
            const organizationId = (session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null
            // Appartenance désactivée : aucun rôle (issue #315).
            const orgRole = organizationId ? await activeMemberRole(pool, user.id, organizationId) : null
            return {
              email: user.email,
              role: (user as { role?: string | null }).role ?? null,
              org_id: orgRole ? organizationId : null,
              org_role: orgRole,
              auth_time: sessionAuthTime(session as { createdAt?: unknown; stepUpAt?: unknown }),
            }
          },
        },
      }),
      // Serveur d'autorisation du MCP (spec MCP §4.1). La ressource est déclarée (table `oauthResource`,
      // réécrite à chaque démarrage depuis la configuration) : sans elle, le fournisseur émettrait un jeton
      // opaque, que rmm-server refuse. Une seule ressource : le lien client → ressource n'apporte rien
      // (`enforcePerClientResources: false`, figé par tests/integration/mcp-oauth.spec.ts).
      // Profil certifié (ADR 0049) : schéma seul, aucun endpoint, crochet ni ressource.
      mountedUnlessCertified(config.profile, oauthProvider({
        loginPage: '/login',
        consentPage: '/consent',
        scopes: [...MCP_OAUTH_SCOPES],
        grantTypes: ['authorization_code', 'refresh_token'],
        resources: [{ identifier: mcpResource, name: `${APP_NAME} MCP`, accessTokenTtl: MCP_ACCESS_TOKEN_TTL_SECONDS }],
        resourceSeedMode: 'overwrite',
        clientRegistrationDefaultResources: [mcpResource],
        enforcePerClientResources: false,
        allowDynamicClientRegistration: true,
        allowUnauthenticatedClientRegistration: true,
        accessTokenExpiresIn: MCP_ACCESS_TOKEN_TTL_SECONDS,
        refreshTokenExpiresIn: MCP_REFRESH_TOKEN_TTL_SECONDS,
        rateLimit: { ...MCP_RATE_LIMITS },
        // Contrat avec rmm-server : `email`, `role` (rôle global du plugin admin) et `orgs`, les
        // organisations de la personne dont l'accès des agents IA est activé, relues à chaque émission
        // (rafraîchissement compris). rmm-server revérifie l'accès en base à chaque appel d'outil.
        customAccessTokenClaims: async ({ user }) => {
          if (!user) return { orgs: [] }
          // Compte banni : aucun jeton, ni à l'échange du code ni au rafraîchissement (le fournisseur ne
          // regarde pas `banned`). Erreur OAuth `invalid_grant` : le client doit refaire l'autorisation.
          if (isBanned(user as { banned?: unknown; banExpires?: unknown })) throw new APIError('BAD_REQUEST', { error: 'invalid_grant', error_description: 'user is banned' })
          // Compte à sécuriser (issue #315) : comme le jeton de la couture, un jeton sans organisation ni rôle.
          // La connexion de l'agent n'est pas perdue : le rafraîchissement suivant les rend, une fois fait.
          if (pendingAccountRequirements(user as RequirementFields).length > 0) return { email: user.email, role: null, orgs: [] }
          const orgs = await aiAccess.enabledOrganizations(user.id)
          return {
            email: user.email,
            role: (user as { role?: string | null }).role ?? null,
            orgs: orgs.map((o) => ({ id: o.id, role: o.role })),
          }
        },
      })),
      ...billing,
      // Onboarding d'une structure (issue #253) : schéma seul, routes Nitro (server/lib/onboarding/handlers.ts).
      onboardingSchemaPlugin(),
      // Inscription libre (ADR 0035) : schéma seul, identique que l'inscription soit ouverte ou fermée.
      signupSchemaPlugin(),
      // Courriel des demandes d'agent IA (issue #163) : schéma seul, routes et envoi dans server/lib/ai-action-mail/.
      aiActionMailSchemaPlugin(),
    ],
  } satisfies BetterAuthOptions
}

/** Envoi en cours d'un lien demandé par un administrateur : en-têtes (langue) et résultat réel. */
/** Place comptée pour la requête d'invitation en cours, tant qu'aucun envoi n'a été tenté (issue #520). */
const invitationScope = new AsyncLocalStorage<{ giveBack?: () => void }>()
/** Retire la place de la requête en cours et rend de quoi la libérer : une seule fois. */
function takeInvitationSlot(): (() => void) | undefined {
  const scope = invitationScope.getStore()
  const giveBack = scope?.giveBack
  if (scope) delete scope.giveBack
  return giveBack
}

const resetDelivery = new AsyncLocalStorage<{ headers: Headers; sent: boolean }>()

/**
 * Lien de réinitialisation envoyé à la demande d'un administrateur (issue #315). `requestPasswordReset` répond
 * la même chose que le courriel soit parti ou non (il ne doit rien dire à un anonyme) et journalise seulement
 * l'échec d'envoi : le résultat est relevé par `sendResetPassword`, dans la portée de cet appel.
 */
export async function sendPasswordResetLink(auth: Auth, email: string, headers: Headers): Promise<boolean> {
  const delivery = { headers, sent: false }
  await resetDelivery.run(delivery, () => auth.api.requestPasswordReset({ body: { email, redirectTo: '/reset-password' }, headers }))
  return delivery.sent
}

export function createAuth(deps: AuthDeps) {
  const auth = betterAuth(buildAuthOptions(deps))
  // Chaque requête HTTP dans sa portée : ce que Better Auth journalise pendant un webhook Stripe est
  // rattaché à CETTE livraison (billing.ts, `runInWebhookScope`).
  const handler = auth.handler
  // Et dans la portée de sa place d'invitation : une requête refusée ou échouée avant toute tentative
  // d'envoi la rend (issue #520).
  auth.handler = (request: Request) =>
    invitationScope.run({}, async () => {
      try {
        return await runInWebhookScope(() => handler(request))
      } finally {
        takeInvitationSlot()?.()
      }
    })
  return auth
}

export type Auth = ReturnType<typeof createAuth>
