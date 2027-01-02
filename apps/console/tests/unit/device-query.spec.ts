// État de l'écran « Appareils » dans l'URL : filtres, page, sélection ; export CSV sûr.
import { describe, expect, it } from 'vitest'

import { csvCell, parseDeviceQuery, parseSelection, selectionQuery, toDeviceQuery, toMachineQuery } from '../../app/utils/device-query'

const A = '0b6f2a52-6a0e-4c43-9a83-1f1a4d0c0001'
const B = '0b6f2a52-6a0e-4c43-9a83-1f1a4d0c0002'

describe('parseDeviceQuery / toDeviceQuery', () => {
  it('valeurs par défaut', () => {
    expect(parseDeviceQuery({})).toEqual({ q: '', status: 'all', os: '', group: '', version: '', disabled: false, help: false, notSeen: null, diskFree: null, stale: false, tag: '', without: '', page: 1, view: 'list', selected: [] })
    expect(toDeviceQuery(parseDeviceQuery({}))).toEqual({})
  })

  it('aller-retour sans perte', () => {
    const query = { q: 'pc-', status: 'online', os: 'windows', group: A, version: '0.1.0', disabled: '1', help: '1', not_seen: '30', disk_free: '5', stale: '1', tag: 'Site Nord', page: '3', view: 'grid', selected: `${A},${B}` }
    expect(toDeviceQuery(parseDeviceQuery(query))).toEqual(query)
  })

  it('valeurs invalides ignorées', () => {
    const f = parseDeviceQuery({ status: 'alert', os: 'amiga', group: 'x', page: '-2', view: 'cards' })
    expect(f).toMatchObject({ status: 'all', os: '', group: '', page: 1, view: 'list' })
  })
})

describe('filtres de nettoyage (#452)', () => {
  it('URL et paramètres de l’API, combinés avec les filtres existants', () => {
    const f = parseDeviceQuery({ os: 'linux', not_seen: '90', disk_free: '10', stale: '1' })
    expect(toMachineQuery(f)).toEqual({ os: 'linux', not_seen_days: 90, disk_free_below: 10, stale_inventory: true, limit: 25, offset: 0 })
    // Les compteurs en ligne et hors ligne les gardent.
    expect(toMachineQuery(f, { status: 'online', limit: 1, offset: 0 })).toMatchObject({ not_seen_days: 90, disk_free_below: 10, stale_inventory: true })
  })

  it('seules les valeurs que l’API admet passent', () => {
    expect(parseDeviceQuery({ not_seen: '8', disk_free: '50', stale: 'oui' })).toMatchObject({ notSeen: null, diskFree: null, stale: false })
    expect(parseDeviceQuery({ not_seen: '7.0', disk_free: ' 5' })).toMatchObject({ notSeen: null, diskFree: null })
  })
})

describe('étiquette (#458)', () => {
  it('dans l’URL et dans la requête, rognée et bornée ; les compteurs la gardent', () => {
    const f = parseDeviceQuery({ tag: '  Site Nord ' })
    expect(f.tag).toBe('Site Nord')
    expect(toMachineQuery(f, { status: 'online', limit: 1, offset: 0 })).toEqual({ tag: 'Site Nord', status: 'online', limit: 1, offset: 0 })
    expect(parseDeviceQuery({ tag: 'x'.repeat(500) }).tag).toHaveLength(80)
    expect(toMachineQuery(parseDeviceQuery({ tag: ' ' }))).not.toHaveProperty('tag')
  })
})

describe('sans ce logiciel (#524)', () => {
  it('dans l’URL et dans la requête, rogné et borné ; les compteurs le gardent', () => {
    const f = parseDeviceQuery({ without: '  Antivirus ' })
    expect(f.without).toBe('Antivirus')
    expect(toDeviceQuery(f)).toEqual({ without: 'Antivirus' })
    expect(toMachineQuery(f, { status: 'online', limit: 1, offset: 0 })).toEqual({ without_software: 'Antivirus', status: 'online', limit: 1, offset: 0 })
    expect(parseDeviceQuery({ without: 'x'.repeat(500) }).without).toHaveLength(200)
    expect(toMachineQuery(parseDeviceQuery({ without: ' ' }))).not.toHaveProperty('without_software')
  })
})

describe('sélection', () => {
  it('ne garde que des UUID, sans doublon', () => {
    expect(parseSelection(`${A},${A},pas-un-id,${B.toUpperCase()}`)).toEqual([A, B])
    expect(selectionQuery([A, B])).toEqual({ selected: `${A},${B}` })
    expect(selectionQuery([])).toEqual({})
  })
})

describe('toMachineQuery', () => {
  it('traduit les filtres en paramètres de GET /machines', () => {
    const f = parseDeviceQuery({ q: ' pc ', status: 'offline', os: 'linux', group: A, version: '1.2.3', disabled: '1', page: '2' })
    expect(toMachineQuery(f)).toEqual({ q: 'pc', status: 'offline', os: 'linux', group_id: A, agent_version: '1.2.3', include_disabled: true, limit: 25, offset: 25 })
  })

  it('compteurs : même filtre, autre état, une seule ligne', () => {
    const f = parseDeviceQuery({ status: 'offline', page: '4' })
    expect(toMachineQuery(f, { status: 'online', limit: 1, offset: 0 })).toEqual({ status: 'online', limit: 1, offset: 0 })
  })

  it('demandes d’aide : `help=1` devient `help_requested=true`', () => {
    const f = parseDeviceQuery({ help: '1' })
    expect(f.help).toBe(true)
    expect(toMachineQuery(f)).toEqual({ help_requested: true, limit: 25, offset: 0 })
    expect(parseDeviceQuery({ help: 'oui' }).help).toBe(false)
  })
})

describe('csvCell', () => {
  it('neutralise les formules et échappe les guillemets', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
    expect(csvCell('PC-01')).toBe('PC-01')
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell(null)).toBe('')
  })

  it('neutralise aussi après des espaces de tête', () => {
    expect(csvCell('  =1+1')).toBe(`'  =1+1`)
    expect(csvCell('\u00a0@x')).toBe(`'\u00a0@x`)
    expect(csvCell('\n+1')).toBe(`"'\n'+1"`)
    expect(csvCell('  texte')).toBe('  texte')
  })

  it('met entre guillemets tout champ qui contient un séparateur', () => {
    expect(csvCell('a;b')).toBe('"a;b"')
    expect(csvCell('a\tb')).toBe('"a\tb"')
    expect(csvCell('\ta')).toBe(`"'\ta"`)
  })

  it('neutralise aussi après un séparateur dans la valeur', () => {
    expect(csvCell('a;=1+1')).toBe(`"a;'=1+1"`)
    expect(csvCell('a; =1')).toBe(`"a; '=1"`)
    expect(csvCell('a\t+1')).toBe(`"a\t'+1"`)
    expect(csvCell('a\r\n-1')).toBe(`"a\r\n'-1"`)
    expect(csvCell('a;\t@x;=2')).toBe(`"a;\t'@x;'=2"`)
    expect(csvCell('a;"=1')).toBe(`"a;""'=1"`)
    expect(csvCell('a;b=1-2')).toBe('"a;b=1-2"')
    expect(csvCell('a,=1')).toBe('"a,=1"')
  })
})
