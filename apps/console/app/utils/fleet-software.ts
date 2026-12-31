// Catalogue des logiciels du parc (#451) : recherche, version choisie et page portées par
// l'adresse, et fichier CSV de la vue filtrée.
import type { Schemas } from '@rmm/api-client'
import type { LocationQuery, LocationQueryRaw } from 'vue-router'

import { toCsv } from './device-query'

export const SOFTWARE_PAGE_SIZE = 25

export interface CatalogFilters {
  q: string
  /** La liste des appareils sans inventaire récent, à la place du catalogue. */
  outdated: boolean
  page: number
}

export interface DetailFilters {
  name: string
  /** `null` : toutes les versions ; `''` : version non renseignée. */
  version: string | null
  page: number
}

function one(value: LocationQuery[string] | undefined): string {
  const v = Array.isArray(value) ? value[0] : value
  return typeof v === 'string' ? v : ''
}

function pageOf(query: LocationQuery): number {
  const page = Number.parseInt(one(query.page), 10)
  return Number.isFinite(page) && page > 0 ? page : 1
}

export function parseCatalogQuery(query: LocationQuery): CatalogFilters {
  return { q: one(query.q).slice(0, 300), outdated: one(query.inventory) === 'outdated', page: pageOf(query) }
}

export function toCatalogQuery(f: CatalogFilters): LocationQueryRaw {
  const q: LocationQueryRaw = {}
  if (f.outdated) q.inventory = 'outdated'
  else if (f.q) q.q = f.q
  if (f.page > 1) q.page = String(f.page)
  return q
}

export function parseDetailQuery(query: LocationQuery): DetailFilters {
  const version = one(query.version)
  return { name: one(query.name), version: one(query.noversion) ? '' : version || null, page: pageOf(query) }
}

export function toDetailQuery(f: DetailFilters): LocationQueryRaw {
  const q: LocationQueryRaw = { name: f.name }
  if (f.version === '') q.noversion = '1'
  else if (f.version !== null) q.version = f.version
  if (f.page > 1) q.page = String(f.page)
  return q
}

/** Version visée, pour l'API (liste des appareils et export). */
export function versionParams(version: string | null): { version?: string, no_version?: boolean } {
  if (version === null) return {}
  return version === '' ? { no_version: true } : { version }
}

/**
 * Ancienne adresse de la recherche par logiciel (`?name=…&version=…`) : la page de détail, ouverte
 * sur les appareils concernés. `null` si l'adresse n'en est pas une.
 */
export function legacySearchTarget(query: LocationQuery): LocationQueryRaw | null {
  const name = one(query.name).trim()
  if (!name) return null
  return toDetailQuery({ name, version: one(query.version).trim() || null, page: 1 })
}

export interface SoftwareCsvLabels {
  header: string[]
  group: (id: string) => string
}

/** Colonnes : logiciel, éditeur, version, appareil, groupe, date d'inventaire. */
export function fleetSoftwareCsv(rows: Schemas['SoftwareExportRowDto'][], labels: SoftwareCsvLabels): string {
  return toCsv([
    labels.header,
    ...rows.map((r) => [r.name ?? '', r.publisher ?? '', r.version ?? '', r.machine.hostname, labels.group(r.machine.group_id), r.machine.inventory_at ?? '']),
  ])
}
