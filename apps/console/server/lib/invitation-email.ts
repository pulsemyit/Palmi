// Adresse à laquelle une invitation peut partir. Même règle que la route `invite-member` de Better Auth (lettres et
// chiffres ASCII, `_ ' + - .`), qui ne borne pas la longueur : 254 caractères au plus, limite d'une adresse (RFC 5321).
export const INVITATION_EMAIL_MAX = 254

const LOCAL = /^[A-Za-z0-9_'+-]+(\.[A-Za-z0-9_'+-]+)*$/
const DOMAIN = /^([A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/

export function isInvitationEmail(value: string): boolean {
  if (value.length > INVITATION_EMAIL_MAX) return false
  const at = value.indexOf('@')
  if (at < 1) return false
  const local = value.slice(0, at)
  return LOCAL.test(local) && !local.endsWith("'") && DOMAIN.test(value.slice(at + 1))
}
