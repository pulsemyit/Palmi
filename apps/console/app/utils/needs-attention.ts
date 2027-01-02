// « À traiter » (#523) : les cinq lignes de la page, leur lien et la lecture qui les compte. La requête de
// comptage est déduite du lien de la ligne, avec les mêmes fonctions que l'écran qu'il ouvre : le nombre
// affiché est le total de cette liste. Aucune route nouvelle.
import type { Schemas } from '@rmm/api-client'

import { parseDeviceQuery, toMachineQuery, type MachineListQuery } from './device-query'
import { parseFleetQuery, toFleetApiFilters } from './fleet-updates'

export type AttentionKey = 'help' | 'disk' | 'absent' | 'updates' | 'inventory'

export interface AttentionLine {
  key: AttentionKey
  icon: string
  to: string
  /** Droit de lecture de la liste ouverte : sans lui, la ligne est masquée et rien n'est demandé. */
  capability: Schemas['CapabilityDto']
  /** Fonctionnalité de l'organisation (ADR 0026) dont relève le compteur : coupée, la ligne est masquée. */
  feature?: keyof Schemas['OrgFeaturesDto']
  /** Ce que la ligne compte : des appareils ou des correctifs. */
  unit: 'devices' | 'updates'
}

/** Ordre de la page. */
export const ATTENTION_LINES: readonly AttentionLine[] = [
  { key: 'help', icon: 'help', to: '/devices?help=1', capability: 'view_machines', unit: 'devices' },
  { key: 'disk', icon: 'hard-drive', to: '/devices?disk_free=10', capability: 'view_machines', unit: 'devices' },
  { key: 'absent', icon: 'wifi-off', to: '/devices?not_seen=30', capability: 'view_machines', unit: 'devices' },
  { key: 'updates', icon: 'update', to: '/devices/updates', capability: 'view_machines', feature: 'packages', unit: 'updates' },
  { key: 'inventory', icon: 'inventory-2', to: '/devices?stale=1', capability: 'view_machines', unit: 'devices' },
]

const linkQuery = (to: string): Record<string, string> => Object.fromEntries(new URLSearchParams(to.split('?')[1] ?? ''))

/** `GET /machines` qui compte la liste ouverte par `to`. */
export function machineCountQuery(to: string): MachineListQuery {
  return toMachineQuery(parseDeviceQuery(linkQuery(to)), { limit: 1, offset: 0 })
}

/** `GET /windows-updates` qui compte la vue « Par correctif » ouverte par `to`. */
export function updatesCountQuery(to: string) {
  return { ...toFleetApiFilters(parseFleetQuery(linkQuery(to))), limit: 1, offset: 0 }
}
