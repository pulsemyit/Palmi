// « Fin de support Windows » (#522) : table des dates, reconnaissance par build et édition, bornes à
// l'horloge fixe, regroupement et export CSV.
import icons from '@iconify-json/material-symbols/icons.json'
import { describe, expect, it } from 'vitest'

import { identifyWindows, supportCsv, supportRows, supportState, WINDOWS_LIFECYCLE } from '../../app/utils/windows-lifecycle'

const device = (hostname: string, os_name: string | null, os_build: string | null, os_version = '') => ({
  id: hostname, agent_id: '', group_id: 'g', hostname, agent_version: '1', status: 'online' as const,
  enrolled_at: '2026-01-01T00:00:00Z', os_family: 'windows' as const, os_name, os_build, os_version,
})
const end = (name: string, build: string) => identifyWindows(name, build)?.end ?? null
const noon = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12)

// Relevé des pages de Microsoft, écrit à part de la table : produit, build, édition, fin, page.
const EXPECTED = `
Windows 7 | 7600 | single | 2013-04-09 | windows-7 | 2026-12-30
Windows 7 SP1 | 7601 | single | 2020-01-14 | windows-7 | 2026-12-30
Windows 8.1 | 9600 | single | 2023-01-10 | windows-81 | 2026-12-30
Windows 10 1507 | 10240 | consumer | 2017-05-09 | windows-10-home-and-pro | 2026-12-30
Windows 10 1507 | 10240 | business | 2017-05-09 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 1511 | 10586 | consumer | 2017-10-10 | windows-10-home-and-pro | 2026-12-30
Windows 10 1511 | 10586 | business | 2017-10-10 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 1511 | 10586 | iot | 2017-10-10 | windows-10-iot-enterprise | 2026-12-30
Windows 10 1607 | 14393 | consumer | 2018-04-10 | windows-10-home-and-pro | 2026-12-30
Windows 10 1607 | 14393 | business | 2019-04-09 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 1703 | 15063 | consumer | 2018-10-09 | windows-10-home-and-pro | 2026-12-30
Windows 10 1703 | 15063 | business | 2019-10-08 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 1703 | 15063 | iot | 2019-10-08 | windows-10-iot-enterprise | 2026-12-30
Windows 10 1709 | 16299 | consumer | 2019-04-09 | windows-10-home-and-pro | 2026-12-30
Windows 10 1709 | 16299 | business | 2020-10-13 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 1709 | 16299 | iot | 2020-10-13 | windows-10-iot-enterprise | 2026-12-30
Windows 10 1803 | 17134 | consumer | 2019-11-12 | windows-10-home-and-pro | 2026-12-30
Windows 10 1803 | 17134 | business | 2021-05-11 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 1803 | 17134 | iot | 2021-05-11 | windows-10-iot-enterprise | 2026-12-30
Windows 10 1809 | 17763 | consumer | 2020-11-10 | windows-10-home-and-pro | 2026-12-30
Windows 10 1809 | 17763 | business | 2021-05-11 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 1903 | 18362 | consumer | 2020-12-08 | windows-10-home-and-pro | 2026-12-30
Windows 10 1903 | 18362 | business | 2020-12-08 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 1903 | 18362 | iot | 2020-12-08 | windows-10-iot-enterprise | 2026-12-30
Windows 10 1909 | 18363 | consumer | 2021-05-11 | windows-10-home-and-pro | 2026-12-30
Windows 10 1909 | 18363 | business | 2022-05-10 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 1909 | 18363 | iot | 2022-05-10 | windows-10-iot-enterprise | 2026-12-30
Windows 10 2004 | 19041 | consumer | 2021-12-14 | windows-10-home-and-pro | 2026-12-30
Windows 10 2004 | 19041 | business | 2021-12-14 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 2004 | 19041 | iot | 2021-12-14 | windows-10-iot-enterprise | 2026-12-30
Windows 10 20H2 | 19042 | consumer | 2022-05-10 | windows-10-home-and-pro | 2026-12-30
Windows 10 20H2 | 19042 | business | 2023-05-09 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 20H2 | 19042 | iot | 2023-05-09 | windows-10-iot-enterprise | 2026-12-30
Windows 10 21H1 | 19043 | consumer | 2022-12-13 | windows-10-home-and-pro | 2026-12-30
Windows 10 21H1 | 19043 | business | 2022-12-13 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 21H1 | 19043 | iot | 2022-12-13 | windows-10-iot-enterprise | 2026-12-30
Windows 10 21H2 | 19044 | consumer | 2023-06-13 | windows-10-home-and-pro | 2026-12-30
Windows 10 21H2 | 19044 | business | 2024-06-11 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 22H2 | 19045 | consumer | 2025-10-14 | windows-10-home-and-pro | 2026-12-30
Windows 10 22H2 | 19045 | business | 2025-10-14 | windows-10-enterprise-and-education | 2026-12-30
Windows 10 22H2 | 19045 | iot | 2025-10-14 | windows-10-iot-enterprise | 2026-12-30
Windows 10 LTSB 2015 | 10240 | ltsc | 2025-10-14 | windows-10-2015-ltsb | 2026-12-30
Windows 10 LTSB 2015 | 10240 | iot | 2025-10-14 | windows-10-iot-enterprise-ltsb-2015 | 2026-12-30
Windows 10 LTSB 2016 | 14393 | ltsc | 2026-10-13 | windows-10-2016-ltsb | 2026-12-30
Windows 10 LTSB 2016 | 14393 | iot | 2026-10-13 | windows-10-iot-enterprise-ltsb-2016 | 2026-12-30
Windows 10 LTSC 2019 | 17763 | ltsc | 2029-01-09 | windows-10-enterprise-ltsc-2019 | 2026-12-30
Windows 10 LTSC 2019 | 17763 | iot | 2029-01-09 | windows-10-iot-enterprise-ltsc-2019 | 2026-12-30
Windows 10 LTSC 2021 | 19044 | ltsc | 2027-01-12 | windows-10-enterprise-ltsc-2021 | 2026-12-30
Windows 10 LTSC 2021 | 19044 | iot | 2032-01-13 | windows-10-iot-enterprise-ltsc-2021 | 2026-12-30
Windows 11 21H2 | 22000 | consumer | 2023-10-10 | windows-11-home-and-pro | 2026-12-30
Windows 11 21H2 | 22000 | business | 2024-10-08 | windows-11-enterprise-and-education | 2026-12-30
Windows 11 21H2 | 22000 | iot | 2024-10-08 | windows-11-iot-enterprise | 2026-12-30
Windows 11 22H2 | 22621 | consumer | 2024-10-08 | windows-11-home-and-pro | 2026-12-30
Windows 11 22H2 | 22621 | business | 2025-10-14 | windows-11-enterprise-and-education | 2026-12-30
Windows 11 22H2 | 22621 | iot | 2025-10-14 | windows-11-iot-enterprise | 2026-12-30
Windows 11 23H2 | 22631 | consumer | 2025-11-11 | windows-11-home-and-pro | 2026-12-30
Windows 11 23H2 | 22631 | business | 2026-11-10 | windows-11-enterprise-and-education | 2026-12-30
Windows 11 23H2 | 22631 | iot | 2026-11-10 | windows-11-iot-enterprise | 2026-12-30
Windows 11 24H2 | 26100 | consumer | 2026-10-13 | windows-11-home-and-pro | 2026-12-30
Windows 11 24H2 | 26100 | business | 2027-10-12 | windows-11-enterprise-and-education | 2026-12-30
Windows 11 25H2 | 26200 | consumer | 2027-10-12 | windows-11-home-and-pro | 2026-12-30
Windows 11 25H2 | 26200 | business | 2028-10-10 | windows-11-enterprise-and-education | 2026-12-30
Windows 11 25H2 | 26200 | iot | 2028-10-10 | windows-11-iot-enterprise | 2026-12-30
Windows 11 26H2 | 26300 | consumer | 2028-10-09 | windows-11-home-and-pro | 2026-12-30
Windows 11 26H2 | 26300 | business | 2029-10-09 | windows-11-enterprise-and-education | 2026-12-30
Windows 11 26H2 | 26300 | iot | 2029-10-08 | windows-11-iot-enterprise | 2026-12-30
Windows 11 26H1 | 28000 | consumer | 2028-03-14 | windows-11-home-and-pro | 2026-12-30
Windows 11 26H1 | 28000 | business | 2029-03-13 | windows-11-enterprise-and-education | 2026-12-30
Windows 11 LTSC 2024 | 26100 | ltsc | 2029-10-09 | windows-11-enterprise-ltsc-2024 | 2026-12-30
Windows 11 LTSC 2024 | 26100 | iot | 2034-10-10 | windows-11-iot-enterprise-ltsc-2024 | 2026-12-30
Windows Server 2008 R2 | 7600 | single | 2013-04-09 | windows-server-2008-r2 | 2026-12-30
Windows Server 2008 R2 SP1 | 7601 | single | 2020-01-14 | windows-server-2008-r2 | 2026-12-30
Windows Server 2012 | 9200 | single | 2023-10-10 | windows-server-2012 | 2026-12-30
Windows Server 2012 R2 | 9600 | single | 2023-10-10 | windows-server-2012-r2 | 2026-12-30
Windows Server 2016 | 14393 | single | 2027-01-12 | windows-server-2016 | 2026-12-30
Windows Server 2019 | 17763 | single | 2029-01-09 | windows-server-2019 | 2026-12-30
Windows Server 2022 | 20348 | single | 2031-10-14 | windows-server-2022 | 2026-12-30
Windows Server 2025 | 26100 | single | 2034-11-14 | windows-server-2025 | 2026-12-30
`

describe('table', () => {
  it('chaque date porte sa page officielle de Microsoft et sa date de vérification', () => {
    for (const e of WINDOWS_LIFECYCLE) {
      expect(e.end, e.product).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(e.source.url, e.product).toMatch(/^https:\/\/learn\.microsoft\.com\/en-us\/(lifecycle\/products|windows\/release-health)\/[a-z0-9-]+$/)
      expect(e.source.checkedOn, e.product).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    }
  })

  it('chaque ligne est celle attendue (liste écrite à part, relevée sur les pages)', () => {
    const got = WINDOWS_LIFECYCLE.map((e) => [e.product, e.build, e.edition, e.end, e.source.url.split('/').pop(), e.source.checkedOn].join(' | '))
    expect(got.sort()).toEqual(EXPECTED.trim().split('\n').map((l) => l.trim()).sort())
  })

  it('un build, un produit et une édition ne désignent qu’une ligne', () => {
    const keys = WINDOWS_LIFECYCLE.map((e) => `${e.product}|${e.build}|${e.edition}`)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe('reconnaissance par build et édition', () => {
  it.each([
    // 26100 : Windows 11 24H2, LTSC 2024 (Entreprise et IoT), Windows Server 2025.
    ['Windows 11 Pro', '26100.2314', '2026-10-13'],
    ['Windows 11 Home', '26100.1', '2026-10-13'],
    ['Windows 11 Enterprise', '26100.1', '2027-10-12'],
    ['Windows 11 Education', '26100.1', '2027-10-12'],
    ['Windows 11 Enterprise LTSC 2024', '26100.1', '2029-10-09'],
    ['Windows 11 IoT Enterprise LTSC 2024', '26100.1', '2034-10-10'],
    ['Windows Server 2025 Standard', '26100.1', '2034-11-14'],
    // 19044 : 21H2 et LTSC 2021.
    ['Windows 10 Pro', '19044.1', '2023-06-13'],
    ['Windows 10 Enterprise', '19044.1', '2024-06-11'],
    ['Windows 10 Enterprise LTSC 2021', '19044.1', '2027-01-12'],
    ['Windows 10 IoT Enterprise LTSC 2021', '19044.1', '2032-01-13'],
    // 17763 et 14393 : client, canal à long terme et serveur.
    ['Windows 10 Pro', '17763.1', '2020-11-10'],
    ['Windows 10 Enterprise LTSC 2019', '17763', '2029-01-09'],
    ['Windows Server 2019 Datacenter', '17763', '2029-01-09'],
    ['Windows 10 Enterprise 2016 LTSB', '14393.1', '2026-10-13'],
    ['Windows Server 2016 Standard', '14393.9784', '2027-01-12'],
    ['Windows 10 Enterprise 2015 LTSB', '10240', '2025-10-14'],
    ['Windows 10 IoT Enterprise 2015 LTSB', '10240', '2025-10-14'],
    ['Windows 10 IoT Enterprise 2016 LTSB', '14393', '2026-10-13'],
    ['Windows 10 IoT Enterprise', '19045', '2025-10-14'],
    ['Windows 11 IoT Enterprise', '22631', '2026-11-10'],
    ['Windows 11 IoT Enterprise', '26300', '2029-10-08'],
    ['Windows Server 2022 Datacenter', '20348.1', '2031-10-14'],
    ['Windows Server 2012 R2 Standard', '9600', '2023-10-10'],
    ['Windows 8.1 Pro', '9600', '2023-01-10'],
    ['Windows 7 Professional', '7601', '2020-01-14'],
  ])('%s (%s) → %s', (name, build, expected) => {
    expect(end(name, build)).toBe(expected)
  })

  it.each([
    ['', '26100'],
    ['Windows', '26100'],
    ['Windows 11 Pro', ''],
    ['Windows 11 Pro', 'inconnu'],
    ['Windows 11 Pro', '99999.1'],
    // Nom et build qui se contredisent.
    ['Windows 10 Pro', '26100'],
    ['Windows Server 2019 Standard', '14393'],
    ['Windows 10 Enterprise LTSC 2021', '19045'],
    // Édition absente de la table : jamais devinée d'après le seul build.
    ['Windows 11 IoT Enterprise', '26100'],
    // « IoT Enterprise » sur un build qui a aussi une version à long terme.
    ['Windows 10 IoT Enterprise', '19044'],
    ['Windows 10 IoT Enterprise', '17763'],
    ['Windows 11 Édition inconnue', '26100'],
    ['Windows Server Datacenter', '25398'],
    ['Windows Server 2019 Standard Evaluation', '17763'],
    ['Windows Server 2025', '26100'],
  ])('%j (%j) → date inconnue', (name, build) => {
    expect(identifyWindows(name, build)).toBeNull()
    expect(supportState(null, noon(2026, 12, 30))).toBe('unknown')
  })
})

describe('état à l’horloge fixe', () => {
  it('terminé seulement à partir du lendemain de la date', () => {
    expect(supportState('2027-01-12', new Date(2027, 0, 12, 0, 0))).toBe('soon')
    expect(supportState('2027-01-12', new Date(2027, 0, 12, 23, 59))).toBe('soon')
    expect(supportState('2027-01-12', new Date(2027, 0, 13, 0, 0))).toBe('ended')
  })

  it('fin proche à 180 jours ou moins', () => {
    // Du 16 juillet 2026 au 12 janvier 2027 : 180 jours.
    expect(supportState('2027-01-12', noon(2026, 7, 16))).toBe('soon')
    expect(supportState('2027-01-12', noon(2026, 7, 15))).toBe('supported')
  })
})

describe('regroupement et export', () => {
  const now = noon(2026, 12, 30)
  const rows = supportRows([
    device('B', 'Windows 11 Pro', '26200.1'),
    device('A', 'Windows 11 Home', '26200.2'),
    device('E', 'Windows 11 Enterprise', '26200.3'),
    device('P22', 'Windows 10 Pro', '19045.1'),
    device('E22', 'Windows 10 Enterprise', '19045.2'),
    device('S16', 'Windows Server 2016 Standard', '14393.1', '1607'),
    device('X', null, null),
    device('Y', 'Windows Server Datacenter', '25398.1'),
  ], now)

  it('trie terminé, fin proche, date inconnue, pris en charge', () => {
    expect(rows.map((r) => r.state)).toEqual(['ended', 'soon', 'unknown', 'unknown', 'supported', 'supported'])
  })

  it('sépare les éditions seulement quand la date diffère', () => {
    const w10 = rows.find((r) => r.system === 'Windows 10 22H2')
    expect(w10?.editions).toEqual([])
    expect(w10?.machines).toHaveLength(2)
    expect(w10?.sources).toHaveLength(3)
    expect(rows.filter((r) => r.system === 'Windows 11 25H2').map((r) => [r.editions, r.end, r.machines.map((m) => m.hostname)])).toEqual([
      [['consumer'], '2027-10-12', ['A', 'B']],
      [['business', 'iot'], '2028-10-10', ['E']],
    ])
  })

  it('écrit une ligne par appareil, formules neutralisées, sans date pour un système inconnu', () => {
    const csv = supportCsv(supportRows([device('=1+1', 'Windows Server 2016 Standard', '14393.1'), device('Y', 'Autre', '1')], now), {
      header: ['h'], group: (id) => id, editions: (g) => g.join('/'), state: (s) => s,
    }).split('\r\n')
    expect(csv).toHaveLength(3)
    expect(csv[1]).toBe("'=1+1,g,Windows Server 2016,Windows Server 2016 Standard,,,14393.1,soon,2027-01-12,https://learn.microsoft.com/en-us/lifecycle/products/windows-server-2016,2026-12-30")
    expect(csv[2]).toBe('Y,g,Autre,Autre,,,1,unknown,,,')
  })
})

describe('export d’une ligne commune à plusieurs éditions', () => {
  it('garde le nom complet de chaque appareil', () => {
    const rows = supportRows([device('P', 'Windows 10 Pro', '19045.1'), device('E', 'Windows 10 Enterprise', '19045.1')], noon(2026, 12, 30))
    const csv = supportCsv(rows, { header: ['h'], group: (id) => id, editions: (g) => g.join('/'), state: (s) => s }).split('\r\n')
    expect(rows).toHaveLength(1)
    expect(csv[1]).toContain('E,g,Windows 10 22H2,Windows 10 Enterprise,,')
    expect(csv[2]).toContain('P,g,Windows 10 22H2,Windows 10 Pro,,')
  })
})

describe('icônes des états', () => {
  it('existent dans le jeu local (une icône absente s’affiche vide)', () => {
    const set = icons as unknown as { icons: Record<string, unknown>, aliases?: Record<string, unknown> }
    const known = { ...set.icons, ...set.aliases }
    for (const name of ['event-busy-outline-rounded', 'event-upcoming-outline-rounded', 'event-available-outline-rounded', 'question-mark-rounded', 'event-busy']) {
      expect(known[name], name).toBeDefined()
    }
  })
})
