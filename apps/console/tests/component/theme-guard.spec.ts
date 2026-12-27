// Réglage de thème inconnu dans le navigateur (recette P021, RL-14). Les scripts de tête s'exécutent avant
// l'application, dans l'ordre où la page les porte : ceux de nuxt.config.ts, puis celui de @nuxtjs/color-mode. Ce sont
// les vrais, lus dans la configuration construite.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { script as colorModeScript, storageKey } from '#build/color-mode-options.mjs'
import { appHead } from '#build/nuxt.config.mjs'

const root = document.documentElement
const globals = window as unknown as Record<string, unknown>
let before: { classes: string; mode: unknown }

/** Charge la page avec ce réglage gardé, sur un système sombre. */
function openPage(stored: string | null): { preference: string; value: string } {
  if (stored === null) localStorage.removeItem(storageKey)
  else localStorage.setItem(storageKey, stored)
  const own = (appHead.script ?? []) as { innerHTML?: string }[]
  for (const code of [...own.map((s) => s.innerHTML ?? ''), colorModeScript as string]) new Function(code)()
  return globals.__NUXT_COLOR_MODE__ as { preference: string; value: string }
}

beforeEach(() => {
  before = { classes: root.className, mode: globals.__NUXT_COLOR_MODE__ }
  root.className = ''
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => ({ media: query, matches: query.includes(': dark') || query.includes(':dark') }) as MediaQueryList)
})
afterEach(() => {
  vi.restoreAllMocks()
  localStorage.removeItem(storageKey)
  root.className = before.classes
  globals.__NUXT_COLOR_MODE__ = before.mode
})

describe('réglage de thème gardé par le navigateur, système sombre', () => {
  it.each([['inconnu', 'violet'], ['avec une espace', 'dark light'], ['vide', ''], ['absent', null]])('%s : la page suit le système', (_case, stored) => {
    expect(openPage(stored)).toMatchObject({ preference: 'system', value: 'dark' })
    expect(root.className).toBe('dark')
    expect(localStorage.getItem(storageKey) || null).toBeNull()
  })

  it.each([['light', 'light'], ['dark', 'dark'], ['system', 'dark']])('« %s » : respecté et gardé', (stored, shown) => {
    expect(openPage(stored)).toMatchObject({ preference: stored, value: shown })
    expect(root.className).toBe(shown)
    expect(localStorage.getItem(storageKey)).toBe(stored)
  })

  it('stockage refusé par le navigateur : la page s’affiche quand même', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new DOMException('refusé', 'SecurityError') })
    expect(openPage(null)).toMatchObject({ preference: 'system', value: 'dark' })
  })
})
