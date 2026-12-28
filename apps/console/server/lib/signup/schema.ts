// Données de l'inscription libre (ADR 0035, lot L3 ; ADR 0046) dans le schéma `auth`, créées par la migration de
// Better Auth (`getMigrations`), que l'inscription soit ouverte ou non : le schéma ne dépend pas de la
// configuration. Migration additive : quatre tables nouvelles et une colonne facultative de `user`.
//
// `user.signupAt` : date de création d'un compte né de l'inscription libre ; vide pour tout autre compte. Ni
// lisible ni modifiable par l'API (`returned: false`, `input: false`).
//
// `signupPending` : adresse à vérifier, avant tout compte. Le jeton du lien n'y est que haché. Sort `expired`.
//
// `signupLedger` : registre des dernières 24 heures, pour les plafonds : une ligne par demande admise (que
// l'adresse ait déjà un compte ou non) et par courriel demandé sans session. Sort `expired`.
//
// `legalAcceptance` : preuve des consentements (ADR 0035 § 4.4), une ligne par document, écrite avec
// l'organisation. Sort `archive` (AUTH_TABLE_FATES) : ni clé étrangère, ni suppression avec le compte ou
// l'organisation ; `retainUntil` est posé à la fin du contrat (+ 5 ans), puis la purge la supprime.
//
// `signupSetting` : ouverture de l'inscription d'une instance auto-hébergée (ADR 0046), une ligne au plus. Pas de
// ligne : fermée. Dans `auth`, où rmm-server n'a aucun droit (ADR 0031) : même compromis, il ne peut pas ouvrir.
// Ni auteur ni adresse : ils sont au journal de l'instance. Sort `instance`.
//
// RETOUR À UNE VERSION ANTÉRIEURE : la purge de fin de contrat d'une console plus ancienne ne connaît pas
// cette table et vide toute table inconnue qui porte une colonne `organizationId`, `userId` ou `inviterId`.
// La preuve nomme donc ses colonnes autrement (`acceptedFor`, `acceptedBy`) : NE PAS les renommer.
import type { BetterAuthPlugin } from 'better-auth'

export const LEGAL_ACCEPTANCE_TABLE = 'legalAcceptance'
export const SIGNUP_LEDGER_TABLE = 'signupLedger'
export const SIGNUP_PENDING_TABLE = 'signupPending'
export const SIGNUP_SETTING_TABLE = 'signupSetting'

export function signupSchemaPlugin(): BetterAuthPlugin {
  return {
    id: 'rmm-signup-schema',
    schema: {
      user: { fields: { signupAt: { type: 'date', required: false, input: false, returned: false } } },
      [SIGNUP_PENDING_TABLE]: {
        fields: {
          email: { type: 'string', required: true },
          /** SHA-256 du jeton envoyé dans le lien. */
          tokenHash: { type: 'string', required: true, unique: true },
          createdAt: { type: 'date', required: true },
          expiresAt: { type: 'date', required: true },
        },
      },
      [SIGNUP_LEDGER_TABLE]: {
        fields: {
          /** `signup` (demande admise) ou `mail` (courriel demandé sans session). */
          kind: { type: 'string', required: true },
          /** Clé de débit de l'adresse IP (`signup`), ou empreinte de l'adresse e-mail (`mail`). */
          key: { type: 'string', required: true },
          /** Identifiant prévu de l'organisation (`signup`), ou sorte de courriel (`mail`). */
          reference: { type: 'string', required: false },
          createdAt: { type: 'date', required: true },
        },
      },
      [SIGNUP_SETTING_TABLE]: {
        fields: {
          /** `open` ou `closed` ; toute autre valeur vaut fermée. */
          state: { type: 'string', required: true },
          /** `allowed` : réseaux autorisés de l'instance. Toute autre valeur vaut fermée. */
          networks: { type: 'string', required: true },
          changedAt: { type: 'date', required: true },
          /** Réglages du serveur en vigueur (JSON), pour tracer au démarrage ce qui a changé. */
          settings: { type: 'string', required: false },
          /** Comptes que le courriel d'ouverture n'a pas atteints (JSON), ou envoi en attente de résultat (state.ts). */
          unnotified: { type: 'string', required: false },
        },
      },
      [LEGAL_ACCEPTANCE_TABLE]: {
        fields: {
          /** Compte qui a accepté. */
          acceptedBy: { type: 'string', required: true },
          /** Organisation créée par ce compte. */
          acceptedFor: { type: 'string', required: true },
          /** `cgu`, `cgv`, `privacy` ou `dpa` (shared/signup.ts). */
          document: { type: 'string', required: true },
          /** Version publiée au moment de l'acceptation (`RMM_LEGAL_VERSIONS`). */
          version: { type: 'string', required: true },
          acceptedAt: { type: 'date', required: true },
          ip: { type: 'string', required: false },
          retainUntil: { type: 'date', required: false },
        },
      },
    },
  }
}
