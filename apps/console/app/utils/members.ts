// Écran « Utilisateurs » : membres et invitations.
//
// Double authentification d'un membre. Le serveur ne le révèle
// qu'aux rôles qui administrent les membres (server/lib/console-queries.ts) ; pour les autres
// (lecteurs, techniciens) il vaut `null` : l'état est inconnu, pas « non activée ».

export type TwoFactorState = 'on' | 'off' | 'unknown'

export function twoFactorState(enabled: boolean | null | undefined): TwoFactorState {
  if (enabled === true) return 'on'
  if (enabled === false) return 'off'
  return 'unknown'
}

/** Clé de traduction du libellé (`users.twoFactor.*`). */
export const twoFactorKey = (enabled: boolean | null | undefined): string => `users.twoFactor.${twoFactorState(enabled)}`

/**
 * État du compte affiché en pastille (#125, arbitrages de la designeuse) : Actif, Invité, Expirée ou Désactivé,
 * au bureau comme au téléphone. Seuls les administrateurs le voient : un membre ne voit que les comptes
 * actifs (le serveur ne lui rend ni les comptes désactivés ni les invitations), sans pastille (`null`).
 */
export type AccountState = 'active' | 'invited' | 'expired' | 'disabled'

export function accountPill(state: AccountState, managesMembers: boolean): AccountState | null {
  return managesMembers ? state : null
}

/** Invitation telle que la rend Better Auth (`list-invitations`), tous états confondus. */
export interface InvitationRow {
  id: string
  email: string
  role: string
  status: string
  expiresAt: string | Date
}

/**
 * Invitations à afficher (issue #501), dans l'ordre reçu, une ligne par adresse : celle qui échoit le plus tard.
 * Better Auth garde « pending » une invitation expirée : réinviter laissait donc l'ancienne à côté de la nouvelle,
 * même une fois celle-ci acceptée. Une invitation expirée à l'adresse d'un membre (`memberEmails`) est écartée.
 */
export function currentInvitations(rows: readonly InvitationRow[], now: number, memberEmails: readonly string[] = []): (InvitationRow & { expired: boolean })[] {
  const end = (row: InvitationRow) => new Date(row.expiresAt).getTime()
  const joined = new Set(memberEmails.map((email) => email.toLowerCase()))
  const latest = new Map<string, InvitationRow>()
  for (const row of rows) {
    if (row.status !== 'pending') continue
    const known = latest.get(row.email.toLowerCase())
    if (!known || end(row) > end(known)) latest.set(row.email.toLowerCase(), row)
  }
  return rows
    .filter((row) => latest.get(row.email.toLowerCase()) === row)
    .map((row) => ({ ...row, expired: end(row) <= now }))
    .filter((row) => !row.expired || !joined.has(row.email.toLowerCase()))
}

/** Une invitation ne se renvoie qu'avec un rôle (ou des rôles) que la personne connectée peut attribuer. */
export function canResendInvitation(role: string, assignable: readonly string[]): boolean {
  return role.split(',').every((r) => assignable.includes(r.trim()))
}
