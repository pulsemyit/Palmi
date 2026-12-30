// Démarrage de la console dans le profil certifié (ADR 0049 § 4) : aucune requête servie avant le contrôle
// de la marque, ni après un refus ; sans `RMM_PROFILE`, rien n'est contrôlé.
import { readFileSync } from 'node:fs'

import { describe, expect, it, vi } from 'vitest'

import { loadProfile } from '../../server/lib/profile'
import { holdUntilPrepared } from '../../server/lib/profile-gate'
import type { ProfileMark } from '../../server/lib/profile-mark'

const MARK: ProfileMark = { id: 'm', profile: 'cspn', revision: 3, digest: 'd', preparedAt: new Date(0), preparedBy: 'system:cli', enteredAt: null }
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))

describe('attente du contrôle de la marque', () => {
  it('les requêtes attendent, puis passent', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    let allow: (mark: ProfileMark) => void = () => undefined
    const refuse = vi.fn()
    const served = vi.fn()
    void holdUntilPrepared(() => new Promise((resolve) => (allow = resolve)), refuse).then(served)
    await settle()
    expect(served).not.toHaveBeenCalled()
    allow(MARK)
    await settle()
    expect(served).toHaveBeenCalledOnce()
    expect(refuse).not.toHaveBeenCalled()
    expect(info).toHaveBeenCalledWith(expect.stringContaining('"revision":3'))
    info.mockRestore()
  })

  it('après un refus, aucune requête ne passe', async () => {
    const refuse = vi.fn()
    const served = vi.fn()
    void holdUntilPrepared(() => Promise.reject(new Error('instance non préparée')), refuse).then(served, served)
    await settle()
    expect(refuse).toHaveBeenCalledOnce()
    expect(served).not.toHaveBeenCalled()
  })

  it('sans RMM_PROFILE : aucun profil, et le greffon s’arrête avant toute lecture', () => {
    expect(loadProfile({})).toBeNull()
    expect(loadProfile({ RMM_PROFILE: ' ' })).toBeNull()
    const plugin = readFileSync(new URL('../../server/plugins/00.profile.ts', import.meta.url), 'utf8')
    expect(plugin).toMatch(/const profile = loadProfile\(\)\n\s*if \(!profile\) return\n/)
  })
})
