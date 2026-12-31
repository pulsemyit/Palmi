// Règles de saisie des étiquettes (#458) : mêmes séparateurs, même comparaison et mêmes longueurs que l'API.
import { describe, expect, it } from 'vitest'

import { charCount, mergeTags, splitTags, tagKey } from '../../app/utils/machine-tags'

describe('étiquettes', () => {
  it('une saisie en donne plusieurs, espaces compactés', () => {
    expect(splitTags(' Paie ,  Site   Nord;;VIP\n')).toEqual(['Paie', 'Site Nord', 'VIP'])
    expect(splitTags(' , ')).toEqual([])
  })

  it('comparées sans la casse ; la graphie déjà présente reste', () => {
    expect(tagKey(' ÉTÉ  2026')).toBe('été 2026')
    expect(mergeTags(['Paie'], ['PAIE', 'vip', 'VIP'])).toEqual(['Paie', 'vip'])
  })

  it('comptées en caractères, pas en unités UTF-16', () => {
    expect(charCount('é😀')).toBe(2)
  })
})
