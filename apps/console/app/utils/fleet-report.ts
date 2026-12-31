// « Rapport du parc » (#553) : lectures existantes de l'API, chargées section par section pour la page à
// imprimer (pages/devices/report.vue). Aucune route nouvelle. Le nombre de requêtes est borné par les
// constantes ci-dessous (tests/unit/fleet-report.spec.ts le compte pour 5 000 appareils).
import type { RmmApiClient, Schemas } from '@rmm/api-client'

import { apiErrorKey } from './api-errors'
import { FLEET_SEVERITIES, type FleetSeverity } from './fleet-updates'

type Machine = Schemas['MachineDto']
type PendingMachine = Schemas['FleetUpdateMachineDto']

/** « Absent depuis longtemps » : hors ligne depuis plus de 30 jours, ou jamais connecté. */
export const REPORT_ABSENT_DAYS = 30
/** « Disque presque plein » : moins de 10 % libres. */
export const REPORT_DISK_FREE = 10
/** Appareils écrits dans la liste du rapport ; au-delà, le rapport dit combien manquent. */
export const REPORT_LIST_MAX = 500
/** Appareils lus au plus pour la répartition par version et les correctifs par appareil (comme l'export CSV). */
export const REPORT_SCAN_MAX = 10_000
/** Lignes des listes « absents » et « disques » : une seule page de l'API. */
export const REPORT_ROWS_MAX = 200
export const REPORT_SOFTWARE_TOP = 20

const PAGE = 200
const PARALLEL = 4
const OS_FAMILIES = ['windows', 'linux', 'macos', 'android'] as const
export type ReportOsFamily = (typeof OS_FAMILIES)[number]

export type ReportClient = Pick<RmmApiClient, 'GET'>

/** Refus (403 : rôle ou politique) ou échec d'une lecture : l'un et l'autre sont écrits sur le rapport. */
export type SectionState<T> =
  | { status: 'loading' }
  | { status: 'ok', data: T }
  | { status: 'forbidden' }
  | { status: 'error', errorKey: string }

class ReadFailure extends Error {
  constructor(readonly httpStatus: number, readonly body: unknown) {
    super('lecture refusée ou en échec')
  }
}

async function read<T>(call: Promise<{ data?: T, error?: unknown, response: Response }>): Promise<T> {
  const { data, error, response } = await call
  if (error || data === undefined) throw new ReadFailure(response.status, error)
  return data
}

export async function loadSection<T>(load: () => Promise<T>): Promise<SectionState<T>> {
  try {
    return { status: 'ok', data: await load() }
  } catch (e) {
    if (e instanceof ReadFailure) return e.httpStatus === 403 ? { status: 'forbidden' } : { status: 'error', errorKey: apiErrorKey(e.body) }
    return { status: 'error', errorKey: apiErrorKey(e) }
  }
}

const scoped = (group: string) => (group ? { group_id: group } : {})

/** Positions des pages qui suivent la première, jusqu'au plafond de lecture. */
function offsets(total: number): number[] {
  const last = Math.min(total, REPORT_SCAN_MAX)
  return Array.from({ length: Math.max(0, Math.ceil(last / PAGE) - 1) }, (_, i) => (i + 1) * PAGE)
}

export interface ReportFleet {
  /** Appareils lus, triés par nom (au plus `REPORT_SCAN_MAX`). */
  machines: Machine[]
  total: number
  /** Comptes du serveur par système : les mêmes que la liste des appareils filtrée. */
  byFamily: Record<ReportOsFamily, number>
}

export async function loadFleet(api: ReportClient, group: string): Promise<ReportFleet> {
  const list = (query: { limit: number, offset?: number, os?: ReportOsFamily }) =>
    read(api.GET('/machines', { params: { query: { ...scoped(group), ...query } } }))
  const [first, ...counts] = await Promise.all([list({ limit: PAGE }), ...OS_FAMILIES.map((os) => list({ limit: 1, os }))])
  const machines = [...first.items]
  const rest = offsets(first.total)
  for (let i = 0; i < rest.length; i += PARALLEL) {
    const pages = await Promise.all(rest.slice(i, i + PARALLEL).map((offset) => list({ limit: PAGE, offset })))
    for (const page of pages) machines.push(...page.items)
  }
  const byFamily = Object.fromEntries(OS_FAMILIES.map((os, i) => [os, counts[i]!.total])) as Record<ReportOsFamily, number>
  return { machines, total: first.total, byFamily }
}

export interface VersionRow {
  family: string
  name: string
  version: string
  count: number
}

/** Nombre d'appareils par système et par version, le plus répandu d'abord. */
export function versionRows(machines: Machine[]): VersionRow[] {
  const rows = new Map<string, VersionRow>()
  for (const m of machines) {
    const family = m.os_family ?? ''
    const name = m.os_name ?? ''
    const version = m.os_version ?? ''
    const key = JSON.stringify([family, name, version])
    const row = rows.get(key)
    if (row) row.count++
    else rows.set(key, { family, name, version, count: 1 })
  }
  return [...rows.values()].sort((a, b) => b.count - a.count || `${a.name} ${a.version}`.localeCompare(`${b.name} ${b.version}`))
}

export async function loadAbsent(api: ReportClient, group: string): Promise<{ items: Machine[], total: number }> {
  return read(api.GET('/machines', { params: { query: { ...scoped(group), not_seen_days: REPORT_ABSENT_DAYS, limit: REPORT_ROWS_MAX } } }))
}

export async function loadDisks(api: ReportClient, group: string): Promise<{ items: Machine[], total: number, stale: number }> {
  const [full, stale] = await Promise.all([
    read(api.GET('/machines', { params: { query: { ...scoped(group), disk_free_below: REPORT_DISK_FREE, limit: REPORT_ROWS_MAX } } })),
    // Sans inventaire depuis 30 jours ou sans aucun : leurs disques ne sont pas connus à ce jour.
    read(api.GET('/machines', { params: { query: { ...scoped(group), stale_inventory: true, limit: 1 } } })),
  ])
  return { items: full.items, total: full.total, stale: stale.total }
}

export interface ReportUpdates {
  /** Correctifs distincts manquants par gravité, comme l'écran « Correctifs » filtré. */
  counts: Record<FleetSeverity, number>
  summary: Schemas['FleetUpdatePageDto']['summary']
}

export async function loadUpdates(api: ReportClient, group: string): Promise<ReportUpdates> {
  const pages = await Promise.all(FLEET_SEVERITIES.map((severity) =>
    read(api.GET('/windows-updates', { params: { query: { ...scoped(group), severity, limit: 1 } } }))))
  const counts = Object.fromEntries(FLEET_SEVERITIES.map((s, i) => [s, pages[i]!.total])) as Record<FleetSeverity, number>
  return { counts, summary: pages[0]!.summary }
}

/** Relevé des correctifs de chaque appareil demandé ; la lecture s'arrête dès qu'ils sont tous trouvés. */
export async function loadPending(api: ReportClient, group: string, wanted: string[]): Promise<Map<string, PendingMachine>> {
  const found = new Map<string, PendingMachine>()
  if (!wanted.length) return found
  const missing = new Set(wanted)
  const list = (offset: number) =>
    read(api.GET('/windows-updates/machines', { params: { query: { ...scoped(group), limit: PAGE, offset } } }))
  const keep = (items: PendingMachine[]) => {
    for (const item of items) if (missing.delete(item.machine_id)) found.set(item.machine_id, item)
  }
  const first = await list(0)
  keep(first.items)
  const rest = offsets(first.total)
  for (let i = 0; i < rest.length && missing.size; i += PARALLEL) {
    const pages = await Promise.all(rest.slice(i, i + PARALLEL).map(list))
    for (const page of pages) keep(page.items)
  }
  return found
}

export async function loadSoftware(api: ReportClient): Promise<Schemas['SoftwareCatalogPageDto']> {
  return read(api.GET('/software/catalog', { params: { query: { limit: REPORT_SOFTWARE_TOP } } }))
}
