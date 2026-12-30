// « Correctifs du parc » (#450) : adresse (vue, filtres, page) et fichiers CSV.
import { describe, expect, it } from 'vitest'

import { fleetMachinesCsv, fleetUpdatesCsv, parseFleetQuery, toFleetApiFilters, toFleetQuery, type FleetCsvLabels } from '../../app/utils/fleet-updates'

const GROUP = '0b6f2a52-6a0e-4c43-9a83-1f1a4d0ca001'

describe('adresse de l’écran', () => {
  it('relit ce qu’elle écrit, sans les valeurs par défaut', () => {
    const filters = { view: 'devices', q: 'KB5048667', severity: 'critical', group: GROUP, outdated: true, page: 3 } as const
    expect(parseFleetQuery(toFleetQuery(filters) as Record<string, string>)).toEqual(filters)
    expect(toFleetQuery(parseFleetQuery({}))).toEqual({})
  })

  it('écarte les valeurs inconnues', () => {
    expect(parseFleetQuery({ view: 'x', severity: 'grave', group: 'abc', page: '-1' }))
      .toEqual({ view: 'updates', q: '', severity: '', group: '', outdated: false, page: 1 })
  })

  it('n’envoie à l’API que les filtres posés', () => {
    expect(toFleetApiFilters(parseFleetQuery({ scan: 'outdated' }))).toEqual({})
    expect(toFleetApiFilters(parseFleetQuery({ view: 'devices', scan: 'outdated' }))).toEqual({ outdated: true })
    expect(toFleetApiFilters(parseFleetQuery({ q: '  ', page: '2' }))).toEqual({})
    expect(toFleetApiFilters(parseFleetQuery({ q: ' kb1 ', severity: 'low', group: GROUP }))).toEqual({ q: 'kb1', severity: 'low', group_id: GROUP })
  })
})

const labels: FleetCsvLabels = {
  header: ['a', 'b'],
  severity: (s) => `sev:${s}`,
  status: (s) => `relevé:${s}`,
  yes: 'oui',
  no: 'non',
  group: () => 'Siège',
}
const machine = {
  machine_id: 'm1', hostname: '=PC', group_id: GROUP, scan_status: 'never' as const,
  collected_at: null, last_failure_at: null, last_failure_code: null, pending_count: null,
}

describe('fichiers CSV', () => {
  it('un appareil jamais relevé a une cellule vide, pas « 0 », et une formule est neutralisée', () => {
    expect(fleetMachinesCsv([machine], labels).split('\r\n')[1]).toBe('\'=PC,Siège,,relevé:never,,')
  })

  it('un correctif par ligne et par appareil, KB préfixés', () => {
    const update = { update_id: 'u1', title: 'Cumul, x64', kb_article_ids: ['1', '2'], severity: 'critical' as const, reboot_required: true, min_revision: 1, max_revision: 1, machine_count: 1 }
    expect(fleetUpdatesCsv([{ update, machine: { ...machine, hostname: 'PC-1' } }], labels).split('\r\n')[1])
      .toBe('"Cumul, x64","KB1, KB2",sev:critical,oui,u1,PC-1,Siège,relevé:never,')
  })
})
