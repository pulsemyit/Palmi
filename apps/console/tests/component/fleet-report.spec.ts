// « Rapport du parc » (#553) : un essai par critère de l'issue (l'impression : tests/unit/fleet-report.spec.ts).
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useNuxtApp } from '#imports'
import DevicesPage from '~/pages/devices/index.vue'
import ReportPage from '~/pages/devices/report.vue'

import en from '../../i18n/locales/en.json'
import { createFakeClient, fail, GROUP_A, GROUPS, machine, mount, ok, resetApp, waitFor, type Handler } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    client: null as unknown,
    org: ref<string | null>('org00000000000000000000000000001'),
    organization: ref({ data: { id: 'org00000000000000000000000000001', name: 'Cabinet Exemple', logo: '/logo-exemple.png' as string | null } }),
  }
})

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useRmmMe', () => () => ({ me: null, status: { value: 'success' }, can: () => true, canStop: () => true, reload: async () => {}, ready: async () => {} }))
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: h.org, activeOrganization: h.organization, allowed: () => true }))
vi.mock('~/utils/auth-client', () => ({
  authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) },
}))

const PCS = [
  machine(1),
  machine(2, { os_version: '24H2' }),
  machine(3, { os_version: '24H2', inventory_at: '2026-01-05T08:00:00Z' }),
  machine(4, { os_family: 'linux', os_name: 'Debian', os_version: '13', last_seen_at: null, status: 'offline' }),
]
const scan = (i: number, scan_status: string, pending_count: number | null) => ({
  machine_id: PCS[i]!.id, hostname: PCS[i]!.hostname, group_id: GROUP_A, scan_status, pending_count,
  collected_at: pending_count === null ? null : '2026-11-01T08:00:00Z', last_failure_at: null, last_failure_code: null,
})
const summary = { machines: 3, never: 1, failed: 1, stale: 1 }

function serve(routes: Record<string, Handler> = {}, fleet: unknown[] = PCS) {
  const page = (items: unknown[], o: Record<string, unknown>) => {
    const q = (o.params as { query: { limit: number, offset?: number } }).query
    return ok({ items: items.slice(q.offset ?? 0, (q.offset ?? 0) + q.limit), total: items.length, next_offset: null })
  }
  const fake = createFakeClient({
    'GET /groups': () => ok({ items: GROUPS, next_offset: null }),
    'GET /machines': (o) => {
      const q = (o.params as { query: Record<string, unknown> }).query
      if (q.os) return page((fleet as { os_family: string }[]).filter((m) => m.os_family === q.os), o)
      if (q.not_seen_days) return page([PCS[3]], o)
      if (q.disk_free_below) return page([{ ...PCS[2], inventory_summary: { fullest_volume: { mount_point: 'C:', total_bytes: 100 * 1024 ** 3, free_bytes: 4 * 1024 ** 3 } } }], o)
      if (q.stale_inventory) return page([PCS[2]], o)
      return page(fleet, o)
    },
    'GET /windows-updates': (o) => {
      const severity = (o.params as { query: { severity: string } }).query.severity
      return ok({ items: [], total: severity === 'critical' ? 7 : 0, next_offset: null, summary })
    },
    'GET /windows-updates/machines': (o) => page([scan(0, 'never', null), scan(1, 'failed', 3), scan(2, 'stale', 2)], o),
    'GET /software/catalog': () => ok({ items: [{ name: 'Navigateur Exemple', publisher: 'Éditeur', version_count: 1, machine_count: 3 }], total: 1, next_offset: null, coverage: { machines: 4, never: 1, stale: 1 } }),
    ...routes,
  })
  h.client = fake.client
  return fake
}

async function report(route = '/devices/report') {
  const w = await mount(ReportPage, { route })
  await waitFor(() => !w.get('[data-test="print"]').element.hasAttribute('disabled'))
  return w
}

beforeEach(async () => {
  h.organization.value = { data: { id: h.org.value!, name: 'Cabinet Exemple', logo: '/logo-exemple.png' } }
  await resetApp()
})
afterEach(async () => {
  await resetApp()
  vi.unstubAllGlobals()
})

describe('Rapport du parc', () => {
  it('s’ouvre depuis Appareils et s’imprime avec le navigateur', async () => {
    serve()
    const devices = await mount(DevicesPage, { route: '/devices' })
    const items = devices.findComponent({ name: 'RmmMoreMenu' }).props('items') as { test?: string, to?: string }[]
    expect(items.find((i) => i.test === 'more-report')?.to).toBe('/devices/report')
    const print = vi.fn()
    vi.stubGlobal('print', print)
    window.print = print
    const w = await report()
    await w.get('[data-test="print"]').trigger('click')
    expect(print).toHaveBeenCalledOnce()
  })

  it('écrit les systèmes, les absents, les correctifs, les disques, les logiciels et la liste', async () => {
    serve()
    const w = await report()
    expect(w.findAll('[data-test="version-row"]').map((r) => r.text())).toHaveLength(3)
    expect(w.get('[data-test="absent-row"]').text()).toContain('PC-0004')
    expect(w.get('[data-test="severity-row"]').text()).toContain('7')
    expect(w.get('[data-test="disk-row"]').text()).toContain('C:')
    expect(w.get('[data-test="software-row"]').text()).toContain('Navigateur Exemple')
    expect(w.findAll('[data-test="device-row"]')).toHaveLength(4)
  })

  it('filtre par groupe, l’écrit, et laisse les logiciels de côté', async () => {
    const fake = serve()
    const w = await report(`/devices/report?group=${GROUP_A}`)
    expect(w.get('[data-test="report-group"]').text()).toContain('Siège — Lyon')
    expect(fake.callsTo('GET', '/machines').every((c) => c.options.params?.query?.group_id === GROUP_A)).toBe(true)
    expect(fake.callsTo('GET', '/windows-updates').every((c) => c.options.params?.query?.group_id === GROUP_A)).toBe(true)
    expect(fake.callsTo('GET', '/software/catalog')).toHaveLength(0)
    expect(w.get('[data-test="software-omitted"]').text()).toContain('groupe')
  })

  it('porte le nom, le logo et la date ; sans logo réglé, aucune image', async () => {
    serve()
    const w = await report()
    expect(w.get('[data-test="report-org"]').text()).toBe('Cabinet Exemple')
    expect(w.get('[data-test="report-logo"]').attributes('src')).toBe('/logo-exemple.png')
    expect(w.get('[data-test="report-date"]').text()).toMatch(/\d{4}.*\d{2}:\d{2}/)
    h.organization.value = { data: { id: h.org.value!, name: 'Cabinet Exemple', logo: null } }
    await waitFor(() => !w.find('[data-test="report-logo"]').exists())
  })

  it('ne fait jamais passer un relevé ancien, en échec ou absent pour « à jour »', async () => {
    serve()
    const w = await report()
    const cells = w.findAll('[data-test="pending"]').map((c) => c.text())
    expect(cells[0]).toBe('Jamais relevé')
    expect(cells[1]).toContain('échec')
    expect(cells[2]).toContain('ancien')
    expect(cells[3]).toBe('Sans objet')
    expect(w.get('[data-test="updates-outdated"]').text()).toContain('3')
    expect(w.get('[data-test="disks-stale"]').text()).toContain('1')
  })

  it('dit qu’une section refusée est absente, et un échec n’efface pas les autres', async () => {
    serve({
      'GET /software/catalog': () => fail(403, 'forbidden'),
      'GET /windows-updates': () => fail(500, 'internal'),
      'GET /windows-updates/machines': () => fail(500, 'internal'),
    })
    const w = await report()
    expect(w.get('[data-test="section-software"]').find('[data-test="section-forbidden"]').exists()).toBe(true)
    expect(w.findAll('[data-test="software-row"]')).toHaveLength(0)
    expect(w.get('[data-test="section-updates"]').find('[data-test="section-error"]').exists()).toBe(true)
    expect(w.get('[data-test="pending-error"]').exists()).toBe(true)
    expect(w.findAll('[data-test="device-row"]')).toHaveLength(4)
    expect(w.findAll('[data-test="pending"]')[0]!.text()).toBe('Non disponible')
  })

  it('limite la liste à 500 appareils et dit combien il en manque', async () => {
    serve({}, Array.from({ length: 512 }, (_, i) => machine(i + 1)))
    const w = await report()
    expect(w.findAll('[data-test="device-row"]')).toHaveLength(500)
    expect(w.get('[data-test="list-limited"]').text()).toContain('512')
    expect(w.get('[data-test="list-limited"]').text()).toContain('12')
  })

  it('existe en anglais', async () => {
    serve()
    const w = await report()
    const i18n = useNuxtApp().$i18n as unknown as { setLocaleMessage: (code: string, messages: unknown) => void, locale: { value: string } }
    i18n.setLocaleMessage('en', en)
    i18n.locale.value = 'en'
    await waitFor(() => w.text().includes('Fleet report'))
    expect(w.findAll('[data-test="pending"]')[0]!.text()).toBe('Never scanned')
  })
})
