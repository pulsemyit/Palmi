// Export CSV des logiciels d'un appareil (#503) : les lignes affichées par l'onglet Logiciels.
import type { Schemas } from '@rmm/api-client'

import { toCsv } from './device-query'

const COMPACT_DATE = /^(\d{4})(\d{2})(\d{2})$/
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/

/** Date d'installation de l'inventaire : ISO (avec ou sans heure) ou AAAAMMJJ, et seulement si ce jour
 *  existe. Le registre Windows transmet le reste tel que l'installeur l'a écrit (« 05/12/2024 ») : son
 *  ordre jour/mois est inconnu, `null`. */
export function softwareInstallDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const compact = COMPACT_DATE.exec(value)
  const m = compact ?? ISO_DATE.exec(value)
  if (!m) return null
  const [year, month, day] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])]
  const calendar = new Date(Date.UTC(year, month, day))
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month || calendar.getUTCDate() !== day) return null
  if (compact) return calendar
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** Un AAAAMMJJ valide devient AAAA-MM-JJ, triable d'un poste à l'autre ; toute autre valeur reste telle quelle. */
export function isoInstallDate(value: string | null | undefined): string {
  return value && COMPACT_DATE.test(value) ? (softwareInstallDate(value)?.toISOString().slice(0, 10) ?? value) : (value ?? '')
}

/** Colonnes : appareil, date de l'inventaire, nom, éditeur, version, date d'installation. */
export function deviceSoftwareCsv(
  device: { hostname: string; inventory_at?: string | null },
  rows: Schemas['SoftwareDto'][],
  header: string[],
): string {
  return toCsv([
    header,
    ...rows.map((s) => [device.hostname, device.inventory_at, s.name, s.publisher, s.version, isoInstallDate(s.install_date)]),
  ])
}

/** Nom du fichier : le nom de l'appareil, sans ce qu'un système de fichiers refuse. */
export function softwareFileName(base: string, hostname: string): string {
  return `${base}-${hostname.replace(/[^\p{L}\p{N}._-]+/gu, '_')}.csv`
}
