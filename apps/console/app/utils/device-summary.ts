// Résumé d'un appareil en texte simple, à coller dans un outil de tickets (#521) : un champ par ligne,
// sans mise en forme. Un champ absent est omis ; sans inventaire, il reste ce que dit la fiche.
import type { Schemas } from '@rmm/api-client'

import { formatBytes, formatDateTimeZone } from './parc-format'

/** Au-delà, le résumé dit combien il en reste : un ticket n'est pas un inventaire. */
const MAX_DISKS = 8
const MAX_INTERFACES = 5
const MAX_VALUE = 200
/** Ponts et liaisons des conteneurs et machines virtuelles : après les cartes, avant de couper. */
const VIRTUAL_INTERFACE = /^(br-|docker|veth|cali|cni|virbr)/

export interface DeviceSummaryInput {
  machine: Pick<Schemas['MachineDto'], 'hostname' | 'os_family' | 'os_name' | 'os_version' | 'status' | 'disabled_at' | 'last_seen_at'>
  inventory: Schemas['InventoryDto'] | null
  /** Adresse complète de la fiche. */
  url: string
  /** Utilisateurs connectés et adresses réseau : seulement à la demande. */
  users: boolean
  addresses: boolean
  /** Instant où l'état a été relu ; `null` s'il ne l'a pas été : rien n'est alors dit « en ligne ». */
  readAt: Date | null
}

type Translate = (key: string, params?: Record<string, string | number>) => string

/**
 * Ramène un texte sur une ligne d'espaces ordinaires : les valeurs viennent de l'appareil, et les formats
 * français emploient des espaces insécables que certains champs de texte rendent mal.
 */
function oneLine(value: string): string {
  return value.replace(/\p{Cf}+/gu, '').replace(/[\p{Cc}\s]+/gu, ' ').trim()
}

function bounded(value: string): string {
  const chars = Array.from(value)
  return chars.length > MAX_VALUE ? `${chars.slice(0, MAX_VALUE - 1).join('')}…` : value
}

/**
 * Sous ces dossiers, la suite d'un point de montage (Linux, macOS) peut porter le nom d'une personne.
 * Windows ne remonte que des lettres de lecteur.
 */
function maskMountPoint(path: string): string {
  return path.replace(/^(\/(?:(?:var\/|export\/)?home|Users|media|run\/media|Volumes)\/).+$/s, '$1…')
}

/** Les interfaces à mettre dans le résumé : la boucle locale n'apprend rien, les virtuelles viennent en dernier. */
export function summaryInterfaces(inventory: Schemas['InventoryDto'] | null): Schemas['NetworkInterfaceDto'][] {
  return (inventory?.network ?? [])
    .filter((n) => (n.addresses.length || n.mac_address) && !n.addresses.some((a) => /^(127\.|::1(\/|$))/.test(a)))
    .sort((a, b) => Number(VIRTUAL_INTERFACE.test(a.name)) - Number(VIRTUAL_INTERFACE.test(b.name)))
}

export function deviceSummary(input: DeviceSummaryInput, t: Translate, locale: string): string {
  const { machine, inventory } = input
  const lines: string[] = []
  const add = (label: string, value: string | null | undefined) => {
    const text = oneLine(value ?? '')
    // Le lien de la fiche reste entier : tronqué, il ne mènerait nulle part.
    if (text) lines.push(oneLine(t('devices.summary.line', { label, value: text === input.url ? text : bounded(text) })))
  }
  const more = (label: string, count: number) => {
    if (count > 0) add(label, t('devices.summary.more', { count }))
  }
  const join = (...parts: (string | null | undefined)[]) => parts.map((p) => oneLine(p ?? '')).filter(Boolean).join(' ')

  add(t('devices.summary.name'), machine.hostname)
  const os = inventory ? join(inventory.os.name, inventory.os.version) : join(machine.os_name, machine.os_version)
  add(t('devices.general.os'), os || (machine.os_family ? t(`devices.os.${machine.os_family}`) : ''))
  add(t('devices.general.model'), join(inventory?.hardware?.manufacturer, inventory?.hardware?.model))
  add(t('devices.general.serial'), inventory?.hardware?.serial_number)
  const disks = (inventory?.disks ?? []).filter((d) => d.total_bytes > 0)
  for (const d of disks.slice(0, MAX_DISKS)) {
    const name = bounded(oneLine(input.users ? d.mount_point : maskMountPoint(d.mount_point)))
    add(t('devices.summary.disk'), t('devices.summary.diskValue', { name, free: formatBytes(d.free_bytes, locale), total: formatBytes(d.total_bytes, locale) }))
  }
  more(t('devices.summary.disks'), disks.length - MAX_DISKS)
  const online = input.readAt !== null && machine.status === 'online' && !machine.disabled_at
  add(
    t('devices.summary.lastSeen'),
    online ? t('devices.summary.onlineAt', { date: formatDateTimeZone(input.readAt, locale) }) : formatDateTimeZone(machine.last_seen_at, locale),
  )
  add(t('devices.general.inventoryAt'), formatDateTimeZone(inventory?.collected_at, locale))
  if (input.users) add(t('devices.general.loggedOn'), (inventory?.logged_on_users ?? []).map(oneLine).filter(Boolean).join(', '))
  if (input.addresses) {
    const interfaces = summaryInterfaces(inventory)
    for (const n of interfaces.slice(0, MAX_INTERFACES)) {
      const values = [...n.addresses, n.mac_address ? t('devices.general.mac', { mac: n.mac_address }) : ''].map(oneLine).filter(Boolean)
      add(join(t('devices.general.network'), bounded(oneLine(n.name))), values.join(', '))
    }
    more(t('devices.general.network'), interfaces.length - MAX_INTERFACES)
  }
  add(t('devices.summary.link'), input.url)
  return lines.join('\n')
}
