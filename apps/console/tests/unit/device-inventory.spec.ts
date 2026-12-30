// Cellules de la liste et de l'export tirées de l'inventaire (#452) : inconnu reste vide, et rien ne
// devient une formule dans un tableur.
import { describe, expect, it } from 'vitest'

import { toCsv } from '../../app/utils/device-query'
import { freeSpaceText, inventoryCells } from '../../app/utils/device-inventory'

const volume = { mount_point: 'C:', total_bytes: 1000 * 1024 ** 3, free_bytes: 49 * 1024 ** 3 }

describe('espace libre', () => {
  it('volume, taille et part arrondie à l’entier inférieur', () => {
    const text = freeSpaceText(volume, 'fr')
    expect(text).toContain('C: 49')
    expect(text).toMatch(/\(4\s%\)$/)
  })

  it('inconnu : vide, ni 0 ni 100 %', () => {
    expect(freeSpaceText(null, 'fr')).toBe('')
    expect(freeSpaceText({ ...volume, total_bytes: 0 }, 'fr')).toBe('')
    expect(inventoryCells({ inventory_summary: null, inventory_at: null }, 'fr')).toEqual(['', '', '', ''])
  })
})

describe('export', () => {
  it('neutralise les formules venues de l’inventaire', () => {
    const cells = inventoryCells({
      inventory_summary: { model: '=HYPERLINK("x")', serial_number: '+33', fullest_volume: { ...volume, mount_point: '@/donnees' } },
      inventory_at: '2026-11-01T10:00:00Z',
    }, 'fr')
    const line = toCsv([cells])
    expect(line).toContain(`"'=HYPERLINK(""x"")"`)
    expect(line).toContain(",'+33,")
    expect(line).toContain("'@/donnees")
  })
})
