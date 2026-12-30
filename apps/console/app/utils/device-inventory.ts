// Ce que la liste des appareils et son export tirent du dernier inventaire (#452). Une donnée inconnue
// reste vide : jamais 0 ni 100 %.
import type { Schemas } from '@rmm/api-client'

import { formatBytes, formatPercent } from './parc-format'

type Volume = Schemas['VolumeDto']

/** « C: 3,2 Go (1 %) ». La part est arrondie à l'entier inférieur : 4,9 % ne s'affiche pas « 5 % » sous le filtre « moins de 5 % ». */
export function freeSpaceText(volume: Volume | null | undefined, locale: string): string {
  if (!volume || volume.total_bytes <= 0) return ''
  const percent = Math.floor((volume.free_bytes * 100) / volume.total_bytes)
  return `${volume.mount_point} ${formatBytes(volume.free_bytes, locale)} (${formatPercent(percent / 100, locale)})`
}

/** Cellules de l'export : modèle, numéro de série, espace libre, date d'inventaire. */
export function inventoryCells(machine: Pick<Schemas['MachineDto'], 'inventory_summary' | 'inventory_at'>, locale: string): string[] {
  const summary = machine.inventory_summary
  return [summary?.model ?? '', summary?.serial_number ?? '', freeSpaceText(summary?.fullest_volume, locale), machine.inventory_at ?? '']
}
