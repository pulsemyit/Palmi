// Formulaires d'envoi (#554) : départ programmé passé refusé, « Tout cocher » fidèle au texte affiché sur
// les quatre écrans, listes de paquets et de versions non lues dites comme telles, refus propre au
// groupe, systèmes couverts par une campagne tirés des seuls binaires.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ExecutionLauncher from '~/components/ExecutionLauncher.vue'
import ScheduledTaskForm from '~/components/ScheduledTaskForm.vue'
import NewCampaignPage from '~/pages/agent-updates/new.vue'
import NewDeploymentPage from '~/pages/deployments/new.vue'
import { RMM_CLIENT_KEY } from '~/utils/rmm-client'

import { createFakeClient, fail, type FakeResponse, GROUPS, type Handler, machine, mount, ok, resetApp, settle, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { client: null as unknown, org: ref<string | null>('org00000000000000000000000000001') }
})

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useRmmMe', () => () => ({ me: null, status: { value: 'success' }, can: () => true, canStop: () => true, reload: async () => {}, ready: async () => {} }))
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: h.org, allowed: () => true, user: { value: { id: 'u1' } } }))
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) } }))

const M1 = machine(2)
const M2 = machine(3)
const PKG = '5a5a5a5a-0000-4000-8000-000000000001'
const VERSION = '5a5a5a5a-0000-4000-8000-0000000000a2'
const OLDER = '5a5a5a5a-0000-4000-8000-0000000000a1'
const version = (id: string, label: string, created_at: string) => ({ id, package_id: PKG, kind: 'msi', version: label, ready: true, sha256: 'cd'.repeat(32), created_at, retired_at: null })
const release = (id: string, os_family: string, arch: string, kind: string) => ({ id, version: '9.9.0', os_family, arch, kind, retired_at: null, published_at: '2026-11-01T10:00:00Z' })
const unavailable = () => fail(503, 'unavailable')
const thrown = (): FakeResponse => {
  throw new TypeError('network')
}
const queryOf = (o: Record<string, unknown>) => (o.params as { query?: { q?: string } } | undefined)?.query?.q
/** Recherche d'appareils : « 0003 » ne rend que le second. */
const search: Handler = (o) => {
  const items = [M1, M2].filter((m) => m.hostname.includes(queryOf(o) ?? ''))
  return ok({ items, total: items.length, next_offset: null })
}

function serve(overrides: Record<string, Handler> = {}) {
  const api = createFakeClient({
    'GET /groups': () => ok({ items: GROUPS, next_offset: null }),
    'GET /machines': search,
    'GET /machines/{id}': (o) => ok((o.params as { path: { id: string } }).path.id === M1.id ? M1 : M2),
    'GET /packages': () => ok({ items: [{ id: PKG, name: '7-Zip' }], next_offset: null }),
    'GET /packages/{id}': () => ok({ package: { id: PKG, name: '7-Zip' }, versions: [version(VERSION, '24.08', '2026-11-20T10:00:00Z'), version(OLDER, '23.01', '2026-01-20T10:00:00Z')] }),
    'GET /package-versions/{id}': () => ok(version(OLDER, '23.01', '2026-01-20T10:00:00Z')),
    'GET /maintenance-windows': () => ok({ items: [], next_offset: null }),
    'GET /agent-releases': () => ok({ items: [release('r1', 'linux', 'x86_64', 'binary')] }),
    'GET /scripts': () => ok({ items: [], next_offset: null }),
    'POST /windows-update-deployments': () => ok({ id: 'd1', name: 'x' }, 201),
    'POST /deployments': () => fail(400, 'incompatible_targets'),
    ...overrides,
  })
  h.client = api.client
  return api
}
const provide = (client: unknown) => ({ global: { provide: { [RMM_CLIENT_KEY as symbol]: client } } })

beforeEach(resetApp)
afterEach(async () => {
  vi.useRealTimers()
  await resetApp()
})

describe('départ programmé (#554)', () => {
  const open = async (api: ReturnType<typeof serve>) => {
    const w = await mount(NewDeploymentPage, { route: `/deployments/new?kind=updates&machines=${M1.id}`, ...provide(api.client) })
    await waitFor(() => w.findAll('[data-test=selected-machines] [data-machine]').length === 1)
    const later = w.findAll('button').find((b) => b.text() === 'Programmé')
    if (!later) throw new Error('segment « Programmé » introuvable')
    await later.trigger('click')
    return w
  }

  it('une date passée est refusée, avec un texte qui le dit', async () => {
    const api = serve()
    const w = await open(api)
    await w.get('[data-test=start-at]').setValue('2020-01-01T08:00')
    expect(w.get('[data-test=start-past]').text()).toContain('Cette date est passée')
    await w.get('form').trigger('submit')
    await settle()
    expect(api.callsTo('POST', '/windows-update-deployments')).toHaveLength(0)
  })

  it('une date à venir à la saisie mais passée au clic est refusée', async () => {
    const api = serve()
    const w = await open(api)
    await w.get('[data-test=start-at]').setValue('2099-01-01T08:00')
    expect(w.find('[data-test=start-past]').exists()).toBe(false)
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2100-01-01T00:00:00Z'))
    await w.get('form').trigger('submit')
    await settle()
    expect(api.callsTo('POST', '/windows-update-deployments')).toHaveLength(0)
    expect(w.find('[data-test=start-past]').exists()).toBe(true)
    now.mockRestore()
    await w.get('form').trigger('submit')
    await waitFor(() => api.callsTo('POST', '/windows-update-deployments').length === 1)
  })
})

const screens = [
  { label: 'nouveau déploiement', open: (client: unknown) => mount(NewDeploymentPage, { route: '/deployments/new?kind=updates', ...provide(client) }) },
  { label: 'nouvelle campagne', open: (client: unknown) => mount(NewCampaignPage, { route: '/agent-updates/new', ...provide(client) }) },
  { label: 'lancement d’un script', open: (client: unknown) => mount(ExecutionLauncher, { props: { initialMachineIds: [] }, ...provide(client) }) },
  { label: 'tâche planifiée', open: (client: unknown) => mount(ScheduledTaskForm, provide(client)) },
]

describe.each(screens)('« Tout cocher » (#554) : $label', ({ open }) => {
  type Wrapper = Awaited<ReturnType<typeof open>>
  const button = (w: Wrapper) => w.get('[data-test=select-visible]').element as HTMLButtonElement
  const rows = (w: Wrapper) => w.findAll('[data-machine-row]').map((r) => r.attributes('data-machine-row'))
  const type = (w: Wrapper, text: string) => w.get('input[type=search]').setValue(text)

  it('juste après une saisie, les appareils de la recherche précédente ne sont pas ajoutés', async () => {
    const w = await open(serve().client)
    await waitFor(() => rows(w).length === 2)
    await type(w, '0003')
    expect(button(w).disabled).toBe(true)
    await w.get('[data-test=select-visible]').trigger('click')
    expect(w.find('[data-test=selected-machines]').exists()).toBe(false)
    await waitFor(() => !button(w).disabled)
    await w.get('[data-test=select-visible]').trigger('click')
    expect(w.findAll('[data-test=selected-machines] [data-machine]').map((c) => c.attributes('data-machine'))).toEqual([M2.id])
  })

  it('une réponse dépassée est ignorée', async () => {
    let release!: () => void
    const slow = new Promise<void>((r) => (release = r))
    const api = serve({
      'GET /machines': async (o) => {
        if (queryOf(o) === '0002') await slow
        return search(o)
      },
    })
    const w = await open(api.client)
    await waitFor(() => rows(w).length === 2)
    await type(w, '0002')
    await waitFor(() => api.callsTo('GET', '/machines').some((c) => c.options.params?.query?.q === '0002'))
    await type(w, '0003')
    await waitFor(() => rows(w).join() === M2.id)
    release()
    await settle()
    expect(rows(w)).toEqual([M2.id])
    expect(button(w).disabled).toBe(false)
  })
})

describe.each([
  { label: 'refus', answer: unavailable },
  { label: 'réseau coupé', answer: thrown },
])('listes non lues (#554) : $label', ({ answer }) => {
  it('paquets : chargement, erreur et « Réessayer », la saisie reste', async () => {
    const api = serve({ 'GET /packages': () => new Promise<FakeResponse>(() => {}) })
    const loading = await mount(NewDeploymentPage, { route: '/deployments/new', ...provide(api.client) })
    expect(loading.get('[data-test=package]').text()).toContain('Chargement')

    api.routes['GET /packages'] = answer
    const w = await mount(NewDeploymentPage, { route: '/deployments/new', ...provide(api.client) })
    await waitFor(() => w.find('[data-test=packages-error]').exists())
    await w.get('[data-test=name]').setValue('Mon envoi')
    api.routes['GET /packages'] = () => ok({ items: [{ id: PKG, name: '7-Zip' }], next_offset: null })
    await w.get('[data-test=packages-error] [data-test=error-retry]').trigger('click')
    await waitFor(() => w.findAll('[data-test=package] option').length === 2)
    expect(w.find('[data-test=packages-error]').exists()).toBe(false)
    expect((w.get('[data-test=name]').element as HTMLInputElement).value).toBe('Mon envoi')
  })

  it('versions : erreur et « Réessayer », la version demandée est retrouvée', async () => {
    const api = serve()
    const good = api.routes['GET /packages/{id}']!
    api.routes['GET /packages/{id}'] = answer
    const w = await mount(NewDeploymentPage, { route: `/deployments/new?version=${OLDER}`, ...provide(api.client) })
    await waitFor(() => w.find('[data-test=versions-error]').exists())
    api.routes['GET /packages/{id}'] = good
    await w.get('[data-test=versions-error] [data-test=error-retry]').trigger('click')
    await waitFor(() => !w.find('[data-test=versions-error]').exists())
    await waitFor(() => (w.get('[data-test=version]').element as HTMLSelectElement).value === OLDER)
  })
})

describe('déploiement sur un groupe (#554)', () => {
  it('le refus ne parle pas d’une sélection', async () => {
    const api = serve()
    const w = await mount(NewDeploymentPage, { route: `/deployments/new?version=${OLDER}`, ...provide(api.client) })
    await waitFor(() => (w.get('[data-test=version]').element as HTMLSelectElement).value === OLDER)
    const group = w.findAll('button').find((b) => b.text() === 'Groupe')
    if (!group) throw new Error('segment « Groupe » introuvable')
    await group.trigger('click')
    await w.get('[data-test=group]').setValue(GROUPS[0]!.id)
    await w.get('form').trigger('submit')
    await waitFor(() => w.text().includes('Aucun appareil de ce groupe ne peut recevoir ce contenu'))
    expect(w.text()).not.toContain('retirez-les de la sélection')
  })
})

describe('systèmes couverts par une campagne (#554)', () => {
  it('seuls les binaires comptent, chaque système une fois', async () => {
    const api = serve({ 'GET /agent-releases': () => ok({ items: [release('r1', 'linux', 'x86_64', 'binary'), release('r2', 'linux', 'x86_64', 'deb'), release('r3', 'linux', 'x86_64', 'rpm'), release('r4', 'linux', 'aarch64', 'deb')] }) })
    const w = await mount(NewCampaignPage, { route: '/agent-updates/new', ...provide(api.client) })
    await waitFor(() => w.find('[data-test=coverage]').exists())
    const text = w.get('[data-test=coverage]').text()
    expect(text.match(/x86_64/g)).toHaveLength(1)
    expect(text).not.toContain('aarch64')
  })
})
