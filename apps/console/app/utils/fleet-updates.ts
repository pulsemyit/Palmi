// « Correctifs du parc » (#450) : vue, filtres et page portés par l'adresse, comme la liste des
// appareils, et fichiers CSV de la vue filtrée.
import type { Schemas } from '@rmm/api-client'
import type { LocationQuery, LocationQueryRaw } from 'vue-router'

import { toCsv } from './device-query'

export const FLEET_PAGE_SIZE = 25
export const FLEET_SEVERITIES = ['critical', 'important', 'unspecified', 'moderate', 'low'] as const
export type FleetSeverity = (typeof FLEET_SEVERITIES)[number]
export type FleetView = 'updates' | 'devices'

export interface FleetFilters {
  view: FleetView
  q: string
  severity: FleetSeverity | ''
  group: string
  /** Vue par appareil : seulement les appareils sans relevé récent. */
  outdated: boolean
  page: number
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function one(value: LocationQuery[string] | undefined): string {
  const v = Array.isArray(value) ? value[0] : value
  return typeof v === 'string' ? v : ''
}

export function parseFleetQuery(query: LocationQuery): FleetFilters {
  const severity = one(query.severity)
  const group = one(query.group)
  const page = Number.parseInt(one(query.page), 10)
  return {
    view: one(query.view) === 'devices' ? 'devices' : 'updates',
    q: one(query.q).slice(0, 200),
    severity: (FLEET_SEVERITIES as readonly string[]).includes(severity) ? (severity as FleetSeverity) : '',
    group: UUID_RE.test(group) ? group.toLowerCase() : '',
    outdated: one(query.scan) === 'outdated',
    page: Number.isFinite(page) && page > 0 ? page : 1,
  }
}

/** Requête d'URL minimale (les valeurs par défaut sont omises). */
export function toFleetQuery(f: FleetFilters): LocationQueryRaw {
  const q: LocationQueryRaw = {}
  if (f.view === 'devices') q.view = 'devices'
  if (f.q) q.q = f.q
  if (f.severity) q.severity = f.severity
  if (f.group) q.group = f.group
  if (f.outdated && f.view === 'devices') q.scan = 'outdated'
  if (f.page > 1) q.page = String(f.page)
  return q
}

/** Filtres envoyés à l'API (liste et export). */
export function toFleetApiFilters(f: FleetFilters): { q?: string, severity?: FleetSeverity, group_id?: string, outdated?: boolean } {
  return {
    ...(f.outdated && f.view === 'devices' ? { outdated: true } : {}),
    ...(f.q.trim() ? { q: f.q.trim() } : {}),
    ...(f.severity ? { severity: f.severity } : {}),
    ...(f.group ? { group_id: f.group } : {}),
  }
}

export const kbText = (ids: string[]): string => ids.map((kb) => `KB${kb}`).join(', ')

type Machine = Schemas['FleetUpdateMachineDto']

/** Libellés traduits d'un fichier CSV. */
export interface FleetCsvLabels {
  header: string[]
  severity: (s: FleetSeverity) => string
  status: (s: Machine['scan_status']) => string
  yes: string
  no: string
  group: (id: string) => string
}

/** Colonnes : correctif, KB, gravité, redémarrage, identifiant, appareil, groupe, relevé, date. */
export function fleetUpdatesCsv(rows: Schemas['FleetUpdateExportRowDto'][], labels: FleetCsvLabels): string {
  return toCsv([
    labels.header,
    ...rows.map(({ update: u, machine: m }) => [
      u.title,
      kbText(u.kb_article_ids),
      labels.severity(u.severity),
      u.reboot_required ? labels.yes : labels.no,
      u.update_id,
      m.hostname,
      labels.group(m.group_id),
      labels.status(m.scan_status),
      m.collected_at ?? '',
    ]),
  ])
}

/** Colonnes : appareil, groupe, correctifs en attente, relevé, date, dernier échec. */
export function fleetMachinesCsv(rows: Machine[], labels: FleetCsvLabels): string {
  return toCsv([
    labels.header,
    ...rows.map((m) => [
      m.hostname,
      labels.group(m.group_id),
      // Jamais relevé : cellule vide, pas « 0 ».
      m.pending_count ?? '',
      labels.status(m.scan_status),
      m.collected_at ?? '',
      m.last_failure_at ?? '',
    ]),
  ])
}
