import { afterEach, describe, expect, it, vi } from 'vitest'

import { deviceSoftwareCsv, softwareFileName, softwareInstallDate } from '../../app/utils/device-software'
import { formatDate } from '../../app/utils/parc-format'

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

describe('date sans heure à l’ouest de Greenwich (#526)', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('s’affiche le jour écrit ; un instant reste lu dans le fuseau local', () => {
    vi.stubEnv('TZ', 'America/Martinique')
    // Garde : le fuseau est bien pris en compte, sinon l'essai ne prouverait rien.
    expect(new Date('2026-10-12').getDate()).toBe(11)
    expect(formatDate('2026-10-12', 'fr')).toBe('12 oct. 2026')
    expect(formatDate('2026-10-12', 'en')).toBe('12 Oct 2026')
    expect(formatDate('2026-10-12T02:00:00Z', 'fr')).toBe('11 oct. 2026')
  })
})

describe('date d’installation ambiguë ou impossible (#526)', () => {
  it('n’est pas interprétée : tel quel à l’écran comme dans le CSV', () => {
    const row = (install_date: string) => deviceSoftwareCsv({ hostname: 'PC' }, [{ name: 'n', install_date }], []).split('\r\n')[1]!.split(',').at(-1)
    for (const value of ['05/12/2024', '20241399', '20260230', '2026-02-30', '2026-02-30T08:00:00Z', 'May 12 2024', '2024']) {
      expect(softwareInstallDate(value), value).toBeNull()
      expect(row(value)).toBe(value)
    }
    for (const value of ['20240229', '2026-10-12', '2026-10-12T08:00:00Z', '2026-10-12T08:00:00.5+02:00']) {
      expect(softwareInstallDate(value), value).not.toBeNull()
    }
  })
})
