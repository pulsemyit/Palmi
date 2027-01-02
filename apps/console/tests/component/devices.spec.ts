// Écran « Appareils » : états (chargement, vide, erreur), filtres côté serveur, sélection dans l'URL,
// actions masquées selon les capacités de /me, et le critère 5 du lot 1 (100 machines < 2 s).
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h as hyper } from 'vue'

import { useRouter } from '#imports'
import { watchHelpRequests } from '~/composables/useHelpRequests'
import DevicesPage from '~/pages/devices/index.vue'

import { createFakeClient, fail, GROUP_A, GROUPS, machine, mount, ok, resetApp, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    client: null as unknown,
    capabilities: ref<string[]>([]),
    meStatus: ref('success'),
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

function fleet(n: number) {
  return Array.from({ length: n }, (_, i) => machine(i + 1))
}

/** API simulée : filtre réellement le parc selon `q` et `status`, comme le serveur. */
function serve(all: ReturnType<typeof fleet>) {
  return createFakeClient({
    'GET /groups': () => ok({ items: GROUPS, next_offset: null }),
    'GET /machines': (opts) => {
      const q = ((opts.params as { query: Record<string, unknown> }).query ?? {}) as Record<string, string | number | undefined>
      let rows = all
      if (q.q) rows = rows.filter((m) => m.hostname.toLowerCase().includes(String(q.q).toLowerCase()))
      if (q.status) rows = rows.filter((m) => m.status === q.status)
      if (q.help_requested) rows = rows.filter((m) => 'help_request' in m && m.help_request)
      const offset = Number(q.offset ?? 0)
      const limit = Number(q.limit ?? 50)
      const items = rows.slice(offset, offset + limit)
      return ok({ items, total: rows.length, next_offset: offset + limit < rows.length ? offset + limit : null })
    },
  })
}

beforeEach(async () => {
  h.capabilities.value = ['view_machines', 'manage_machines', 'manage_enrollment']
  await resetApp()
})
afterEach(async () => {
  await resetApp()
})

describe('Appareils', () => {
  it('affiche la page courante, les compteurs et la pagination', async () => {
    const api = serve(fleet(30))
    h.client = api.client
    const w = await mount(DevicesPage, { route: '/devices' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 25)
    expect(w.text()).toContain('PC-0001')
    expect(w.text()).toContain('Siège — Lyon')
    expect(w.get('[data-test="page-label"]').text()).toBe('1–25 sur 30 appareils')
    expect(w.get('[data-test="status-online"]').text()).toContain('15')
    expect(w.get('[data-test="status-offline"]').text()).toContain('15')
  })

  it('filtres de nettoyage (#452) : envoyés à l’API, en étiquettes retirables, avec le volume et la date', async () => {
    const volume = { mount_point: 'C:', total_bytes: 1000, free_bytes: 20 }
    const api = serve([machine(1, { inventory_at: '2026-11-20T10:00:00Z', inventory_summary: { model: 'Modèle', serial_number: 'SN', fullest_volume: volume } })])
    h.client = api.client
    const w = await mount(DevicesPage, { route: '/devices?not_seen=30&disk_free=5&stale=1' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 1)
    const queries = api.calls.filter((c) => c.path === '/machines').map((c) => (c.options.params as { query: Record<string, unknown> }).query)
    // La liste et les trois compteurs.
    expect(queries).toHaveLength(4)
    for (const q of queries) expect(q).toMatchObject({ not_seen_days: 30, disk_free_below: 5, stale_inventory: true })
    expect(w.findAll('[data-test="filter-chips"] button').map((b) => b.attributes('data-chip'))).toEqual(['notSeen', 'diskFree', 'stale'])
    expect(w.get('[data-test="filters-toggle"]').text()).toContain('(3)')
    const line = w.get('[data-test="device-subline"]').text()
    expect(line).toContain('C:')
    expect(line).toContain('inventaire du 20')

    await w.get('[data-chip="diskFree"]').trigger('click')
    await waitFor(() => !useRouter().currentRoute.value.query.disk_free)
    expect(useRouter().currentRoute.value.query).toMatchObject({ not_seen: '30', stale: '1' })
    await w.get('[data-test="filter-disk"]').setValue('10')
    await waitFor(() => useRouter().currentRoute.value.query.disk_free === '10')
  })

  it('à toutes les largeurs, la recherche et l’état restent visibles ; le reste est dans « Filtres », panneau ancré (#125)', async () => {
    const api = serve(fleet(3))
    h.client = api.client
    const w = await mount(DevicesPage, { route: '/devices' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 3)
    const panel = w.get('[data-test="filters-panel"]')
    // Un seul modèle : fermé à toutes les largeurs ; ancré sous le bouton au bureau, feuille du bas au téléphone.
    expect(panel.classes()).toEqual(expect.arrayContaining(['hidden', 'sm:absolute', 'sm:top-full', 'max-sm:fixed', 'max-sm:bottom-0']))
    expect(panel.attributes('role')).toBe('dialog')
    for (const test of ['filter-help', 'filter-os', 'filter-group', 'filter-version', 'filter-disabled']) {
      expect(panel.find(`[data-test="${test}"]`).exists(), test).toBe(true)
    }
    for (const test of ['search', 'status-online', 'view-grid']) expect(panel.find(`[data-test="${test}"]`).exists(), test).toBe(false)
    const toggle = w.get('[data-test="filters-toggle"]')
    expect(toggle.classes().join(' ')).not.toMatch(/sm:hidden/)
    expect(toggle.attributes('aria-controls')).toBe(panel.attributes('id'))
    expect(toggle.text()).toBe('Filtres')
    await toggle.trigger('click')
    expect(toggle.attributes('aria-expanded')).toBe('true')
    expect(panel.classes()).not.toContain('hidden')
    // Échap referme le panneau.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await waitFor(() => panel.classes().includes('hidden'))
    // Point 15 : le filtre de version s'intitule « Version » ; son nom accessible reste explicite.
    expect(w.get('[data-test="filter-version"]').attributes('placeholder')).toBe('Version')
    expect(w.get('[data-test="filter-version"]').attributes('aria-label')).toBe('Version de l’agent')
    // Un filtre posé est compté sur le bouton.
    await w.get('[data-test="filter-disabled"]').setValue(true)
    await waitFor(() => w.get('[data-test="filters-toggle"]').text() === 'Filtres (1)')
  })

  it('à toutes les largeurs : chaque filtre posé en étiquette retirable, et bandeau des demandes d’aide en attente (#125)', async () => {
    const all = fleet(3)
    all[1] = machine(2, { help_request: { id: 'h1', requested_at: new Date(Date.now() - 5 * 60_000).toISOString(), origin: 'home', message: null } })
    h.client = serve(all).client
    const w = await mount(DevicesPage, { route: '/devices?os=windows&disabled=1' })
    await waitFor(() => w.findAll('[data-chip]').length === 2)
    const chips = w.get('[data-test="filter-chips"]')
    expect(chips.classes()).not.toContain('sm:hidden')
    expect(chips.element.closest('.sm\\:hidden')).toBeNull()
    expect(w.findAll('[data-chip]').map((c) => c.text())).toEqual(['Windows', 'Inclure les désactivés'])
    // Bandeau visible tant que le filtre n'est pas posé ; un clic l'applique.
    await waitFor(() => w.find('[data-test="help-banner"]').exists())
    const banner = w.get('[data-test="help-banner"]')
    // Au bureau aussi (#125, arbitrage de la designeuse : mêmes fonctions à toutes les largeurs).
    expect(banner.classes()).not.toContain('sm:hidden')
    expect(banner.text()).toContain('1 demande d’aide')
    await banner.trigger('click')
    await waitFor(() => useRouter().currentRoute.value.query.help === '1')
    await waitFor(() => !w.find('[data-test="help-banner"]').exists())
    // Retirer une étiquette retire son filtre.
    await w.get('[data-chip="os"]').trigger('click')
    await waitFor(() => useRouter().currentRoute.value.query.os === undefined)
  })

  it('« ⋯ » de l’en-tête : le menu commun, entrées en données', async () => {
    h.client = serve(fleet(2)).client
    const w = await mount(DevicesPage, { route: '/devices' })
    await waitFor(() => w.find('[data-test="more-actions"]').exists())
    const menu = w.findComponent({ name: 'RmmMoreMenu' })
    const labels = (menu.props('items') as { label: string }[]).map((i) => i.label)
    expect(labels).toEqual(['Fin de support Windows', 'Jetons d’enrôlement', 'Exporter'])
  })

  it('état vide filtré, et erreur avec « Réessayer »', async () => {
    const api = serve([])
    h.client = api.client
    const w = await mount(DevicesPage, { route: '/devices?q=inconnu' })
    await waitFor(() => w.find('[data-test="empty"]').exists())
    expect(w.get('[data-test="empty"]').text()).toBe('Aucun appareil ne correspond à ces filtres.')

    api.routes['GET /machines'] = () => fail(500, 'internal')
    const w2 = await mount(DevicesPage, { route: '/devices?status=offline' })
    await waitFor(() => w2.find('[data-test="load-error"]').exists())
    expect(w2.get('[data-test="load-error"]').text()).toContain('Erreur interne du serveur.')
  })

  it('le filtre d’état est appliqué par le serveur', async () => {
    const api = serve(fleet(10))
    h.client = api.client
    const w = await mount(DevicesPage, { route: '/devices' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 10)
    await w.get('[data-test="status-online"]').trigger('click')
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 5)
    // Page, compteurs en ligne et hors ligne, compteur des demandes d'aide : la page est la 4e avant la fin.
    const last = api.callsTo('GET', '/machines').at(-4)
    expect(last?.options.params?.query).toMatchObject({ status: 'online', limit: 25, offset: 0 })
  })

  it('lot 13 : pastille « Demande d’aide », compteur et filtre appliqué par le serveur', async () => {
    const all = fleet(6)
    all[2] = machine(3, { help_request: { id: 'h1', requested_at: new Date(Date.now() - 5 * 60_000).toISOString(), origin: 'home', message: null } })
    const api = serve(all)
    h.client = api.client
    const w = await mount(DevicesPage, { route: '/devices' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 6)
    const badges = w.findAll('[data-test="help-badge"]')
    expect(badges).toHaveLength(1)
    expect(badges[0]?.text()).toBe('Demande d’aide')
    expect(badges[0]?.attributes('title')).toBe('L’utilisateur a demandé de l’aide il y a 5 minutes')
    expect(w.get('[data-test="help-count"]').text()).toBe('1')
    await w.get('[data-test="filter-help"]').trigger('click')
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 1)
    expect(w.get('[data-test="filter-help"]').attributes('aria-pressed')).toBe('true')
    expect(api.callsTo('GET', '/machines').at(-4)?.options.params?.query).toMatchObject({ help_requested: true, limit: 25, offset: 0 })
  })

  it('lot 1 critère 5 : 100 machines s’affichent puis se filtrent en moins de 2 s', async () => {
    const api = serve(fleet(100))
    h.client = api.client
    const start = performance.now()
    const w = await mount(DevicesPage, { route: '/devices' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 25)
    const search = w.get('[data-test="search"]')
    await search.setValue('PC-009')
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 10)
    expect(performance.now() - start).toBeLessThan(2000)
    expect(w.get('[data-test="page-label"]').text()).toBe('1–10 sur 10 appareils')
  })

  it('la sélection multiple vit dans l’URL (?selected=)', async () => {
    const api = serve(fleet(3))
    h.client = api.client
    const w = await mount(DevicesPage, { route: '/devices' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 3)
    await w.get('[data-test="select-page"]').trigger('click')
    await waitFor(() => w.find('[data-test="selection-bar"]').exists())
    const router = useRouter()
    expect(String(router.currentRoute.value.query.selected).split(',')).toHaveLength(3)
    expect(w.get('[data-test="selection-bar"]').text()).toContain('3 appareils sélectionnés')
    await w.get('[data-test="clear-selection"]').trigger('click')
    await waitFor(() => !w.find('[data-test="selection-bar"]').exists())
  })

  it('masque les actions que le rôle ne permet pas', async () => {
    h.capabilities.value = ['view_machines']
    const api = serve(fleet(2))
    h.client = api.client
    const w = await mount(DevicesPage, { route: `/devices?group=${GROUP_A}&selected=${machine(1).id}` })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 2)
    expect(w.find('[data-test="add-device"]').exists()).toBe(false)
    expect(w.find('[data-test="bulk-move"]').exists()).toBe(false)
    expect(w.find('[data-test="bulk-tags"]').exists()).toBe(false)
    expect(w.find('[data-test="edit-group"]').exists()).toBe(false)
    expect(w.find('[data-test="bulk-run"]').exists()).toBe(false)

    h.capabilities.value = ['view_machines', 'manage_machines', 'manage_enrollment', 'run_commands']
    await waitFor(() => w.find('[data-test="add-device"]').exists())
    expect(w.find('[data-test="bulk-move"]').exists()).toBe(true)
    // La sélection passe à l'écran d'exécution (autre tâche) par `?machines=`.
    expect(w.get('[data-test="bulk-run"]').attributes('href')).toBe(`/executions/new?machines=${machine(1).id}`)
  })
})

describe('Appareils : changements rapprochés (#465)', () => {
  const query = () => useRouter().currentRoute.value.query
  const pause = () => new Promise((r) => setTimeout(r, 400))

  async function open(route = '/devices') {
    h.client = serve(fleet(4)).client
    const w = await mount(DevicesPage, { route })
    await waitFor(() => w.findAll('[data-test="device-row"]').length > 0)
    const boxes = () => w.findAll('[data-test="device-row"] [role="checkbox"]').map((b) => b.element as HTMLButtonElement)
    const field = () => (w.get('[data-test="search"]').element as HTMLInputElement).value
    return { w, boxes, field }
  }

  it('deux cases cochées coup sur coup restent toutes les deux', async () => {
    const { boxes } = await open()
    const [first, second] = boxes()
    first?.click()
    second?.click()
    await pause()
    expect(String(query().selected).split(',')).toEqual([machine(1).id, machine(2).id])
  })

  it('une case cochée puis un filtre changé aussitôt : les deux sont gardés', async () => {
    const { w, boxes } = await open()
    boxes()[1]?.click()
    ;(w.get('[data-test="status-online"]').element as HTMLButtonElement).click()
    await pause()
    expect(query()).toMatchObject({ status: 'online', selected: machine(2).id })
  })

  it('une frappe pendant un changement de filtre reste dans la recherche et dans l’adresse', async () => {
    const { w, field } = await open()
    await w.get('[data-test="search"]').setValue('PC-000')
    await w.get('[data-test="status-online"]').trigger('click')
    await pause()
    expect(field()).toBe('PC-000')
    expect(query()).toMatchObject({ q: 'PC-000', status: 'online' })
  })

  it('une frappe pendant que la recherche précédente arrive dans l’adresse n’est pas effacée', async () => {
    const { w, field } = await open()
    let release = () => {}
    let held = false
    const unguard = useRouter().beforeEach(async (to) => {
      if (to.query.q !== 'PC') return
      held = true
      await new Promise<void>((r) => { release = r })
    })
    try {
      await w.get('[data-test="search"]').setValue('PC')
      await waitFor(() => held)
      await w.get('[data-test="search"]').setValue('PC-0001')
      release()
      await pause()
    } finally {
      unguard()
    }
    expect(field()).toBe('PC-0001')
    expect(query().q).toBe('PC-0001')
  })

  it('lien partagé et bouton Précédent : les champs et la sélection suivent l’adresse', async () => {
    const { w, boxes, field } = await open(`/devices?q=PC-0001&version=0.1.0&selected=${machine(1).id}`)
    const version = () => (w.get('[data-test="filter-version"]').element as HTMLInputElement).value
    expect(field()).toBe('PC-0001')
    expect(version()).toBe('0.1.0')
    expect(boxes()[0]?.getAttribute('aria-checked')).toBe('true')
    await useRouter().push('/devices?q=PC-0002')
    await waitFor(() => field() === 'PC-0002' && version() === '')
    useRouter().back()
    await waitFor(() => field() === 'PC-0001' && version() === '0.1.0')
    await pause()
    expect(query()).toMatchObject({ q: 'PC-0001', version: '0.1.0', selected: machine(1).id })
  })
})

describe('compteur du menu « Appareils » (lot 13)', () => {
  const Counter = defineComponent({
    setup() {
      const { count } = watchHelpRequests()
      return () => hyper('span', { 'data-test': 'count' }, String(count.value))
    },
  })

  it('appareils dont l’utilisateur demande de l’aide, lus avec `help_requested`', async () => {
    const all = fleet(4).map((m, i) => (i < 2 ? { ...m, help_request: { id: `h${i}`, requested_at: '2026-12-01T09:00:00Z', origin: 'home', message: null } } : m))
    const api = serve(all)
    h.client = api.client
    const w = await mount(Counter)
    await waitFor(() => w.get('[data-test="count"]').text() === '2')
    expect(api.callsTo('GET', '/machines')[0]?.options.params?.query).toEqual({ help_requested: true, limit: 1 })
  })

  it('sans la capacité view_machines : rien demandé', async () => {
    h.capabilities.value = []
    const api = serve(fleet(2))
    h.client = api.client
    const w = await mount(Counter)
    await new Promise((r) => setTimeout(r, 20))
    expect(w.get('[data-test="count"]').text()).toBe('0')
    expect(api.callsTo('GET', '/machines')).toHaveLength(0)
  })
})

describe('Appareils : étiquettes et note (#458)', () => {
  const NOTE = { text: '=Ne pas éteindre\nserveur de paie', revision: 'r1', updated_by: 'u1', updated_at: '2026-12-01T10:00:00Z' }
  const TAGS = ['Paie', 'Site Nord', 'Sauvegarde', 'VIP']
  const TAG_ROUTE = 'GET /machine-tags'
  const query = () => useRouter().currentRoute.value.query

  function tagged() {
    const api = serve([machine(1, { tags: TAGS, note: NOTE }), machine(2, { tags: [] })])
    api.routes[TAG_ROUTE] = () => ok({ items: TAGS.map((name) => ({ name, machine_count: 1 })), next_offset: null })
    h.client = api.client
    return api
  }

  it('trois étiquettes au plus sur la ligne, les autres comptées', async () => {
    tagged()
    const w = await mount(DevicesPage, { route: '/devices' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 2)
    const lists = w.findAll('[data-test="tag-list"]')
    expect(lists).toHaveLength(1)
    expect(lists[0]!.findAll('li').map((li) => li.text())).toEqual(['Paie', 'Site Nord', 'Sauvegarde', '+1VIP'])
  })

  it('filtre : proposé, posé dans l’URL et pour les compteurs, retirable', async () => {
    const api = tagged()
    const w = await mount(DevicesPage, { route: '/devices' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 2)
    const field = w.get('[data-test="filter-tag"]')
    await field.trigger('focus')
    await waitFor(() => w.findAll('[data-test="filters-panel"] datalist option').some((o) => o.attributes('value') === 'Paie'))
    // Un début d'étiquette ne filtre pas encore ; une étiquette proposée, aussitôt.
    await field.setValue('Pai')
    expect(query().tag).toBeUndefined()
    await field.setValue('Paie')
    await waitFor(() => query().tag === 'Paie')
    await waitFor(() => api.callsTo('GET', '/machines').length === 8)
    for (const call of api.callsTo('GET', '/machines').slice(-4)) expect(call.options.params?.query).toMatchObject({ tag: 'Paie' })
    expect(w.get('[data-test="filters-toggle"]').text()).toContain('(1)')
    expect(w.get('[data-chip="tag"]').text()).toBe('Étiquette : Paie')
    await w.get('[data-chip="tag"]').trigger('click')
    await waitFor(() => query().tag === undefined)
    await waitFor(() => (field.element as HTMLInputElement).value === '')
  })

  it('sélection : ajoute et retire en une demande, garde la sélection si le serveur refuse', async () => {
    const api = tagged()
    let answer = () => fail(409, 'too_many_tags')
    api.routes['POST /machine-tags'] = () => answer()
    const ids = [machine(1).id, machine(2).id]
    const w = await mount(DevicesPage, { route: `/devices?selected=${ids.join(',')}` })
    await waitFor(() => w.find('[data-test="bulk-tags"]').exists())
    await w.get('[data-test="bulk-tags"]').trigger('click')
    const get = <T extends HTMLElement>(test: string) => document.body.querySelector<T>(`[data-test="${test}"]`)
    await waitFor(() => !!get('tags-add-input'))
    const type = (test: string, value: string) => {
      const input = get<HTMLInputElement>(test)!
      input.value = value
      input.dispatchEvent(new Event('input'))
      return input
    }
    const apply = () => [...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent?.trim() === 'Appliquer')!
    expect(apply().disabled).toBe(true)
    type('tags-add-input', 'Urgent').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', cancelable: true }))
    // Saisi sans être validé : pris en compte aussi.
    type('tags-remove-input', 'urgent')
    await waitFor(() => !!document.body.textContent?.includes('à ajouter et à retirer'))
    expect(apply().disabled).toBe(true)
    type('tags-remove-input', 'VIP')
    await waitFor(() => !apply().disabled)
    apply().click()
    await waitFor(() => !!document.body.textContent?.includes('au plus 20 étiquettes'))
    expect(api.callsTo('POST', '/machine-tags')[0]!.options.body).toEqual({ machine_ids: ids, add: ['Urgent'], remove: ['VIP'] })
    expect(w.find('[data-test="selection-bar"]').exists()).toBe(true)

    answer = () => ok({ changed: 2 })
    apply().click()
    await waitFor(() => !w.find('[data-test="selection-bar"]').exists())
  })

  it('export CSV : étiquettes et note, formule neutralisée', async () => {
    tagged()
    let blob: Blob | null = null
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blob = b as Blob
      return 'blob:csv'
    })
    // Sans cela, le clic mène la page simulée à `blob:csv` et les essais suivants n'ont plus d'adresse.
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const w = await mount(DevicesPage, { route: '/devices' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 2)
    const items = w.findComponent({ name: 'RmmMoreMenu' }).props('items') as { test?: string; onSelect?: () => void }[]
    items.find((i) => i.test === 'more-export')!.onSelect!()
    await waitFor(() => blob !== null)
    const text = await blob!.text()
    expect(text.split('\r\n')[0]).toMatch(/,Étiquettes,Note$/)
    expect(text).toContain(`"Paie, Site Nord, Sauvegarde, VIP","'=Ne pas éteindre\nserveur de paie"`)
    create.mockRestore()
    click.mockRestore()
  })
})

describe('Appareils : sans ce logiciel (#524)', () => {
  /** API simulée : sous le filtre, un appareil « sans » et deux « inconnus », comptés à part. */
  function without(rows = [machine(1)], unknown = 2) {
    const api = serve([machine(1), machine(2), machine(3)])
    const all = api.routes['GET /machines']!
    api.routes['GET /machines'] = (opts) => {
      const q = (opts.params as { query: Record<string, unknown> }).query
      return q.without_software ? ok({ items: rows, total: rows.length, next_offset: null, software_unknown: unknown }) : all(opts)
    }
    h.client = api.client
    return api
  }
  const queries = (api: ReturnType<typeof without>) => api.callsTo('GET', '/machines').map((c) => (c.options.params as { query: Record<string, unknown> }).query)

  it('envoyé à l’API, en étiquette retirable, les inconnus annoncés à part', async () => {
    const api = without()
    const w = await mount(DevicesPage, { route: '/devices?without=Antivirus' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 1)
    for (const q of queries(api)) expect(q).toMatchObject({ without_software: 'Antivirus' })
    const notice = w.get('[data-test="software-unknown"]')
    expect(notice.attributes('role')).toBe('status')
    expect(notice.text()).toContain('2 appareils inconnus')
    expect(notice.text()).toContain('ni dans la liste, ni dans la sélection, ni dans l’export')
    expect(w.get('[data-test="filters-toggle"]').text()).toContain('(1)')

    await w.get('[data-chip="without"]').trigger('click')
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 3)
    expect(useRouter().currentRoute.value.query.without).toBeUndefined()
    expect(w.find('[data-test="software-unknown"]').exists()).toBe(false)
  })

  it('poser le filtre vide la sélection, qui ne prend ensuite que les appareils rendus', async () => {
    without()
    const all = [1, 2, 3].map((i) => machine(i).id).join(',')
    const w = await mount(DevicesPage, { route: `/devices?selected=${all}` })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 3)
    await w.get('[data-test="filter-without"]').setValue('Antivirus')
    await waitFor(() => useRouter().currentRoute.value.query.without === 'Antivirus')
    expect(useRouter().currentRoute.value.query.selected).toBeUndefined()
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 1)
    await w.get('[data-test="select-page"]').trigger('click')
    await waitFor(() => useRouter().currentRoute.value.query.selected === machine(1).id)
  })

  it('aucun appareil « sans » : le texte le dit, et les inconnus restent annoncés', async () => {
    without([], 3)
    const w = await mount(DevicesPage, { route: '/devices?without=Antivirus' })
    await waitFor(() => w.find('[data-test="empty"]').exists())
    expect(w.get('[data-test="empty"]').text()).toContain('dont on sait qu’il n’a pas ce logiciel')
    expect(w.get('[data-test="software-unknown"]').text()).toContain('3 appareils inconnus')
  })

  it('en erreur : ni liste ni compte d’inconnus', async () => {
    const api = without()
    api.routes['GET /machines'] = () => fail(500, 'internal')
    const w = await mount(DevicesPage, { route: '/devices?without=Antivirus' })
    await waitFor(() => w.find('[data-test="load-error"]').exists())
    expect(w.find('[data-test="software-unknown"]').exists()).toBe(false)
  })

  it('export CSV : la vue filtrée seule, et le nom du fichier dit que les inconnus en sont exclus', async () => {
    const api = without()
    let blob: Blob | null = null
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blob = b as Blob
      return 'blob:csv'
    })
    let filename = ''
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      filename = this.download
    })
    const w = await mount(DevicesPage, { route: '/devices?without=Antivirus' })
    await waitFor(() => w.findAll('[data-test="device-row"]').length === 1)
    const items = w.findComponent({ name: 'RmmMoreMenu' }).props('items') as { test?: string; onSelect?: () => void }[]
    items.find((i) => i.test === 'more-export')!.onSelect!()
    await waitFor(() => blob !== null)
    expect(queries(api).at(-1)).toMatchObject({ without_software: 'Antivirus', limit: 200 })
    const lines = (await blob!.text()).split('\r\n')
    expect(lines).toHaveLength(2)
    expect(lines[1]).toContain('PC-0001')
    expect(filename).toBe('appareils-sans-logiciel-hors-inconnus.csv')
    create.mockRestore()
    click.mockRestore()
  })
})
