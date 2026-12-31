// Recherche rapide (#457) : droits par famille, bornes, pages proposées, actions d'un appareil selon les
// droits et son état, raccourci et clavier pris.
// @vitest-environment happy-dom
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  allowedFamilies,
  CONSOLE_PAGES,
  deviceActions,
  isSearchShortcut,
  keyboardIsCaptured,
  matching,
  searchable,
  visiblePages,
} from '../../app/utils/quick-search'

type Machine = Parameters<typeof deviceActions>[0]
const can = (...granted: string[]) => (capability: string) => granted.includes(capability)
const machine = (extra: Record<string, unknown> = {}) => ({ id: 'm1', hostname: 'PC-01', status: 'online', os_family: 'windows', ...extra }) as unknown as Machine
const keys = (m: Machine, ...granted: string[]) => deviceActions(m, can(...granted)).map((a) => a.key)
const ALL = ['open_terminal', 'remote_control', 'run_commands']

describe('familles demandées', () => {
  it('seulement celles que la capacité permet', () => {
    expect(allowedFamilies(can('view_machines', 'run_commands'))).toEqual(['devices', 'scripts', 'packages', 'scheduledTasks'])
    expect(allowedFamilies(can('view_machines'))).toEqual(['devices', 'packages', 'scheduledTasks'])
    expect(allowedFamilies(can())).toEqual([])
  })

  it('rien sous deux caractères, espaces exclus', () => {
    expect(searchable('p')).toBe(false)
    expect(searchable('  p  ')).toBe(false)
    expect(searchable('pc')).toBe(true)
  })

  it('sans tenir compte de la casse ni des accents', () => {
    expect(matching(['Mémoire', 'Disque'], 'MEMO', (s) => [s])).toEqual(['Mémoire'])
  })
})

describe('pages', () => {
  const rights = (granted: string[], extra: Partial<{ isInstanceAdmin: boolean; billing: boolean }> = {}) => ({
    can: can(...granted),
    canStop: can(...granted),
    isInstanceAdmin: false,
    billing: false,
    ...extra,
  })
  const targets = (...args: Parameters<typeof rights>) => visiblePages(rights(...args)).map((p) => p.to)

  it('un lecteur n’a ni les scripts, ni l’audit, ni le serveur, ni la facturation', () => {
    const viewer = targets(['view_machines', 'read_event_logs'])
    expect(viewer).toContain('/devices')
    for (const hidden of ['/scripts', '/audit', '/ai-actions', '/server', '/settings/billing', '/devices/enrollment']) expect(viewer).not.toContain(hidden)
  })

  it('le serveur à l’administrateur de l’instance seul', () => {
    expect(targets([], { isInstanceAdmin: true })).toContain('/server')
  })

  it('chaque page proposée existe', () => {
    // `URL` est celle de happy-dom : le chemin se calcule depuis l’adresse du fichier.
    const pages = join(dirname(fileURLToPath(import.meta.url)), '../../app/pages')
    for (const page of CONSOLE_PAGES) expect([`${pages}${page.to}.vue`, `${pages}${page.to}/index.vue`].some(existsSync), page.to).toBe(true)
  })
})

/** Écrans que la recherche ne propose pas, et pourquoi. */
const NOT_SEARCHED = [
  // Connexion, inscription et premier démarrage.
  '/account-setup', '/consent', '/demarrage', '/forgot-password', '/forgot-password/sent', '/inscription', '/login', '/login/two-factor', '/onboarding', '/reset-password',
  // Redirection (`/`), et liste des sections déjà proposées une à une.
  '/', '/settings',
  // Formulaires de création, ouverts depuis leur liste.
  '/agent-updates/new', '/deployments/new', '/executions/new', '/packages/new', '/scheduled-tasks/new',
  // Détail d'un logiciel, ouvert depuis le catalogue : sans nom en adresse, il n'a rien à montrer.
  '/devices/software/detail',
  // Revue des structures, ouverte depuis « Serveur ».
  '/server/onboarding-reviews',
]

/** Adresses des pages sans paramètre de `app/pages`. */
function staticRoutes(): string[] {
  const root = join(dirname(fileURLToPath(import.meta.url)), '../../app/pages')
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(join(dir, entry.name)) : [relative(root, join(dir, entry.name))]))
  return walk(root)
    .filter((file) => file.endsWith('.vue') && !file.includes('['))
    .map((file) => `/${file.replace(/\.vue$/, '').replace(/(^|\/)index$/, '')}`)
}

describe('aucun écran oublié', () => {
  it('chaque page est proposée par la recherche, ou écartée ici avec son motif', () => {
    expect(staticRoutes().sort()).toEqual([...CONSOLE_PAGES.map((p) => p.to), ...NOT_SEARCHED].sort())
  })
})

describe('actions d’un appareil', () => {
  it('toutes avec les droits, sur un poste Windows en ligne', () => {
    expect(keys(machine(), ...ALL)).toEqual(['open', 'terminal', 'desktop', 'script'])
  })

  it('la fiche seule sans droit, hors ligne ou désactivé', () => {
    expect(keys(machine())).toEqual(['open'])
    expect(keys(machine({ status: 'offline' }), ...ALL)).toEqual(['open'])
    expect(keys(machine({ disabled_at: '2026-11-01T00:00:00Z' }), ...ALL)).toEqual(['open'])
  })

  it('selon le système et ce que l’agent annonce', () => {
    expect(keys(machine({ os_family: 'android' }), ...ALL)).toEqual(['open', 'desktop'])
    expect(keys(machine({ capabilities: ['terminal'] }), ...ALL)).toEqual(['open', 'terminal', 'script'])
  })

  it('chaque action ouvre une page de l’appareil', () => {
    expect(deviceActions(machine(), can(...ALL)).map((a) => a.to)).toEqual(['/devices/m1', '/devices/m1/terminal', '/devices/m1/desktop', '/devices/m1/scripts'])
  })
})

describe('raccourci', () => {
  const key = (extra: Partial<KeyboardEvent>) => ({ key: 'k', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...extra })

  it('Ctrl+K ou ⌘K, ni Alt Gr ni Maj', () => {
    expect(isSearchShortcut(key({ ctrlKey: true }))).toBe(true)
    expect(isSearchShortcut(key({ metaKey: true, key: 'K' }))).toBe(true)
    expect(isSearchShortcut(key({}))).toBe(false)
    expect(isSearchShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false)
    expect(isSearchShortcut(key({ ctrlKey: true, shiftKey: true }))).toBe(false)
  })

  it('clavier pris par un terminal, une prise en main ou une boîte de dialogue', () => {
    document.body.innerHTML = '<div data-keyboard-capture><textarea id="a"></textarea></div><div class="xterm"><textarea id="b"></textarea></div><div role="dialog"><input id="c"></div><input id="d">'
    const at = (id: string) => keyboardIsCaptured(document.getElementById(id))
    expect([at('a'), at('b'), at('c'), at('d')]).toEqual([true, true, true, false])
    expect(keyboardIsCaptured(window)).toBe(false)
  })
})
