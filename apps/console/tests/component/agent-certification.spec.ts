// Liste signée des versions d'agent certifiées (ADR 0049 § 7) sur l'écran des versions publiées : mention de chaque
// version, date et ancienneté de la liste, import réservé à l'administrateur de l'instance, refus traduits. Hors
// d'un profil d'instance, le serveur ne rend rien de tout cela et l'écran ne change pas.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import AgentUpdatesPage from '~/pages/agent-updates/index.vue'

import { createFakeClient, fail, mount, ok, resetApp, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { client: null as unknown, me: ref({ instance_admin: true }) }
})

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useRmmMe', () => () => ({ me: h.me, status: { value: 'success' }, can: () => true, canStop: () => true, reload: async () => {}, ready: async () => {} }))
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: null }) } }))

const release = (version: string, certified?: boolean) => ({
  id: `5a5a5a5a-0000-4000-8000-0000000000${version.replaceAll('.', '')}`, version, os_family: 'windows', arch: 'x86_64', kind: 'binary', file_name: 'rmm-agent.exe', sha256: 'ab'.repeat(32), size_bytes: 1000, notes: '', published_at: '2026-12-01T10:00:00Z', published_by: 'u1', retired_at: null,
  ...(certified === undefined ? {} : { certified }),
})
const LIST = { number: 7, issued_at: '2026-12-01T10:00:00Z', stale: false }
const state = (extra: Record<string, unknown> = {}) => ({ keys_available: true, list: LIST, list_refused: false, ...extra })

async function page(certification: unknown, put = () => ok(state()), items = [release('1.0.1', true), release('1.0.2', false)]) {
  const fake = createFakeClient({
    'GET /agent-update-campaigns': () => ok({ items: [], next_offset: null }),
    'GET /agent-releases': () => ok({ items, ...(certification ? { certification } : {}) }),
    'PUT /agent-certification': put,
  })
  h.client = fake.client
  const w = await mount(AgentUpdatesPage, { route: '/agent-updates' })
  await waitFor(() => w.findAll('[data-test="release-row"]').length === items.length)
  return { w, fake }
}

type Page = Awaited<ReturnType<typeof page>>['w']
async function drop(w: Page, content: string) {
  const input = w.get('[data-test="certification-file"]')
  Object.defineProperty(input.element, 'files', { value: [new File([content], 'liste.json')], configurable: true })
  await input.trigger('change')
}

beforeEach(async () => {
  await resetApp()
  h.me.value = { instance_admin: true }
})
afterEach(resetApp)

describe('versions d’agent certifiées', () => {
  it('hors profil : ni mention ni liste', async () => {
    const { w } = await page(null, undefined, [release('1.0.1')])
    expect(w.find('[data-test="certification"]').exists()).toBe(false)
    expect(w.find('[data-test="release-certified"]').exists()).toBe(false)
  })

  it('chaque version porte sa mention, la liste sa date', async () => {
    const { w } = await page(state())
    expect(w.findAll('[data-test="release-certified"]').map((x) => x.text())).toEqual(['Certifiée', 'Non certifiée'])
    expect(w.get('[data-test="certification-issued"]').text()).toMatch(/n° 7.*2026/)
    expect(w.find('[data-test="certification-warning"]').exists()).toBe(false)
  })

  it('au-delà de 180 jours : avertissement, mentions conservées', async () => {
    const { w } = await page(state({ list: { ...LIST, stale: true } }))
    expect(w.get('[data-test="certification-warning"]').text()).toContain('180 jours')
    expect(w.get('[data-test="release-certified"]').text()).toBe('Certifiée')
  })

  it('liste absente, refusée, ou serveur sans clé : dit clairement', async () => {
    const none = await page(state({ list: null }))
    expect(none.w.find('[data-test="certification-none"]').exists()).toBe(true)
    await resetApp()
    const refused = await page(state({ list: null, list_refused: true }))
    expect(refused.w.get('[data-test="certification-warning"]').text()).toContain('ne se vérifie plus')
    await resetApp()
    const noKeys = await page(state({ list: null, keys_available: false }))
    expect(noKeys.w.find('[data-test="certification-no-keys"]').exists()).toBe(true)
    expect(noKeys.w.find('[data-test="certification-file"]').exists()).toBe(false)
  })

  it('import : le fichier part à l’octet près, puis la page se relit', async () => {
    const { w, fake } = await page(state({ list: null }))
    const content = '{ "document": "{\\n}",  "signature": "v1:00" }\n'
    await drop(w, content)
    await waitFor(() => fake.callsTo('GET', '/agent-releases').length === 2)
    const [call] = fake.callsTo('PUT', '/agent-certification')
    const { body, bodySerializer } = call!.options as { body: unknown; bodySerializer: (b: unknown) => unknown }
    expect(bodySerializer(body)).toBe(content)
  })

  it('refus traduit ; fichier trop gros refusé sans envoi', async () => {
    const { w, fake } = await page(state(), () => fail(400, 'certified_list_bad_signature'))
    await drop(w, '{}')
    await waitFor(() => w.text().includes('sa signature n’est pas valable'))
    await drop(w, 'x'.repeat(256 * 1024 + 1))
    await waitFor(() => w.text().includes('256 Kio au plus'))
    expect(fake.callsTo('PUT', '/agent-certification')).toHaveLength(1)
  })

  it('import réservé à l’administrateur de l’instance', async () => {
    h.me.value = { instance_admin: false }
    const { w } = await page(state())
    expect(w.find('[data-test="certification-issued"]').exists()).toBe(true)
    expect(w.find('[data-test="certification-file"]').exists()).toBe(false)
  })
})
