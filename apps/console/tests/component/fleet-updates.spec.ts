// « Correctifs du parc » (#450) : un relevé ancien, en échec ou jamais fait ne passe jamais pour « à
// jour » ; filtres dans l'adresse ; aucune création de déploiement avec des correctifs choisis.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { toRaw } from 'vue'

import { useRouter } from '#imports'
import FleetUpdatesPage from '~/pages/devices/updates.vue'

import { createFakeClient, GROUP_A, GROUPS, mount, ok, resetApp, settle, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    client: null as unknown,
    // Un `ref`, comme le vrai composable : le gabarit le déplie pour décider du refus.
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

const UPDATE = {
  update_id: 'cumul-x64', title: 'Mise à jour cumulative', kb_article_ids: ['5048667'], severity: 'critical',
  reboot_required: true, min_revision: 200, max_revision: 201, machine_count: 1,
}
const DEVICE = {
  machine_id: '0b6f2a52-6a0e-4c43-9a83-1f1a4d0c0001', hostname: 'PC-0001', group_id: GROUP_A, scan_status: 'never',
  collected_at: null, last_failure_at: null, last_failure_code: null, pending_count: null,
}
const summary = (never: number) => ({ machines: 3, never, failed: 0, stale: 0 })

function serve(options: { updates?: unknown[], never?: number } = {}) {
  const items = options.updates ?? [UPDATE]
  return createFakeClient({
    'GET /groups': () => ok({ items: GROUPS, next_offset: null }),
    'GET /windows-updates': () => ok({ items, total: items.length, next_offset: null, summary: summary(options.never ?? 1) }),
    'GET /windows-updates/machines': () => ok({ items: [DEVICE], total: 1, next_offset: null, summary: summary(options.never ?? 1) }),
    'GET /windows-updates/{update_id}/machines': () => ok({ items: [DEVICE], total: 1, next_offset: null }),
  })
}

beforeEach(async () => {
  h.capabilities.value = ['view_machines', 'install_patches', 'manage_packages']
  await resetApp()
})
afterEach(async () => {
  await resetApp()
})

describe('Correctifs du parc', () => {
  it('liste les correctifs, signale les relevés manquants et déplie les appareils vers leur fiche', async () => {
    const api = serve()
    h.client = api.client
    const w = await mount(FleetUpdatesPage, { route: '/devices/updates' })
    await waitFor(() => w.findAll('[data-test="update-row"]').length === 1)
    expect(w.text()).toContain('KB5048667')
    expect(w.get('[data-test="revisions"]').text()).toContain('200')
    expect(w.get('[data-test="outdated"]').text()).toContain('1 appareil sur 3')
    await w.get('[data-test="show-devices"]').trigger('click')
    await waitFor(() => w.findAll('[data-test="update-device"]').length === 1)
    expect(w.get('[data-test="update-device"] a').attributes('href')).toBe(`/devices/${DEVICE.machine_id}/updates`)
    expect(w.get('[data-test="update-device"] [data-test="scan-status"]').text()).toBe('Jamais relevé')
    // L'installation vise tous les correctifs des appareils : c'est écrit avant le clic.
    expect(w.get('[data-test="install-warning"]').text()).toContain('Tous les correctifs en attente')
    expect(w.get('[data-test="install"]').attributes('href')).toContain('kind=updates')
  })

  it('sans le droit d’installer : aucun lien vers un déploiement', async () => {
    h.capabilities.value = ['view_machines']
    h.client = serve().client
    const w = await mount(FleetUpdatesPage, { route: '/devices/updates' })
    await waitFor(() => w.findAll('[data-test="update-row"]').length === 1)
    await w.get('[data-test="show-devices"]').trigger('click')
    await waitFor(() => w.findAll('[data-test="update-device"]').length === 1)
    expect(w.html()).not.toContain('/deployments/new')
  })

  it('« Voir les appareils » ne montre que les appareils sans relevé récent', async () => {
    const api = serve()
    h.client = api.client
    const w = await mount(FleetUpdatesPage, { route: '/devices/updates' })
    await waitFor(() => w.find('[data-test="see-outdated"]').exists())
    await w.get('[data-test="see-outdated"]').trigger('click')
    await waitFor(() => api.callsTo('GET', '/windows-updates/machines').length === 1)
    expect(api.callsTo('GET', '/windows-updates/machines')[0]?.options.params?.query).toEqual({ outdated: true, limit: 25, offset: 0 })
  })

  it.each([
    [1, '/devices/updates', 'sur les 2 appareils relevés récemment'],
    [3, '/devices/updates', 'Aucun relevé encore'],
    [1, '/devices/updates?q=rien', 'Aucun résultat pour ces filtres'],
  ])('états vides distincts (%i jamais relevé, %s), jamais « à jour »', async (never, route, text) => {
    h.client = serve({ updates: [], never }).client
    const w = await mount(FleetUpdatesPage, { route })
    await waitFor(() => w.find('[data-test="empty"]').exists())
    expect(w.get('[data-test="empty"]').text()).toContain(text)
    expect(w.text()).not.toContain('à jour')
    expect(w.find('[data-test="clear-filters"]').exists()).toBe(route.includes('?'))
  })

  it('vue par appareil et filtres lus dans l’adresse ; jamais relevé n’affiche pas « 0 »', async () => {
    const api = serve()
    h.client = api.client
    const w = await mount(FleetUpdatesPage, { route: `/devices/updates?view=devices&severity=critical&group=${GROUP_A}&q=kb5&page=2` })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 1)
    expect(api.callsTo('GET', '/windows-updates/machines')[0]?.options.params?.query)
      .toEqual({ q: 'kb5', severity: 'critical', group_id: GROUP_A, limit: 25, offset: 25 })
    expect(w.get('[data-test="pending-count"]').text()).toBe('—')
    // Changer un filtre revient à la première page, dans l'adresse.
    await w.get('[data-test="filter-severity"]').setValue('low')
    await waitFor(() => useRouter().currentRoute.value.query.severity === 'low')
    expect(useRouter().currentRoute.value.query.page).toBeUndefined()
  })

  it('page au-delà de la dernière : retour à la dernière, jamais « aucun correctif »', async () => {
    const api = createFakeClient({
      'GET /groups': () => ok({ items: GROUPS, next_offset: null }),
      'GET /windows-updates': ({ params }: { params?: { query?: { offset?: number } } }) =>
        ok({ items: params?.query?.offset ? [] : [UPDATE], total: 1, next_offset: null, summary: summary(0) }),
    })
    h.client = api.client
    const w = await mount(FleetUpdatesPage, { route: '/devices/updates?page=9' })
    await waitFor(() => w.findAll('[data-test="update-row"]').length === 1)
    expect(useRouter().currentRoute.value.query.page).toBeUndefined()
    expect(w.find('[data-test="empty"]').exists()).toBe(false)
  })

  it('au-delà de 500 appareils affichés, la coupe du déploiement est écrite', async () => {
    const many = Array.from({ length: 501 }, (_, i) => ({ ...DEVICE, machine_id: `m-${i}`, hostname: `PC-${i}` }))
    const api = serve()
    api.routes['GET /windows-updates/{update_id}/machines'] = () => ok({ items: many, total: 501, next_offset: null })
    h.client = api.client
    const w = await mount(FleetUpdatesPage, { route: '/devices/updates' })
    await waitFor(() => w.findAll('[data-test="update-row"]').length === 1)
    await w.get('[data-test="show-devices"]').trigger('click')
    await waitFor(() => w.find('[data-test="install-truncated"]').exists())
    expect(w.get('[data-test="install-truncated"]').text()).toContain('500')
  })

  it('« Voir tous », replié, déplié puis redemandé avant la réponse : pas de boucle sans attente (#465)', async () => {
    const page = (next_offset: number | null) => ok({ items: [DEVICE], total: 3, next_offset })
    const held: (() => void)[] = []
    const api = serve()
    api.routes['GET /windows-updates/{update_id}/machines'] = ({ params }: { params?: { query?: { limit?: number } } }) =>
      params?.query?.limit === 200 ? new Promise((r) => { held.push(() => r(page(null))) }) : page(1)
    h.client = api.client
    const w = await mount(FleetUpdatesPage, { route: '/devices/updates' })
    await waitFor(() => w.findAll('[data-test="update-row"]').length === 1)
    const show = () => w.get('[data-test="show-devices"]').trigger('click')
    const all = async () => {
      await waitFor(() => w.find('[data-test="all-devices"]').exists())
      await w.get('[data-test="all-devices"]').trigger('click')
    }
    await show()
    await all()
    await show()
    await show()
    await all()
    // Compte les passages de la boucle et la coupe : sans le correctif, l'essai échoue au lieu de se figer.
    const opened = (w.vm.$ as unknown as { setupState: { opened: Record<string, object> } }).setupState.opened
    const entry = toRaw(opened[UPDATE.update_id] as { pending: boolean })
    let pending = entry.pending
    let reads = 0
    Object.defineProperty(entry, 'pending', {
      configurable: true,
      get: () => {
        if (++reads > 1000) throw new Error('boucle sans attente')
        return pending
      },
      set: (value: boolean) => { pending = value },
    })
    held[0]?.()
    await settle()
    expect(reads).toBeLessThan(100)
    held[1]?.()
    await waitFor(() => w.findAll('[data-test="update-device"]').length === 2)
  })

  it('sans le droit de voir les appareils : ni liste ni export', async () => {
    h.capabilities.value = []
    h.client = serve().client
    const w = await mount(FleetUpdatesPage, { route: '/devices/updates' })
    await waitFor(() => w.find('[data-test="forbidden"]').exists())
    expect(w.find('[data-test="export"]').exists()).toBe(false)
    expect(w.find('[data-test="update-row"]').exists()).toBe(false)
  })
})
