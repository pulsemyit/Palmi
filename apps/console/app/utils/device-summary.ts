// Résumé d'un appareil en texte simple, à coller dans un outil de tickets (#521) : un champ par ligne,
// sans mise en forme. Un champ absent est omis ; sans inventaire, il reste ce que dit la fiche.
import type { Schemas } from '@rmm/api-client'

import { formatBytes, formatDateTime } from './parc-format'

export interface DeviceSummaryInput {
  machine: Pick<Schemas['MachineDto'], 'hostname' | 'os_family' | 'os_name' | 'os_version' | 'status' | 'disabled_at' | 'last_seen_at'>
  inventory: Schemas['InventoryDto'] | null
  /** Adresse complète de la fiche. */
  url: string
  /** Utilisateurs connectés et adresses réseau : seulement à la demande. */
  users: boolean
  addresses: boolean
  /** Instant de la copie : date un appareil en ligne. */
  now: Date
}

type Translate = (key: string, params?: Record<string, string>) => string

/**
 * Ramène un texte sur une ligne d'espaces ordinaires : les valeurs viennent de l'appareil, et les formats
 * français emploient des espaces insécables que certains champs de texte rendent mal.
 */
function oneLine(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim()
}

export function deviceSummary(input: DeviceSummaryInput, t: Translate, locale: string): string {
  const { machine, inventory } = input
  const lines: string[] = []
  const add = (label: string, value: string | null | undefined) => {
    const text = oneLine(value ?? '')
    if (text) lines.push(oneLine(t('devices.summary.line', { label, value: text })))
  }
  const join = (...parts: (string | null | undefined)[]) => parts.map((p) => oneLine(p ?? '')).filter(Boolean).join(' ')

  add(t('devices.summary.name'), machine.hostname)
  const os = inventory ? join(inventory.os.name, inventory.os.version) : join(machine.os_name, machine.os_version)
  add(t('devices.general.os'), os || (machine.os_family ? t(`devices.os.${machine.os_family}`) : ''))
  add(t('devices.general.model'), join(inventory?.hardware?.manufacturer, inventory?.hardware?.model))
  add(t('devices.general.serial'), inventory?.hardware?.serial_number)
  for (const d of inventory?.disks ?? []) {
    if (d.total_bytes <= 0) continue
    add(t('devices.summary.disk'), t('devices.summary.diskValue', { name: d.mount_point, free: formatBytes(d.free_bytes, locale), total: formatBytes(d.total_bytes, locale) }))
  }
  const online = machine.status === 'online' && !machine.disabled_at
  add(
    t('devices.summary.lastSeen'),
    online ? t('devices.summary.onlineAt', { date: formatDateTime(input.now, locale) }) : formatDateTime(machine.last_seen_at, locale),
  )
  add(t('devices.general.inventoryAt'), formatDateTime(inventory?.collected_at, locale))
  if (input.users) add(t('devices.general.loggedOn'), (inventory?.logged_on_users ?? []).map(oneLine).filter(Boolean).join(', '))
  if (input.addresses) {
    for (const n of inventory?.network ?? []) {
      const values = [...n.addresses, n.mac_address ? t('devices.general.mac', { mac: n.mac_address }) : ''].map(oneLine).filter(Boolean)
      add(join(t('devices.general.network'), n.name), values.join(', '))
    }
  }
  add(t('devices.summary.link'), input.url)
  return lines.join('\n')
}
