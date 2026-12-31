// Onglet « Activité » d'un appareil (issue #456) : contenu d'une ligne et lien vers le détail, filtres envoyés
// à l'API, ce que l'écran dit sans le droit de lire le journal d'audit, durée de conservation, états vides.
import { mockNuxtImport, registerEndpoint } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { useNuxtApp } from '#imports'
import { DEVICE_CONTEXT } from '~/composables/useDeviceContext'
import ActivityTab from '~/pages/devices/[id]/activity.vue'

import en from '../../i18n/locales/en.json'
import { createFakeClient, fail, machine, mount, ok, resetApp, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { client: null as unknown, capabilities: ref<string[]>([]), meStatus: ref('success'), org: ref<string | null>('org00000000000000000000000000001') }
})

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useRmmMe', () => () => ({ me: null, status: h.meStatus, can: (c: string) => h.capabilities.value.includes(c), reload: async () => {}, ready: async () => {} }))
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: h.org, allowed: () => true }))
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) } }))

const CLAIRE = 'user0000000000000000000000000001'
registerEndpoint('/api/console/members', () => [{ userId: CLAIRE, name: 'Claire Morel', email: 'claire@exemple.fr' }])

const M = machine(2)
const ROUTE = `/devices/${M.id}/activity`
const PATH = '/machines/{id}/activity'

function entry(id: string, extra: Record<string, unknown>) {
  return { id, kind: 'script', occurred_at: '2026-11-27T10:15:00Z', actor_kind: 'user', actor_id: CLAIRE, via_ai: false, action: null, label: null, outcome: 'succeeded', duration_ms: null, execution_id: null, deployment_id: null, recording_id: null, scheduled_task_id: null, exit_code: null, ...extra }
}
const ENTRIES = [
  entry('1', { label: 'Get-Date', execution_id: 'e1', duration_ms: 65_000 }),
  entry('2', { kind: 'patch', label: 'Correctifs', deployment_id: 'd1', outcome: 'pending', actor_kind: 'system', actor_id: 'system:scheduled_task' }),
  entry('3', { kind: 'terminal', recording_id: 'r1' }),
  entry('4', { kind: 'remote_control', via_ai: true, outcome: 'unfinished' }),
  entry('5', { kind: 'file', action: 'upload', label: 'C:\\Temp\\outil.msi', outcome: 'failed', occurred_at: '2026-11-25T10:15:00Z' }),
  entry('6', { kind: 'help_request', actor_kind: 'device', actor_id: null, outcome: 'open', occurred_at: '2026-11-25T09:15:00Z' }),
]
const page = (items: unknown[], extra: Record<string, unknown> = {}) => ok({ items, next_offset: null, journal_included: true, history_days: 365, ...extra })

function show(route = ROUTE) {
  return mount(ActivityTab, { route, global: { provide: { [DEVICE_CONTEXT as symbol]: { machine: ref(M), reload: async () => {} } } } })
}

beforeEach(async () => {
  h.capabilities.value = ['view_machines', 'view_audit']
  h.meStatus.value = 'success'
  await resetApp()
})
afterEach(async () => {
  await resetApp()
})

describe('Activité d’un appareil', () => {
  it('chaque ligne dit quoi, qui et le résultat, et mène au détail quand il existe', async () => {
    h.client = createFakeClient({ [`GET ${PATH}`]: () => page(ENTRIES) }).client
    const w = await show()
    await waitFor(() => w.findAll('[data-test="activity-row"]').length === 6 && w.text().includes('Claire Morel'))
    const rows = w.findAll('[data-test="activity-row"]')
    const text = (i: number, test: string) => rows[i]!.get(`[data-test="${test}"]`).text()
    const href = (i: number) => (rows[i]!.find('[data-test="activity-link"]').exists() ? rows[i]!.get('[data-test="activity-link"]').attributes('href') : null)

    expect(text(0, 'activity-label')).toBe('Get-Date')
    expect(text(0, 'activity-duration')).toBe('durée 1:05')
    expect(rows.map((_, i) => href(i))).toEqual(['/executions/e1', '/deployments/d1', '/terminal-recordings/r1', null, null, null])
    expect(text(1, 'activity-actor')).toBe('Tâche planifiée')
    expect(text(3, 'activity-actor')).toBe('Agent IA, au nom de Claire Morel')
    expect(text(3, 'activity-outcome')).toBe('Fin non enregistrée')
    expect(rows[4]!.text()).toContain('Fichier envoyé vers l’appareil')
    expect(text(5, 'activity-actor')).toBe('Utilisateur de l’appareil')
    // Un titre par jour ; durée de conservation annoncée ; rien n'est masqué.
    expect(w.findAll('h3')).toHaveLength(2)
    expect(w.get('[data-test="activity-history"]').text()).toContain('365 jours, sauf les demandes d’aide')
    expect(w.find('[data-test="activity-restricted"]').exists()).toBe(false)
  })

  it('redémarrage depuis la fiche et passage planifié lancé à la main sont dits en clair', async () => {
    const items = [
      entry('1', { action: 'reboot', label: '# rmm:reboot delay=5', execution_id: 'e1' }),
      entry('2', { action: 'cancel_reboot', label: '# rmm:reboot-cancel', execution_id: 'e2' }),
      entry('3', { label: 'Stop-Service Spooler', scheduled_task_id: 't1' }),
      entry('4', { label: 'Stop-Service Spooler', scheduled_task_id: 't1', actor_kind: 'system', actor_id: 'system:scheduled_task' }),
    ]
    h.client = createFakeClient({ [`GET ${PATH}`]: () => page(items) }).client
    const w = await show()
    await waitFor(() => w.findAll('[data-test="activity-row"]').length === 4)
    const rows = w.findAll('[data-test="activity-row"]')
    expect(rows[0]!.text()).toContain('Redémarrage demandé')
    expect(rows[1]!.text()).toContain('Annulation d’un redémarrage')
    expect(w.text()).not.toContain('rmm:reboot')
    expect(rows.map((r) => r.find('[data-test="activity-label"]').exists())).toEqual([false, false, true, true])
    expect(rows.map((r) => r.find('[data-test="activity-manual"]').exists())).toEqual([false, false, true, false])
    expect(rows[2]!.get('[data-test="activity-manual"]').text()).toContain('Lancé à la main')
  })

  it('un marqueur de redémarrage que le serveur ne reconnaît pas reste un script, première ligne visible', async () => {
    h.client = createFakeClient({ [`GET ${PATH}`]: () => page([entry('1', { label: '# rmm:reboot delay=5', scheduled_task_id: 't1' })]) }).client
    const w = await show()
    await waitFor(() => w.find('[data-test="activity-row"]').exists())
    expect(w.get('[data-test="activity-label"]').text()).toBe('# rmm:reboot delay=5')
    expect(w.text()).not.toContain('Redémarrage demandé')
  })

  it('redémarrage déjà prévu ou rien à annuler : « Sans effet » et la raison au passé, pas « Échec »', async () => {
    // Codes de `shutdown.exe`, lus selon le système de l'appareil (Windows).
    const failed = (id: string, action: string, exit_code: number | null) => entry(id, { action, exit_code, outcome: 'failed' })
    const items = [failed('1', 'reboot', 1190), failed('2', 'cancel_reboot', 1116), failed('3', 'reboot', 5), failed('4', 'reboot', null), entry('5', { exit_code: 1190, outcome: 'failed' })]
    h.client = createFakeClient({ [`GET ${PATH}`]: () => page(items) }).client
    const w = await show()
    await waitFor(() => w.findAll('[data-test="activity-row"]').length === 5)
    expect(w.findAll('[data-test="activity-outcome"]').map((o) => o.text())).toEqual(['Sans effet', 'Sans effet', 'Échec', 'Échec', 'Échec'])
    const notes = w.findAll('[data-test="activity-no-effect"]').map((o) => o.text())
    expect(notes).toEqual([
      'Un arrêt ou un redémarrage était déjà prévu sur l’appareil : cette demande n’a rien changé.',
      'Aucun redémarrage n’était programmé, ou il était trop tard pour l’arrêter.',
    ])
  })

  it('session rejointe et transfert de sens inconnu sont nommés sans rien affirmer de plus', async () => {
    const items = [
      entry('1', { kind: 'remote_control', action: 'join' }),
      entry('2', { kind: 'terminal', action: 'join' }),
      entry('3', { kind: 'file', outcome: 'failed' }),
      entry('4', { kind: 'file', action: 'download' }),
    ]
    h.client = createFakeClient({ [`GET ${PATH}`]: () => page(items) }).client
    const w = await show()
    await waitFor(() => w.findAll('[data-test="activity-row"]').length === 4)
    const rows = w.findAll('[data-test="activity-row"]').map((r) => r.text())
    expect(rows[0]).toContain('Prise en main rejointe')
    expect(rows[1]).toContain('Session terminal rejointe')
    expect(rows[2]).toContain('Transfert de fichier')
    expect(rows[2]).not.toContain('récupéré')
    expect(rows[3]).toContain('Fichier récupéré de l’appareil')
  })

  it('page au-delà de la fin : ne dit pas qu’il n’y a aucune activité, et ramène au début', async () => {
    const fake = createFakeClient({ [`GET ${PATH}`]: () => page([]) })
    h.client = fake.client
    const w = await show(`${ROUTE}?offset=500`)
    await waitFor(() => w.find('[data-test="activity-past-end"]').exists())
    expect(w.find('[data-test="activity-empty"]').exists()).toBe(false)
    expect(w.text()).not.toContain('Aucune activité')
    await w.get('[data-test="activity-first"]').trigger('click')
    await waitFor(() => fake.callsTo('GET', PATH).at(-1)?.options.params?.query?.offset === 0)
  })

  it('sans le droit de lire le journal : types non proposés, ignorés dans l’URL, et l’écran le dit', async () => {
    h.capabilities.value = ['view_machines']
    const fake = createFakeClient({ [`GET ${PATH}`]: () => page([], { journal_included: false, history_days: null }) })
    h.client = fake.client
    const w = await show(`${ROUTE}?kind=terminal`)
    await waitFor(() => w.find('[data-test="activity-restricted"]').exists())
    expect(w.get('[data-test="activity-restricted"]').text()).toContain('votre rôle ne permet pas de lire le journal d’audit')
    expect(w.findAll('[data-test="activity-kind"] option').map((o) => o.attributes('value'))).toEqual(['', 'script', 'package', 'patch', 'help_request'])
    expect(fake.callsTo('GET', PATH).map((c) => c.options.params?.query)).toEqual([{ limit: 50, offset: 0 }])
    expect(w.find('[data-test="activity-history"]').exists()).toBe(false)
    expect(w.get('[data-test="activity-empty"]').text()).toBe('Aucune activité enregistrée sur cet appareil.')
  })

  it('n’interroge l’API qu’une fois le rôle connu', async () => {
    h.meStatus.value = 'pending'
    const fake = createFakeClient({ [`GET ${PATH}`]: () => page([]) })
    h.client = fake.client
    const w = await show(`${ROUTE}?kind=terminal`)
    expect(fake.calls).toHaveLength(0)
    h.meStatus.value = 'success'
    await waitFor(() => w.find('[data-test="activity-empty"]').exists())
    expect(fake.callsTo('GET', PATH)[0]?.options.params?.query).toMatchObject({ kind: 'terminal' })
  })

  it('filtres par type et par période, page suivante, étiquette retirable', async () => {
    const fake = createFakeClient({ [`GET ${PATH}`]: () => page(ENTRIES, { next_offset: 50 }) })
    h.client = fake.client
    const last = () => fake.callsTo('GET', PATH).at(-1)?.options.params?.query
    const w = await show(`${ROUTE}?since=2026-11-01&until=2026-11-30`)
    await waitFor(() => w.find('[data-test="activity-row"]').exists())
    // Jour de fin compris : l'API reçoit le lendemain, exclu.
    expect(last()).toMatchObject({ since: new Date(2026, 10, 1).toISOString(), until: new Date(2026, 11, 1).toISOString() })
    await w.get('[data-test="activity-next"]').trigger('click')
    await waitFor(() => last()?.offset === 50)
    await w.get('[data-test="activity-kind"]').setValue('script')
    await waitFor(() => last()?.kind === 'script')
    expect(last()?.offset).toBe(0)
    await w.get('[data-chip="since"]').trigger('click')
    await waitFor(() => last()?.since === undefined)
    expect(last()).toMatchObject({ kind: 'script' })
  })

  it('filtre sans résultat et échec de lecture ont chacun leur message', async () => {
    const fake = createFakeClient({ [`GET ${PATH}`]: () => page([]) })
    h.client = fake.client
    const w = await show(`${ROUTE}?kind=script`)
    await waitFor(() => w.find('[data-test="activity-empty"]').exists())
    expect(w.get('[data-test="activity-empty"]').text()).toBe('Aucune activité ne correspond aux filtres.')
    fake.routes[`GET ${PATH}`] = () => fail(500, 'internal')
    const failed = await show()
    await waitFor(() => failed.find('[data-test="load-error"]').exists())
    expect(failed.text()).toContain('Impossible de charger l’activité.')
  })

  it('en anglais', async () => {
    h.client = createFakeClient({ [`GET ${PATH}`]: () => page(ENTRIES) }).client
    const i18n = useNuxtApp().$i18n as unknown as { setLocaleMessage: (code: string, messages: unknown) => void; locale: { value: string } }
    i18n.setLocaleMessage('en', en)
    i18n.locale.value = 'en'
    const w = await show()
    await waitFor(() => w.find('[data-test="activity-row"]').exists())
    expect(w.text()).toContain('History is kept for 365 days')
    expect(w.text()).toContain('File sent to the device')
    expect(w.get('[data-kind="remote_control"] [data-test="activity-outcome"]').text()).toBe('End not recorded')
  })
})
