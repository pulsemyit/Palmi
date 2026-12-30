// Page de l'invité (issues #501 et #502, point 1) : « introuvable » seulement quand le serveur le dit, une panne se
// réessaie ; réseau coupé, le formulaire le dit, garde la saisie et reprend où il s'était arrêté.
import { mockNuxtImport, registerEndpoint } from '@nuxt/test-utils/runtime'
import { createError } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import InvitationPage from '~/pages/invitation/[id].vue'

import { mount, resetApp, settle, waitFor } from './helpers'

const NETWORK = 'Impossible de joindre le serveur. Vérifiez votre connexion réseau, puis réessayez.'
const INFO = { email: 'invitee@exemple.fr', organizationId: 'org-nord', organizationName: 'Clinique Nord', inviterName: 'Alice Durand', role: 'technician', accountExists: false }

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    navigations: [] as unknown[],
    calls: [] as string[],
    /** Appels qui rejettent. */
    down: [] as string[],
    /** Erreur rendue par un appel. */
    errors: {} as Record<string, { code?: string; status?: number }>,
    organizations: [] as { id: string }[],
    session: ref<{ data: { user: Record<string, unknown> } | null }>({ data: null }),
    answer: (() => ({})) as () => unknown,
  }
})

mockNuxtImport('navigateTo', () => (to: unknown) => {
  h.navigations.push(to)
  return Promise.resolve()
})
vi.mock('~/utils/auth-client', () => {
  const call = (name: string) => async () => {
    h.calls.push(name)
    if (h.down.includes(name)) throw new TypeError('Failed to fetch')
    if (h.errors[name]) return { data: null, error: h.errors[name] }
    return { data: name === 'list' ? h.organizations : {}, error: null }
  }
  return {
    authClient: {
      useSession: () => h.session,
      getSession: async () => ({ data: null, error: null }),
      signUp: { email: call('signUp') },
      signIn: { email: call('signIn') },
      organization: { acceptInvitation: call('accept'), list: call('list'), setActive: call('setActive') },
    },
  }
})

let counter = 0
beforeEach(async () => {
  await resetApp()
  Object.assign(h, { navigations: [], calls: [], down: [], errors: {}, organizations: [], answer: () => INFO })
  h.session.value = { data: null }
})
afterEach(resetApp)

/** Un identifiant par essai : aucune réponse gardée d'un essai à l'autre. */
async function open() {
  counter += 1
  const id = `invitation${counter}`
  registerEndpoint(`/api/console/invitations/${id}`, () => h.answer())
  const w = await mount(InvitationPage, { route: `/invitation/${id}?k=cle` })
  await settle()
  Object.assign(h, { navigations: [], calls: [] })
  return w
}
type Wrapper = Awaited<ReturnType<typeof open>>
const alerts = (w: Wrapper) => w.findAll('[role="alert"]').map((a) => a.text())
const NOT_FOUND = 'Invitation introuvable'
const OUTAGE = 'Impossible de vérifier l’invitation'

describe('invitation non lue', () => {
  it('introuvable quand le serveur le dit', async () => {
    h.answer = () => { throw createError({ statusCode: 404, data: { code: 'INVITATION_NOT_FOUND' } }) }
    const w = await open()
    await waitFor(() => w.text().includes(NOT_FOUND))
    expect(w.text()).not.toContain(OUTAGE)
  })

  it.each([
    ['erreur du serveur', 503],
    ['404 qui ne vient pas de la route', 404],
  ])('%s : une panne, que « Réessayer » lève', async (_name, statusCode) => {
    h.answer = () => { throw createError({ statusCode }) }
    const w = await open()
    await waitFor(() => w.text().includes(OUTAGE))
    expect(w.text()).not.toContain(NOT_FOUND)
    expect(w.text()).not.toContain('a expiré')
    h.answer = () => INFO
    await w.get('[data-test="error-retry"]').trigger('click')
    await waitFor(() => w.find('[data-test="invitation-form"]').exists())
    expect(w.text()).not.toContain(OUTAGE)
  })
})

describe('réseau coupé', () => {
  async function fill(w: Wrapper) {
    await w.get('[data-test="invitation-name"]').setValue('Irène Petit')
    await w.get('[data-test="invitation-password"]').setValue('Un-mot2passe-solide!')
    await w.get('[data-test="invitation-confirm"]').setValue('Un-mot2passe-solide!')
  }
  const submit = async (w: Wrapper) => {
    await w.get('[data-test="invitation-form"]').trigger('submit')
    await settle()
  }

  it('créer le compte : message, saisie gardée, bouton rendu', async () => {
    const w = await open()
    await fill(w)
    h.down = ['signUp']
    await submit(w)
    expect(h.calls).toEqual(['signUp'])
    expect(alerts(w)).toEqual([NETWORK])
    expect((w.get('[data-test="invitation-name"]').element as HTMLInputElement).value).toBe('Irène Petit')
    expect((w.get('[data-test="invitation-password"]').element as HTMLInputElement).value).toBe('Un-mot2passe-solide!')
    expect(w.get('[data-test="invitation-form"] button[type="submit"]').attributes('disabled')).toBeUndefined()
    expect(h.navigations).toEqual([])
  })

  it('coupure après la création du compte : le nouvel essai reprend à l’étape suivante', async () => {
    const w = await open()
    await fill(w)
    h.down = ['signIn']
    await submit(w)
    expect(alerts(w)).toEqual([NETWORK])
    // Le compte garde le mot de passe du premier envoi : les champs ne se changent plus, et la page le dit.
    for (const field of ['name', 'password', 'confirm']) expect(w.get(`[data-test="invitation-${field}"]`).attributes('disabled'), field).toBeDefined()
    expect(w.get('[data-test="invitation-account-created"]').text()).toContain('Votre compte est créé')
    expect(w.get('[data-test="invitation-form"] button[type="submit"]').text()).toBe('Rejoindre l’organisation')
    h.down = ['accept']
    await submit(w)
    expect(alerts(w)).toEqual([NETWORK])
    h.down = []
    await submit(w)
    expect(h.calls).toEqual(['signUp', 'signIn', 'signIn', 'accept', 'accept'])
    expect(alerts(w)).toEqual([])
    expect(h.navigations).toEqual(['/users'])
  })

  it('rejoindre avec un compte déjà connecté : message, puis nouvel essai', async () => {
    h.session.value = { data: { user: { email: INFO.email } } }
    const w = await open()
    await waitFor(() => w.text().includes('Clinique Nord'))
    const join = () => w.findAll('button').find((b) => b.text() === 'Rejoindre l’organisation')!
    h.down = ['accept']
    await join().trigger('click')
    await settle()
    expect(alerts(w)).toEqual([NETWORK])
    expect(join().attributes('disabled')).toBeUndefined()
    h.down = []
    await join().trigger('click')
    await settle()
    expect(h.navigations).toEqual(['/users'])
  })

  it('compte créé par un essai dont la réponse s’est perdue, puis autre mot de passe : la page propose de se connecter', async () => {
    const w = await open()
    await fill(w)
    h.down = ['signUp']
    await submit(w)
    h.down = []
    h.errors = { signIn: { code: 'INVALID_EMAIL_OR_PASSWORD', status: 401 } }
    h.answer = () => ({ ...INFO, accountExists: true })
    await submit(w)
    await waitFor(() => w.text().includes('Un compte existe déjà pour invitee@exemple.fr'))
    expect(w.find('[data-test="invitation-form"]').exists()).toBe(false)
  })
})

describe('acceptation dont la réponse s’est perdue', () => {
  const REFUSED = { accept: { code: 'INVITATION_NOT_FOUND', status: 400 } }
  async function lose() {
    h.session.value = { data: { user: { email: INFO.email } } }
    const w = await open()
    const join = async () => {
      await w.findAll('button').find((b) => b.text() === 'Rejoindre l’organisation')!.trigger('click')
      await settle()
    }
    h.down = ['accept']
    await join()
    expect(alerts(w)).toEqual([NETWORK])
    h.down = []
    h.errors = REFUSED
    return { w, join }
  }

  it('déjà membre : l’organisation s’ouvre, sans « introuvable ou expirée »', async () => {
    const { w, join } = await lose()
    h.organizations = [{ id: 'org-sud' }, { id: 'org-nord' }]
    await join()
    expect(alerts(w)).toEqual([])
    expect(h.calls).toEqual(['accept', 'accept', 'list', 'setActive'])
    expect(h.navigations).toEqual(['/users'])
  })

  it('pas membre : l’invitation est bien dite introuvable', async () => {
    const { w, join } = await lose()
    h.organizations = [{ id: 'org-sud' }]
    await join()
    expect(alerts(w)).toEqual(['Invitation introuvable ou expirée.'])
    expect(h.navigations).toEqual([])
  })
})
