// Codes d'erreur stables de l'API Rust → clés `parc.errors.*`, traduites en français et en anglais.
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { apiErrorCode, apiErrorKey } from '../../app/utils/api-errors'
import { refreshErrorKey } from '../../app/utils/packages'

type Tree = { [key: string]: string | Tree }
const load = (code: string): Tree => JSON.parse(readFileSync(new URL(`../../i18n/locales/${code}.json`, import.meta.url), 'utf8')) as Tree
const parcError = (code: string, key: string) => ((load(code).parc as Tree).errors as Tree)[key]

describe('erreurs de l’API', () => {
  it('409 `machine_disabled` (machine désactivée) : code reconnu, message distinct de « hors ligne »', () => {
    expect(apiErrorCode({ code: 'machine_disabled', message: 'x' })).toBe('machine_disabled')
    expect(apiErrorKey({ code: 'machine_disabled', message: 'x' })).toBe('parc.errors.machine_disabled')
    // Relance Windows Update : passe par la même table.
    expect(refreshErrorKey({ code: 'machine_disabled', message: 'x' })).toBe('parc.errors.machine_disabled')
    expect(parcError('fr', 'machine_disabled')).toBe('L’appareil est désactivé : aucun ordre ne lui est envoyé. Réactivez-le d’abord.')
    expect(parcError('en', 'machine_disabled')).toBe('The device is disabled: no order is sent to it. Re-enable it first.')
    expect(parcError('fr', 'machine_disabled')).not.toBe(parcError('fr', 'machine_offline'))
  })

  it('409 `version_exists` (numéro de version déjà pris) : code reconnu, message distinct du conflit commun (#556)', () => {
    expect(apiErrorKey({ code: 'version_exists', message: 'x' })).toBe('parc.errors.version_exists')
    expect(parcError('fr', 'version_exists')).toContain('déjà une version de ce numéro')
    expect(parcError('en', 'version_exists')).toContain('already has a version with this number')
  })

  it('403 `feature_disabled` (fonctionnalité coupée pour l’organisation, ADR 0026) : message distinct d’un refus du rôle', () => {
    expect(apiErrorKey({ code: 'feature_disabled', message: 'x' })).toBe('parc.errors.feature_disabled')
    expect(parcError('fr', 'feature_disabled')).toContain('désactivée pour l’organisation')
    expect(parcError('en', 'feature_disabled')).toContain('disabled for the organization')
    expect(parcError('fr', 'feature_disabled')).not.toBe(parcError('fr', 'forbidden'))
  })

  it('code inconnu ou exception réseau : message générique', () => {
    expect(apiErrorKey({ code: 'nouveau_code' })).toBe('parc.errors.generic')
    expect(apiErrorKey(new TypeError('fetch failed'))).toBe('parc.errors.generic')
  })

  it('`server_unavailable` (réponse sans corps d’un relais, posé par le client) : « serveur indisponible »', () => {
    expect(apiErrorKey({ code: 'server_unavailable' })).toBe('parc.errors.server_unavailable')
    expect(parcError('fr', 'server_unavailable')).toContain('indisponible')
    expect(parcError('en', 'server_unavailable')).toContain('unavailable')
    expect(apiErrorKey({ code: 'unreadable_response' })).toBe('parc.errors.generic')
  })
})
