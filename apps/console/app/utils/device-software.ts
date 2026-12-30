// Export CSV des logiciels d'un appareil (#503) : les lignes affichées par l'onglet Logiciels.
import type { Schemas } from '@rmm/api-client'

import { toCsv } from './device-query'

/** Date d'installation de l'inventaire : le registre Windows donne souvent AAAAMMJJ, sinon la valeur brute. */
export function softwareInstallDate(value: string | null | undefined): Date | null {
  if (!value) return null
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(value)
  const date = m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** AAAAMMJJ devient AAAA-MM-JJ, triable d'un poste à l'autre ; toute autre valeur reste telle quelle. */
function csvInstallDate(value: string | null | undefined): string {
  return value && /^\d{8}$/.test(value) ? (softwareInstallDate(value)?.toISOString().slice(0, 10) ?? value) : (value ?? '')
}

/** Colonnes : appareil, date de l'inventaire, nom, éditeur, version, date d'installation. */
export function deviceSoftwareCsv(
  device: { hostname: string; inventory_at?: string | null },
  rows: Schemas['SoftwareDto'][],
  header: string[],
): string {
  return toCsv([
    header,
    ...rows.map((s) => [device.hostname, device.inventory_at, s.name, s.publisher, s.version, csvInstallDate(s.install_date)]),
  ])
}

/** Nom du fichier : le nom de l'appareil, sans ce qu'un système de fichiers refuse. */
export function softwareFileName(base: string, hostname: string): string {
  return `${base}-${hostname.replace(/[^\p{L}\p{N}._-]+/gu, '_')}.csv`
}
