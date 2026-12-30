// Formulaires de déploiement, de campagne, de lancement et de tâche planifiée (#489) : un choix n'est
// jamais perdu en silence (appareil ou liste non lus, script introuvable), une liste non lue n'est pas
// annoncée vide, et un refus de suppression dit sa vraie cause.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import RmmMoreMenu from '~/components/RmmMoreMenu.vue'
import ExecutionLauncher from '~/components/ExecutionLauncher.vue'
import GroupEditorModal from '~/components/GroupEditorModal.vue'
import ScheduledTaskForm from '~/components/ScheduledTaskForm.vue'
import { useGroupEditor } from '~/composables/useMachineGroups'
import NewCampaignPage from '~/pages/agent-updates/new.vue'
import NewDeploymentPage from '~/pages/deployments/new.vue'
import WindowsPage from '~/pages/maintenance-windows/index.vue'
import type { MoreMenuItem } from '~/utils/more-menu'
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
const WINDOW = { id: 'w1', name: 'Nuits', days: ['monday'], start_time: '22:00', duration_minutes: 120, timezone: 'Europe/Paris', created_at: '2026-11-01T10:00:00Z', created_by: 'u1' }
const RELEASE = { id: 'r1', version: '9.9.0', os_family: 'windows', arch: 'x86_64', kind: 'binary', retired_at: null, published_at: '2026-11-01T10:00:00Z' }
const script = (i: number) => ({ id: `cccccccc-cccc-4ccc-8ccc-${String(i).padStart(12, '0')}`, name: `Script ${i}`, description: '', shell: 'bash', body: 'date', parameters: [], created_by: 'u1', created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-02T10:00:00Z' })
const unavailable = () => fail(503, 'unavailable')
const thrown = (): FakeResponse => {
  throw new TypeError('network')
}

/** Réponse remplaçable en cours d'essai : panne, puis retour du service. */
function serve(overrides: Record<string, Handler> = {}) {
  const routes: Record<string, Handler> = {
    'GET /me': () => ok({ capabilities: ['run_commands', 'view_machines', 'manage_packages', 'manage_machines'], role_capabilities: [] }),
    'GET /groups': () => ok({ items: GROUPS, next_offset: null }),
    'GET /machines': () => ok({ items: [M1, M2], total: 2, next_offset: null }),
    'GET /machines/{id}': (o) => ((o.params as { path: { id: string } }).path.id === M1.id ? ok(M1) : ok(M2)),
    'GET /packages': () => ok({ items: [], next_offset: null }),
    'GET /maintenance-windows': () => ok({ items: [WINDOW], next_offset: null }),
    'GET /agent-releases': () => ok({ items: [RELEASE] }),
    'GET /scripts': () => ok({ items: [script(1)], next_offset: null }),
    'POST /windows-update-deployments': () => ok({ id: 'd1', name: 'x' }, 201),
    'POST /agent-update-campaigns': () => ok({ id: 'c1', name: 'x' }, 201),
    'POST /executions': () => ok({ execution: { id: 'e1' }, dispatched: [], offline: [] }, 201),
    ...overrides,
  }
  const api = createFakeClient(routes)
  h.client = api.client
  return api
}
const provide = (client: unknown) => ({ global: { provide: { [RMM_CLIENT_KEY as symbol]: client } } })
/** `M2` illisible : la lecture répond `answer`. */
const second = (answer: () => FakeResponse): Handler => (o) => ((o.params as { path: { id: string } }).path.id === M1.id ? ok(M1) : answer())

beforeEach(resetApp)
afterEach(resetApp)

const forms = [
  {
    label: 'nouveau déploiement',
    post: '/windows-update-deployments',
    open: (client: unknown) => mount(NewDeploymentPage, { route: `/deployments/new?kind=updates&machines=${M1.id},${M2.id}`, ...provide(client) }),
  },
  {
    label: 'nouvelle campagne',
    post: '/agent-update-campaigns',
    open: (client: unknown) => mount(NewCampaignPage, { route: `/agent-updates/new?machines=${M1.id},${M2.id}`, ...provide(client) }),
  },
  {
    label: 'lancement d’un script',
    post: '/executions',
    open: async (client: unknown) => {
      const w = await mount(ExecutionLauncher, { props: { initialMachineIds: [M1.id, M2.id] }, ...provide(client) })
      await w.get('[data-context=system]').trigger('click')
      await w.get('[data-test=script-body]').setValue('date')
      return w
    },
  },
]

describe.each(forms)('appareil non lu : $label', ({ open, post }) => {
  async function sent(api: ReturnType<typeof serve>, w: Awaited<ReturnType<typeof open>>) {
    await w.get('form').trigger('submit')
    await waitFor(() => api.callsTo('POST', post).length === 1)
    return [...(api.callsTo('POST', post)[0]!.options.body as { machine_ids: string[] }).machine_ids].sort()
  }

  it('il est compté, reste visé, et « Réessayer » le relit', async () => {
    const api = serve({ 'GET /machines/{id}': second(unavailable) })
    const w = await open(api.client)
    await waitFor(() => w.find('[data-test=unread-machines]').exists())
    expect(w.get('[data-test=unread-machines]').text()).toContain('1 appareil n’a pas pu être lu')
    api.routes['GET /machines/{id}'] = second(() => ok(M2))
    await w.get('[data-test=unread-machines] [data-test=error-retry]').trigger('click')
    await waitFor(() => !w.find('[data-test=unread-machines]').exists())
    expect(w.findAll('[data-test=selected-machines] [data-machine]')).toHaveLength(2)
    expect(await sent(api, w)).toEqual([M1.id, M2.id].sort())
  })

  it('sans le relire, il part avec les autres tant qu’on ne le retire pas', async () => {
    const api = serve({ 'GET /machines/{id}': second(thrown) })
    const w = await open(api.client)
    await waitFor(() => w.find('[data-test=unread-machines]').exists())
    expect(await sent(api, w)).toEqual([M1.id, M2.id].sort())
  })

  it('retiré, il ne part pas', async () => {
    const api = serve({ 'GET /machines/{id}': second(unavailable) })
    const w = await open(api.client)
    await waitFor(() => w.find('[data-test=unread-machines]').exists())
    await w.get(`[data-test=unread-machines] [data-machine="${M2.id}"] button`).trigger('click')
    expect(await sent(api, w)).toEqual([M1.id])
  })

  it('supprimé du parc : ce n’est pas une erreur de lecture, mais c’est dit', async () => {
    const api = serve({ 'GET /machines/{id}': second(() => fail(404, 'not_found')) })
    const w = await open(api.client)
    await waitFor(() => w.find('[data-test=gone-machines]').exists())
    expect(w.find('[data-test=unread-machines]').exists()).toBe(false)
    expect(await sent(api, w)).toEqual([M1.id])
  })
})

describe.each(forms)('appareils en cours de lecture : $label', ({ open, post }) => {
  it('l’envoi attend la première lecture, et le dit', async () => {
    let answer!: (value: FakeResponse) => void
    const read = new Promise<FakeResponse>((r) => (answer = r))
    const api = serve({ 'GET /machines/{id}': second(() => read as unknown as FakeResponse) })
    const w = await open(api.client)
    await waitFor(() => w.find('[data-test=selection-loading]').exists())
    expect(w.get('[data-test=selection-loading]').text()).toContain('Chargement…')
    await w.get('form').trigger('submit')
    await settle()
    expect(api.callsTo('POST', post)).toHaveLength(0)
    expect(w.text()).toContain('L’envoi attend la fin de la lecture des appareils demandés.')
    answer(ok(M2))
    await waitFor(() => !w.find('[data-test=selection-loading]').exists())
    await w.get('form').trigger('submit')
    await waitFor(() => api.callsTo('POST', post).length === 1)
  })
})

describe.each(forms)('appareil non lu, coché puis décoché : $label', ({ open, post }) => {
  it('il n’est plus visé', async () => {
    const api = serve({ 'GET /machines/{id}': second(unavailable) })
    const w = await open(api.client)
    await waitFor(() => w.find('[data-test=unread-machines]').exists())
    await waitFor(() => w.find(`[data-machine-row="${M2.id}"]`).exists())
    const box = () => w.get(`[data-machine-row="${M2.id}"] input`)
    await box().trigger('change')
    await box().trigger('change')
    expect(w.find('[data-test=unread-machines]').exists()).toBe(false)
    await w.get('form').trigger('submit')
    await waitFor(() => api.callsTo('POST', post).length === 1)
    expect((api.callsTo('POST', post)[0]!.options.body as { machine_ids: string[] }).machine_ids).toEqual([M1.id])
  })
})

describe('tâche planifiée : fenêtres de maintenance', () => {
  it.each([
    ['refus', unavailable],
    ['réseau coupé', thrown],
  ])('illisibles (%s) : la fenêtre choisie reste à l’écran, envoi bloqué, « Réessayer »', async (_label, broken) => {
    const api = serve({ 'GET /maintenance-windows': broken, 'PUT /scheduled-tasks/{id}': (o) => ok({ ...task, ...(o.body as object) }) })
    const current = { ...task, script_id: script(1).id, maintenance_window_id: WINDOW.id }
    const w = await mount(ScheduledTaskForm, { props: { task: current as never }, ...provide(api.client) })
    await waitFor(() => w.find('[data-test=windows-error]').exists())
    const select = () => w.get('[data-test=window]').element as HTMLSelectElement
    expect(select().value).toBe(WINDOW.id)
    expect(select().selectedOptions[0]!.textContent).toContain('Fenêtre enregistrée sur la tâche')
    await w.get('form').trigger('submit')
    await settle()
    expect(api.callsTo('PUT', '/scheduled-tasks/{id}')).toHaveLength(0)
    api.routes['GET /maintenance-windows'] = () => ok({ items: [WINDOW], next_offset: null })
    await w.get('[data-test=windows-error] [data-test=error-retry]').trigger('click')
    await waitFor(() => select().selectedOptions[0]?.textContent?.includes('Nuits') === true)
    await w.get('form').trigger('submit')
    await waitFor(() => api.callsTo('PUT', '/scheduled-tasks/{id}').length === 1)
    expect((api.callsTo('PUT', '/scheduled-tasks/{id}')[0]!.options.body as { maintenance_window_id: string }).maintenance_window_id).toBe(WINDOW.id)
  })
})

describe('nouveau déploiement : fenêtres de maintenance', () => {
  it.each([
    ['refus', unavailable],
    ['réseau coupé', thrown],
  ])('illisibles (%s) : erreur, envoi bloqué, « Réessayer »', async (_label, broken) => {
    const api = serve({ 'GET /maintenance-windows': broken })
    const w = await mount(NewDeploymentPage, { route: `/deployments/new?kind=updates&machines=${M1.id}`, ...provide(api.client) })
    await waitFor(() => w.find('[data-test=windows-error]').exists())
    await waitFor(() => w.findAll('[data-test=selected-machines] [data-machine]').length === 1)
    await w.get('form').trigger('submit')
    await settle()
    expect(api.callsTo('POST', '/windows-update-deployments')).toHaveLength(0)
    api.routes['GET /maintenance-windows'] = () => ok({ items: [WINDOW], next_offset: null })
    await w.get('[data-test=windows-error] [data-test=error-retry]').trigger('click')
    await waitFor(() => w.findAll('[data-test=window] option').length === 2)
    await w.get('form').trigger('submit')
    await waitFor(() => api.callsTo('POST', '/windows-update-deployments').length === 1)
  })
})

describe('nouvelle campagne : versions d’agents', () => {
  const open = (api: ReturnType<typeof serve>) => mount(NewCampaignPage, { route: '/agent-updates/new', ...provide(api.client) })

  it('pendant la lecture : ni « aucune version » ni erreur', async () => {
    const api = serve({ 'GET /agent-releases': () => new Promise<FakeResponse>(() => {}) })
    const w = await open(api)
    await settle()
    expect(w.find('[data-test=releases-loading]').exists()).toBe(true)
    expect(w.find('[data-test=no-release]').exists()).toBe(false)
  })

  it('illisibles : erreur et « Réessayer », pas « aucune version »', async () => {
    const api = serve({ 'GET /agent-releases': unavailable })
    const w = await open(api)
    await waitFor(() => w.find('[data-test=releases-error]').exists())
    expect(w.find('[data-test=no-release]').exists()).toBe(false)
    api.routes['GET /agent-releases'] = () => ok({ items: [RELEASE] })
    await w.get('[data-test=releases-error] [data-test=error-retry]').trigger('click')
    await waitFor(() => w.find('[data-test=coverage]').exists())
  })
})

/** Deux pages : le second script n'est que sur la seconde. */
const paged: Handler = (o) => ((o.params as { query: { offset?: number } }).query.offset === 200 ? ok({ items: [script(2)], next_offset: null }) : ok({ items: [script(1)], next_offset: 200 }))
const gone = script(9).id
const task = { id: 't1', name: 'Nettoyage', script_id: script(2).id, group_id: GROUPS[0]!.id, machine_ids: [], context: 'system', cron: '0 3 * * *', timezone: 'Europe/Paris', catchup_minutes: 60, timeout_secs: 600, maintenance_window_id: null, enabled: true }

const libraries = [
  {
    label: 'lancement d’un script',
    options: '[data-test=library-select] option',
    open: async (client: unknown, wanted: string) => mount(ExecutionLauncher, { props: { initialScriptId: wanted }, ...provide(client) }),
  },
  {
    label: 'tâche planifiée',
    options: '[data-test=script] option',
    open: async (client: unknown, wanted: string) => mount(ScheduledTaskForm, { props: { task: { ...task, script_id: wanted } as never }, ...provide(client) }),
  },
]

describe.each(libraries)('bibliothèque : $label', ({ open, options }) => {
  it.each([
    ['refus', unavailable],
    ['réseau coupé', thrown],
  ])('illisible (%s) : erreur et « Réessayer », pas « vide »', async (_label, broken) => {
    const api = serve({ 'GET /scripts': broken })
    const w = await open(api.client, script(2).id)
    await waitFor(() => w.find('[data-test=library-error]').exists())
    expect(w.text()).not.toContain('La bibliothèque ne contient aucun script.')
    expect(w.find('[data-test=script-not-found]').exists()).toBe(false)
    api.routes['GET /scripts'] = paged
    await w.get('[data-test=library-error] [data-test=error-retry]').trigger('click')
    await waitFor(() => w.findAll(options).length === 3)
    expect(w.find('[data-test=library-error]').exists()).toBe(false)
  })

  it('lit toutes les pages : le script demandé au-delà de la première est choisi', async () => {
    const w = await open(serve({ 'GET /scripts': paged }).client, script(2).id)
    await waitFor(() => w.findAll(options).length === 3)
    const select = w.get(options.replace(' option', '')).element as HTMLSelectElement
    await waitFor(() => select.selectedOptions[0]?.textContent?.includes('Script 2') === true)
    expect(w.find('[data-test=script-not-found]').exists()).toBe(false)
  })

  it('script demandé introuvable : c’est dit', async () => {
    const w = await open(serve().client, gone)
    await waitFor(() => w.find('[data-test=script-not-found]').exists())
  })
})

describe('refus de suppression', () => {
  const dialogs = () => [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
  const click = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text)!.click()

  async function removeGroup(answer: Handler) {
    const api = serve({ 'DELETE /groups/{id}': answer })
    await mount(GroupEditorModal)
    useGroupEditor().edit(GROUPS[0] as never)
    await waitFor(() => !!document.body.querySelector('[data-test=group-delete]'))
    document.body.querySelector<HTMLButtonElement>('[data-test=group-delete]')!.click()
    await waitFor(() => dialogs().length === 2)
    click(dialogs().at(-1)!, 'Supprimer le groupe')
    await waitFor(() => api.callsTo('DELETE', '/groups/{id}').length === 1)
  }

  it('groupe : cite aussi les tâches planifiées, même suspendues', async () => {
    await removeGroup(() => fail(409, 'conflict'))
    await waitFor(() => /tâche planifiée \(même suspendue\)/.test(document.body.textContent ?? ''))
  })

  it('groupe, hors connexion : la confirmation se ferme et l’erreur se voit', async () => {
    await removeGroup(thrown)
    await waitFor(() => dialogs().length === 1)
    expect(dialogs()[0]!.querySelector('[role=alert]')?.textContent).toBeTruthy()
  })

  it('fenêtre de maintenance : cite aussi les tâches planifiées, même suspendues', async () => {
    const api = serve({ 'DELETE /maintenance-windows/{id}': () => fail(409, 'conflict') })
    const w = await mount(WindowsPage, { route: '/maintenance-windows', ...provide(api.client) })
    await waitFor(() => w.find('[data-test=window-row]').exists())
    ;(w.getComponent(RmmMoreMenu).props('items') as MoreMenuItem[]).find((i) => i.test === 'delete-window')!.onSelect!()
    await waitFor(() => dialogs().length === 1)
    click(dialogs()[0]!, 'Supprimer la fenêtre de maintenance')
    await waitFor(() => /tâche planifiée \(même suspendue\)/.test(dialogs()[0]?.textContent ?? ''))
  })
})

describe('résultats d’une exécution au téléphone', () => {
  // happy-dom ne met rien en page : on vérifie les classes qui donnent au nom toute la ligne.
  it('le nom a la ligne pour lui, la pastille d’état passe dessous', () => {
    const source = readFileSync(resolve(process.cwd(), 'app/components/ExecutionLive.vue'), 'utf8')
    expect(source).toContain('min-w-0 flex flex-col max-sm:col-span-2')
    expect(source).toContain('flex flex-wrap items-center gap-x-2')
    expect(source).toMatch(/<ExecutionStatusPill class="max-sm:col-start-2 max-sm:justify-self-start"/)
  })
})
