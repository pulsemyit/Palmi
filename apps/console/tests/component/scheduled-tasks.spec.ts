// Tâches planifiées (#464) : suspendre et supprimer restent proposés au rôle seul quand « Scripts » est
// coupé ; un appareil que la console n'a pas pu lire reste visé, et se voit, tant que la personne ne le
// retire pas.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import RmmMoreMenu from '~/components/RmmMoreMenu.vue'
import ScheduledTaskForm from '~/components/ScheduledTaskForm.vue'
import ScheduledTasksPage from '~/pages/scheduled-tasks/index.vue'
import type { MoreMenuItem } from '~/utils/more-menu'
import { RMM_CLIENT_KEY } from '~/utils/rmm-client'

import { createFakeClient, fail, GROUPS, machine, mount, ok, resetApp, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { client: null as unknown, can: ref<string[]>([]), canStop: ref<string[]>([]), org: ref<string | null>('org00000000000000000000000000001') }
})

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useRmmMe', () => () => ({ me: null, status: { value: 'success' }, can: (c: string) => h.can.value.includes(c), canStop: (c: string) => h.canStop.value.includes(c), reload: async () => {}, ready: async () => {} }))
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: h.org, allowed: () => true, user: { value: { id: 'u1' } } }))
// Sans session, la garde de navigation renvoie vers /login et la page n'est jamais montée.
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) } }))

const TASK = '7c7c7c7c-0000-4000-8000-000000000001'
const SCRIPT = '9e9e9e9e-0000-4000-8000-000000000001'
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

  it('une tâche déjà suspendue ne se suspend plus', async () => {
    serve(task({ enabled: false, next_run_at: null }))
    expect((await openList()).entries()).toEqual(['edit-task', 'delete-task'])
  })

  it('suspendre renvoie la tâche telle qu’enregistrée, seule son activation change', async () => {
    const api = serve()
    const { menu } = await openList()
    menu().find((i) => i.test === 'suspend-task')!.onSelect!()
    await waitFor(() => api.callsTo('PUT', '/scheduled-tasks/{id}').length === 1)
    expect(api.callsTo('PUT', '/scheduled-tasks/{id}')[0]!.options.body).toEqual({
      name: 'Nettoyage',
      script_id: SCRIPT,
      group_id: null,
      machine_ids: [READ.id, UNREAD.id],
      context: 'system',
      cron: '0 3 * * *',
      timezone: 'Europe/Paris',
      catchup_minutes: 60,
      timeout_secs: 600,
      maintenance_window_id: null,
      enabled: false,
    })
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
