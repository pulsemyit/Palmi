// Tâches planifiées (#464) : suspendre et supprimer restent proposés au rôle seul quand « Scripts » est
// coupé ; un appareil que la console n'a pas pu lire reste visé, et se voit, tant que la personne ne le
// retire pas. #460 : lancer maintenant, suspendre et reprendre par leurs routes, dupliquer.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import RmmMoreMenu from '~/components/RmmMoreMenu.vue'
import ScheduledTaskForm from '~/components/ScheduledTaskForm.vue'
import TaskPage from '~/pages/scheduled-tasks/[id].vue'
import ScheduledTasksPage from '~/pages/scheduled-tasks/index.vue'
import NewTaskPage from '~/pages/scheduled-tasks/new.vue'
import type { MoreMenuItem } from '~/utils/more-menu'
import { RMM_CLIENT_KEY } from '~/utils/rmm-client'

import { createFakeClient, fail, GROUPS, machine, mount, ok, resetApp, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { client: null as unknown, can: ref<string[]>([]), canStop: ref<string[]>([]), org: ref<string | null>('org00000000000000000000000000001'), navigate: vi.fn() }
})

mockNuxtImport('navigateTo', () => h.navigate)

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useRmmMe', () => () => ({ me: null, status: { value: 'success' }, can: (c: string) => h.can.value.includes(c), canStop: (c: string) => h.canStop.value.includes(c), reload: async () => {}, ready: async () => {} }))
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: h.org, allowed: () => true, user: { value: { id: 'u1' } } }))
// Sans session, la garde de navigation renvoie vers /login et la page n'est jamais montée.
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) } }))

const TASK = '7c7c7c7c-0000-4000-8000-000000000001'
const SCRIPT = '9e9e9e9e-0000-4000-8000-000000000001'
const EXECUTION = '5e5e5e5e-0000-4000-8000-000000000001'
const READ = machine(2)
const UNREAD = machine(3)

const task = (extra: Record<string, unknown> = {}) => ({
  id: TASK,
  name: 'Nettoyage',
  script_id: SCRIPT,
  script_name: 'nettoyage.ps1',
  group_id: null,
  machine_ids: [READ.id, UNREAD.id],
  context: 'system',
  cron: '0 3 * * *',
  timezone: 'Europe/Paris',
  catchup_minutes: 60,
  timeout_secs: 600,
  maintenance_window_id: null,
  enabled: true,
  next_run_at: '2026-12-09T02:00:00Z',
  last_run_at: null,
  created_by: 'u1',
  created_at: '2026-12-01T09:00:00Z',
  updated_at: '2026-12-01T09:00:00Z',
  ...extra,
})

function serve(current = task()) {
  const api = createFakeClient({
    'GET /scheduled-tasks': () => ok({ items: [current], next_offset: null }),
    'GET /scheduled-tasks/{id}': () => ok(current),
    'PUT /scheduled-tasks/{id}': (o) => ok({ ...current, ...(o.body as object) }),
    'POST /scheduled-tasks': (o) => ok({ ...current, ...(o.body as object) }, 201),
    'POST /scheduled-tasks/{id}/suspend': () => ok({ ...current, enabled: false, next_run_at: null }),
    'POST /scheduled-tasks/{id}/resume': () => ok({ ...current, enabled: true }),
    'POST /scheduled-tasks/{id}/run': () => ok({ execution_id: EXECUTION, created: true }, 201),
    'GET /executions': () => ok({ items: [], next_offset: null }),
    'GET /groups': () => ok({ items: GROUPS, next_offset: null }),
    'GET /machines': () => ok({ items: [READ], total: 1, next_offset: null }),
    'GET /machines/{id}': (o) => ((o.params as { path: { id: string } }).path.id === READ.id ? ok(READ) : fail(503, 'unavailable')),
    'GET /scripts': () => ok({ items: [{ id: SCRIPT, name: 'nettoyage.ps1', shell: 'powershell' }], next_offset: null }),
    'GET /maintenance-windows': () => ok({ items: [], next_offset: null }),
  })
  h.client = api.client
  return api
}

beforeEach(async () => {
  h.navigate.mockClear()
  h.can.value = ['view_machines', 'run_commands']
  h.canStop.value = ['view_machines', 'run_commands']
  await resetApp()
})
afterEach(resetApp)

async function openList() {
  const w = await mount(ScheduledTasksPage, { route: '/scheduled-tasks' })
  await waitFor(() => w.findAll('[data-test="task-row"]').length === 1)
  const menu = () => w.findAllComponents(RmmMoreMenu).flatMap((m) => m.props('items') as MoreMenuItem[])
  return { w, menu, entries: () => menu().map((i) => i.test) }
}

describe('liste des tâches planifiées', () => {
  it('« Scripts » coupé : suspendre et supprimer restent, ni modifier ni créer', async () => {
    h.can.value = ['view_machines']
    serve()
    const { w, entries } = await openList()
    expect(entries()).toEqual(['suspend-task', 'delete-task'])
    expect(w.find('[data-test="new-task"]').exists()).toBe(false)
  })

  it('un rôle qui n’a pas le droit d’arrêter ne voit aucun geste', async () => {
    h.can.value = ['view_machines']
    h.canStop.value = ['view_machines']
    serve()
    expect((await openList()).entries()).toEqual([])
  })

  it('une tâche suspendue se reprend, ne se suspend plus', async () => {
    serve(task({ enabled: false, next_run_at: null }))
    expect((await openList()).entries()).toEqual(['run-task', 'edit-task', 'duplicate-task', 'resume-task', 'delete-task'])
  })

  it('une tâche active propose lancer, modifier, dupliquer, suspendre et supprimer', async () => {
    serve()
    expect((await openList()).entries()).toEqual(['run-task', 'edit-task', 'duplicate-task', 'suspend-task', 'delete-task'])
  })

  it('« Scripts » coupé, tâche suspendue : ni reprise ni lancement', async () => {
    h.can.value = ['view_machines']
    serve(task({ enabled: false, next_run_at: null }))
    expect((await openList()).entries()).toEqual(['delete-task'])
  })

  it.each([
    ['suspend-task', 'suspend', true],
    ['resume-task', 'resume', false],
  ])('%s passe par sa route, sans renvoyer la tâche', async (test, action, enabled) => {
    const api = serve(task({ enabled }))
    const { menu } = await openList()
    menu().find((i) => i.test === test)!.onSelect!()
    await waitFor(() => api.callsTo('POST', `/scheduled-tasks/{id}/${action}`).length === 1)
    expect(api.callsTo('PUT', '/scheduled-tasks/{id}')).toEqual([])
  })
})

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')
const confirmRun = () => [...(dialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === 'Lancer maintenant')

describe('lancer maintenant', () => {
  async function openDialog(api: ReturnType<typeof serve>) {
    const { menu } = await openList()
    menu().find((i) => i.test === 'run-task')!.onSelect!()
    await waitFor(() => !!confirmRun())
    return api
  }

  it('rien ne part sans confirmation ; un double clic ne demande qu’une fois, puis l’exécution s’ouvre', async () => {
    const api = await openDialog(serve())
    expect(api.callsTo('POST', '/scheduled-tasks/{id}/run')).toEqual([])
    const button = confirmRun()!
    button.click()
    button.click()
    await waitFor(() => h.navigate.mock.calls.length === 1)
    expect(api.callsTo('POST', '/scheduled-tasks/{id}/run')).toHaveLength(1)
    expect(h.navigate).toHaveBeenCalledWith(`/executions/${EXECUTION}`)
  })

  it('hors fenêtre : la prochaine ouverture est dite et rien ne s’ouvre', async () => {
    const api = serve()
    api.routes['POST /scheduled-tasks/{id}/run'] = () => ({
      error: { code: 'window_closed', message: 'fermée', next_opening_at: '2026-12-10T02:00:00Z' } as never,
      response: new Response(null, { status: 409 }),
    })
    await openDialog(api)
    confirmRun()!.click()
    await waitFor(() => !!dialog()?.textContent?.includes('Prochaine ouverture'))
    expect(dialog()!.textContent).toContain('10 déc. 2026')
    expect(h.navigate).not.toHaveBeenCalled()
  })
})

describe('fiche', () => {
  async function openTask() {
    const w = await mount(TaskPage, { route: `/scheduled-tasks/${TASK}` })
    await waitFor(() => w.find('[data-test="next-run"]').exists())
    return w
  }
  const actions = (w: Awaited<ReturnType<typeof openTask>>) =>
    w.findAll('[data-test="task-actions"] [data-test]').map((e) => e.attributes('data-test'))

  it('propose les gestes, au rôle seul la suspension', async () => {
    serve()
    expect(actions(await openTask())).toEqual(['run-task', 'suspend-task', 'duplicate-task'])
    await resetApp()
    h.can.value = ['view_machines']
    serve()
    expect(actions(await openTask())).toEqual(['suspend-task'])
  })

  it('un passage lancé à la main est marqué, pas celui du planificateur', async () => {
    const api = serve()
    const run = (id: string, author: string) => ({ id, author, shell: 'powershell', context: 'system', script: 'Get-Date', scheduled_task_id: TASK, created_at: '2026-12-09T02:00:00Z', results: null })
    api.routes['GET /executions'] = () => ok({ items: [run('a1', 'u1'), run('a2', 'system:scheduled_task')], next_offset: null })
    const w = await openTask()
    await waitFor(() => w.findAll('[data-execution]').length === 2)
    expect(w.get('[data-execution="a1"] [data-test="manual-run"]').text()).toBe('Lancé à la main')
    expect(w.get('[data-execution="a1"]').text()).toContain('Vous')
    expect(w.find('[data-execution="a2"] [data-test="manual-run"]').exists()).toBe(false)
    expect(w.get('[data-execution="a2"]').text()).toContain('Tâche planifiée')
  })

  it('suspendue depuis la fiche, l’enregistrement du formulaire ne la réactive pas', async () => {
    const api = serve()
    const w = await openTask()
    await w.get('[data-test="suspend-task"]').trigger('click')
    await waitFor(() => w.find('[data-test="resume-task"]').exists())
    await w.get('form').trigger('submit')
    await waitFor(() => api.callsTo('PUT', '/scheduled-tasks/{id}').length === 1)
    expect((api.callsTo('PUT', '/scheduled-tasks/{id}')[0]!.options.body as { enabled: boolean }).enabled).toBe(false)
  })
})

describe('dupliquer', () => {
  it('ouvre une copie suspendue sous un autre nom, et la crée sans toucher à l’originale', async () => {
    const api = serve()
    const w = await mount(NewTaskPage, { route: `/scheduled-tasks/new?from=${TASK}` })
    await waitFor(() => w.find('[data-test="name"]').exists())
    await waitFor(() => w.findAll('[data-test="selected-machines"] [data-machine]').length === 1)
    expect((w.get('[data-test="name"]').element as HTMLInputElement).value).toBe('Nettoyage (copie)')
    await w.get('form').trigger('submit')
    await waitFor(() => api.callsTo('POST', '/scheduled-tasks').length === 1)
    const body = api.callsTo('POST', '/scheduled-tasks')[0]!.options.body as Record<string, unknown>
    expect(body).toMatchObject({ name: 'Nettoyage (copie)', script_id: SCRIPT, cron: '0 3 * * *', context: 'system', enabled: false })
    expect([...(body.machine_ids as string[])].sort()).toEqual([READ.id, UNREAD.id].sort())
    expect(api.callsTo('PUT', '/scheduled-tasks/{id}')).toEqual([])
  })
})

describe('formulaire : appareil dont la lecture échoue', () => {
  async function openForm() {
    const api = serve()
    const w = await mount(ScheduledTaskForm, { props: { task: task() }, global: { provide: { [RMM_CLIENT_KEY as symbol]: api.client } } })
    await waitFor(() => w.findAll('[data-test="selected-machines"] [data-machine]').length === 1)
    const sent = async () => {
      await w.get('form').trigger('submit')
      await waitFor(() => api.callsTo('PUT', '/scheduled-tasks/{id}').length === 1)
      return (api.callsTo('PUT', '/scheduled-tasks/{id}')[0]!.options.body as { machine_ids: string[] }).machine_ids
    }
    return { w, sent }
  }

  it('il reste dans la tâche enregistrée', async () => {
    const { sent } = await openForm()
    expect([...(await sent())].sort()).toEqual([READ.id, UNREAD.id].sort())
  })

  it('il est montré, et ne part que si la personne le retire', async () => {
    const { w, sent } = await openForm()
    const notice = w.get('[data-test="unread-machines"]')
    expect(notice.text()).toContain('1 appareil de cette tâche n’a pas pu être lu')
    expect(notice.text()).toContain(UNREAD.id.slice(0, 8))
    await notice.get(`[data-machine="${UNREAD.id}"] button`).trigger('click')
    expect(w.find('[data-test="unread-machines"]').exists()).toBe(false)
    expect(await sent()).toEqual([READ.id])
  })
})
