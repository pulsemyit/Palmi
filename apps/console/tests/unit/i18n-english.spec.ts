// Une seule orthographe dans les textes anglais (issue #462) : celle qui était majoritaire, américaine pour
// « organization » et la famille en -ize, « cancelled » gardé. Les valeurs seulement : les clés ne changent pas.
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

type Tree = { [key: string]: string | Tree }
const en = JSON.parse(readFileSync(new URL('../../i18n/locales/en.json', import.meta.url), 'utf8')) as Tree

const values = (tree: Tree): string[] => Object.values(tree).flatMap((v) => (typeof v === 'string' ? [v] : values(v)))

describe('orthographe anglaise', () => {
  it.each([/organis(?!m)/i, /recognis/i, /catalogue/i, /\bcanceled\b/i])('aucun texte ne correspond à %s', (other) => {
    expect(values(en).filter((v) => other.test(v))).toEqual([])
  })
})
