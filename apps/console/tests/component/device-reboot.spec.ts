// Redémarrage depuis la fiche (#459) : où il est proposé et à qui, confirmation, demande envoyée,
// réponses justes (déjà prévu, hors ligne, annulation trop tardive), « revenu en ligne » seulement
// après une déconnexion constatée.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h as render, ref } from 'vue'

import DeviceReboot from '~/components/DeviceReboot.vue'
import RmmMoreMenu from '~/components/RmmMoreMenu.vue'
import { DEVICE_CONTEXT } from '~/composables/useDeviceContext'
import DevicePage from '~/pages/devices/[id].vue'
import UpdatesTab from '~/pages/devices/[id]/updates.vue'
import { cancelCommand, rebootCommand } from '~/utils/reboot'

import { createFakeClient, GROUPS, machine, mount, ok, resetApp, settle, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { client: null as unknown, capabilities: ref<string[]>([]), roleCapabilities: ref<string[]>([]) }
})

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useRmmMe', () => () => ({ me: null, status: ref('success'), can: (c: string) => h.capabilities.value.includes(c), canStop: (c: string) => h.capabilities.value.includes(c) || h.roleCapabilities.value.includes(c), reload: async () => {}, ready: async () => {} }))
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: ref('org00000000000000000000000000001'), allowed: () => true }))
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) } }))

const M = machine(2, { disabled_at: null, logged_on_users: ['CORP\\claire.morel'], inventory_at: '2026-11-27T09:00:00Z' })

interface World {
  status: string
  result: { status: string; exit_code: number | null }
  dispatched: boolean
  history: { id: string; script: string; created_at: string }[]
}

function api(world: Partial<World> = {}) {
  const w: World = { status: 'online', result: { status: 'completed', exit_code: 0 }, dispatched: true, history: [], ...world }
  let n = 0
  const fake = createFakeClient({
    'GET /groups': () => ok({ items: GROUPS, next_offset: null }),
    'GET /machines/{id}': () => ok({ ...M, status: w.status }),
    'GET /machines/{id}/inventory': () => ok(null),
    'GET /executions': () => ok({ items: w.history, next_offset: null }),
    'POST /executions': () => ok({ execution: { id: `e${++n}` }, dispatched: w.dispatched ? [M.id] : [], offline: w.dispatched ? [] : [M.id], unsupported: [] }, 201),
    'GET /executions/{id}/results': () => ok({ items: [{ machine_id: M.id, ...w.result }], next_offset: null }),
  })
  h.client = fake.client
  return { ...fake, world: w }
}

beforeEach(async () => {
  h.capabilities.value = ['view_machines', 'run_commands']
  h.roleCapabilities.value = []
  await resetApp()
})
afterEach(async () => {
  await resetApp()
})

/** Le composant seul, dans une fiche dont la machine suit `status`. */
async function reboot(extra: Record<string, unknown> = {}) {
  const current = ref({ ...M, ...extra })
  const Host = defineComponent({ setup: () => () => render(DeviceReboot, { pollMs: 15, ref: 'reboot' }) })
  const w = await mount(Host, { attachTo: document.body, global: { provide: { [DEVICE_CONTEXT as symbol]: { machine: current, reload: async () => {} } } } })
  const component = w.findComponent(DeviceReboot)
  return { w, open: () => (component.vm as unknown as { open: () => void }).open() }
}

const body = <T extends HTMLElement = HTMLElement>(test: string) => document.body.querySelector<T>(`[data-test="${test}"]`)
const phase = () => body('reboot-banner')?.getAttribute('data-phase')

async function submit(open: () => void, values: { delay?: string; message?: string } = {}) {
  open()
  await waitFor(() => !!body('reboot-delay'))
  if (values.delay) {
    const select = body<HTMLSelectElement>('reboot-delay')!
    select.value = values.delay
    select.dispatchEvent(new Event('change'))
  }
  if (values.message) {
    const area = body<HTMLTextAreaElement>('reboot-message')!
    area.value = values.message
    area.dispatchEvent(new Event('input'))
  }
  body('reboot-delay')!.closest('form')!.dispatchEvent(new Event('submit'))
}

const labels = (w: Awaited<ReturnType<typeof mount>>) => (w.findComponent(RmmMoreMenu).props('items') as { label: string }[]).map((i) => i.label)

describe('où « Redémarrer… » est proposé', () => {
  async function page(status: string, extra: Record<string, unknown> = {}) {
    const fake = api({ status })
    fake.routes['GET /machines/{id}'] = () => ok({ ...M, status, ...extra })
    const w = await mount(DevicePage, { route: `/devices/${M.id}` })
    await waitFor(() => w.find('[data-test="hostname"]').exists())
    return w
  }

  it('poste Windows, Linux ou macOS en ligne, avec le droit de lancer des scripts', async () => {
    for (const os_family of ['windows', 'linux', 'macos']) {
      expect(labels(await page('online', { os_family }))).toContain('Redémarrer…')
      await resetApp()
    }
  })

  it('jamais sans le droit, hors ligne, désactivé ou sur Android', async () => {
    h.capabilities.value = ['view_machines', 'manage_machines']
    expect(labels(await page('online'))).not.toContain('Redémarrer…')
    await resetApp()
    h.capabilities.value = ['view_machines', 'run_commands']
    for (const [status, extra] of [['offline', {}], ['online', { disabled_at: '2026-11-01T00:00:00Z' }], ['online', { os_family: 'android' }]] as const) {
      expect(labels(await page(status, extra))).not.toContain('Redémarrer…')
      await resetApp()
    }
  })

  it('onglet Correctifs : seulement quand un correctif listé demande un redémarrage', async () => {
    for (const [needs, available, shown] of [[true, true, true], [false, true, false], [true, false, false]] as const) {
      const fake = api()
      fake.routes['GET /machines/{id}/windows-updates'] = () =>
        ok({ collected_at: '2026-11-27T09:00:00Z', updates: [{ update_id: 'u', title: 'Cumul', kb_article_ids: [], reboot_required: needs, is_downloaded: false }] })
      const open = vi.fn()
      const w = await mount(UpdatesTab, { global: { provide: { [DEVICE_CONTEXT as symbol]: { machine: ref(M), reload: async () => {}, reboot: { available: computed(() => available), open } } } } })
      await waitFor(() => w.find('[data-update="u"]').exists())
      expect(w.find('[data-test="reboot-offer"]').exists()).toBe(shown)
      if (shown) {
        await w.get('[data-test="reboot-from-updates"]').trigger('click')
        expect(open).toHaveBeenCalledOnce()
      }
      await resetApp()
    }
  })
})

describe('confirmation et demande', () => {
  it('nomme la session ouverte et envoie la commande du système, au compte du service', async () => {
    const fake = api()
    const { open } = await reboot()
    open()
    await waitFor(() => !!body('reboot-session'))
    expect(document.body.textContent).toContain(`Redémarrer ${M.hostname} ?`)
    expect(body('reboot-session')!.textContent).toContain('CORP\\claire.morel')
    await submit(open, { delay: '15', message: 'À midi "pile"' })
    await waitFor(() => fake.callsTo('POST', '/executions').length === 1)
    const command = rebootCommand('windows', 15, 'À midi "pile"')
    expect(fake.callsTo('POST', '/executions')[0]!.options.body).toEqual({ machine_ids: [M.id], context: 'system', ...command, timeout_secs: 60 })
  })

  it('accepté : « redémarrage demandé », jamais « redémarré » ni « revenu en ligne » sur le code de retour', async () => {
    api()
    const { open } = await reboot()
    await submit(open)
    await waitFor(() => phase() === 'scheduled')
    await settle(30)
    expect(phase()).toBe('scheduled')
    expect(body('reboot-banner')!.textContent).toContain('Redémarrage demandé')
    expect(body('reboot-banner')!.textContent).not.toMatch(/redémarré|revenu en ligne/)
    expect(body('reboot-cancel')).not.toBeNull()
  })

  it('déjà prévu : le dit, et propose d’annuler', async () => {
    api({ result: { status: 'completed', exit_code: 1190 } })
    const { open } = await reboot()
    await submit(open)
    await waitFor(() => phase() === 'already')
    expect(body('reboot-banner')!.textContent).toContain('déjà prévu')
    expect(body('reboot-cancel')).not.toBeNull()
  })

  it('seconde demande refusée « déjà prévu » : garde le suivi du redémarrage déjà prévu', async () => {
    const fake = api()
    // La première demande est acceptée, l'appareil refuse la seconde.
    fake.routes['GET /executions/{id}/results'] = (opts) =>
      ok({ items: [{ machine_id: M.id, status: 'completed', exit_code: (opts.params as { path: { id: string } }).path.id === 'e2' ? 1190 : 0 }], next_offset: null })
    const { open } = await reboot()
    await submit(open, { delay: '5' })
    await waitFor(() => phase() === 'scheduled')
    const due = body('reboot-banner')!.textContent!.match(/prévu vers le (.+?)\./)![1]!
    await submit(open, { delay: '15' })
    await waitFor(() => !!body('reboot-banner')!.textContent?.includes('votre demande n’a rien changé'))
    await waitFor(() => phase() === 'scheduled')
    await settle(30)
    expect(phase()).toBe('scheduled')
    expect(body('reboot-execution')!.getAttribute('href')).toBe('/executions/e1')
    // L'échéance reste celle de la première demande, et le refus de la seconde est dit.
    expect(body('reboot-banner')!.textContent).toContain(`prévu vers le ${due}.`)
    expect(body('reboot-banner')!.textContent).toContain('votre demande n’a rien changé')
    expect(body('reboot-cancel')).not.toBeNull()
  })

  it('« Scripts » coupé : un redémarrage prévu par la console s’annule toujours, au rôle seul', async () => {
    h.capabilities.value = ['view_machines']
    h.roleCapabilities.value = ['run_commands']
    const history = [{ id: 'e0', script: rebootCommand('windows', 5, '').script, created_at: new Date().toISOString() }]
    const fake = api({ history })
    await reboot()
    await waitFor(() => !!body('reboot-cancel'))
    body('reboot-cancel')!.click()
    await waitFor(() => phase() === 'cancelled')
    expect(fake.callsTo('POST', '/executions').map((call) => call.options.body)).toEqual([
      { machine_ids: [M.id], context: 'system', ...cancelCommand('windows'), timeout_secs: 60 },
    ])
    await resetApp()
    // Sans le rôle : ni suivi ni annulation.
    h.roleCapabilities.value = []
    api({ history })
    await reboot()
    await settle(30)
    expect(body('reboot-banner')).toBeNull()
  })

  it('hors ligne à l’envoi : la demande n’est pas partie', async () => {
    api({ dispatched: false })
    const { open } = await reboot()
    await submit(open)
    await waitFor(() => phase() === 'offline')
    expect(body('reboot-banner')!.textContent).toContain('n’a pas été envoyée')
    expect(body('reboot-cancel')).toBeNull()
  })

  it('hors ligne avant de répondre : on ne sait pas', async () => {
    const fake = api({ result: { status: 'pending', exit_code: null } })
    const { open } = await reboot()
    await submit(open)
    await waitFor(() => phase() === 'waiting')
    fake.world.status = 'offline'
    await waitFor(() => phase() === 'noAnswer')
    expect(body('reboot-banner')!.textContent).toContain('on ne sait pas')
  })

  it('session perdue avant la réponse : ne dit pas que rien n’est programmé, et laisse annuler', async () => {
    api({ result: { status: 'failed', exit_code: null } })
    const { open } = await reboot()
    await submit(open)
    await waitFor(() => phase() === 'noAnswer')
    expect(body('reboot-banner')!.textContent).not.toContain('n’a pas été programmé')
    expect(body('reboot-cancel')).not.toBeNull()
  })

  it('une réponse sur la demande, arrivée après l’annulation, ne remplace pas son suivi', async () => {
    const fake = api({ result: { status: 'failed', exit_code: null } })
    const { open } = await reboot()
    await submit(open)
    await waitFor(() => phase() === 'noAnswer')
    // La relecture suivante du résultat de la demande est retenue en route.
    let release: (() => void) | undefined
    const answer = (result: World['result']) => ok({ items: [{ machine_id: M.id, ...result }], next_offset: null })
    fake.routes['GET /executions/{id}/results'] = (opts) => {
      if ((opts.params as { path: { id: string } }).path.id !== 'e1') return answer({ status: 'completed', exit_code: 0 })
      return new Promise((resolve) => (release = () => resolve(answer({ status: 'completed', exit_code: 0 }))))
    }
    await waitFor(() => !!release)
    body('reboot-cancel')!.click()
    await waitFor(() => phase() === 'cancelling')
    release!()
    await waitFor(() => phase() === 'cancelled')
    await settle(30)
    expect(phase()).toBe('cancelled')
  })

  it('annulation trop tardive : « rien à annuler », pas « annulé »', async () => {
    const fake = api()
    const { open } = await reboot()
    await submit(open)
    await waitFor(() => !!body('reboot-cancel'))
    fake.world.result = { status: 'completed', exit_code: 1116 }
    body('reboot-cancel')!.click()
    await waitFor(() => phase() === 'tooLate')
    expect(fake.callsTo('POST', '/executions')[1]!.options.body).toMatchObject(cancelCommand('windows'))
    expect(body('reboot-banner')!.textContent).toContain('trop tard')
  })

  it('annulation acceptée', async () => {
    api()
    const { open } = await reboot()
    await submit(open)
    await waitFor(() => !!body('reboot-cancel'))
    body('reboot-cancel')!.click()
    await waitFor(() => phase() === 'cancelled')
  })

  it('reprend depuis l’historique une demande en cours, et pas une demande annulée', async () => {
    const past = (id: string, script: string) => ({ id, script, created_at: new Date().toISOString() })
    api({ history: [past('e1', rebootCommand('windows', 5, '').script)] })
    await reboot()
    await waitFor(() => phase() === 'scheduled')
    await resetApp()
    const fake = api({ history: [past('e2', cancelCommand('windows').script), past('e1', rebootCommand('windows', 5, '').script)] })
    await reboot()
    await waitFor(() => fake.callsTo('GET', '/executions/{id}/results').length > 0)
    await settle(20)
    expect(body('reboot-banner')).toBeNull()
    expect(fake.callsTo('GET', '/executions')[0]!.options.params?.query).toEqual({ machine_id: M.id, limit: 20 })
  })

  it('« revenu en ligne » après une déconnexion constatée à l’échéance', async () => {
    // Demande faite il y a presque une minute, délai d'une minute : l'échéance est là.
    const fake = api({ history: [{ id: 'e1', script: rebootCommand('windows', 1, '').script, created_at: new Date(Date.now() - 50_000).toISOString() }] })
    await reboot()
    await waitFor(() => phase() === 'scheduled')
    fake.world.status = 'offline'
    await waitFor(() => phase() === 'down')
    fake.world.status = 'online'
    await waitFor(() => phase() === 'back')
    expect(body('reboot-banner')!.textContent).toContain('revenu en ligne')
  })
})
