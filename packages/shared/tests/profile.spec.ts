// La copie de la définition du profil (ADR 0049 § 1) est celle que rmm-server compile, octet pour octet, et
// son empreinte est celle de sa révision.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { CSPN_PROFILE } from '../src/profile'

const source = (name: string) => readFileSync(new URL(`../../../crates/server-core/profiles/${name}`, import.meta.url), 'utf8')
const copy = (name: string) => readFileSync(new URL(`../src/profiles/${name}`, import.meta.url), 'utf8')

describe('profil d’instance cspn', () => {
  it.each(['cspn.json', 'cspn.revisions.json'])('%s : copie identique à crates/server-core/profiles', (name) => {
    expect(copy(name)).toBe(source(name))
  })

  it('porte l’empreinte de sa révision', () => {
    expect(CSPN_PROFILE.digest).toBe(createHash('sha256').update(copy('cspn.json')).digest('hex'))
  })
})
