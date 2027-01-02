// Liste d'IP (S14, R11, E19) : validation en direct, avertissements avant 0.0.0.0/0 et avant une
// modification qui couperait l'IP courante, rien n'est envoyé sans confirmation explicite.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import PoliciesPage from '~/pages/settings/policies.vue'

import { createFakeClient, fail, mount, ok, resetApp, settle, waitFor, type FakeResponse } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { toasts: [] as { title?: string; description?: string }[], client: null as unknown, capabilities: ref<string[]>([]), meStatus: ref('success'), org: ref<string | null>('org00000000000000000000000000001') }
})

mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('useToast', () => () => ({ add: (toast: { title?: string; description?: string }) => h.toasts.push(toast) }))
mockNuxtImport('useRmmMe', () => () => ({ me: { value: { client_ip: '203.0.113.7' } }, status: h.meStatus, can: (c: string) => h.capabilities.value.includes(c), reload: async () => {}, ready: async () => {} }))
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: h.org, allowed: () => true }))
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) } }))

const CLIENT_IP = '203.0.113.7'

function entry(id: string, cidr: string, extra: Record<string, unknown> = {}) {
  return { id, cidr, label: `Entrée ${id}`, created_by: 'u1', created_at: '2026-11-01T10:00:00Z', active: true, expires_at: null, ...extra }
}

function api(items: ReturnType<typeof entry>[]) {
  return createFakeClient({
    'GET /ip-allowlist': () => ok({ items, next_offset: null, restricted: items.length > 0, client_ip: CLIENT_IP }),
    'POST /ip-allowlist': (opts) => ok(entry('new', (opts.body as { cidr: string }).cidr), 201),
    'DELETE /ip-allowlist/{id}': () => ok(undefined, 204),
    'PATCH /ip-allowlist/{id}': () => ok(entry('a', '203.0.113.0/24')),
  })
}

beforeEach(async () => {
  h.capabilities.value = ['manage_ip_allowlist']
  h.toasts.length = 0
  await resetApp()
})
afterEach(async () => {
  window.matchMedia = originalMatchMedia
  await resetApp()
})

// Le « ⋯ » d'une entrée est le menu commun (RmmMoreMenu) : au téléphone, un panneau dont les entrées sont
// de simples boutons ; on le simule pour choisir une entrée sans piloter le menu flottant.
const originalMatchMedia = window.matchMedia
function asPhone() {
  window.matchMedia = ((query: string) => ({
    matches: query === '(max-width: 639.98px)',
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia
}
async function choose(w: Awaited<ReturnType<typeof mount>>, index: number, item: string) {
  await waitFor(() => w.findAll('[data-test="ip-more"]')[index]?.attributes('data-menu') === 'sheet')
  await w.findAll('[data-test="ip-more"]')[index]!.trigger('click')
  await waitFor(() => !!document.body.querySelector(`[data-test="${item}"]`))
  // Le dernier : le panneau d'un choix précédent peut être encore dans le DOM, en cours de fermeture.
  ;[...document.body.querySelectorAll<HTMLButtonElement>(`[data-test="${item}"]`)].at(-1)!.click()
}

async function type(w: Awaited<ReturnType<typeof mount>>, cidr: string, label = 'Bureau') {
  await w.get('[data-test="ip-cidr"]').setValue(cidr)
  await w.get('[data-test="ip-label"]').setValue(label)
}

describe('Liste d’IP de l’organisation', () => {
  it('liste vide : « non restreinte » affichée en clair, avec l’IP vue par le serveur', async () => {
    h.client = api([]).client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.find('[data-test="restriction-status"]').exists())
    expect(w.get('[data-test="restriction-status"]').text()).toContain('Non restreinte')
    expect(w.get('[data-test="client-ip"]').text()).toContain(CLIENT_IP)
    expect(w.get('[data-test="recovery"]').text()).toContain('E8')
  })

  it('valide le CIDR en direct (bits d’hôte, syntaxe) et bloque l’ajout', async () => {
    h.client = api([]).client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.find('[data-test="ip-cidr"]').exists())
    await type(w, '10.0.0.1/24')
    expect(w.get('[data-test="ip-cidr-hint"]').text()).toContain('Bits d’hôte non nuls')
    expect(w.get('[data-test="ip-add"]').attributes('disabled')).toBeDefined()
    await type(w, '10.0.0/8')
    expect(w.get('[data-test="ip-cidr-hint"]').text()).toContain('Format attendu')
    await type(w, '203.0.113.7')
    expect(w.get('[data-test="ip-cidr-hint"]').text()).toContain('203.0.113.7/32')
    expect(w.get('[data-test="ip-add"]').attributes('disabled')).toBeUndefined()
  })

  it('première entrée qui exclut l’IP courante : avertissement de verrouillage, rien envoyé sans confirmation', async () => {
    const fake = api([])
    h.client = fake.client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.find('[data-test="ip-cidr"]').exists())
    await type(w, '198.51.100.0/24')
    await w.get('[data-test="ip-form"]').trigger('submit')
    await waitFor(() => !!document.body.querySelector('[data-test="warning-locksOut"]'))
    expect(document.body.querySelector('[data-test="warning-locksOut"]')?.textContent).toContain(CLIENT_IP)
    expect(fake.callsTo('POST', '/ip-allowlist')).toHaveLength(0)

    const ack = document.body.querySelector<HTMLInputElement>('[data-test="acknowledge"]')!
    ack.click()
    await waitFor(() => ack.checked)
    const confirm = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Confirmer')!
    await waitFor(() => !confirm.disabled)
    confirm.click()
    await waitFor(() => fake.callsTo('POST', '/ip-allowlist').length === 1)
    expect(fake.callsTo('POST', '/ip-allowlist')[0]?.options.body).toMatchObject({ cidr: '198.51.100.0/24', label: 'Bureau', expires_at: null })
  })

  it('0.0.0.0/0 : avertissement explicite en ligne et à la confirmation', async () => {
    const fake = api([entry('a', '203.0.113.0/24')])
    h.client = fake.client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.find('[data-test="ip-cidr"]').exists())
    await type(w, '0.0.0.0/0')
    expect(w.find('[data-test="catch-all-warning"]').exists()).toBe(true)
    await w.get('[data-test="ip-form"]').trigger('submit')
    await waitFor(() => !!document.body.querySelector('[data-test="warning-catchAll"]'))
    expect(document.body.querySelector('[data-test="warning-locksOut"]')).toBeNull()
    expect(fake.callsTo('POST', '/ip-allowlist')).toHaveLength(0)
  })

  it('une entrée sans risque est ajoutée directement', async () => {
    const fake = api([entry('a', '203.0.113.0/24')])
    h.client = fake.client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.find('[data-test="ip-cidr"]').exists())
    await type(w, '198.51.100.0/24')
    await w.get('[data-test="ip-form"]').trigger('submit')
    await waitFor(() => fake.callsTo('POST', '/ip-allowlist').length === 1)
    expect(document.body.querySelector('[data-test^="warning-"]')).toBeNull()
  })

  it('supprimer la seule entrée qui couvre l’IP courante : verrouillage annoncé', async () => {
    asPhone()
    const fake = api([entry('a', '203.0.113.0/24'), entry('b', '198.51.100.0/24')])
    h.client = fake.client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.findAll('[data-test="ip-entry"]').length === 2)
    await choose(w, 0, 'ip-delete')
    await waitFor(() => !!document.body.querySelector('[data-test="warning-locksOut"]'))
    expect(fake.callsTo('DELETE', '/ip-allowlist/{id}')).toHaveLength(0)
  })

  it('supprimer une entrée sans risque : toujours confirmé, la fenêtre nomme l’entrée (#125)', async () => {
    asPhone()
    const fake = api([entry('a', '203.0.113.0/24'), entry('b', '198.51.100.0/24')])
    h.client = fake.client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.findAll('[data-test="ip-entry"]').length === 2)
    // Pas de corbeille seule : Supprimer est la dernière entrée du « ⋯ », en rouge.
    expect(w.find('[data-test="ip-delete"]').exists()).toBe(false)
    await choose(w, 1, 'ip-delete')
    expect(document.body.querySelector('[data-test="ip-delete"]')?.className).toContain('text-(--err)')
    await waitFor(() => document.body.textContent?.includes('Retirer 198.51.100.0/24 ?') ?? false)
    expect(document.body.querySelector('[data-test^="warning-"]')).toBeNull()
    expect(document.body.querySelector('[data-test="acknowledge"]')).toBeNull()
    expect(fake.callsTo('DELETE', '/ip-allowlist/{id}')).toHaveLength(0)
    const confirm = [...document.body.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Confirmer')!
    await waitFor(() => !confirm.disabled)
    confirm.click()
    await waitFor(() => fake.callsTo('DELETE', '/ip-allowlist/{id}').length === 1)
  })

  const inBody = <T extends HTMLElement = HTMLElement>(name: string) => document.body.querySelector<T>(`[data-test="${name}"]`)
  const dialogWith = (name: string) => inBody(name)!.closest('[role="dialog"]')!
  // Alertes d'une fenêtre qui ne sont pas des avertissements avant confirmation : le refus du serveur.
  const refusals = (dialog: Element) => [...dialog.querySelectorAll('[role="alert"]')].filter((a) => !a.getAttribute('data-test')?.startsWith('warning-'))
  function fill(name: string, value: string) {
    const input = inBody<HTMLInputElement>(name)!
    input.value = value
    input.dispatchEvent(new Event('input'))
  }
  async function press(dialog: Element, label: string) {
    const button = () => [...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!
    await waitFor(() => !button().disabled)
    button().click()
  }
  async function acknowledge() {
    const box = inBody<HTMLInputElement>('acknowledge')!
    box.click()
    await waitFor(() => box.checked)
  }
  async function openEdit(items: ReturnType<typeof entry>[]) {
    asPhone()
    const fake = api(items)
    h.client = fake.client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.findAll('[data-test="ip-entry"]').length === items.length)
    await choose(w, 0, 'ip-edit')
    await waitFor(() => !!inBody('edit-label'))
    return { fake, w }
  }

  it('ajout refusé après « Confirmer » : l’erreur est dans la fenêtre, qui reste ouverte (#527)', async () => {
    const fake = api([])
    fake.routes['POST /ip-allowlist'] = () => fail(409, 'conflict')
    h.client = fake.client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.find('[data-test="ip-cidr"]').exists())
    await type(w, '198.51.100.0/24')
    await w.get('[data-test="ip-form"]').trigger('submit')
    await waitFor(() => !!inBody('acknowledge'))
    await acknowledge()
    await press(dialogWith('acknowledge'), 'Confirmer')
    await waitFor(() => refusals(dialogWith('acknowledge')).length === 1)
    expect(w.get('[data-test="ip-form"]').find('[role="alert"]').exists()).toBe(false)
  })

  it('suppression refusée après « Confirmer » : l’erreur est dans la fenêtre (#527)', async () => {
    asPhone()
    const fake = api([entry('a', '203.0.113.0/24'), entry('b', '198.51.100.0/24')])
    fake.routes['DELETE /ip-allowlist/{id}'] = () => fail(409, 'conflict')
    h.client = fake.client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.findAll('[data-test="ip-entry"]').length === 2)
    await choose(w, 1, 'ip-delete')
    await waitFor(() => document.body.textContent?.includes('Retirer 198.51.100.0/24 ?') ?? false)
    const dialog = [...document.body.querySelectorAll('[role="dialog"]')].find((d) => d.textContent?.includes('Retirer 198.51.100.0/24 ?'))!
    await press(dialog, 'Confirmer')
    await waitFor(() => refusals(dialog).length === 1)
    expect(fake.callsTo('DELETE', '/ip-allowlist/{id}')).toHaveLength(1)
  })

  it('modification refusée après « Confirmer » : l’erreur est dans la fenêtre de confirmation (#527)', async () => {
    const { fake } = await openEdit([entry('a', '203.0.113.0/24')])
    fake.routes['PATCH /ip-allowlist/{id}'] = () => fail(409, 'conflict')
    fill('edit-expires', '2999-01-01T00:00')
    await press(dialogWith('edit-label'), 'Enregistrer')
    await waitFor(() => !!inBody('acknowledge'))
    await acknowledge()
    await press(dialogWith('acknowledge'), 'Confirmer')
    await waitFor(() => refusals(dialogWith('acknowledge')).length === 1)
    expect(refusals(dialogWith('edit-label'))).toHaveLength(0)
  })

  it('une entrée expirée se renomme : la date inchangée n’est ni contrôlée ni envoyée (#527)', async () => {
    const { fake } = await openEdit([
      entry('a', '198.51.100.0/24', { active: false, expires_at: '2020-01-01T00:00:00Z' }),
      entry('b', '203.0.113.0/24'),
    ])
    fill('edit-label', 'Ancien bureau')
    await press(dialogWith('edit-label'), 'Enregistrer')
    await waitFor(() => fake.callsTo('PATCH', '/ip-allowlist/{id}').length === 1)
    expect(fake.callsTo('PATCH', '/ip-allowlist/{id}')[0]?.options.body).toEqual({ label: 'Ancien bureau' })
  })

  it('une date changée pour une date passée : la raison est affichée et rien ne part (#527)', async () => {
    const { fake } = await openEdit([entry('a', '203.0.113.0/24')])
    fill('edit-expires', '2020-01-01T00:00')
    await waitFor(() => inBody('edit-expires-hint')?.textContent?.includes('dans le futur') ?? false)
    const save = [...dialogWith('edit-label').querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Enregistrer')!
    expect(save.disabled).toBe(true)
    expect(fake.callsTo('PATCH', '/ip-allowlist/{id}')).toHaveLength(0)
  })

  // Réponse retenue : le test agit pendant que la requête est en vol.
  function held() {
    let release!: (response: FakeResponse) => void
    const promise = new Promise<FakeResponse>((resolve) => {
      release = resolve
    })
    return { handler: () => promise, release }
  }
  const TWO = () => [entry('a', '203.0.113.0/24'), entry('b', '198.51.100.0/24')]
  const submitForm = (name: string) => inBody(name)!.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }))

  /** Enregistre l'entrée `a`, ferme sa fenêtre avant la réponse, puis ouvre celle de `b`. */
  async function leaveForAnother() {
    const { fake, w } = await openEdit(TWO())
    const request = held()
    fake.routes['PATCH /ip-allowlist/{id}'] = request.handler
    fill('edit-label', 'Siège')
    await press(dialogWith('edit-label'), 'Enregistrer')
    await press(dialogWith('edit-label'), 'Annuler')
    await waitFor(() => !inBody('edit-label'))
    await choose(w, 1, 'ip-edit')
    await waitFor(() => inBody<HTMLInputElement>('edit-label')?.value === 'Entrée b')
    fill('edit-label', 'Saisie en cours')
    return { request }
  }

  it('refus arrivé sur une autre entrée : notification, sa fenêtre n’est pas marquée (#527)', async () => {
    const { request } = await leaveForAnother()
    request.release(fail(409, 'conflict'))
    await waitFor(() => h.toasts.length === 1)
    expect(h.toasts[0]?.description).toBe('203.0.113.0/24')
    expect(refusals(dialogWith('edit-label'))).toHaveLength(0)
  })

  it('succès arrivé sur une autre entrée : sa fenêtre et sa saisie restent (#527)', async () => {
    const { request } = await leaveForAnother()
    request.release(ok(entry('a', '203.0.113.0/24')))
    await waitFor(() => h.toasts.length === 1)
    await settle(10)
    expect(inBody<HTMLInputElement>('edit-label')?.value).toBe('Saisie en cours')
  })

  it('modification sans confirmation : un seul envoi tant que le premier n’a pas répondu (#527)', async () => {
    const { fake } = await openEdit(TWO())
    fake.routes['PATCH /ip-allowlist/{id}'] = held().handler
    fill('edit-label', 'Siège')
    await press(dialogWith('edit-label'), 'Enregistrer')
    submitForm('edit-label')
    await settle(10)
    expect(fake.callsTo('PATCH', '/ip-allowlist/{id}')).toHaveLength(1)
  })

  async function addHeld() {
    const fake = api([entry('a', '203.0.113.0/24')])
    const request = held()
    fake.routes['POST /ip-allowlist'] = request.handler
    h.client = fake.client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.find('[data-test="ip-cidr"]').exists())
    await type(w, '198.51.100.0/24')
    await w.get('[data-test="ip-form"]').trigger('submit')
    return { fake, w, request }
  }

  it('ajout sans confirmation : un seul envoi tant que le premier n’a pas répondu (#527)', async () => {
    const { fake, w } = await addHeld()
    await w.get('[data-test="ip-form"]').trigger('submit')
    await settle(10)
    expect(fake.callsTo('POST', '/ip-allowlist')).toHaveLength(1)
  })

  it('ajout réussi après une autre saisie : elle est gardée (#527)', async () => {
    const { w, request } = await addHeld()
    await type(w, '192.0.2.0/24', 'Atelier')
    request.release(ok(entry('new', '198.51.100.0/24'), 201))
    await waitFor(() => h.toasts.length === 1)
    await settle(10)
    expect(w.get<HTMLInputElement>('[data-test="ip-cidr"]').element.value).toBe('192.0.2.0/24')
  })

  it('ajout refusé après une autre saisie : notification, pas d’erreur sous la nouvelle (#527)', async () => {
    const { w, request } = await addHeld()
    await type(w, '192.0.2.0/24', 'Atelier')
    request.release(fail(409, 'conflict'))
    await waitFor(() => h.toasts.length === 1)
    expect(h.toasts[0]?.description).toBe('198.51.100.0/24')
    expect(w.get('[data-test="ip-form"]').find('[role="alert"]').exists()).toBe(false)
  })

  it('refus sans confirmation : sous le formulaire d’ajout, et dans la fenêtre de modification (#527)', async () => {
    const fake = api([entry('a', '203.0.113.0/24')])
    fake.routes['POST /ip-allowlist'] = () => fail(409, 'conflict')
    fake.routes['PATCH /ip-allowlist/{id}'] = () => fail(409, 'conflict')
    asPhone()
    h.client = fake.client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    await waitFor(() => w.find('[data-test="ip-cidr"]').exists())
    await type(w, '198.51.100.0/24')
    await w.get('[data-test="ip-form"]').trigger('submit')
    await waitFor(() => w.get('[data-test="ip-form"]').find('[role="alert"]').exists())
    await choose(w, 0, 'ip-edit')
    await waitFor(() => !!inBody('edit-label'))
    fill('edit-label', 'Siège')
    await press(dialogWith('edit-label'), 'Enregistrer')
    await waitFor(() => refusals(dialogWith('edit-label')).length === 1)
    expect(h.toasts).toHaveLength(0)
  })

  it('expiration avec des secondes : renommer sans toucher la date ne l’envoie pas (#527)', async () => {
    const { fake } = await openEdit([entry('a', '203.0.113.0/24', { expires_at: '2999-01-01T10:20:42Z' })])
    fill('edit-label', 'Siège')
    await press(dialogWith('edit-label'), 'Enregistrer')
    await waitFor(() => fake.callsTo('PATCH', '/ip-allowlist/{id}').length === 1)
    expect(fake.callsTo('PATCH', '/ip-allowlist/{id}')[0]?.options.body).toEqual({ label: 'Siège' })
  })

  it('date refusée : le champ est annoncé invalide, avec la raison, à l’ajout comme à la modification (#527)', async () => {
    const announced = (name: string) => {
      const input = inBody(name) ?? document.querySelector<HTMLElement>(`[data-test="${name}"]`)!
      return [input.getAttribute('aria-invalid'), document.getElementById(input.getAttribute('aria-describedby') ?? '')?.textContent]
    }
    const { w } = await openEdit([entry('a', '203.0.113.0/24')])
    fill('edit-expires', '2020-01-01T00:00')
    await settle()
    expect(announced('edit-expires')).toEqual(['true', expect.stringContaining('dans le futur')])
    await w.get('[data-test="ip-expires"]').setValue('2020-01-01T00:00')
    const add = w.get('[data-test="ip-expires"]')
    expect(add.attributes('aria-invalid')).toBe('true')
    expect(w.get(`[id="${add.attributes('aria-describedby')}"]`).text()).toContain('dans le futur')
  })

  it('sans la capacité manage_ip_allowlist : écran refusé', async () => {
    h.capabilities.value = []
    h.client = api([]).client
    const w = await mount(PoliciesPage, { route: '/settings/policies' })
    expect(w.find('[data-test="forbidden"]').exists()).toBe(true)
    expect(w.find('[data-test="ip-form"]').exists()).toBe(false)
  })
})
