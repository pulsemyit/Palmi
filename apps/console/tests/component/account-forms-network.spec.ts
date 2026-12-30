// Réseau coupé sur les autres formulaires de compte (#502, suite de auth-network.spec.ts) : l'appel REJETTE au lieu
// de rendre `{ error }`. Chaque écran dit le message réseau, garde la saisie et la fenêtre, rend son bouton.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h as hyper } from 'vue'

import { useState } from '#imports'

import InstanceSignupCard from '~/components/InstanceSignupCard.vue'
import OrgCreateModal from '~/components/OrgCreateModal.vue'
import SignupOrganizationForm from '~/components/SignupOrganizationForm.vue'
import { useConsole } from '~/composables/useConsole'
import SignupPage from '~/pages/inscription.vue'
import OrganizationPage from '~/pages/settings/organization.vue'
import ProfilePage from '~/pages/settings/profile.vue'

import { mount, resetApp, settle, waitFor } from './helpers'

const NETWORK = 'Impossible de joindre le serveur. Vérifiez votre connexion réseau, puis réessayez.'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    calls: [] as string[],
    navigations: [] as unknown[],
    toasts: [] as { title?: string }[],
    /** Appels qui échouent. */
    down: [] as string[],
    /** Refus de la mise à jour d'inscription sur l'instance. */
    reauth: false,
    user: ref({ name: 'Paul Fondateur', email: 'paul@example.test' }),
  }
})

mockNuxtImport('navigateTo', () => (to: unknown) => {
  h.navigations.push(to)
  return Promise.resolve()
})
mockNuxtImport('useToast', () => () => ({ add: (toast: { title?: string }) => h.toasts.push(toast) }))
mockNuxtImport('useBilling', () => () => ({ state: { value: 'unavailable' } }))
mockNuxtImport('useColorMode', () => () => ({ value: 'light', preference: 'light' }))
// `$fetch` est un import automatique : un `vi.stubGlobal` ne l'atteindrait pas.
mockNuxtImport('$fetch', () => (path: string, options?: { method?: string }) => fakeFetch(path, options))
vi.mock('~/utils/altcha-solver', () => ({ solveAltcha: async () => 'solution' }))
vi.mock('~/utils/auth-client', async () => {
  const { ref } = await import('vue')
  const call = (name: string, data: unknown = {}) => async () => {
    h.calls.push(name)
    if (h.down.includes(name)) throw new TypeError('Failed to fetch')
    return { data, error: null }
  }
  const organization = ref({ data: { id: 'org1', name: 'Cabinet Morel', slug: 'cabinet-morel' } })
  const list = ref({ data: [{ id: 'org1' }, { id: 'org2' }], isPending: false })
  const session = ref({ data: { user: h.user.value, session: { activeOrganizationId: 'org1' } } })
  return {
    authClient: {
      useSession: () => session,
      useActiveOrganization: () => organization,
      useListOrganizations: () => list,
      getSession: async () => ({ data: null, error: null }),
      signOut: call('signOut'),
      signIn: { email: call('signIn') },
      updateUser: call('updateUser'),
      twoFactor: { verifyTotp: call('verifyTotp') },
      organization: {
        create: call('create', { id: 'org3', name: 'Nouvelle' }),
        update: call('update'),
        delete: call('delete'),
        setActive: call('setActive'),
        getActiveMemberRole: call('getActiveMemberRole', { role: 'owner' }),
      },
    },
  }
})

/** Erreur que rend `$fetch` (ofetch) quand aucune réponse n'arrive. */
const unreachable = () => Object.assign(new Error('[POST] "/api": <no response> Failed to fetch'), { name: 'FetchError', cause: new TypeError('Failed to fetch') })

const OFFER = { networks: [], maxPerIpPerDay: 1, maxPerDay: 1, maxOrgs: 1, documents: [] }
function fakeFetch(path: string, options?: { method?: string }) {
  const method = options?.method ?? 'GET'
  const name = `${method} ${path}`
  h.calls.push(name)
  if (h.down.includes(name)) return Promise.reject(unreachable())
  if (name === 'POST /api/console/instance/signup' && h.reauth) return Promise.reject(Object.assign(new Error('refus'), { name: 'FetchError', response: {}, statusCode: 403, data: { data: { code: 'REAUTH_REQUIRED' } } }))
  if (path === '/api/console/instance/signup') return Promise.resolve({ state: 'closed', changedAt: null, unnotified: [], problems: [], offer: OFFER, twoFactorEnabled: true, twoFactorReadyAt: null })
  if (path === '/api/public/signup') return Promise.resolve({ documents: { privacy: 'https://pages.example.test/privacy', cgu: 'https://pages.example.test/cgu' }, newsletter: false })
  if (path === '/api/public/signup/complete') return Promise.resolve({ email: 'camille@example.test' })
  return Promise.resolve({})
}

beforeEach(async () => {
  await resetApp()
  Object.assign(h, { calls: [], navigations: [], toasts: [], down: [], reauth: false })
})
afterEach(resetApp)

const body = () => document.body
const alerts = () => [...body().querySelectorAll('[role="alert"]')].map((a) => a.textContent?.trim())
const button = (label: string) => [...body().querySelectorAll('button')].filter((b) => b.textContent?.trim() === label).at(-1)!
async function type(selector: string, value: string) {
  const input = body().querySelector<HTMLInputElement>(selector)!
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
}
const value = (selector: string) => body().querySelector<HTMLInputElement>(selector)?.value

describe('organisation', () => {
  async function open() {
    // Rôle de la coque, que la page ne relit pas elle-même.
    useState('rmm-active-role').value = 'owner'
    const w = await mount(OrganizationPage, { route: '/settings/organization', attachTo: document.body })
    await settle()
    return w
  }

  it('renommer : le dit, garde le nom saisi et rend le bouton', async () => {
    await open()
    h.down = ['update']
    await type('input.rmm-input', 'Cabinet Morel et associés')
    button('Enregistrer les modifications').click()
    await settle()
    expect(alerts()).toEqual([NETWORK])
    expect(value('input.rmm-input')).toBe('Cabinet Morel et associés')
    expect(button('Enregistrer les modifications').disabled).toBe(false)
  })

  it('supprimer : le dit dans la fenêtre restée ouverte, sans changer de page', async () => {
    const w = await open()
    h.down = ['delete']
    await w.findAll('button').find((b) => b.text() === 'Supprimer l’organisation')!.trigger('click')
    await waitFor(() => !!body().querySelector('[role="dialog"] input'))
    await type('[role="dialog"] input', 'Cabinet Morel')
    ;(body().querySelector('[role="dialog"] .rmm-btn--danger') as HTMLButtonElement).click()
    await settle()
    expect(alerts()).toEqual([NETWORK])
    expect(value('[role="dialog"] input')).toBe('Cabinet Morel')
    expect(h.navigations).toEqual([])
  })
})

describe('profil', () => {
  it('le dit et garde le nom saisi', async () => {
    await mount(ProfilePage, { route: '/settings/profile', attachTo: document.body })
    await settle()
    h.down = ['updateUser']
    await type('input[autocomplete="name"]', 'Alix Essai')
    button('Enregistrer les modifications').click()
    await settle()
    expect(alerts()).toEqual([NETWORK])
    expect(value('input[autocomplete="name"]')).toBe('Alix Essai')
    expect(button('Enregistrer les modifications').disabled).toBe(false)
  })
})

describe('création d’une organisation', () => {
  it('fenêtre de la console : le dit, reste ouverte et garde la saisie', async () => {
    const w = await mount(OrgCreateModal, { props: { open: false }, attachTo: document.body })
    await w.setProps({ open: true })
    await waitFor(() => !!body().querySelector('[role="dialog"] input'))
    h.down = ['create']
    await type('[role="dialog"] input', 'Nouvelle')
    ;(body().querySelector('[role="dialog"] .rmm-btn--primary') as HTMLButtonElement).click()
    await settle()
    expect(alerts()).toEqual([NETWORK])
    expect(value('[role="dialog"] input')).toBe('Nouvelle')
  })

  it('écran de démarrage : message réseau', async () => {
    h.down = ['POST /api/console/signup']
    const w = await mount(SignupOrganizationForm, { props: { info: { documents: { cgu: 'https://pages.example.test/cgu', privacy: 'https://pages.example.test/privacy' }, newsletter: false } }, attachTo: document.body })
    await w.get('[data-test="signup-organization"]').setValue('Cabinet Morel')
    await w.get('[data-test="signup-country"]').setValue('FR')
    for (const box of w.findAll('input[type="checkbox"]')) await box.setValue(true)
    await w.get('[data-test="signup-organization-form"]').trigger('submit')
    await settle()
    expect(alerts()).toEqual([NETWORK])
    expect(value('[data-test="signup-organization"]')).toBe('Cabinet Morel')
  })
})

describe('inscription libre', () => {
  it('demande du lien : message réseau, adresse gardée', async () => {
    h.down = ['POST /api/public/signup']
    const w = await mount(SignupPage, { route: '/inscription', attachTo: document.body })
    await w.get('[data-test="signup-email"]').setValue('camille@example.test')
    await w.get('[data-test="signup-form"]').trigger('submit')
    await settle(10)
    expect(alerts()).toEqual([NETWORK])
    expect(value('[data-test="signup-email"]')).toBe('camille@example.test')
  })

  it('compte créé puis connexion coupée : le dit, et le nouvel essai ne recrée pas le compte', async () => {
    h.down = ['signIn']
    const w = await mount(SignupPage, { route: '/inscription#jeton=abc', attachTo: document.body })
    await w.get('[data-test="signup-name"]').setValue('Camille Essai')
    await w.get('[data-test="signup-password"]').setValue('douze-Caracteres-1')
    await w.get('[data-test="signup-complete"]').trigger('submit')
    await settle(10)
    expect(alerts()).toEqual([NETWORK])
    expect(value('[data-test="signup-name"]')).toBe('Camille Essai')
    h.down = []
    await w.get('[data-test="signup-complete"]').trigger('submit')
    await settle(10)
    expect(h.calls.filter((c) => c === 'POST /api/public/signup/complete')).toHaveLength(1)
    expect(h.navigations).toEqual(['/demarrage'])
  })
})

describe('inscription sur l’instance (écran Serveur)', () => {
  async function card() {
    const w = await mount(InstanceSignupCard, { route: '/server', attachTo: document.body })
    await waitFor(() => w.find('[data-test="signup-state"]').exists())
    return w
  }
  async function confirmOpening(w: Awaited<ReturnType<typeof card>>) {
    await w.get('[data-test="signup-open"]').trigger('click')
    await waitFor(() => !!body().querySelector('[data-test="signup-confirm"]'))
    button('Ouvrir').click()
    await settle(10)
  }

  it('ouvrir : message réseau, la carte reste', async () => {
    const w = await card()
    h.down = ['POST /api/console/instance/signup', 'GET /api/console/instance/signup']
    await confirmOpening(w)
    expect(alerts()).toEqual([NETWORK])
    expect(w.find('[data-test="signup-state"]').exists()).toBe(true)
  })

  it('code de confirmation puis reconnexion : le dit dans la fenêtre restée ouverte', async () => {
    h.reauth = true
    h.down = ['verifyTotp', 'signOut']
    const w = await card()
    await confirmOpening(w)
    await waitFor(() => !!body().querySelector('[data-test="signup-step-up-code"]'))
    await type('[data-test="signup-step-up-code"]', '123456')
    button('Confirmer').click()
    await settle()
    expect(alerts()).toEqual([NETWORK])
    expect(value('[data-test="signup-step-up-code"]')).toBe('123456')
    button('Me reconnecter à la place').click()
    await settle()
    expect(alerts()).toEqual([NETWORK])
    expect(h.calls).toContain('signOut')
    expect(h.navigations).toEqual([])
  })
})

describe('déconnexion', () => {
  it('le dit et reste sur la page', async () => {
    h.down = ['signOut']
    let signOut: () => Promise<void> = async () => {}
    await mount(defineComponent({ setup: () => ((signOut = useConsole().signOut), () => hyper('div')) }))
    // La redirection de la garde au montage ne compte pas.
    h.navigations.length = 0
    await signOut()
    expect(h.toasts.map((t) => t.title)).toEqual([NETWORK])
    expect(h.navigations).toEqual([])
  })
})
