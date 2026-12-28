// Depuis quand le second facteur d'un compte est actif (`user.twoFactorSince`, ADR 0046 § 5). La date est posée par
// `checkedUserWrite` à chaque activation. Un compte activé avant l'existence de cette date n'en a pas : elle est alors
// posée au moment où on le constate, jamais supposée ancienne.
import type { Pool } from 'pg'

/** Date les activations de date inconnue : toutes à la mise à jour (`db:migrate`), ou celle du compte `userId`. */
export async function dateUnknownTwoFactor(pool: Pick<Pool, 'query'>, userId: string | null = null): Promise<number> {
  const res = await pool.query(
    `update "user" set "twoFactorSince" = now() where "twoFactorEnabled" is true and "twoFactorSince" is null and ($1::text is null or "id" = $1)`,
    [userId],
  )
  return res.rowCount ?? 0
}

/** `null` : aucun second facteur actif. */
export async function twoFactorActiveSince(pool: Pick<Pool, 'query'>, userId: string): Promise<Date | null> {
  const read = async () => (await pool.query<{ since: Date | null }>(`select "twoFactorSince" as "since" from "user" where "id" = $1 and "twoFactorEnabled" is true`, [userId])).rows[0]
  const known = await read()
  if (!known || known.since) return known?.since ?? null
  await dateUnknownTwoFactor(pool, userId)
  return (await read())?.since ?? null
}
