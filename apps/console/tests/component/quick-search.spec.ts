// Recherche rapide (#457), dans l'application : aucun appel refusé, dernière frappe gagnante, clavier,
// focus rendu, raccourci laissé au terminal et à la prise en main, rien d'une organisation dans l'autre.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import QuickSearch from '~/components/QuickSearch.vue'

import { createFakeClient, fail, type Handler, machine, mount, ok, resetApp, settle, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { client: null as unknown, org: ref<string | null>('org00000000000000000000000000001'), navigations: [] as unknown[] }
})

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: h.org, isInstanceAdmin: { value: false }, allowed: () => false }))
mockNuxtImport('navigateTo', () => (to: unknown) => { h.navigations.push(to); return Promise.resolve() })
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) } }))

const OWNER = ['view_machines', 'run_commands', 'open_terminal', 'remote_control']
const list = (items: unknown[], extra: Record<string, unknown> = {}) => ok({ items, next_offset: null, total: items.length, ...extra })

function setup(capabilities: string[] = OWNER, routes: Record<string, Handler> = {}) {
  const fake = createFakeClient({
    'GET /me': () => ok({ capabilities, role_capabilities: capabilities }),
    'GET /machines': () => list([machine(2, { hostname: 'PC-COMPTA-02' })]),
    'GET /scripts': () => list([{ id: 's1', name: 'Vider le cache compta', description: '', shell: 'powershell' }, { id: 's2', name: 'Autre', description: '', shell: 'bash' }]),
    'GET /packages': () => list([{ id: 'p1', name: 'Compta Pro', description: '' }]),
    'GET /scheduled-tasks': () => list([{ id: 't1', name: 'Sauvegarde compta' }]),
    ...routes,
  })
  h.client = fake.client
  return fake
}

const q = <T extends HTMLElement = HTMLElement>(selector: string) => document.body.querySelector<T>(selector)
const all = (selector: string) => [...document.body.querySelectorAll<HTMLElement>(selector)]
const input = () => q<HTMLInputElement>('[data-test="quick-search-input"]')
const key = (target: Element, k: string, extra: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra })
  target.dispatchEvent(event)
  return event
}
async function type(value: string) {
  const field = input()!
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}
const selected = () => q('[role="option"][aria-selected="true"]')

async function openSearch() {
  await mount(QuickSearch, { attachTo: document.body })
  q('[data-test="quick-search-open"]')!.click()
  await waitFor(() => input() !== null)
}

beforeEach(async () => {
  await resetApp()
  h.org.value = 'org00000000000000000000000000001'
  h.navigations = []
})
afterEach(resetApp)

describe('Recherche rapide', () => {
  it('rien n’est demandé sous deux caractères, puis une requête par famille, bornée', async () => {
    const fake = setup()
    await openSearch()
    await type('c')
    await new Promise((r) => setTimeout(r, 300))
    expect(fake.calls.filter((c) => c.path !== '/me')).toEqual([])
    await type('compta')
    await waitFor(() => all('[data-test^="quick-search-group-"]').length === 4)
    expect(fake.calls.filter((c) => c.path !== '/me').map((c) => [c.path, c.options.params?.query])).toEqual([
      ['/machines', { q: 'compta', limit: 5 }],
      ['/scripts', { limit: 200 }],
      ['/packages', { limit: 200 }],
      ['/scheduled-tasks', { limit: 200 }],
    ])
    expect(document.body.textContent).toContain('Vider le cache compta')
    expect(document.body.textContent).not.toContain('Autre')
  })

  it('aucun appel que le rôle refuse', async () => {
    const fake = setup(['view_machines'])
    await openSearch()
    await type('compta')
    await waitFor(() => fake.callsTo('GET', '/scheduled-tasks').length === 1)
    await settle()
    expect(fake.callsTo('GET', '/scripts')).toEqual([])
    expect(all('[data-test="quick-search-option"]').map((o) => o.getAttribute('href'))).not.toContain(`/devices/${machine(2).id}/terminal`)
  })

  it('dernière frappe gagnante : la requête est annulée et sa réponse tardive ignorée', async () => {
    let answerFirst: (() => void) | null = null
    const signals: AbortSignal[] = []
    setup(['view_machines'], {
      'GET /machines': (options) => {
        signals.push(options.signal as AbortSignal)
        const term = (options.params as { query: { q: string } }).query.q
        if (term !== 'ancien') return list([machine(1, { hostname: 'PC-RECENT' })])
        return new Promise((resolve) => { answerFirst = () => resolve(list([machine(3, { hostname: 'PC-ANCIEN' })])) })
      },
    })
    await openSearch()
    await type('ancien')
    await waitFor(() => answerFirst !== null)
    await type('recent')
    expect(signals[0]!.aborted).toBe(true)
    await waitFor(() => document.body.textContent!.includes('PC-RECENT'))
    answerFirst!()
    await settle(10)
    expect(document.body.textContent).toContain('PC-RECENT')
    expect(document.body.textContent).not.toContain('PC-ANCIEN')
  })

  it('les listes sont lues une fois par ouverture, les appareils à chaque recherche', async () => {
    const fake = setup()
    await openSearch()
    const searched = async (term: string, times: number) => {
      await type(term)
      await waitFor(() => fake.callsTo('GET', '/machines').length === times)
      await settle()
    }
    const reads = () => ['/scripts', '/packages', '/scheduled-tasks'].map((path) => fake.callsTo('GET', path).length)
    await searched('compta', 1)
    await searched('cache', 2)
    await searched('vider', 3)
    expect(reads()).toEqual([1, 1, 1])
    expect(document.body.textContent).toContain('Vider le cache compta')
    // Fermée, la fenêtre oublie ses listes.
    key(input()!, 'Escape')
    await waitFor(() => input() === null)
    q('[data-test="quick-search-open"]')!.click()
    await waitFor(() => input() !== null)
    await searched('compta', 4)
    expect(reads()).toEqual([2, 2, 2])
  })

  it('une lecture en échec est retentée à la recherche suivante, les autres non', async () => {
    let broken = true
    const fake = setup(OWNER, {
      'GET /scripts': () => (broken ? fail(500, 'internal') : list([{ id: 's1', name: 'Vider le cache compta', description: '', shell: 'bash' }])),
    })
    await openSearch()
    await type('compta')
    await waitFor(() => q('[data-test="quick-search-group-scripts"] p') !== null)
    broken = false
    await type('cache')
    await waitFor(() => document.body.textContent!.includes('Vider le cache compta'))
    expect(fake.callsTo('GET', '/scripts')).toHaveLength(2)
    expect(fake.callsTo('GET', '/packages')).toHaveLength(1)
  })

  it('une famille en échec le dit, les autres répondent', async () => {
    setup(OWNER, { 'GET /scripts': () => fail(500, 'internal') })
    await openSearch()
    await type('compta')
    await waitFor(() => all('[data-test^="quick-search-group-"]').length === 4)
    expect(q('[data-test="quick-search-group-scripts"] p')?.textContent).toBeTruthy()
    expect(document.body.textContent).toContain('Compta Pro')
  })

  it('au-delà des bornes : cinq résultats, un lien vers la suite, et la liste coupée est annoncée', async () => {
    const scripts = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, name: `compta ${i}`, description: '', shell: 'bash' }))
    setup(['run_commands'], { 'GET /scripts': () => ok({ items: scripts, next_offset: 200 }) })
    await openSearch()
    await type('compta')
    await waitFor(() => q('[data-test="quick-search-partial"]') !== null)
    const group = all('[data-test="quick-search-group-scripts"] [role="option"]')
    expect(group).toHaveLength(6)
    expect(group.at(-1)!.getAttribute('href')).toBe('/scripts?q=compta')
    expect(q('[data-test="quick-search-status"]')!.textContent).toBe('5 résultats')
  })

  it('clavier : flèches entre résultats et actions, Entrée ouvre la page choisie', async () => {
    setup()
    await openSearch()
    await type('compta')
    await waitFor(() => all('[data-test^="quick-search-group-"]').length === 4)
    await settle()
    const base = `/devices/${machine(2).id}`
    expect(selected()?.getAttribute('href')).toBe(base)
    expect(input()!.getAttribute('aria-activedescendant')).toBe(selected()!.id)
    input()!.setSelectionRange(6, 6)
    key(input()!, 'ArrowRight')
    await settle()
    expect(selected()?.getAttribute('href')).toBe(`${base}/terminal`)
    key(input()!, 'ArrowDown')
    await settle()
    expect(selected()?.textContent).toContain('Vider le cache compta')
    key(input()!, 'ArrowUp')
    await settle()
    expect(selected()?.getAttribute('href')).toBe(base)
    key(input()!, 'ArrowRight')
    await settle()
    key(input()!, 'Enter')
    await waitFor(() => h.navigations.length === 1)
    expect(h.navigations).toEqual([`${base}/terminal`])
    await waitFor(() => input() === null)
  })

  it('les pages sont trouvées par leur titre, selon les droits', async () => {
    setup(['view_machines'])
    await openSearch()
    await type('fenêtres')
    await waitFor(() => q('[data-test="quick-search-group-pages"]') !== null)
    expect(all('[data-test="quick-search-group-pages"] [role="option"]').map((o) => o.getAttribute('href'))).toEqual(['/maintenance-windows'])
    await type('bibliothèque')
    expect(q('[data-test="quick-search-group-pages"]')).toBeNull()
  })

  it('Ctrl+K ouvre et annonce, Échap ferme et rend le focus à l’élément de départ', async () => {
    setup()
    await mount(QuickSearch, { attachTo: document.body })
    const start = document.body.appendChild(document.createElement('input'))
    start.focus()
    expect(key(start, 'k', { ctrlKey: true }).defaultPrevented).toBe(true)
    await waitFor(() => input() !== null && document.activeElement === input())
    expect(q('[data-test="quick-search-status"]')!.textContent).toBe('Saisissez au moins 2 caractères.')
    key(input()!, 'Escape')
    await waitFor(() => input() === null)
    await waitFor(() => document.activeElement === start)
    start.remove()
  })

  it.each([
    ['un terminal', '<div data-keyboard-capture><textarea></textarea></div>'],
    ['une prise en main', '<canvas data-keyboard-capture tabindex="0"></canvas>'],
  ])('le raccourci est laissé à %s qui a le clavier', async (_name, html) => {
    setup()
    await mount(QuickSearch, { attachTo: document.body })
    const host = document.body.appendChild(document.createElement('div'))
    host.innerHTML = html
    const target = host.querySelector<HTMLElement>('textarea, canvas')!
    target.focus()
    expect(key(target, 'k', { ctrlKey: true }).defaultPrevented).toBe(false)
    expect(key(target, 'k', { metaKey: true }).defaultPrevented).toBe(false)
    await settle()
    expect(input()).toBeNull()
    host.remove()
  })

  it('le terminal et la prise en main de la console portent la marque « clavier pris »', () => {
    const source = (name: string) => readFileSync(`${process.cwd()}/app/components/${name}.vue`, 'utf8')
    expect(source('TerminalView')).toMatch(/data-keyboard-capture data-test="terminal-host"/)
    expect(source('DesktopView')).toMatch(/data-keyboard-capture\s+data-test="desktop-canvas"/)
  })

  it('la coque la remonte à chaque organisation : rien n’en reste', () => {
    const layout = readFileSync(`${process.cwd()}/app/layouts/default.vue`, 'utf8')
    expect(layout).toContain('<SessionScopeBoundary :key="screenKey"><QuickSearch /></SessionScopeBoundary>')
  })
})
