// « Fin de support Windows » (#522) : dates et sources visibles, horloge fixe, lecture incomplète, états
// vide, chargement, erreur et refus. Aucune autre opération que la liste des appareils.
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import EndOfSupportPage from '~/pages/devices/end-of-support.vue'

import { createFakeClient, fail, GROUPS, machine, mount, ok, resetApp, settle, waitFor, type Handler } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { client: null as unknown, meStatus: ref('success'), capabilities: ref<string[]>([]), org: ref('org00000000000000000000000000001') }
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

const SERVER = machine(1, { hostname: 'SRV-01', os_name: 'Windows Server 2016 Standard', os_version: '1607', os_build: '14393.9784' })
const PRO = machine(2, { os_name: 'Windows 11 Pro', os_version: '24H2', os_build: '26100.1' })
const ENTERPRISE = machine(3, { os_name: 'Windows 11 Enterprise', os_version: '24H2', os_build: '26100.1' })
const OTHER = machine(4, { os_name: 'Windows Server Datacenter', os_version: '23H2', os_build: '25398.1' })

function serve(devices: Handler) {
  const api = createFakeClient({ 'GET /groups': () => ok({ items: GROUPS, next_offset: null }), 'GET /machines': devices })
  h.client = api.client
  return api
}
const list = (items: unknown[], total = items.length) => () => ok({ items, total, next_offset: null })
const open = () => mount(EndOfSupportPage, { route: '/devices/end-of-support' })
type Page = Awaited<ReturnType<typeof open>>
const row = (w: Page, system: string) => w.findAll('[data-test="system-row"]').find((r) => r.text().includes(system))!

beforeEach(async () => {
  // Seule la date est figée : les minuteries réelles continuent.
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 30, 12))
  h.capabilities.value = ['view_machines']
  await resetApp()
})
afterEach(async () => {
  await resetApp()
  vi.useRealTimers()
})

describe('Fin de support Windows', () => {
  it('affiche par système la date, la source vérifiée et « hors support étendu payant »', async () => {
    const api = serve(list([PRO, SERVER, ENTERPRISE, OTHER]))
    const w = await open()
    await waitFor(() => w.findAll('[data-test="system-row"]').length === 4)
    expect(w.get('[data-test="scope"]').text()).toContain('Hors support étendu payant')
    expect(w.get('[data-test="scope"]').text()).toContain('180 jours')

    const server = row(w, 'Windows Server 2016')
    expect(server.get('[data-test="support-state"]').text()).toBe('Fin proche')
    expect(server.get('[data-test="end"]').text()).toBe('Dans 13 jours, le 12 janv. 2027')
    const source = server.get('[data-test="source"]')
    expect(source.attributes('href')).toBe('https://learn.microsoft.com/en-us/lifecycle/products/windows-server-2016')
    expect(source.text()).toContain('vérifiée le 30 déc. 2026')

    // Même build, deux éditions, deux dates.
    expect(row(w, 'Famille et Pro').get('[data-test="end"]').text()).toBe('Depuis le 13 oct. 2026')
    expect(row(w, 'Entreprise et Éducation').get('[data-test="end"]').text()).toBe('Jusqu’au 12 oct. 2027')
    expect(api.calls.map((c) => c.path).filter((p) => p !== '/groups')).toEqual(['/machines'])
    expect(api.callsTo('GET', '/machines')[0]!.options.params?.query).toEqual({ os: 'windows', limit: 200, offset: 0 })
  })

  it('un système absent de la table est à « date inconnue »', async () => {
    serve(list([OTHER]))
    const w = await open()
    await waitFor(() => w.findAll('[data-test="system-row"]').length === 1)
    expect(w.get('[data-test="support-state"]').text()).toBe('Date inconnue')
    expect(w.get('[data-test="end"]').text()).toBe('À vérifier chez l’éditeur')
    expect(w.find('[data-test="source"]').exists()).toBe(false)
    expect(w.text()).not.toContain('À jour')
  })

  it.each([
    [new Date(2027, 0, 12, 23, 0), 'Fin proche', 'Dernier jour, le 12 janv. 2027'],
    [new Date(2027, 0, 13, 1, 0), 'Support terminé', 'Depuis le 12 janv. 2027'],
  ])('à l’horloge %s : %s', async (now, state, text) => {
    vi.setSystemTime(now)
    serve(list([SERVER]))
    const w = await open()
    await waitFor(() => w.findAll('[data-test="system-row"]').length === 1)
    expect(w.get('[data-test="support-state"]').text()).toBe(state)
    expect(w.get('[data-test="end"]').text()).toBe(text)
  })

  it('déplie les appareils concernés vers leur fiche', async () => {
    serve(list([SERVER]))
    const w = await open()
    await waitFor(() => w.findAll('[data-test="show-devices"]').length === 1)
    await w.get('[data-test="show-devices"]').trigger('click')
    expect(w.get('[data-test="system-device"] a').attributes('href')).toBe(`/devices/${SERVER.id}`)
    expect(w.find('[data-test="all-devices"]').exists()).toBe(false)
  })

  it('au-delà du plafond de lecture : bandeau et « au moins »', async () => {
    let page = 0
    const api = serve(() => ok({ items: [machine(100 + page, { os_build: '26100.1' })], total: 20_000, next_offset: ++page * 200 }))
    const w = await open()
    await waitFor(() => w.find('[data-test="truncated"]').exists(), 10_000)
    expect(api.callsTo('GET', '/machines')).toHaveLength(50)
    expect(w.get('[data-test="truncated"]').text()).toContain('seuls 50 appareils')
    expect(w.get('[data-test="show-devices"]').text()).toContain('Au moins 50 appareils')
  })

  it('en lecture complète : ni bandeau ni « au moins »', async () => {
    serve(list([SERVER]))
    const w = await open()
    await waitFor(() => w.findAll('[data-test="system-row"]').length === 1)
    expect(w.find('[data-test="truncated"]').exists()).toBe(false)
    expect(w.get('[data-test="show-devices"]').text()).toBe('1 appareil')
  })

  it('sans appareil Windows : état vide, export désactivé', async () => {
    serve(list([]))
    const w = await open()
    await waitFor(() => w.find('[data-test="empty"]').exists())
    expect(w.get('[data-test="export"]').attributes('disabled')).toBeDefined()
  })

  it('pendant la lecture : « Chargement… »', async () => {
    serve(() => new Promise(() => {}))
    const w = await open()
    await settle()
    expect(w.get('[data-test="loading"]').text()).toBe('Chargement…')
  })

  it('une page en échec : erreur avec « Réessayer », aucun tableau partiel', async () => {
    let broken = true
    serve((options) => {
      const { offset } = (options as { params: { query: { offset: number } } }).params.query
      if (offset > 0 && broken) return fail(500, 'internal')
      return ok({ items: [SERVER], total: offset > 0 || !broken ? 1 : 300, next_offset: offset === 0 && broken ? 200 : null })
    })
    const w = await open()
    await waitFor(() => w.find('[data-test="load-error"]').exists())
    expect(w.find('[data-test="system-row"]').exists()).toBe(false)
    broken = false
    await w.get('[data-test="error-retry"]').trigger('click')
    await waitFor(() => w.findAll('[data-test="system-row"]').length === 1)
  })

  it('sans le droit de voir les appareils : refus', async () => {
    h.capabilities.value = []
    serve(list([SERVER]))
    const w = await open()
    await settle()
    expect(w.find('[data-test="forbidden"]').exists()).toBe(true)
    expect(w.find('[data-test="system-row"]').exists()).toBe(false)
  })

  /** Parc de deux pages ; `totals` : le total annoncé à chaque requête, dans l'ordre. */
  const twoPages = (totals: number[], second: unknown = PRO) => {
    let call = 0
    return serve((options) => {
      const { offset } = (options as { params: { query: { offset: number } } }).params.query
      const total = totals[Math.min(call++, totals.length - 1)]!
      return ok({ items: [offset === 0 ? SERVER : second], total, next_offset: offset === 0 ? 200 : null })
    })
  }

  it('total qui change pendant la lecture : relit une fois, sans bandeau si la relecture est stable', async () => {
    const api = twoPages([3, 2, 2, 2])
    const w = await open()
    await waitFor(() => w.findAll('[data-test="system-row"]').length === 2)
    expect(api.callsTo('GET', '/machines')).toHaveLength(4)
    expect(w.find('[data-test="truncated"]').exists()).toBe(false)
  })

  it('total qui change encore : bandeau « lecture incomplète », sans troisième lecture', async () => {
    const api = twoPages([4, 3, 3, 2])
    const w = await open()
    await waitFor(() => w.find('[data-test="truncated"]').exists())
    expect(api.callsTo('GET', '/machines')).toHaveLength(4)
    expect(w.get('[data-test="truncated"]').text()).toContain('Lecture incomplète : la liste des appareils a changé')
    expect(w.get('[data-test="show-devices"]').text()).toBe('Environ 1 appareil')
    expect(w.text()).not.toContain('Au moins')
  })

  it('total qui change au plafond de lecture : une seule lecture, et le message du plafond', async () => {
    let page = 0
    const api = serve(() => ok({ items: [machine(100 + page, { os_build: '26100.1' })], total: 20_000 - page, next_offset: ++page * 200 }))
    const w = await open()
    await waitFor(() => w.find('[data-test="truncated"]').exists(), 10_000)
    expect(api.callsTo('GET', '/machines')).toHaveLength(50)
    expect(w.get('[data-test="truncated"]').text()).toContain('seuls 50 appareils')
    expect(w.get('[data-test="truncated"]').text()).not.toContain('Rechargez')
    expect(w.get('[data-test="show-devices"]').text()).toContain('Au moins 50 appareils')
  })

  it('un appareil rendu deux fois n’est compté qu’une fois', async () => {
    twoPages([1], SERVER)
    const w = await open()
    await waitFor(() => w.findAll('[data-test="system-row"]').length === 1)
    expect(w.get('[data-test="show-devices"]').text()).toBe('1 appareil')
  })

  it('quitter l’écran arrête la lecture', async () => {
    let release = () => {}
    const api = serve(() => new Promise((done) => { release = () => done(ok({ items: [SERVER], total: 600, next_offset: 200 })) }))
    // Monté hors de `mount` : démonté ici, pas une seconde fois entre deux essais.
    const w = await mountSuspended(EndOfSupportPage, { route: '/devices/end-of-support' })
    await waitFor(() => api.callsTo('GET', '/machines').length === 1)
    w.unmount()
    release()
    await settle()
    expect(api.callsTo('GET', '/machines')).toHaveLength(1)
  })

  it('page laissée ouverte : le jour est recalculé au retour sur l’onglet', async () => {
    vi.setSystemTime(new Date(2027, 0, 12, 12))
    serve(list([SERVER]))
    const w = await open()
    await waitFor(() => w.findAll('[data-test="system-row"]').length === 1)
    vi.setSystemTime(new Date(2027, 0, 13, 12))
    // Au retour sur l'onglet, la console relit aussi la langue gardée (plugin other-tab) : la même qu'ici.
    document.cookie = 'rmm_locale=fr; path=/'
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(w.get('[data-test="support-state"]').text()).toBe('Support terminé')
  })

  it('page restée visible : le jour est recalculé à minuit, et la minuterie arrêtée en quittant', async () => {
    vi.setSystemTime(new Date(2027, 0, 12, 23))
    serve(list([SERVER]))
    const timers = vi.spyOn(globalThis, 'setTimeout')
    const cleared = vi.spyOn(globalThis, 'clearTimeout')
    // Monté hors de `mount` : démonté ici.
    const w = await mountSuspended(EndOfSupportPage, { route: '/devices/end-of-support' })
    await waitFor(() => w.findAll('[data-test="system-row"]').length === 1)
    const timer = (delay: number) => timers.mock.calls.findIndex((call) => call[1] === delay)
    const first = timer(3_600_000)
    expect(first).toBeGreaterThanOrEqual(0)

    vi.setSystemTime(new Date(2027, 0, 13))
    ;(timers.mock.calls[first]![0] as () => void)()
    await settle()
    expect(w.get('[data-test="support-state"]').text()).toBe('Support terminé')
    // Réarmée pour le minuit suivant.
    const next = timer(86_400_000)
    expect(next).toBeGreaterThanOrEqual(0)
    w.unmount()
    expect(cleared).toHaveBeenCalledWith(timers.mock.results[next]!.value)
    clearTimeout(timers.mock.results[first]!.value as ReturnType<typeof setTimeout>)
    vi.restoreAllMocks()
  })

  /** Clique « Exporter en CSV » et rend le nom et le contenu du fichier. */
  async function exported(w: Page) {
    let blob: Blob | undefined
    let name = ''
    vi.spyOn(URL, 'createObjectURL').mockImplementation((value) => { blob = value as Blob; return 'blob:essai' })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { name = this.download })
    await w.get('[data-test="export"]').trigger('click')
    const text = await blob!.text()
    vi.restoreAllMocks()
    return { name, text }
  }

  it('le jour est recalculé juste avant l’export', async () => {
    vi.setSystemTime(new Date(2027, 0, 12, 12))
    serve(list([SERVER]))
    const w = await open()
    await waitFor(() => w.findAll('[data-test="system-row"]').length === 1)
    vi.setSystemTime(new Date(2027, 0, 13, 12))
    const csv = await exported(w)
    expect(csv.text).toContain('Support terminé')
    expect(csv.name).toBe('fin-de-support-windows.csv')
  })

  it('lecture incomplète : le nom du fichier CSV le dit', async () => {
    serve(list([SERVER], 2))
    const w = await open()
    await waitFor(() => w.find('[data-test="truncated"]').exists())
    expect((await exported(w)).name).toBe('fin-de-support-windows-partiel.csv')
  })
})
