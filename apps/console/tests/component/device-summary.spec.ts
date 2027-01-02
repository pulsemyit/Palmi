// « Copier le résumé » de la fiche (#521) : entrée du menu, inventaire absent, en chargement ou en
// erreur, données facultatives décochées, presse-papiers accepté ou refusé.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import DeviceSummaryModal from '~/components/DeviceSummaryModal.vue'
import RmmMoreMenu from '~/components/RmmMoreMenu.vue'
import DevicePage from '~/pages/devices/[id].vue'

import { createFakeClient, fail, GROUPS, type Handler, machine, mount, ok, resetApp, settle, waitFor } from './helpers'

const h = await vi.hoisted(async () => ({ client: null as unknown }))

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useRmmMe', () => () => ({ me: null, status: ref('success'), can: () => false, canStop: () => false, reload: async () => {}, ready: async () => {} }))
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: ref('org00000000000000000000000000001'), allowed: () => true }))
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) } }))

const M = machine(1, { disabled_at: null })

const INVENTORY = {
  machine_id: M.id,
  received_at: '2026-11-27T09:00:00Z',
  collected_at: '2026-11-27T08:59:00Z',
  hostname: M.hostname,
  os: { family: 'windows', name: 'Windows 11 Pro', version: '23H2', build: '22631.4460', arch: 'x86_64' },
  hardware: { cpu_model: 'Intel Core i5', cpu_cores: 10, cpu_threads: 12, memory_bytes: 1024 ** 3, model: 'Latitude 5430', serial_number: 'ABC1234' },
  disks: [],
  network: [{ name: 'Ethernet', addresses: ['10.0.0.12/24'], mac_address: null }],
  logged_on_users: ['CORP\\claire.morel'],
  software_count: 0,
}

const writeText = vi.fn(async (_text: string) => {})

beforeEach(async () => {
  await resetApp()
  writeText.mockReset()
  writeText.mockImplementation(async () => {})
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
})
afterEach(async () => {
  await resetApp()
})

const find = <T extends HTMLElement = HTMLElement>(test: string) => document.body.querySelector<T>(`[data-test="${test}"]`)
const text = () => find<HTMLTextAreaElement>('summary-text')?.value ?? ''
const copyButton = () => [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Copier')

async function open(inventory: Handler = () => ok(INVENTORY), read: Handler = () => ok(M), shown = M) {
  const fake = createFakeClient({ 'GET /machines/{id}': read, 'GET /machines/{id}/inventory': inventory })
  h.client = fake.client
  const w = await mount(DeviceSummaryModal, { props: { machine: shown } })
  ;(w.vm as unknown as { open: () => void }).open()
  await waitFor(() => !!find('summary-text') || !!find('summary-pending'))
  return { ...fake, w }
}

describe('« Copier le résumé »', () => {
  it('le menu de la fiche ouvre le résumé, même sans aucun droit de gestion', async () => {
    const fake = createFakeClient({
      'GET /groups': () => ok({ items: GROUPS, next_offset: null }),
      'GET /machines/{id}': () => ok(M),
      'GET /machines/{id}/inventory': () => ok(INVENTORY),
    })
    h.client = fake.client
    const w = await mount(DevicePage, { route: `/devices/${M.id}` })
    await waitFor(() => w.find('[data-test="hostname"]').exists())
    const items = w.findComponent(RmmMoreMenu).props('items') as { label: string; onSelect: () => void }[]
    items.find((i) => i.label === 'Copier le résumé')!.onSelect()
    await waitFor(() => !!find('summary-text'))
    expect(text()).toContain('N° de série : ABC1234')
    expect(text()).toContain(`/devices/${M.id}`)
    expect(text()).toMatch(/Fiche : https?:\/\//)
  })

  it('utilisateurs et adresses décochés au départ, puis ajoutés au texte copié ; décochés à la réouverture', async () => {
    const { w } = await open()
    await waitFor(() => !!find('summary-users'))
    for (const test of ['summary-users', 'summary-addresses']) expect(find(test)!.getAttribute('aria-checked')).toBe('false')
    expect(text()).not.toMatch(/claire|10\.0\.0\.12/)

    find('summary-users')!.click()
    find('summary-addresses')!.click()
    await waitFor(() => text().includes('10.0.0.12'))
    expect(text()).toContain('CORP\\claire.morel')
    const shown = text()
    copyButton()!.click()
    await waitFor(() => writeText.mock.calls.length === 1)
    expect(writeText.mock.calls[0]![0]).toBe(shown)

    await settle()
    ;(w.vm as unknown as { open: () => void }).open()
    await waitFor(() => find('summary-users')?.getAttribute('aria-checked') === 'false')
    expect(text()).not.toContain('claire')
  })

  it('presse-papiers refusé : signalé, texte sélectionné pour la copie à la main', async () => {
    writeText.mockRejectedValue(new Error('refus'))
    await open()
    await waitFor(() => !!find('summary-text'))
    copyButton()!.click()
    await waitFor(() => document.body.textContent!.includes('Le navigateur a refusé la copie'))
    const area = find<HTMLTextAreaElement>('summary-text')!
    expect(area.readOnly).toBe(true)
    expect(document.activeElement).toBe(area)
    expect([area.selectionStart, area.selectionEnd]).toEqual([0, area.value.length])
  })

  it('chargement : pas de copie tant que l’inventaire n’est pas lu', async () => {
    await open(() => new Promise(() => {}))
    expect(find('summary-pending')).not.toBeNull()
    expect(find('summary-text')).toBeNull()
    expect(copyButton()!.disabled).toBe(true)
  })

  it('sans inventaire : signalé, résumé de la fiche, sans case à cocher', async () => {
    await open(() => fail(404, 'not_found'))
    await waitFor(() => !!find('summary-no-inventory'))
    expect(text()).toContain(`Nom : ${M.hostname}`)
    expect(text()).not.toContain('Date de l’inventaire')
    expect(find('summary-users')).toBeNull()
    expect(find('summary-addresses')).toBeNull()
    expect(copyButton()!.disabled).toBe(false)
  })

  it('l’état et le nom viennent de la fiche relue à l’ouverture, pas de la fiche affichée', async () => {
    await open(undefined, () => ok({ ...M, hostname: 'PC-RENOMME', status: 'offline' }), machine(1, { status: 'online', disabled_at: null }))
    await waitFor(() => !!find('summary-text'))
    expect(text()).toContain('Nom : PC-RENOMME')
    expect(text()).not.toContain('en ligne')
    expect(text()).toContain('Dernière connexion : ')
  })

  it('fiche non relue : pas d’« en ligne », résumé signalé incomplet, puis relu par « Réessayer »', async () => {
    let calls = 0
    const online = machine(1, { status: 'online', disabled_at: null })
    const fake = await open(undefined, () => (++calls === 1 ? fail(500, 'internal') : ok(online)), online)
    await waitFor(() => !!find('summary-text'))
    expect(text()).not.toContain('en ligne')
    expect(text()).toContain('Dernière connexion : ')
    expect(find('summary-machine-error')!.textContent).toContain('le résumé est incomplet')
    find('error-retry')!.click()
    await waitFor(() => text().includes('en ligne le '))
    expect(find('summary-machine-error')).toBeNull()
    expect(fake.callsTo('GET', '/machines/{id}/inventory')).toHaveLength(2)
  })

  it('réponse en retard d’une ouverture précédente : ignorée', async () => {
    let release = () => {}
    let calls = 0
    const { w } = await open(undefined, () => (++calls === 1 ? new Promise((r) => (release = () => r(ok({ ...M, hostname: 'PC-PERIME' })))) : ok(M)))
    ;(w.vm as unknown as { open: () => void }).open()
    await waitFor(() => text().includes(M.hostname))
    release()
    await settle()
    expect(text()).not.toContain('PC-PERIME')
  })

  it('changement d’appareil : le dialogue se ferme et la réponse de l’ancien est ignorée', async () => {
    let release = () => {}
    const { w } = await open(() => new Promise((r) => (release = () => r(ok(INVENTORY)))))
    await w.setProps({ machine: machine(3, { disabled_at: null }) })
    release()
    await settle()
    await waitFor(() => !find('summary-text') && !find('summary-pending'))
  })

  it('le texte a une marge dans son champ', async () => {
    await open()
    await waitFor(() => !!find('summary-text'))
    expect(find('summary-text')!.className).toContain('py-2.5!')
  })

  it('inventaire en erreur : signalé comme incomplet, puis relu par « Réessayer »', async () => {
    let calls = 0
    await open(() => (++calls === 1 ? fail(500, 'internal') : ok(INVENTORY)))
    await waitFor(() => !!find('summary-inventory-error'))
    expect(find('summary-inventory-error')!.textContent).toContain('le résumé est incomplet')
    expect(text()).not.toContain('ABC1234')
    find('error-retry')!.click()
    await waitFor(() => text().includes('ABC1234'))
    expect(find('summary-inventory-error')).toBeNull()
  })

  it('fiche et inventaire en erreur : un seul bloc et un seul « Réessayer », qui relit les deux', async () => {
    let failing = true
    await open(() => (failing ? fail(500, 'internal') : ok(INVENTORY)), () => (failing ? fail(500, 'internal') : ok(M)))
    await waitFor(() => !!find('summary-text'))
    expect(document.body.querySelectorAll('[data-error-state]')).toHaveLength(1)
    expect(document.body.querySelectorAll('[data-test="error-retry"]')).toHaveLength(1)
    expect(document.body.querySelector('[data-error-state]')!.textContent).toContain('le résumé est incomplet')
    failing = false
    find('error-retry')!.click()
    await waitFor(() => text().includes('ABC1234'))
    expect(document.body.querySelector('[data-error-state]')).toBeNull()
  })
})
