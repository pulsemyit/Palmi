// Machine affichée par le détail d'un appareil (`pages/devices/[id].vue`), transmise aux onglets
// (pages enfants `pages/devices/[id]/*.vue`). Un onglet ajouté par un autre écran peut aussi se
// contenter du paramètre de route `id`.
import type { Schemas } from '@rmm/api-client'
import type { InjectionKey, Ref } from 'vue'

export type DeviceMachine = Schemas['MachineDto']

export interface DeviceContext {
  machine: Ref<DeviceMachine | null>
  /**
   * Relit la fiche ; `false` si elle n'a pas pu l'être (la page le dit, l'onglet reste affiché) ou si une
   * relecture plus récente l'a dépassée.
   */
  reload: () => Promise<boolean>
  /** Résultat de la dernière relecture lancée, attendue ; absent hors de la fiche. */
  latestRead?: () => Promise<boolean>
  /** Redémarrage depuis la fiche (#459) ; absent hors de la fiche. */
  reboot?: { available: Readonly<Ref<boolean>>; open: () => void }
}

export const DEVICE_CONTEXT: InjectionKey<DeviceContext> = Symbol('rmm-device')

export function useDeviceContext(): DeviceContext {
  const ctx = inject(DEVICE_CONTEXT, null)
  if (!ctx) throw new Error('useDeviceContext : hors du détail d’un appareil')
  return ctx
}
