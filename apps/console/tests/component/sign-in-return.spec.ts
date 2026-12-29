// Membre sans organisation active (issue #440) : après la connexion, le retour demandé passe par l'écran de
// démarrage, qui explique la situation ; les autres comptes gardent leur parcours.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import LoginPage from '~/pages/login/index.vue'
import TwoFactorPage from '~/pages/login/two-factor.vue'

import { mount, resetApp, waitFor } from './helpers'

const h = vi.hoisted(() => ({
  navigations: [] as unknown[],
  session: null as unknown,
  signedIn: null as unknown,
  memberships: [] as { id: string }[],
  listRefused: false,
}))

mockNuxtImport('navigateTo', () => (to: unknown) => {
  h.navigations.push(to)
  return Promise.resolve()
})
vi.mock('~/utils/auth-client', () => {
  const signIn = async () => {
    h.session = h.signedIn
    return { data: {}, error: null }
  }
  return {
    authClient: {
      getSession: async () => ({ data: h.session, error: null }),
      organization: {
        list: async () => (h.listRefused ? { data: null, error: { status: 403 } } : { data: h.memberships, error: null }),
      },
      signIn: { email: signIn },
      twoFactor: { verifyTotp: signIn, verifyBackupCode: signIn },
    },
    isOAuthSignatureError: () => false,
    oauthRedirectUrl: () => null,
    oauthRequestExpired: () => false,
    oauthSearch: () => '',
  }
})

const session = (activeOrganizationId: string | null, role = 'user') => ({ user: { id: 'u1', role }, session: { activeOrganizationId } })

beforeEach(async () => {
  Object.assign(h, { session: null, signedIn: session(null), memberships: [{ id: 'org2' }], listRefused: false })
  h.navigations.length = 0
  await resetApp()
})
afterEach(async () => {
  await resetApp()
})

async function viaPassword(redirect: string) {
  const w = await mount(LoginPage, { route: `/login?redirect=${encodeURIComponent(redirect)}` })
  await w.find('[data-test="login-email"]').setValue('camille@example.test')
  await w.find('[data-test="login-password"]').setValue('Un-Mot-De-Passe-Long-42!')
  await w.find('[data-test="login-form"]').trigger('submit')
  await waitFor(() => h.navigations.length > 0)
  return h.navigations
}

async function viaSecondFactor(redirect: string) {
  const w = await mount(TwoFactorPage, { route: `/login/two-factor?redirect=${encodeURIComponent(redirect)}` })
  await w.find('[data-test="two-factor-code"]').setValue('123456')
  await w.find('[data-test="two-factor-form"]').trigger('submit')
  await waitFor(() => h.navigations.length > 0)
  return h.navigations
}

describe.each([['mot de passe', viaPassword], ['second facteur', viaSecondFactor]])('retour demandé après la connexion (%s)', (_, signIn) => {
  it('membre sans organisation active : écran de démarrage, le retour est gardé', async () => {
    expect(await signIn('/devices?page=2')).toEqual([{ path: '/demarrage', query: { redirect: '/devices?page=2' } }])
  })

  it.each([
    ['organisation active', () => (h.signedIn = session('org2'))],
    ['aucune appartenance', () => (h.memberships = [])],
    ['administrateur de l’instance sans organisation', () => (h.signedIn = session(null, 'admin'))],
    ['appartenances illisibles (compte à sécuriser)', () => (h.listRefused = true)],
  ])('%s : retour direct, comme avant', async (__, arrange) => {
    arrange()
    expect(await signIn('/devices')).toEqual(['/devices'])
  })

  it('lien d’invitation : suivi directement, c’est lui qui ouvre une organisation', async () => {
    expect(await signIn('/invitation/inv1?k=cle')).toEqual(['/invitation/inv1?k=cle'])
  })

  it.each([
    ['barre oblique inverse', '/\\evil.example.test'],
    ['tabulation', '/\t/evil.example.test'],
    ['saut de ligne', '/\n/evil.example.test'],
  ])('%s dans le retour : l’accueil', async (__, redirect) => {
    expect(await signIn(redirect)).toEqual(['/'])
  })

  it.each(['/demarrage/', '/Demarrage'])('%s : l’écran de démarrage lui-même, suivi directement', async (redirect) => {
    expect(await signIn(redirect)).toEqual([redirect])
  })

  it.each(['/onboarding', '/settings/profile'])('%s : sert sans organisation active, suivi directement', async (redirect) => {
    expect(await signIn(redirect)).toEqual([redirect])
  })

  it('adresse externe : ignorée', async () => {
    expect(await signIn('//evil.example.test/x')).toEqual(['/'])
  })
})
