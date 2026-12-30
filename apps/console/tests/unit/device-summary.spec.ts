// Résumé d'un appareil à coller dans un ticket (#521) : champs, omissions, date de l'inventaire,
// données facultatives et texte simple.
import { describe, expect, it } from 'vitest'
import { createI18n } from 'vue-i18n'

import { type DeviceSummaryInput, deviceSummary } from '../../app/utils/device-summary'
import { formatDateTime } from '../../app/utils/parc-format'
import en from '../../i18n/locales/en.json'
import fr from '../../i18n/locales/fr.json'

const i18n = createI18n({ legacy: false, locale: 'fr', fallbackLocale: false, messages: { fr, en } })

function summary(input: Partial<DeviceSummaryInput> = {}, locale: 'fr' | 'en' = 'fr') {
  i18n.global.locale.value = locale
  return deviceSummary(
    { machine: MACHINE, inventory: INVENTORY, url: URL_, users: false, addresses: false, now: NOW, ...input },
    (key, params) => i18n.global.t(key, params ?? {}),
    locale,
  )
}

/** Date telle que la console l'écrit, en espaces ordinaires. */
const date = (value: string | Date, locale = 'fr') => formatDateTime(value, locale).replace(/\s/g, ' ')

const URL_ = 'https://console.example/devices/0b6f2a52'
const NOW = new Date('2026-12-30T10:00:00Z')

const MACHINE: DeviceSummaryInput['machine'] = {
  hostname: 'PC-0002',
  os_family: 'windows',
  os_name: 'Windows 10 Pro',
  os_version: '22H2',
  status: 'offline',
  disabled_at: null,
  last_seen_at: '2026-11-27T09:00:00Z',
}

const INVENTORY: NonNullable<DeviceSummaryInput['inventory']> = {
  machine_id: '0b6f2a52',
  received_at: '2026-11-27T09:00:00Z',
  collected_at: '2026-11-27T08:59:00Z',
  hostname: 'PC-0002',
  os: { family: 'windows', name: 'Windows 11 Pro', version: '23H2', build: '22631.4460', arch: 'x86_64' },
  hardware: { cpu_model: 'Intel Core i5', cpu_cores: 10, cpu_threads: 12, memory_bytes: 16 * 1024 ** 3, manufacturer: 'Dell Inc.', model: 'Latitude 5430', serial_number: 'ABC1234' },
  disks: [{ mount_point: 'C:', total_bytes: 512 * 1024 ** 3, free_bytes: 51.2 * 1024 ** 3, file_system: 'NTFS' }],
  network: [{ name: 'Ethernet', addresses: ['10.0.0.12/24', 'fe80::1/64'], mac_address: '00:11:22:33:44:55' }],
  logged_on_users: ['CORP\\claire.morel'],
  software_count: 3,
  boot_time: null,
}

describe('résumé d’un appareil', () => {
  it('nom, système, modèle, numéro de série, disque, dernière connexion, inventaire daté, lien', () => {
    expect(summary().split('\n')).toEqual([
      'Nom : PC-0002',
      'Système d’exploitation : Windows 11 Pro 23H2',
      'Modèle : Dell Inc. Latitude 5430',
      'N° de série : ABC1234',
      'Disque : C:, 51,2 Go libres sur 512 Go',
      `Dernière connexion : ${date('2026-11-27T09:00:00Z')}`,
      `Date de l’inventaire : ${date('2026-11-27T08:59:00Z')}`,
      `Fiche : ${URL_}`,
    ])
  })

  it('en anglais', () => {
    const lines = summary({}, 'en').split('\n')
    expect(lines).toContain('Serial number: ABC1234')
    expect(lines).toContain('Disk: C:, 51.2 GB free of 512 GB')
    expect(lines).toContain(`Inventory of: ${date('2026-11-27T08:59:00Z', 'en')}`)
    expect(lines).toContain(`Device page: ${URL_}`)
  })

  it('appareil en ligne : daté de la copie ; désactivé : dernière connexion connue', () => {
    expect(summary({ machine: { ...MACHINE, status: 'online' } })).toContain(`Dernière connexion : en ligne le ${date(NOW)}`)
    const disabled = summary({ machine: { ...MACHINE, status: 'online', disabled_at: '2026-12-01T00:00:00Z' } })
    expect(disabled).toContain(`Dernière connexion : ${date('2026-11-27T09:00:00Z')}`)
  })

  it('sans inventaire : ce que dit la fiche, sans ligne vide', () => {
    expect(summary({ inventory: null, users: true, addresses: true }).split('\n')).toEqual([
      'Nom : PC-0002',
      'Système d’exploitation : Windows 10 Pro 22H2',
      `Dernière connexion : ${date('2026-11-27T09:00:00Z')}`,
      `Fiche : ${URL_}`,
    ])
  })

  it('champs absents omis', () => {
    const bare = { ...MACHINE, os_name: null, os_version: null, os_family: null, last_seen_at: null }
    expect(summary({ machine: bare, inventory: null }).split('\n')).toEqual(['Nom : PC-0002', `Fiche : ${URL_}`])
    const partial = summary({
      inventory: {
        ...INVENTORY,
        hardware: { ...INVENTORY.hardware!, manufacturer: null, model: ' ', serial_number: null },
        disks: [{ mount_point: 'D:', total_bytes: 0, free_bytes: 0 }],
        logged_on_users: [],
        network: [{ name: 'Loopback', addresses: [], mac_address: null }],
      },
      users: true,
      addresses: true,
    })
    expect(partial).not.toMatch(/Modèle|série|Disque|Utilisateurs|Réseau/)
  })

  it('utilisateurs et adresses réseau : seulement à la demande', () => {
    expect(summary()).not.toMatch(/claire|10\.0\.0\.12|00:11/)
    expect(summary({ users: true })).toContain('Utilisateurs connectés : CORP\\claire.morel')
    expect(summary({ users: true })).not.toContain('10.0.0.12')
    expect(summary({ addresses: true })).toContain('Réseau Ethernet : 10.0.0.12/24, fe80::1/64, MAC 00:11:22:33:44:55')
    expect(summary({ addresses: true })).not.toContain('claire')
  })

  it('texte simple : un champ par ligne, sans tabulation, contrôle ni espace insécable', () => {
    const text = summary({
      machine: { ...MACHINE, hostname: 'PC\t0002\r\nsuite\u0000' },
      users: true,
    })
    expect(text.split('\n')[0]).toBe('Nom : PC 0002 suite')
    expect(text).not.toMatch(/[^\S\n ]/)
    expect(text.split('\n')).toHaveLength(9)
  })
})
