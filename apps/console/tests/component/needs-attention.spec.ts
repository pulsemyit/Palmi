// « À traiter » (#523), un essai par critère : chaque compteur égale le total de la liste qu'il ouvre ; une
// lecture en échec dit « Indisponible », jamais 0 ; heure de lecture et relecture ; changement
// d'organisation ; fonctionnalité coupée et rôle ; accueil inchangé.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h as render, ref } from 'vue'

import DevicesPage from '~/pages/devices/index.vue'
import FleetUpdatesPage from '~/pages/devices/updates/index.vue'
import NeedsAttentionPage from '~/pages/needs-attention.vue'
import { isOrgScoped } from '~/utils/breadcrumbs'
import { ATTENTION_LINES } from '~/utils/needs-attention'

import { createFakeClient, fail, type Handler, mount, ok, resetApp, settle, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  const failure = ref<{ outage: boolean, retryable: boolean, reasonKey: string | null } | null>(null)
  return { client: null as unknown, failure, reloadMe: (): void => {}, capabilities: ref<string[]>([]), meStatus: ref('success'), org: ref<string | null>('org00000000000000000000000000001') }
})

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useRmmMe', () => () => ({ me: null, status: h.meStatus, failure: h.failure, can: (c: string) => h.capabilities.value.includes(c), canStop: (c: string) => h.capabilities.value.includes(c), reload: async () => h.reloadMe(), ready: async () => {} }))
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: h.org, allowed: () => true, user: { value: { id: 'u1' } } }))
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) } }))

const FEATURES = { event_logs: true, files: true, packages: true, remote_control: true, scripts: true, terminal: true }
const TOTALS = { help: 2, disk: 3, absent: 4, updates: 12, inventory: 5 }
type Key = keyof typeof TOTALS
const KEYS = Object.keys(TOTALS) as Key[]

type Query = Record<string, unknown>
const queryOf = (options: Record<string, unknown>) => (options as { params?: { query?: Query } }).params?.query ?? {}
/** Ligne visée par une lecture de `GET /machines`, d'après son filtre. */
const lineOf = (q: Query): Key | null => (q.help_requested ? 'help' : q.disk_free_below ? 'disk' : q.not_seen_days ? 'absent' : q.stale_inventory ? 'inventory' : null)

interface Server { totals?: Partial<Record<Key, number>>, broken?: Set<Key | 'features'>, packages?: boolean, never?: number }

function serve(server: Server = {}, routes: Record<string, Handler> = {}) {
  const total = (key: Key) => server.totals?.[key] ?? TOTALS[key]
  return createFakeClient({
    'GET /machines': (options) => {
      const key = lineOf(queryOf(options))
      if (key && server.broken?.has(key)) return fail(503, 'unavailable')
      return ok({ items: [], next_offset: null, total: key ? total(key) : 0 })
    },
    'GET /windows-updates': () => (server.broken?.has('updates')
      ? fail(503, 'unavailable')
      : ok({ items: [], next_offset: null, total: total('updates'), summary: { machines: 9, never: server.never ?? 0, failed: 0, stale: 0 } })),
    'GET /features': () => (server.broken?.has('features') ? fail(503, 'unavailable') : ok({ ...FEATURES, packages: server.packages ?? true })),
    'GET /groups': () => ok({ items: [], next_offset: null }),
    ...routes,
  })
}

async function open(api: ReturnType<typeof serve>) {
  h.client = api.client
  const w = await mount(NeedsAttentionPage, { route: '/needs-attention' })
  await settle()
  return w
}
type Page = Awaited<ReturnType<typeof open>>
const line = (w: Page, key: Key) => w.find(`[data-test="attention-line-${key}"]`)
const value = (w: Page, key: Key) => line(w, key).get('[data-test="attention-value"]').text().replace(/\s+/g, ' ')
const shown = (w: Page) => KEYS.filter((key) => line(w, key).exists())

beforeEach(async () => {
  h.capabilities.value = ['view_machines']
  h.meStatus.value = 'success'
  h.failure.value = null
  h.reloadMe = () => {}
  await resetApp()
})
afterEach(async () => {
  await resetApp()
})

describe('« À traiter »', () => {
  it('droits non lus (panne) : le dit comme les autres écrans, ne lit rien, « Réessayer » relit les droits', async () => {
    h.meStatus.value = 'error'
    h.failure.value = { outage: true, retryable: true, reasonKey: null }
    h.reloadMe = () => {
      h.failure.value = null
      h.meStatus.value = 'success'
    }
    const api = serve()
    const w = await open(api)
    expect(w.find('[data-test="rights-unreadable"]').exists()).toBe(true)
    expect(w.find('[data-test="forbidden"]').exists()).toBe(false)
    expect(w.find('[data-test="attention-error"]').exists()).toBe(false)
    expect(api.calls).toHaveLength(0)
    await w.get('[data-test="error-retry"]').trigger('click')
    await settle()
    expect(w.find('[data-test="rights-unreadable"]').exists()).toBe(false)
    expect(shown(w)).toEqual(KEYS)
  })

  it('droits refusés par le serveur : le motif, sans « Réessayer »', async () => {
    h.meStatus.value = 'error'
    h.failure.value = { outage: false, retryable: false, reasonKey: null }
    const w = await open(serve())
    expect(w.find('[data-test="rights-refused"]').exists()).toBe(true)
    expect(w.find('[data-test="error-retry"]').exists()).toBe(false)
    expect(w.find('[data-test="forbidden"]').exists()).toBe(false)
  })

  it('les appareils jamais relevés, en échec et au relevé ancien sont « sans relevé récent »', async () => {
    const w = await open(serve({}, { 'GET /windows-updates': () => ok({ items: [], next_offset: null, total: 7, summary: { machines: 9, never: 1, failed: 2, stale: 3 } }) }))
    expect(value(w, 'updates')).toContain('6 appareils sans relevé récent')
  })

  it('une réponse arrivée après une relecture plus récente est ignorée', async () => {
    const releases: (() => void)[] = []
    let calls = 0
    const api = serve({}, {
      'GET /machines': async (options) => {
        if (lineOf(queryOf(options)) !== 'help') return ok({ items: [], next_offset: null, total: 1 })
        const call = ++calls
        if (call === 1) return fail(503, 'unavailable')
        await new Promise<void>((r) => releases.push(r))
        return ok({ items: [], next_offset: null, total: call === 2 ? 911 : 922 })
      },
    })
    const w = await open(api)
    const retry = line(w, 'help').get('[data-test="attention-retry"]')
    // Deux relectures de la même ligne avant toute réponse.
    retry.element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    retry.element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settle()
    expect(releases).toHaveLength(2)
    releases[1]!()
    await settle()
    releases[0]!()
    await settle()
    expect(value(w, 'help')).toContain('922')
    expect(value(w, 'help')).not.toContain('911')
  })

  it('« Réessayer » pendant une lecture complète : aucune heure sans valeur affichée', async () => {
    let releaseOthers = () => {}
    let releaseHelp = () => {}
    const others = new Promise<void>((r) => { releaseOthers = r })
    const help = new Promise<void>((r) => { releaseHelp = r })
    let calls = 0
    const held = async () => { await others; return fail(503, 'unavailable') }
    const w = await open(serve({}, {
      'GET /machines': async (options) => {
        if (lineOf(queryOf(options)) !== 'help') return held()
        if (++calls > 1) await help
        return fail(503, 'unavailable')
      },
      'GET /windows-updates': held,
    }))
    await line(w, 'help').get('[data-test="attention-retry"]').trigger('click')
    releaseOthers()
    await settle()
    expect(w.find('[data-test="attention-read-at"]').exists()).toBe(false)
    releaseHelp()
    await settle()
    expect(w.findAll('[data-error-state]')).toHaveLength(1)
    expect(w.find('[data-test="attention-read-at"]').exists()).toBe(false)
  })

  it('« sans relevé récent » reste dans la description du lien, au téléphone comme au bureau', async () => {
    const w = await open(serve({}, { 'GET /windows-updates': () => ok({ items: [], next_offset: null, total: 7, summary: { machines: 9, never: 1, failed: 2, stale: 3 } }) }))
    const row = line(w, 'updates')
    const described = row.get('a').attributes('aria-describedby')!.split(' ').map((id) => row.get(`#${id}`))
    // Un texte dans chaque conteneur décrit, l'un caché au bureau et l'autre au téléphone : jamais lu deux fois.
    const phoneText = described.flatMap((d) => d.findAll('[data-test="attention-outdated-phone"]'))
    const deskText = described.flatMap((d) => d.findAll('[data-test="attention-outdated"]'))
    expect(phoneText).toHaveLength(1)
    expect(deskText).toHaveLength(1)
    expect(phoneText[0]!.classes()).toContain('sm:hidden')
    expect(deskText[0]!.classes()).toContain('max-sm:hidden')
  })

  it('après « Réessayer », le focus est sur le lien de la ligne', async () => {
    const broken = new Set<Key>(['disk'])
    h.client = serve({ broken }).client
    const w = await mount(NeedsAttentionPage, { route: '/needs-attention', attachTo: document.body })
    await settle()
    broken.clear()
    const button = line(w as Page, 'disk').get('[data-test="attention-retry"]')
    ;(button.element as HTMLButtonElement).focus()
    await button.trigger('click')
    await settle()
    expect(document.activeElement).toBe(line(w as Page, 'disk').get('a').element)
  })

  it('correctifs coupés et quatre lectures en échec : l’erreur seule, sans heure de lecture', async () => {
    const w = await open(serve({ packages: false, broken: new Set<Key>(['help', 'disk', 'absent', 'inventory']) }))
    expect(w.findAll('[data-error-state]')).toHaveLength(1)
    expect(w.find('[data-test="attention-read-at"]').exists()).toBe(false)
  })

  it.each([true, false])('la ligne des correctifs attend la réponse des fonctionnalités (activée : %s)', async (enabled) => {
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    const w = await open(serve({}, { 'GET /features': async () => { await held; return ok({ ...FEATURES, packages: enabled }) } }))
    expect(line(w, 'updates').exists()).toBe(false)
    release()
    await settle()
    expect(line(w, 'updates').exists()).toBe(enabled)
  })

  it('lecteur d’écran : une seule zone d’état, qui donne le bilan de chaque lecture', async () => {
    const broken = new Set<Key>(['disk'])
    const w = await open(serve({ broken }))
    const status = () => w.findAll('[role="status"]')
    expect(status()).toHaveLength(1)
    expect(status()[0]!.text()).toBe('Lecture terminée. Compteurs lus : 4. Indisponibles : 1.')
    broken.clear()
    await line(w, 'disk').get('[data-test="attention-retry"]').trigger('click')
    await settle()
    expect(status()).toHaveLength(1)
    expect(status()[0]!.text()).toBe('Lecture terminée. Compteurs lus : 5. Indisponibles : 0.')
  })

  it('affiche les cinq lignes dans l’ordre, avec six lectures et aucune autre ensuite', async () => {
    const api = serve({ never: 3 })
    const w = await open(api)
    expect(w.findAll('li').map((li) => li.attributes('data-test'))).toEqual(ATTENTION_LINES.map((l) => `attention-line-${l.key}`))
    expect(value(w, 'help')).toContain('2 appareils')
    expect(value(w, 'updates')).toContain('12 correctifs')
    expect(value(w, 'updates')).toContain('3 appareils sans relevé récent')
    await new Promise((r) => setTimeout(r, 100))
    expect(api.calls.map((c) => c.path).sort()).toEqual(['/features', '/machines', '/machines', '/machines', '/machines', '/windows-updates'])
  })

  it('critère 1 : chaque compteur est demandé avec les filtres de la liste qu’il ouvre', async () => {
    const api = serve()
    const w = await open(api)
    const filters = (q: Query) => Object.fromEntries(Object.entries(q).filter(([k]) => k !== 'limit' && k !== 'offset'))
    for (const { key, to, unit } of ATTENTION_LINES) {
      expect(line(w, key).get('a').attributes('href')).toBe(to)
      const path = unit === 'updates' ? '/windows-updates' : '/machines'
      const counted = api.callsTo('GET', path).map((c) => filters(c.options.params!.query!)).find((q) => unit === 'updates' || lineOf(q) === key)
      const list = serve()
      h.client = list.client
      await mount(unit === 'updates' ? FleetUpdatesPage : DevicesPage, { route: to })
      await waitFor(() => list.callsTo('GET', path).length > 0)
      // Le premier appel de la liste est la page affichée : son `total` est celui de la ligne.
      expect(filters(list.callsTo('GET', path)[0]!.options.params!.query!), key).toEqual(counted)
    }
  })

  it('zéro : « 0 » avec son unité en toutes lettres, la ligne reste un lien', async () => {
    const w = await open(serve({ totals: { help: 0, updates: 0 } }))
    expect(value(w, 'help')).toContain('0 Aucun appareil')
    expect(value(w, 'updates')).toContain('0 Aucun correctif')
    expect(line(w, 'help').get('a').attributes('href')).toBe('/devices?help=1')
  })

  it('critère 2 : une lecture en échec dit « Indisponible », jamais 0, et se relit seule', async () => {
    const broken = new Set<Key>(['disk'])
    const api = serve({ broken })
    const w = await open(api)
    expect(value(w, 'disk')).toBe('Indisponible')
    for (const key of KEYS.filter((k) => k !== 'disk')) expect(value(w, key)).toContain(String(TOTALS[key]))
    broken.clear()
    const before = api.calls.length
    await line(w, 'disk').get('[data-test="attention-retry"]').trigger('click')
    await settle()
    expect(value(w, 'disk')).toContain('3 appareils')
    expect(api.calls.length).toBe(before + 1)
  })

  it('critère 2 : un nombre déjà lu n’est pas gardé quand sa relecture échoue', async () => {
    const broken = new Set<Key>()
    const w = await open(serve({ broken }))
    broken.add('absent')
    broken.add('updates')
    await w.get('[data-test="attention-refresh"]').trigger('click')
    await settle()
    expect(value(w, 'absent')).toBe('Indisponible')
    expect(value(w, 'updates')).toBe('Indisponible')
    expect(value(w, 'help')).toContain('2')
  })

  it('cinq échecs : un seul état d’erreur, et « Réessayer » relit tout', async () => {
    const broken = new Set<Key>(KEYS)
    const w = await open(serve({ broken }))
    expect(w.findAll('[data-error-state]')).toHaveLength(1)
    expect(w.findAll('li')).toHaveLength(0)
    expect(w.find('[data-test="attention-read-at"]').exists()).toBe(false)
    broken.clear()
    await w.get('[data-test="error-retry"]').trigger('click')
    await settle()
    expect(shown(w)).toEqual(KEYS)
    expect(value(w, 'inventory')).toContain('5')
  })

  it('critère 3 : heure de lecture affichée, « Actualiser » relit tout', async () => {
    const totals = { help: 2 }
    const api = serve({ totals })
    const w = await open(api)
    expect(w.get('[data-test="attention-read-at"]').text()).toMatch(/^Lu le .*\d{2}:\d{2}$/)
    totals.help = 7
    await w.get('[data-test="attention-refresh"]').trigger('click')
    await settle()
    expect(value(w, 'help')).toContain('7')
    expect(api.calls).toHaveLength(12)
  })

  it('critère 4 : changer d’organisation relit tout, sans rien garder de la précédente', async () => {
    // La coque remonte la page à chaque changement d'organisation (clé de `SessionScopeBoundary`).
    const scope = ref(1)
    const Shell = defineComponent({ setup: () => () => render(NeedsAttentionPage, { key: scope.value }) })
    const first = serve({ totals: { help: 941, disk: 942 } })
    h.client = first.client
    const w = await mount(Shell, { route: '/needs-attention' })
    await settle()
    expect(w.text()).toContain('941')
    let release = () => {}
    const held = new Promise<void>((r) => { release = r })
    const second = serve({}, { 'GET /machines': async () => { await held; return fail(503, 'unavailable') } })
    h.client = second.client
    scope.value = 2
    await settle()
    expect(w.text()).not.toContain('941')
    expect(w.text()).not.toContain('942')
    release()
    await settle()
    expect(w.text()).not.toContain('941')
    expect(second.callsTo('GET', '/machines')).toHaveLength(4)
    const layout = readFileSync(resolve(process.cwd(), 'app/layouts/default.vue'), 'utf8')
    expect(layout).toContain('<SessionScopeBoundary :key="screenKey"><slot /></SessionScopeBoundary>')
  })

  it.each([
    ['propriétaire', ['view_machines', 'install_patches', 'manage_packages']],
    ['lecteur', ['view_machines']],
  ])('critère 5 : « Paquets et correctifs » coupé, la ligne des correctifs disparaît (%s)', async (_role, capabilities) => {
    h.capabilities.value = capabilities
    const w = await open(serve({ packages: false, broken: new Set<Key>(['updates']) }))
    expect(shown(w)).toEqual(['help', 'disk', 'absent', 'inventory'])
  })

  it('critère 5 : fonctionnalité active, un lecteur voit les correctifs ; fonctionnalités illisibles, la ligne le dit', async () => {
    expect(shown(await open(serve()))).toContain('updates')
    await resetApp()
    const w = await open(serve({ broken: new Set(['features' as const]) }))
    expect(value(w, 'updates')).toBe('Indisponible')
    expect(value(w, 'help')).toContain('2')
  })

  it('critère 5 : un rôle sans lecture des appareils ne voit aucun compteur et rien n’est demandé', async () => {
    h.capabilities.value = []
    const api = serve()
    const w = await open(api)
    expect(shown(w)).toEqual([])
    expect(w.find('[data-test="forbidden"]').exists()).toBe(true)
    expect(api.calls).toEqual([])
  })

  it('rien n’est demandé tant que les droits ne sont pas connus', async () => {
    h.meStatus.value = 'pending'
    const api = serve()
    const w = await open(api)
    expect(api.calls).toEqual([])
    h.meStatus.value = 'success'
    await settle()
    expect(value(w, 'help')).toContain('2')
  })

  it('critère 6 : la page d’accueil reste « Appareils » ; la rubrique porte le nom de l’organisation', () => {
    expect(readFileSync(resolve(process.cwd(), 'app/pages/index.vue'), 'utf8')).toContain("await navigateTo(start ? '/demarrage' : '/devices', { replace: true })")
    expect(isOrgScoped('/needs-attention')).toBe(true)
  })
})
