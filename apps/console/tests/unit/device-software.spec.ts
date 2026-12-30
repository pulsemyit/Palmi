import { describe, expect, it } from 'vitest'

import { deviceSoftwareCsv, softwareFileName } from '../../app/utils/device-software'

describe('export des logiciels d’un appareil (#503)', () => {
  it('neutralise les formules venues de l’inventaire', () => {
    const csv = deviceSoftwareCsv({ hostname: '=PC', inventory_at: null }, [{ name: '=HYPERLINK("x")', publisher: '+Éditeur', version: '-1', install_date: '@date' }], ['a'])
    expect(csv.split('\r\n')[1]).toBe('\'=PC,,"\'=HYPERLINK(""x"")",\'+Éditeur,\'-1,\'@date')
  })

  it('date d’installation : AAAAMMJJ en AAAA-MM-JJ, le reste tel quel', () => {
    const row = (install_date: string | null) => deviceSoftwareCsv({ hostname: 'PC' }, [{ name: 'n', install_date }], []).split('\r\n')[1]!.split(',').at(-1)
    expect(row('20261012')).toBe('2026-10-12')
    expect(row('2026-10-12T08:00:00Z')).toBe('2026-10-12T08:00:00Z')
    expect(row('12/10/2026')).toBe('12/10/2026')
    expect(row(null)).toBe('')
  })

  it('nom de fichier sans séparateur de chemin, accents gardés', () => {
    expect(softwareFileName('logiciels', 'Poste d’accueil/..')).toBe('logiciels-Poste_d_accueil_...csv')
    expect(softwareFileName('logiciels', 'PC-Hélène')).toBe('logiciels-PC-Hélène.csv')
  })
})
