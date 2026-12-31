// « Logiciels du parc » (#451) : une ligne par logiciel, recherche sur une partie du nom, anciens
// liens, et jamais « n'a pas » pour un appareil sans inventaire récent.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useRouter } from '#imports'
import SoftwareDetailPage from '~/pages/devices/software/detail.vue'
import CatalogPage from '~/pages/devices/software/index.vue'

import { createFakeClient, fail, settle, GROUP_A, GROUPS, mount, ok, resetApp, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    client: null as unknown,
    meStatus: ref('success'),
    capabilities: ref<string[]>([]),
    org: ref<string | null>('org00000000000000000000000000001'),
  }
})

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useRmmMe', () => () => ({
  me: null,
  status: h.meStatus,
  can: (c: string) => h.capabilities.value.includes(c),
  reload: async () => {},
  ready: async () => {},
}))
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: h.org, allowed: () => true }))

vi.mock('~/utils/auth-client', () => ({
  authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) },
}))

const FIREFOX = { name: 'Firefox', publisher: 'Mozilla', version_count: 2, machine_count: 3 }
const DEVICE = { machine_id: '0b6f2a52-6a0e-4c43-9a83-1f1a4d0c0001', hostname: 'PC-0001', group_id: GROUP_A, inventory_at: '2026-12-29T08:00:00Z', versions: ['1.0', null] }
const coverage = (never: number, stale = 0) => ({ machines: 3, never, stale })

function serve(options: { items?: unknown[], never?: number, stale?: number } = {}) {
  const items = options.items ?? [FIREFOX]
  const c = coverage(options.never ?? 1, options.stale ?? 2)
  return createFakeClient({
    'GET /groups': () => ok({ items: GROUPS, next_offset: null }),
    'GET /software/catalog': () => ok({ items, total: items.length, next_offset: null, coverage: c }),
    'GET /software/outdated-machines': () => ok({ items: [{ ...DEVICE, inventory_at: null, versions: [] }], total: 1, next_offset: null }),
    'GET /software/versions': () => ok({ software: FIREFOX, items: [{ version: '1.0', machine_count: 2 }, { version: null, machine_count: 1 }], total: 2, next_offset: null, coverage: c }),
    'GET /software/machines': () => ok({ items: [DEVICE], total: 1, next_offset: null }),
  })
}

const query = (api: ReturnType<typeof serve>, path: string) => api.callsTo('GET', path).at(-1)?.options.params?.query

beforeEach(async () => {
  h.capabilities.value = ['view_machines']
  await resetApp()
})
afterEach(async () => {
  await resetApp()
})

describe('Catalogue des logiciels du parc', () => {
  it('une ligne par logiciel, éditeur dessous, lien vers sa page, bandeau de couverture', async () => {
    const api = serve()
    h.client = api.client
    const w = await mount(CatalogPage, { route: '/devices/software' })
    await waitFor(() => w.findAll('[data-test="software-row"]').length === 1)
    expect(w.get('[data-test="publisher"]').text()).toBe('Mozilla')
    expect(w.get('[data-test="version-count"]').text()).toBe('2')
    expect(w.get('[data-test="machine-count"]').text()).toBe('3')
    expect(w.get('[data-test="software-row"] a').attributes('href')).toBe('/devices/software/detail?name=Firefox')
    expect(w.get('[data-test="outdated"]').text()).toContain('3 appareils sans inventaire récent')
    expect(query(api, '/software/catalog')).toEqual({ limit: 25, offset: 0 })
  })

  it('cherche sur une partie du nom, la recherche dans l’adresse', async () => {
    const api = serve()
    h.client = api.client
    const w = await mount(CatalogPage, { route: '/devices/software?q=fire&page=1' })
    await waitFor(() => w.findAll('[data-test="software-row"]').length === 1)
    expect(query(api, '/software/catalog')).toEqual({ q: 'fire', limit: 25, offset: 0 })
    await w.get('[data-test="search"]').setValue('zip')
    await waitFor(() => useRouter().currentRoute.value.query.q === 'zip')
  })

  it('une adresse en retard ne réécrit pas le champ ; une adresse venue d’ailleurs, si', async () => {
    h.client = serve().client
    const w = await mount(CatalogPage, { route: '/devices/software' })
    await waitFor(() => w.findAll('[data-test="software-row"]').length === 1)
    const router = useRouter()
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
    // L'adresse arrive après la frappe suivante.
    const release = router.beforeEach(async () => { await pause(200) })
    const field = w.get('[data-test="search"]')
    const value = () => (field.element as HTMLInputElement).value
    try {
      await field.setValue('fi')
      await pause(350)
      await field.setValue('fire')
      await waitFor(() => router.currentRoute.value.query.q === 'fi')
      await pause(0)
      expect(value()).toBe('fire')
      await waitFor(() => router.currentRoute.value.query.q === 'fire')

      await router.replace({ path: '/devices/software', query: { q: 'zip' } })
      await waitFor(() => value() === 'zip')
    } finally {
      release()
    }
  })

  it('le bandeau ouvre la liste des appareils sans inventaire récent', async () => {
    const api = serve()
    h.client = api.client
    const w = await mount(CatalogPage, { route: '/devices/software' })
    await waitFor(() => w.find('[data-test="see-outdated"]').exists())
    await w.get('[data-test="see-outdated"]').trigger('click')
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 1)
    expect(useRouter().currentRoute.value.query.inventory).toBe('outdated')
    expect(w.get('[data-test="device-row"]').text()).toContain('aucun inventaire')
  })

  it('« Voir les appareils » puis retour à la liste : le champ de recherche est vide', async () => {
    h.client = serve().client
    const w = await mount(CatalogPage, { route: '/devices/software' })
    await waitFor(() => w.find('[data-test="see-outdated"]').exists())
    await w.get('[data-test="search"]').setValue('fire')
    await waitFor(() => useRouter().currentRoute.value.query.q === 'fire')
    await waitFor(() => w.find('[data-test="see-outdated"]').exists())
    await w.get('[data-test="see-outdated"]').trigger('click')
    await waitFor(() => w.find('[data-test="back-to-catalog"]').exists())
    await w.get('[data-test="back-to-catalog"]').trigger('click')
    await waitFor(() => w.find('[data-test="search"]').exists())
    expect((w.get('[data-test="search"]').element as HTMLInputElement).value).toBe('')
  })

  it.each([
    [3, '/devices/software', 'Aucun inventaire reçu'],
    [1, '/devices/software', 'Aucun logiciel remonté'],
    [1, '/devices/software?q=rien', 'dont le nom contient'],
  ])('états vides distincts (%i jamais inventorié, %s)', async (never, route, text) => {
    h.client = serve({ items: [], never, stale: 0 }).client
    const w = await mount(CatalogPage, { route })
    await waitFor(() => w.find('[data-test="empty"]').exists())
    expect(w.get('[data-test="empty"]').text()).toContain(text)
  })

  it.each([
    ['/devices/software?name=Firefox', { name: 'Firefox' }],
    ['/devices/software?name=Firefox&version=1.0', { name: 'Firefox', version: '1.0' }],
  ])('un ancien lien %s ouvre les appareils concernés', async (route, expected) => {
    const api = serve()
    h.client = api.client
    await mount(CatalogPage, { route })
    await waitFor(() => useRouter().currentRoute.value.path === '/devices/software/detail')
    expect(useRouter().currentRoute.value.query).toEqual(expected)
    expect(api.callsTo('GET', '/software/catalog')).toHaveLength(0)
  })

  it('sans le droit de voir les appareils : ni liste ni export', async () => {
    h.capabilities.value = []
    h.client = serve().client
    const w = await mount(CatalogPage, { route: '/devices/software' })
    await waitFor(() => w.find('[data-test="forbidden"]').exists())
    expect(w.find('[data-test="software-row"]').exists()).toBe(false)
    expect(w.find('[data-test="more-actions"]').exists()).toBe(false)
  })
})

describe('Page d’un logiciel', () => {
  it('les versions puis les appareils, sans couleur ni mention « obsolète »', async () => {
    const api = serve()
    h.client = api.client
    const w = await mount(SoftwareDetailPage, { route: '/devices/software/detail?name=Firefox' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 1)
    await waitFor(() => w.findAll('[data-test="version-row"]').length === 2)
    expect(w.get('[data-test="all-versions"]').attributes('aria-pressed')).toBe('true')
    expect(w.findAll('[data-test="version-row"]')[1]?.text()).toContain('Sans version')
    expect(w.get('[data-test="device-row"]').text()).toContain('1.0, Sans version')
    expect(w.get('[data-test="outdated"]').text()).toContain('On ne sait pas')
    expect(w.text().toLowerCase()).not.toContain('obsolète')
    expect(query(api, '/software/machines')).toEqual({ name: 'Firefox', limit: 25, offset: 0 })

    await w.findAll('[data-test="version-row"]')[1]?.trigger('click')
    await waitFor(() => useRouter().currentRoute.value.query.noversion === '1')
    await waitFor(() => api.callsTo('GET', '/software/machines').length === 2)
    expect(query(api, '/software/machines')).toEqual({ name: 'Firefox', no_version: true, limit: 25, offset: 0 })
  })

  it('logiciel absent des inventaires : dit ce qu’on sait, pas que personne ne l’a', async () => {
    const api = serve()
    api.routes['GET /software/versions'] = () => ok({ software: null, items: [], total: 0, next_offset: null, coverage: coverage(1) })
    api.routes['GET /software/machines'] = () => ok({ items: [], total: 0, next_offset: null })
    h.client = api.client
    const w = await mount(SoftwareDetailPage, { route: '/devices/software/detail?name=Absent' })
    await waitFor(() => w.find('[data-test="unknown"]').exists())
    expect(w.get('[data-test="unknown"]').text()).toContain('Aucun inventaire du parc ne mentionne')
  })

  it('liste des appareils en échec : le dit même quand les versions arrivent ensuite, « Réessayer » la relit', async () => {
    const api = serve()
    const versions = api.routes['GET /software/versions']!
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    api.routes['GET /software/versions'] = async (options) => {
      await held
      return versions(options)
    }
    const machines = api.routes['GET /software/machines']!
    api.routes['GET /software/machines'] = () => fail(500, 'internal')
    h.client = api.client
    const w = await mount(SoftwareDetailPage, { route: '/devices/software/detail?name=Firefox' })
    await waitFor(() => api.callsTo('GET', '/software/machines').length === 1)
    await settle()
    release()
    await waitFor(() => w.findAll('[data-test="version-row"]').length === 2)
    expect(w.find('[data-test="devices-error"]').exists()).toBe(true)
    expect(w.find('[data-test="empty"]').exists()).toBe(false)

    api.routes['GET /software/machines'] = machines
    await w.get('[data-test="devices-error"] [data-test="error-retry"]').trigger('click')
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 1)
    expect(w.find('[data-test="devices-error"]').exists()).toBe(false)
  })
})
