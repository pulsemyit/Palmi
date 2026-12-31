// Carte « Étiquettes et note » de la fiche (#458) : lecture seule sans le droit de gérer les appareils, étiquettes
// ajoutées et retirées une à une, note modifiée par quelqu'un d'autre pendant la saisie.
import { mockNuxtImport, registerEndpoint } from '@nuxt/test-utils/runtime'
import { createRmmApiClient } from '@rmm/api-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { useRouter } from '#imports'
import DeviceAnnotations from '~/components/DeviceAnnotations.vue'
import { DEVICE_CONTEXT, type DeviceContext } from '~/composables/useDeviceContext'
import DevicePage from '~/pages/devices/[id].vue'
import GeneralTab from '~/pages/devices/[id]/index.vue'

import { createFakeClient, fail, GROUPS, type FakeResponse, machine, mount, ok, resetApp, settle, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { client: null as unknown, capabilities: ref<string[]>([]) }
})
mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useRmmMe', () => () => ({ me: null, status: { value: 'success' }, can: (c: string) => h.capabilities.value.includes(c), canStop: (c: string) => h.capabilities.value.includes(c), reload: async () => {}, ready: async () => {} }))
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: ref('org00000000000000000000000000001'), allowed: () => true }))
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) } }))
registerEndpoint('/api/console/members', () => [{ userId: 'u1', name: 'Camille Roy', email: 'camille@exemple.fr' }])

const note = (text: string, revision: string, by = 'u1') => ({ text, revision, updated_by: by, updated_at: '2026-12-01T10:00:00Z' })

/** Fiche dont `reload` prend l'état du « serveur ». */
async function card(initial: Record<string, unknown>, routes: Parameters<typeof createFakeClient>[0] = {}) {
  const server = { ...machine(2), tags: [] as string[], ...initial } as Record<string, unknown>
  const current = ref({ ...server })
  const api = createFakeClient({ 'GET /machine-tags': () => ok({ items: [], next_offset: null }), ...routes })
  h.client = api.client
  const reload = async () => {
    current.value = { ...server } as typeof current.value
    return true
  }
  const w = await mount(DeviceAnnotations, { global: { provide: { [DEVICE_CONTEXT as symbol]: { machine: current, reload } } } })
  return { w, api, server }
}

beforeEach(async () => {
  h.capabilities.value = ['view_machines', 'manage_machines']
  await resetApp()
})
afterEach(async () => {
  await resetApp()
})

describe('étiquettes et note d’un appareil', () => {
  it('sans le droit de gérer les appareils : lecture seule, auteur nommé', async () => {
    h.capabilities.value = ['view_machines']
    const { w } = await card({ tags: ['a', 'b', 'c', 'd'], note: note('Ligne 1\nLigne 2', 'r1') })
    expect(w.findAll('[data-test="tag-list"] li').map((li) => li.text())).toEqual(['a', 'b', 'c', 'd'])
    expect(w.get('[data-test="note-text"]').element.textContent).toBe('Ligne 1\nLigne 2')
    await waitFor(() => w.get('[data-test="note-byline"]').text().includes('Camille Roy'))
    expect(w.find('input').exists()).toBe(false)
    expect(w.find('[data-test="note-edit"]').exists()).toBe(false)
  })

  it('étiquettes : seule la différence part, au clavier comme au bouton', async () => {
    const { w, api, server } = await card({ tags: ['Paie'] }, {
      'POST /machine-tags': (opts) => {
        const body = opts.body as { add: string[]; remove: string[] }
        server.tags = [...(server.tags as string[]).filter((tag) => !body.remove.includes(tag)), ...body.add]
        return ok({ changed: 1 })
      },
    })
    const id = machine(2).id
    const bodies = () => api.callsTo('POST', '/machine-tags').map((c) => c.options.body)
    const input = w.get('[data-test="tags-input"]')
    await input.setValue('VIP')
    await input.trigger('keydown', { key: 'Enter' })
    await waitFor(() => w.findAll('[data-remove-tag]').length === 2)
    // Déjà posée, à la casse près : rien ne part.
    await input.setValue('paie')
    await w.get('[data-test="tags-add"]').trigger('click')
    await w.get('[data-remove-tag="Paie"]').trigger('click')
    await waitFor(() => w.findAll('[data-remove-tag]').length === 1)
    expect(bodies()).toEqual([
      { machine_ids: [id], add: ['VIP'], remove: [] },
      { machine_ids: [id], add: [], remove: ['Paie'] },
    ])
    await input.setValue('x'.repeat(41))
    expect(w.get('[data-test="tags-add"]').attributes('disabled')).toBeDefined()
    expect(input.attributes('aria-invalid')).toBe('true')
  })

  it('étiquette refusée ou envoi coupé : le texte saisi revient, devant ce qui a été tapé depuis', async () => {
    let answer: () => FakeResponse | Promise<FakeResponse> = () => fail(409, 'too_many_tags')
    const { w } = await card({ tags: ['Paie'] }, { 'POST /machine-tags': () => answer() })
    const input = w.get('[data-test="tags-input"]')
    const text = () => (input.element as HTMLInputElement).value
    await input.setValue('VIP')
    await input.trigger('keydown', { key: 'Enter' })
    await waitFor(() => w.text().includes('au plus 20 étiquettes'))
    await waitFor(() => text() === 'VIP')
    expect(w.findAll('[data-remove-tag]')).toHaveLength(1)

    let cut = () => {}
    answer = () => new Promise((_, reject) => { cut = () => reject(new TypeError('Failed to fetch')) })
    await w.get('[data-test="tags-add"]').trigger('click')
    await waitFor(() => text() === '')
    await input.setValue('Atelier')
    cut()
    await waitFor(() => text() === 'VIP, Atelier')

    // Un retrait refusé n'ajoute rien au champ.
    answer = () => fail(500, 'internal')
    await w.get('[data-remove-tag="Paie"]').trigger('click')
    await waitFor(() => w.text().includes('Erreur interne du serveur.'))
    expect(text()).toBe('VIP, Atelier')

    answer = () => ok({ changed: 1 })
    await w.get('[data-test="tags-add"]').trigger('click')
    await waitFor(() => text() === '')
  })

  it('note changée par quelqu’un d’autre : rien n’est écrasé, le texte en cours est gardé', async () => {
    const { w, api, server } = await card({ note: note('avant', 'r1') }, {
      'PUT /machines/{id}/note': (opts) => {
        const body = opts.body as { text: string; base_revision: string | null }
        if (body.base_revision !== (server.note as { revision: string }).revision) return fail(409, 'note_changed')
        server.note = note(body.text, 'r3')
        return ok({ note: server.note })
      },
    })
    await w.get('[data-test="note-edit"]').trigger('click')
    const field = w.get('[data-test="note-field"]')
    expect((field.element as HTMLTextAreaElement).value).toBe('avant')
    await field.setValue('mon texte')
    server.note = note('écrit par un collègue', 'r2', 'u2')
    await w.get('form').trigger('submit')
    await waitFor(() => w.text().includes('Quelqu’un a modifié cette note'))
    expect(w.get('[data-test="note-text"]').text()).toBe('écrit par un collègue')
    expect((field.element as HTMLTextAreaElement).value).toBe('mon texte')
    expect(w.get('[data-test="note-save"]').text()).toBe('Remplacer la note')
    await w.get('form').trigger('submit')
    await waitFor(() => !w.find('[data-test="note-field"]').exists())
    expect(w.get('[data-test="note-text"]').text()).toBe('mon texte')
    expect(api.callsTo('PUT', '/machines/{id}/note').map((c) => (c.options.body as { base_revision: string }).base_revision)).toEqual(['r1', 'r2'])
  })

  it('première note : aucune révision citée ; au-delà de 500 caractères, pas d’envoi', async () => {
    const { w, api } = await card({}, { 'PUT /machines/{id}/note': () => fail(500, 'internal') })
    await w.get('[data-test="note-edit"]').trigger('click')
    const field = w.get('[data-test="note-field"]')
    await field.setValue('é'.repeat(501))
    expect(w.get('[data-test="note-save"]').attributes('disabled')).toBeDefined()
    await field.setValue('é'.repeat(500))
    await w.get('form').trigger('submit')
    await waitFor(() => w.text().includes('Erreur interne du serveur.'))
    expect(api.callsTo('PUT', '/machines/{id}/note').map((c) => (c.options.body as { base_revision: null }).base_revision)).toEqual([null])
    expect((field.element as HTMLTextAreaElement).value).toHaveLength(500)
  })
})

// La vraie page, avec son onglet Général : c'est elle qui relit la fiche, et qui pourrait détruire la carte.
describe('fiche relue sans succès', () => {
  const M = machine(2, { disabled_at: null, tags: ['Paie'], note: note('avant', 'r1') })
  const OTHER = machine(4, { disabled_at: null, tags: [], note: null })
  const down = () => { throw new TypeError('Failed to fetch') }

  async function page(routes: Parameters<typeof createFakeClient>[0] = {}) {
    const world = { read: null as null | ((id: string) => FakeResponse | Promise<FakeResponse>) }
    const api = createFakeClient({
      'GET /groups': () => ok({ items: GROUPS, next_offset: null }),
      'GET /machine-tags': () => ok({ items: [], next_offset: null }),
      'GET /machines/{id}': (opts) => {
        const { id } = (opts.params as { path: { id: string } }).path
        return world.read ? world.read(id) : ok(id === M.id ? M : OTHER)
      },
      ...routes,
    })
    h.client = api.client
    const w = await mount(DevicePage, { route: `/devices/${M.id}`, global: { stubs: { NuxtPage: GeneralTab } } })
    return { w, api, world }
  }
  type Page = Awaited<ReturnType<typeof page>>['w']
  const field = (w: Page) => w.get('[data-test="note-field"]').element as HTMLTextAreaElement
  async function write(w: Page, text: string) {
    await waitFor(() => w.find('[data-test="note-edit"]').exists())
    await w.get('[data-test="note-edit"]').trigger('click')
    await w.get('[data-test="note-field"]').setValue(text)
  }

  it('étiquette enregistrée puis coupure : l’onglet et la note en cours restent, « Réessayer » relit', async () => {
    const { w, world } = await page({ 'POST /machine-tags': () => ok({ changed: 1 }) })
    await write(w, 'mon brouillon')
    for (const [tag, read] of [['VIP', down], ['Atelier', () => fail(503, 'unavailable')]] as const) {
      world.read = read
      await w.get('[data-test="tags-input"]').setValue(tag)
      await w.get('[data-test="tags-add"]').trigger('click')
      await waitFor(() => w.find('[data-test="reload-error"]').exists())
      expect(w.find('[data-test="load-error"]').exists()).toBe(false)
      expect(field(w).value).toBe('mon brouillon')
      // Enregistrée : affichée malgré la relecture manquée.
      expect(w.find(`[data-remove-tag="${tag}"]`).exists()).toBe(true)
      world.read = null
      await w.get('[data-test="reload-error"] [data-test="error-retry"]').trigger('click')
      await waitFor(() => !w.find('[data-test="reload-error"]').exists())
      expect(field(w).value).toBe('mon brouillon')
    }
  })

  it('note changée par quelqu’un d’autre, puis coupure : le texte reste, sans annoncer une version absente', async () => {
    const { w, api, world } = await page({ 'PUT /machines/{id}/note': () => fail(409, 'note_changed') })
    await write(w, 'mon texte')
    world.read = down
    await w.get('form').trigger('submit')
    await waitFor(() => w.text().includes('sa version n’a pas pu être chargée'))
    expect(field(w).value).toBe('mon texte')
    expect(w.text()).not.toContain('La version actuelle est affichée')
    expect(w.get('[data-test="note-save"]').text()).toBe('Enregistrer')

    // Le réseau revient : la révision citée est toujours l'ancienne, puis la version du collègue s'affiche.
    world.read = () => ok({ ...M, note: note('écrit par un collègue', 'r2', 'u2') })
    await w.get('form').trigger('submit')
    await waitFor(() => w.get('[data-test="note-save"]').text() === 'Remplacer la note')
    expect(w.get('[data-test="note-text"]').text()).toBe('écrit par un collègue')
    expect(field(w).value).toBe('mon texte')
    expect(api.callsTo('PUT', '/machines/{id}/note').map((c) => (c.options.body as { base_revision: string }).base_revision)).toEqual(['r1', 'r1'])
  })

  it('note enregistrée puis coupure : la nouvelle note est affichée', async () => {
    const { w, world } = await page({ 'PUT /machines/{id}/note': () => ok({ note: note('après', 'r2') }) })
    await write(w, 'après')
    world.read = down
    await w.get('form').trigger('submit')
    await waitFor(() => w.find('[data-test="reload-error"]').exists())
    expect(w.find('[data-test="note-field"]').exists()).toBe(false)
    expect(w.get('[data-test="note-text"]').text()).toBe('après')
  })

  it('appareil retiré entre-temps : « introuvable », même fiche déjà affichée', async () => {
    const { w, world } = await page({ 'POST /machine-tags': () => ok({ changed: 1 }) })
    await waitFor(() => w.find('[data-remove-tag="Paie"]').exists())
    world.read = () => fail(404, 'not_found')
    await w.get('[data-remove-tag="Paie"]').trigger('click')
    await waitFor(() => w.find('[data-test="not-found"]').exists())
    expect(w.find('[data-test="annotations"]').exists()).toBe(false)
  })

  it('autre fiche : écran d’erreur au premier chargement, sans reste de la précédente ni de sa réponse tardive', async () => {
    const { w, world } = await page({ 'POST /machine-tags': () => ok({ changed: 1 }) })
    await write(w, 'brouillon de la première')
    // La relecture de la première fiche est encore en route quand on passe à la seconde, qui échoue.
    let late = (_: FakeResponse) => {}
    world.read = (id) => (id === M.id ? new Promise<FakeResponse>((resolve) => { late = resolve }) : fail(503, 'unavailable'))
    await w.get('[data-remove-tag="Paie"]').trigger('click')
    await useRouter().push(`/devices/${OTHER.id}`)
    await waitFor(() => w.find('[data-test="load-error"]').exists())
    expect(w.find('[data-test="annotations"]').exists()).toBe(false)

    late(ok(M))
    await settle()
    expect(w.find('[data-test="load-error"]').exists()).toBe(true)
    world.read = null
    await w.get('[data-test="load-error"] button').trigger('click')
    await waitFor(() => w.find('[data-test="hostname"]').exists())
    expect(w.get('[data-test="hostname"]').text()).toBe(OTHER.hostname)
    expect(w.find('[data-test="reload-error"]').exists()).toBe(false)
    expect(w.find('[data-test="note-field"]').exists()).toBe(false)
  })

  /** Contexte que la fiche fournit à ses onglets. */
  const context = (w: Page) => (w.findComponent(DeviceAnnotations).vm.$ as unknown as { provides: Record<symbol, DeviceContext> }).provides[DEVICE_CONTEXT as symbol]!

  it.each([
    ['en réussite', () => ok({ ...M, hostname: 'PC-ANCIEN' })],
    ['en échec', () => fail(503, 'unavailable')],
    ['introuvable', () => fail(404, 'not_found')],
  ])('deux relectures croisées : la plus ancienne, %s, est ignorée', async (_, older) => {
    const { w, world } = await page()
    await waitFor(() => w.find('[data-test="annotations"]').exists())
    const answers: ((response: FakeResponse) => void)[] = []
    world.read = () => new Promise<FakeResponse>((resolve) => answers.push(resolve))
    const first = context(w).reload()
    const second = context(w).reload()
    answers[1]!(ok({ ...M, hostname: 'PC-NOUVEAU' }))
    expect(await second).toBe(true)
    answers[0]!(older())
    expect(await first).toBe(false)
    await settle()
    expect(w.get('[data-test="hostname"]').text()).toBe('PC-NOUVEAU')
    expect(w.find('[data-test="reload-error"]').exists()).toBe(false)
    expect(w.find('[data-test="not-found"]').exists()).toBe(false)
  })

  it('note changée par quelqu’un d’autre pendant qu’une autre relecture part : la plus récente est attendue', async () => {
    const { w, world } = await page({ 'PUT /machines/{id}/note': () => fail(409, 'note_changed') })
    await write(w, 'mon texte')
    const answers: ((response: FakeResponse) => void)[] = []
    world.read = () => new Promise<FakeResponse>((resolve) => answers.push(resolve))
    await w.get('form').trigger('submit')
    await waitFor(() => answers.length === 1)
    const other = context(w).reload()
    answers[0]!(ok(M))
    await settle()
    expect(w.text()).not.toContain('sa version n’a pas pu être chargée')
    answers[1]!(ok({ ...M, note: note('écrit par un collègue', 'r2', 'u2') }))
    await other
    await waitFor(() => w.get('[data-test="note-save"]').text() === 'Remplacer la note')
    expect(w.get('[data-test="note-text"]').text()).toBe('écrit par un collègue')
    expect(w.text()).not.toContain('sa version n’a pas pu être chargée')
  })
})

describe('réponse d’un relais sans corps (client d’API réel)', () => {
  const M = machine(2, { disabled_at: null, tags: ['Paie'], note: note('avant', 'r1') })

  it.each([
    ['`Content-Length: 0`', () => new Response(null, { status: 502, headers: { 'Content-Length': '0' } })],
    ['corps vide', () => new Response('', { status: 502 })],
    ['HTML', () => new Response('<html>Bad Gateway</html>', { status: 502, headers: { 'Content-Type': 'text/html' } })],
  ])('502 (%s) : la note reste dans l’éditeur, l’étiquette revient dans le champ', async (_, down) => {
    h.client = createRmmApiClient({
      baseUrl: 'http://api.test/api/v1',
      getToken: () => 'jeton',
      fetch: async (request) => (request.method === 'GET' ? new Response(JSON.stringify({ items: [], next_offset: null }), { status: 200 }) : down()),
    })
    const reload = vi.fn(async () => true)
    const w = await mount(DeviceAnnotations, { global: { provide: { [DEVICE_CONTEXT as symbol]: { machine: ref({ ...M }), reload } } } })

    await w.get('[data-test="note-edit"]').trigger('click')
    await w.get('[data-test="note-field"]').setValue('mon texte')
    await w.get('form').trigger('submit')
    await waitFor(() => w.text().includes('Serveur indisponible'))
    expect((w.get('[data-test="note-field"]').element as HTMLTextAreaElement).value).toBe('mon texte')

    const input = w.get('[data-test="tags-input"]')
    await input.setValue('VIP')
    await input.trigger('keydown', { key: 'Enter' })
    await waitFor(() => w.text().split('Serveur indisponible').length === 3)
    expect((input.element as HTMLInputElement).value).toBe('VIP')
    expect(w.findAll('[data-remove-tag]')).toHaveLength(1)
    expect(reload).not.toHaveBeenCalled()
  })
})
