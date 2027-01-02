// Coupure d'un instant (#525) : une lecture en échec n'accorde aucun droit, n'affiche aucune page protégée, et
// ne se fait passer ni pour un droit retiré, ni pour un parc vide, ni pour une déconnexion. Les vrais
// `useRmmMe`, `useMachineGroups` et garde de navigation sont exercés ; l'API et la session sont simulées.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h as hyper, ref, Suspense } from 'vue'

import { clearError, useError, useNuxtApp, useRmmMe, useRouter } from '#imports'
import ErrorPage from '~/error.vue'
import EnrollmentCreateModal from '~/components/EnrollmentCreateModal.vue'
import ScheduledTaskForm from '~/components/ScheduledTaskForm.vue'
import SidebarGroups from '~/components/SidebarGroups.vue'
import { DEVICE_CONTEXT } from '~/composables/useDeviceContext'
import { useMachineGroups } from '~/composables/useMachineGroups'
import DefaultLayout from '~/layouts/default.vue'
import guard from '~/middleware/auth.global'
import NewCampaignPage from '~/pages/agent-updates/new.vue'
import NewDeploymentPage from '~/pages/deployments/new.vue'
import DevicePage from '~/pages/devices/[id].vue'
import DesktopTab from '~/pages/devices/[id]/desktop.vue'
import EventsTab from '~/pages/devices/[id]/events.vue'
import FilesTab from '~/pages/devices/[id]/files.vue'
import ScriptsTab from '~/pages/devices/[id]/scripts.vue'
import TerminalTab from '~/pages/devices/[id]/terminal.vue'
import DevicesPage from '~/pages/devices/index.vue'
import PoliciesPage from '~/pages/settings/policies.vue'
import { RMM_CLIENT_KEY } from '~/utils/rmm-client'
import { TokenRefusedError } from '~/utils/token-cache'

import en from '../../i18n/locales/en.json'

import { createFakeClient, fail, type FakeResponse, GROUPS, machine, mount, ok, ORG, resetApp, settle, waitFor } from './helpers'

const OTHER_ORG = 'org00000000000000000000000000002'
const SESSION = { data: { user: { id: 'u1' }, session: {} }, error: null }

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    client: null as unknown,
    org: ref<string | null>(null),
    none: ref(null),
    count: ref(0),
    shellSession: ref({ data: null, error: null, isPending: true }),
    organizations: ref({ data: [] }),
    active: ref({ data: null }),
    getSession: null as unknown as () => Promise<unknown>,
    navigations: [] as unknown[],
  }
})

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useConsole', () => () => ({
  session: h.shellSession, organizations: h.organizations, activeOrganizationId: h.org, activeOrganization: h.active,
  user: h.none, role: h.none, isInstanceAdmin: h.none, refreshRole: async () => {}, allowed: () => true, signOut: async () => {},
}))
mockNuxtImport('watchPendingAiActions', () => () => ({ count: h.count }))
mockNuxtImport('watchHelpRequests', () => () => ({ count: h.count }))
mockNuxtImport('useColorMode', () => () => ({ value: 'light', preference: 'light' }))
mockNuxtImport('navigateTo', () => (to: unknown) => {
  h.navigations.push(to)
  return Promise.resolve()
})
// `getSession` posé par chaque essai ; avant (démarrage de l'application), une session ordinaire.
vi.mock('~/utils/auth-client', () => ({
  authClient: { getSession: () => (h.getSession ? h.getSession() : Promise.resolve({ data: { user: { id: 'u1' }, session: {} }, error: null })) },
}))
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options: Record<string, unknown> = {}
    cols = 80
    rows = 24
    loadAddon() {}
    open() {}
    onData() {}
    onResize() {}
    focus() {}
    write() {}
    reset() {}
    dispose() {}
  },
}))
vi.mock('@xterm/addon-fit', () => ({ FitAddon: class { fit() {} proposeDimensions() { return { cols: 120, rows: 30 } } } }))

const M = machine(2, { disabled_at: null })
const ALL = ['view_machines', 'manage_machines', 'manage_enrollment', 'remote_control', 'open_terminal', 'transfer_files', 'run_commands', 'read_event_logs', 'manage_packages', 'install_patches']

/** API simulée ; `down` : lectures en panne au moment de l'appel. */
function api() {
  const down = { me: false, groups: false }
  const fake = createFakeClient({
    'GET /me': () => (down.me ? fail(503, 'unavailable') : ok({ user_id: 'u1', organization_id: h.org.value, role: 'owner', capabilities: ALL })),
    'GET /groups': () => {
      if (down.groups) throw new TypeError('réseau coupé')
      return ok({ items: h.org.value === ORG ? GROUPS : [{ ...GROUPS[1], id: 'autre', name: 'Autre organisation' }], next_offset: null })
    },
    'GET /machines': () => ok({ items: [M], total: 1, next_offset: null }),
    'GET /machines/{id}': () => ok(M),
  })
  h.client = fake.client
  return { ...fake, down }
}

const context = () => ({ global: { provide: { [DEVICE_CONTEXT as symbol]: { machine: ref(M), reload: async () => {} } } } })

beforeEach(async () => {
  h.org.value = ORG
  h.getSession = async () => SESSION
  await resetApp()
  h.navigations = []
})
afterEach(resetApp)

describe('droits', () => {
  it.each([
    ['desktop', DesktopTab],
    ['terminal', TerminalTab],
    ['files', FilesTab],
    ['scripts', ScriptsTab],
    ['events', EventsTab],
  ])('onglet %s : « droits illisibles », sans accuser le rôle ni ouvrir l’onglet, sans relecture en boucle', async (tab, component) => {
    const fake = api()
    fake.down.me = true
    const w = await mount(component, { route: `/devices/${M.id}/${tab}`, ...context() })
    await waitFor(() => w.find('[data-test="rights-unreadable"]').exists())
    await settle(10)
    expect(w.text()).toContain('Vos droits n’ont pas pu être lus')
    expect(w.find(`[data-test="${tab}-forbidden"]`).exists()).toBe(false)
    expect(w.findAll('button')).toHaveLength(1)
    expect(fake.callsTo('GET', '/me')).toHaveLength(1)
  })

  it('« Réessayer » relit les droits et ouvre l’onglet', async () => {
    const fake = api()
    fake.down.me = true
    const w = await mount(TerminalTab, { route: `/devices/${M.id}/terminal`, ...context() })
    await waitFor(() => w.find('[data-test="rights-unreadable"]').exists())
    fake.down.me = false
    await w.get('[data-test="error-retry"]').trigger('click')
    await waitFor(() => w.find('[data-test="open-terminal"]').exists())
    expect(w.find('[data-test="rights-unreadable"]').exists()).toBe(false)
  })

  it('fiche d’un appareil : le dit, et « Prendre la main » n’accuse pas le rôle', async () => {
    const fake = api()
    fake.down.me = true
    const w = await mount(DevicePage, { route: `/devices/${M.id}` })
    await waitFor(() => w.find('[data-test="rights-unreadable"]').exists())
    expect(w.find('[data-test="tab-terminal"]').exists()).toBe(false)
    expect(w.get('[data-test="remote-control"]').attributes('data-reason')).toBe('rights.unreadable')
    expect(w.get('[data-test="remote-reason"]').text()).toBe('Indisponible : droits illisibles')
  })

  it.each([
    ['organisation fermée', 'organization_closed', 'Cette organisation a été résiliée'],
    ['adresse refusée', 'ip_not_allowed', 'Votre adresse IP n’est pas autorisée'],
    ['rôle inconnu', 'unknown_role', 'Votre rôle dans cette organisation n’est pas reconnu'],
    ['aucune organisation active', 'no_active_organization', 'Aucune organisation active'],
  ])('refus du serveur (%s) : le motif, sans « Réessayer » ni innocenter le rôle, et aucun droit', async (_name, code, reason) => {
    const fake = api()
    fake.routes['GET /me'] = () => fail(403, code)
    const w = await mount(TerminalTab, { route: `/devices/${M.id}/terminal`, ...context() })
    await waitFor(() => w.find('[data-test="rights-refused"]').exists())
    expect(w.text()).toContain(reason)
    expect(w.text()).not.toContain('Votre rôle n’est pas en cause')
    expect(w.findAll('button')).toHaveLength(0)
  })

  it.each([
    ['401 de /me', () => fail(401, 'unauthenticated')],
    ['renouvellement du jeton refusé', (): FakeResponse => { throw new TokenRefusedError(new Error('401')) }],
  ])('session expirée (%s) : le dit, aucun droit, et « Réessayer » relit les droits', async (_name, refused) => {
    const fake = api()
    const readable = fake.routes['GET /me']!
    fake.routes['GET /me'] = refused
    const w = await mount(TerminalTab, { route: `/devices/${M.id}/terminal`, ...context() })
    await waitFor(() => w.find('[data-test="rights-refused"]').exists())
    expect(w.text()).toContain('Session expirée : reconnectez-vous.')
    expect(w.text()).not.toContain('Votre rôle n’est pas en cause')
    expect(w.find('[data-test="open-terminal"]').exists()).toBe(false)
    fake.routes['GET /me'] = readable
    await w.get('[data-test="rights-refused"] [data-test="error-retry"]').trigger('click')
    await waitFor(() => w.find('[data-test="open-terminal"]').exists())
    expect(w.find('[data-test="rights-refused"]').exists()).toBe(false)
  })

  describe('Paramètres › Politiques', () => {
    const READONLY = ['features-readonly', 'ai-access-readonly', 'terminal-recording-readonly']
    async function open(me: () => FakeResponse | Promise<FakeResponse>) {
      const fake = api()
      Object.assign(fake.routes, {
        'GET /me': me,
        'GET /features': () => ok({ remote_control: true, terminal: true, scripts: true, files: true, packages: true, event_logs: true }),
        'GET /ai-access': () => ok({ enabled: false }),
        'GET /terminal-recording': () => ok({ enabled: true }),
        'GET /ip-allowlist': () => ok({ items: [], next_offset: null, restricted: false, client_ip: '203.0.113.7' }),
      })
      const w = await mount(PoliciesPage, { route: '/settings/policies' })
      await waitFor(() => ['features-details', 'ai-access-ip', 'terminal-recording-details'].every((id) => w.find(`[data-test="${id}"]`).exists()))
      await settle()
      return { w, shown: () => READONLY.filter((id) => w.find(`[data-test="${id}"]`).exists()) }
    }

    it('panne : un seul message en tête, aucune carte n’accuse le rôle', async () => {
      const { w, shown } = await open(() => fail(503, 'unavailable'))
      expect(w.findAll('[data-test="rights-unreadable"]')).toHaveLength(1)
      expect(shown()).toEqual([])
    })

    it('pendant la lecture : rien n’est affirmé ; une fois lus sans le droit : les cartes le disent', async () => {
      let answer!: (r: FakeResponse) => void
      const { w, shown } = await open(() => new Promise<FakeResponse>((resolve) => { answer = resolve }))
      const whileReading = shown()
      answer(ok({ user_id: 'u1', organization_id: ORG, role: 'technician', capabilities: ['view_machines'] }))
      await waitFor(() => shown().length === 3)
      expect(whileReading).toEqual([])
      expect(w.find('[data-test="rights-unreadable"]').exists()).toBe(false)
    })
  })

  const Rights = defineComponent({
    setup() {
      const { can, status, reload } = useRmmMe()
      return () => hyper('button', { 'data-test': 'rights', onClick: reload }, `${status.value}:${can('open_terminal')}`)
    },
  })

  it('une relecture en échec retire les droits déjà lus', async () => {
    const fake = api()
    const w = await mount(Rights)
    await waitFor(() => w.text() === 'success:true')
    fake.down.me = true
    await w.get('[data-test="rights"]').trigger('click')
    await waitFor(() => w.text() === 'error:false')
  })

  it('changement d’organisation : les droits de l’ancienne ne valent ni pendant la lecture, ni après son échec', async () => {
    const fake = api()
    const w = await mount(Rights)
    await waitFor(() => w.text() === 'success:true')
    fake.down.me = true
    const seen: string[] = []
    fake.routes['GET /me'] = async () => {
      await settle()
      seen.push(w.text())
      return fail(503, 'unavailable')
    }
    h.org.value = OTHER_ORG
    await waitFor(() => w.text() === 'error:false')
    expect(seen).toEqual(['pending:false'])
  })

  it('relus par la coque à la navigation suivante', async () => {
    const fake = api()
    fake.down.me = true
    const w = await mount(DefaultLayout, { route: '/help', slots: { default: () => hyper(Rights) }, global: { stubs: { SidebarDrawer: true, QuickSearch: true } } })
    await waitFor(() => w.get('[data-test="rights"]').text() === 'error:false')
    fake.down.me = false
    await useRouter().push('/help?relu=1')
    await waitFor(() => w.get('[data-test="rights"]').text() === 'success:true')
    // Une fois lus, une navigation ne les redemande pas.
    const read = fake.callsTo('GET', '/me').length
    await useRouter().push('/help?relu=2')
    await settle(10)
    expect(fake.callsTo('GET', '/me')).toHaveLength(read)
  })
})

describe('groupes', () => {
  const names = (w: { text: () => string }) => w.text()
  const Groups = defineComponent({
    setup() {
      const { groups, status, reload } = useMachineGroups()
      return () => hyper('button', { onClick: reload }, `${status.value}:${groups.value.map((g) => g.name).join('|')}`)
    },
  })

  it('relecture en échec : la dernière liste reste ; celle d’une autre organisation, jamais', async () => {
    const fake = api()
    const w = await mount(Groups)
    await waitFor(() => names(w).startsWith('success:'))
    const list = names(w).slice('success:'.length)
    expect(list).toContain('Serveurs')
    fake.down.groups = true
    await w.trigger('click')
    await waitFor(() => names(w).startsWith('error:'))
    expect(names(w)).toBe(`error:${list}`)

    h.org.value = OTHER_ORG
    await waitFor(() => names(w) === 'error:')
    fake.down.groups = false
    await w.trigger('click')
    await waitFor(() => names(w) === 'success:Autre organisation')
  })

  it('barre latérale : dit l’erreur, relit sur « Réessayer » et à la navigation', async () => {
    const fake = api()
    fake.down.groups = true
    const w = await mount(SidebarGroups, { route: '/help' })
    await waitFor(() => w.find('[data-test="sidebar-groups-error"]').exists())
    expect(w.text()).not.toContain('Aucun groupe')
    const read = fake.callsTo('GET', '/groups').length
    await w.get('[data-test="sidebar-groups-retry"]').trigger('click')
    await waitFor(() => fake.callsTo('GET', '/groups').length === read + 1)
    await waitFor(() => w.find('[data-test="sidebar-groups-error"]').exists())
    fake.down.groups = false
    await useRouter().push('/help?relu=3')
    await waitFor(() => w.text().includes('Serveurs'))
    expect(w.find('[data-test="sidebar-groups-error"]').exists()).toBe(false)
  })

  it('création d’un jeton : n’annonce pas « aucun groupe », et permet de réessayer', async () => {
    const fake = api()
    fake.down.groups = true
    const w = await mount(EnrollmentCreateModal, { props: { open: false } })
    await w.setProps({ open: true })
    const error = () => document.body.querySelector('[data-test="token-groups-error"]')
    await waitFor(() => error() !== null)
    expect(document.body.textContent).not.toContain('Créez d’abord un groupe')
    fake.down.groups = false
    error()!.querySelector<HTMLButtonElement>('[data-test="error-retry"]')!.click()
    await waitFor(() => document.body.querySelector(`[data-test="token-group"] option[value="${GROUPS[0]!.id}"]`) !== null)
    expect(error()).toBeNull()
  })
})

describe('groupes : liste des appareils et formulaires', () => {
  it('liste des appareils : le nombre de groupes n’est pas annoncé nul', async () => {
    const fake = api()
    fake.down.groups = true
    const w = await mount(DevicesPage, { route: '/devices' })
    await waitFor(() => w.text().includes('en ligne'))
    await settle()
    expect(w.text()).not.toContain('0 groupes')
  })

  it('liste des appareils : le filtre et le déplacement disent que les groupes n’ont pas pu être chargés', async () => {
    const fake = api()
    fake.down.groups = true
    const w = await mount(DevicesPage, { route: `/devices?selected=${M.id}` })
    await waitFor(() => w.find('[data-test="bulk-move"]').exists())
    await w.get('[data-test="bulk-move"]').trigger('click')
    const shown = (id: string) => document.body.querySelector(`[data-test="${id}"]`)
    await waitFor(() => !!shown('move-target'))
    expect(w.find('[data-test="filter-groups-error"]').exists()).toBe(true)
    expect(shown('move-groups-error')?.textContent).toContain('Impossible de charger les groupes.')
    fake.down.groups = false
    shown('move-groups-error')!.querySelector<HTMLElement>('[data-test="error-retry"]')!.click()
    await waitFor(() => !shown('move-groups-error'))
    expect(shown('move-target')!.textContent).toContain('Serveurs')
    expect(w.get('[data-test="filter-group"]').text()).toContain('Serveurs')
    expect(w.find('[data-test="filter-groups-error"]').exists()).toBe(false)
  })

  it.each([
    ['déploiement', NewDeploymentPage, '/deployments/new?kind=updates'],
    ['campagne d’agents', NewCampaignPage, '/agent-updates/new'],
    ['tâche planifiée', ScheduledTaskForm, '/scheduled-tasks/new'],
  ])('%s : dit que les groupes n’ont pas pu être chargés, et « Réessayer » les relit', async (_name, component, route) => {
    const fake = api()
    fake.down.groups = true
    Object.assign(fake.routes, {
      'GET /scripts': () => ok({ items: [], next_offset: null }),
      'GET /packages': () => ok({ items: [], next_offset: null }),
      'GET /maintenance-windows': () => ok({ items: [], next_offset: null }),
      'GET /agent-releases': () => ok({ items: [] }),
    })
    const w = await mount(component, { route, global: { provide: { [RMM_CLIENT_KEY as symbol]: fake.client } } })
    const targets = () => w.findAll('[role="radio"]').filter((b) => /groupe/i.test(b.text()))
    await waitFor(() => targets().length === 1)
    await targets()[0]!.trigger('click')
    await waitFor(() => w.find('[data-test="groups-error"]').exists())
    expect(w.get('[data-test="groups-error"]').text()).toContain('Impossible de charger les groupes.')
    fake.down.groups = false
    await w.get('[data-test="groups-error"] [data-test="error-retry"]').trigger('click')
    await waitFor(() => w.get('[data-test="group"]').text().includes('Serveurs'))
    expect(w.find('[data-test="groups-error"]').exists()).toBe(false)
  })
})

describe('de la garde à la page d’erreur', () => {
  const TARGET = '/devices?group=g1'
  const failing = async () => ({ data: null, error: { status: 503 } })
  const LayoutStub = defineComponent({ name: 'NuxtLayout', setup: (_props, { slots }) => () => hyper('div', slots.default?.()) })
  // Comme la racine de Nuxt : la page d'erreur remplace la page dès que l'erreur est posée.
  const Root = defineComponent({
    setup() {
      const error = useError()
      return () => (error.value ? hyper(Suspense, null, { default: () => hyper(ErrorPage, { error: error.value as never }) }) : hyper('div', { 'data-test': 'page' }))
    },
  })
  const stubs = { global: { stubs: { NuxtLayout: LayoutStub } } }
  let assign: ReturnType<typeof vi.spyOn>
  let reload: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {})
    reload = vi.spyOn(window.location, 'reload').mockImplementation(() => {})
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await clearError()
  })

  async function outage() {
    const w = await mount(Root, { route: '/help', ...stubs })
    expect(w.find('[data-test="page"]').exists()).toBe(true)
    h.getSession = failing
    await useRouter().push(TARGET).catch(() => {})
    await waitFor(() => w.find('[data-test="error-page"]').exists())
    expect(w.get('[data-test="error-status"]').text()).toBe('Erreur 503')
    expect(w.find('[data-test="page"]').exists()).toBe(false)
    return w
  }

  it('« Retour à l’accueil » : le dit tant que la panne dure, sans perdre la page demandée ; puis charge l’accueil', async () => {
    const w = await outage()
    const address = window.location.href
    await w.get('[data-test="error-home"]').trigger('click')
    await waitFor(() => w.find('[data-test="error-still-down"]').exists())
    expect(w.get('[data-test="error-still-down"]').text()).toBe('Le serveur ne répond toujours pas. Réessayez dans un instant.')
    expect(window.location.href).toBe(address)
    expect(assign).not.toHaveBeenCalled()
    h.getSession = async () => SESSION
    await w.get('[data-test="error-home"]').trigger('click')
    await waitFor(() => assign.mock.calls.length > 0)
    expect(assign.mock.calls).toEqual([['/']])
  })

  it('« Réessayer » : recharge la page demandée, y compris quand l’adresse est revenue à la page quittée', async () => {
    const w = await outage()
    window.history.replaceState(window.history.state, '', TARGET)
    await w.get('[data-test="error-reload"]').trigger('click')
    expect(reload).toHaveBeenCalledTimes(1)
    expect(assign).not.toHaveBeenCalled()
    // Précédent et Suivant : le routeur remet l'adresse de la page quittée.
    window.history.replaceState(window.history.state, '', '/help')
    await w.get('[data-test="error-reload"]').trigger('click')
    expect(assign.mock.calls).toEqual([[`${window.location.origin}${TARGET}`]])
  })

  it.each(['//exemple.test/x', 'https://exemple.test/x', '/\\exemple.test', '/.//exemple.test'])('adresse %s : jamais hors de la console', async (requested) => {
    window.history.replaceState(window.history.state, '', '/help')
    const w = await mount(ErrorPage, { props: { error: { statusCode: 503, data: { requested } } as never }, route: '/help', ...stubs })
    await waitFor(() => w.find('[data-test="error-reload"]').exists())
    await w.get('[data-test="error-reload"]').trigger('click')
    expect(new URL(String(assign.mock.calls[0]![0])).origin).toBe(window.location.origin)
  })

  it('en anglais', async () => {
    const i18n = useNuxtApp().$i18n as unknown as { setLocaleMessage: (code: string, messages: unknown) => void; locale: { value: string } }
    i18n.setLocaleMessage('en', en)
    i18n.locale.value = 'en'
    const w = await outageEnglish()
    await w.get('[data-test="error-home"]').trigger('click')
    await waitFor(() => w.find('[data-test="error-still-down"]').exists())
    expect(w.get('[data-test="error-still-down"]').text()).toBe('The server is still not responding. Try again in a moment.')
  })

  async function outageEnglish() {
    h.getSession = failing
    const w = await mount(ErrorPage, { props: { error: { statusCode: 503 } as never }, route: '/login', ...stubs })
    await waitFor(() => w.find('[data-test="error-home"]').exists())
    return w
  }
})

describe('session (garde de navigation)', () => {
  const go = async (path: string) => {
    const router = useRouter()
    return await guard(router.resolve(path) as Parameters<typeof guard>[0], router.currentRoute.value as Parameters<typeof guard>[1])
  }

  it.each([
    ['erreur 500', async () => ({ data: null, error: { status: 500 } })],
    ['erreur 503', async () => ({ data: null, error: { status: 503 } })],
    ['trop de demandes', async () => ({ data: null, error: { status: 429 } })],
    ['réseau coupé', async () => { throw new TypeError('Failed to fetch') }],
    ['réponse qui n’est pas une session', async () => ({ data: '<html></html>', error: null })],
  ])('%s : page d’erreur, ni connexion ni page protégée', async (_name, getSession) => {
    h.getSession = getSession
    await expect(go('/devices')).rejects.toMatchObject({ statusCode: 503, fatal: true })
    expect(h.navigations).toEqual([])
  })

  it.each([
    ['absente', { data: null, error: null }],
    ['refusée (401)', { data: null, error: { status: 401 } }],
    ['refusée (403)', { data: null, error: { status: 403 } }],
  ])('session %s : écran de connexion', async (_name, answer) => {
    h.getSession = async () => answer
    await go('/devices')
    expect(h.navigations).toEqual([{ path: '/login', query: { redirect: '/devices' } }])
  })

  it('jeton refusé (exception sans statut) : écran de connexion, pas la page d’erreur', async () => {
    h.getSession = async () => { throw new TokenRefusedError(new Error('401')) }
    await go('/devices')
    expect(h.navigations).toEqual([{ path: '/login', query: { redirect: '/devices' } }])
  })

  it('session lue : la page s’ouvre ; page publique : ouverte même si la session est illisible', async () => {
    expect(await go('/devices')).toBeUndefined()
    h.getSession = async () => { throw new TypeError('Failed to fetch') }
    expect(await go('/login')).toBeUndefined()
    expect(h.navigations).toEqual([])
  })
})
