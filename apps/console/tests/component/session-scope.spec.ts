// Personne et organisation de l'écran (#290), dans la vraie coque : le jeton d'API suit la session, l'écran
// est remonté quand elle change hors de l'onglet, et rien n'est envoyé dans une organisation que la
// personne ne voyait pas. Better Auth est simulé : `h.server` est la session du serveur, commune aux
// onglets ; `h.shell` est ce que cet onglet en a lu.
import { mockNuxtImport, registerEndpoint } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h as vnode } from 'vue'

import { useConsole, useState, useToast } from '#imports'
import * as rmmApi from '~/composables/useRmmApi'
import DefaultLayout from '~/layouts/default.vue'
import LoginPage from '~/pages/login/index.vue'
import TwoFactorPage from '~/pages/login/two-factor.vue'

import { mount, resetApp, settle, waitFor } from './helpers'

interface Identity { user: string; org: string | null }

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    server: null as { user: string; org: string | null } | null,
    /** Jeton sans organisation, comme pour une appartenance désactivée. */
    tokenWithoutOrganization: false,
    shell: ref<{ data: unknown; error: unknown; isPending: boolean }>({ data: null, error: null, isPending: true }),
    organization: ref<{ data: { id: string; name: string } | null }>({ data: null }),
    refetches: 0,
    tokens: 0,
    reloads: 0,
    navigations: [] as unknown[],
    none: ref(0),
  }
})
const ORGS = [{ id: 'A', name: 'Cabinet Morel' }, { id: 'B', name: 'Clinique du Parc' }]
const session = (of: Identity | null) => of && { user: { id: of.user, name: of.user, email: `${of.user}@exemple.test` }, session: { activeOrganizationId: of.org } }
/** L'onglet relit la session du serveur (retour sur l'onglet, signal du client Better Auth). */
function readSession() {
  h.shell.value = { data: session(h.server), error: null, isPending: false }
}

mockNuxtImport('useRmmMe', () => () => ({ canStop: () => false, can: () => false }))
mockNuxtImport('watchPendingAiActions', () => () => ({ count: h.none }))
mockNuxtImport('watchHelpRequests', () => () => ({ count: h.none }))
mockNuxtImport('useColorMode', () => () => ({ value: 'light', preference: 'light' }))
mockNuxtImport('reloadNuxtApp', () => () => { h.reloads++ })
mockNuxtImport('navigateTo', () => (to: unknown) => { h.navigations.push(to); return Promise.resolve() })
vi.mock('~/utils/auth-client', async () => {
  const { ref } = await import('vue')
  return {
    authClient: {
      getSession: async () => ({ data: session(h.server), error: null }),
      useSession: () => h.shell,
      useListOrganizations: () => ref({ data: ORGS }),
      useActiveOrganization: () => h.organization,
      $store: { atoms: { session: { get: () => ({ ...h.shell.value, refetch: async () => { h.refetches++; await Promise.resolve(); readSession() } }) } } },
      signIn: { email: async () => { h.server = { user: 'u2', org: 'A' }; return { data: {}, error: null } } },
      twoFactor: { verifyTotp: async () => { h.server = { user: 'u2', org: 'A' }; return { data: {}, error: null } } },
      organization: {
        getActiveMemberRole: async () => ({ data: { role: 'owner' }, error: null }),
        setActive: async ({ organizationId }: { organizationId: string }) => {
          if (organizationId === 'refusée') return { data: null, error: { status: 403 } }
          h.server = { ...h.server!, org: organizationId }
          setTimeout(readSession, 10)
          return { data: {}, error: null }
        },
      },
    },
    isOAuthSignatureError: () => false,
    oauthRedirectUrl: () => null,
    oauthRequestExpired: () => false,
    oauthSearch: () => '',
  }
})
registerEndpoint('/api/console/onboarding', () => ({ enabled: false }))
registerEndpoint('/api/auth/token', () => {
  h.tokens++
  const iat = Math.floor(Date.now() / 1000)
  return { token: `e30.${btoa(JSON.stringify({ sub: h.server!.user, org_id: h.tokenWithoutOrganization ? null : h.server!.org, iat, exp: iat + 300, n: h.tokens }))}.x` }
})
const claims = (token: string) => {
  const { sub, org_id } = JSON.parse(atob(token.split('.')[1]!)) as { sub: string; org_id: string | null }
  return `${sub}:${org_id}`
}

/** Écran d'une page : chaque montage relit ses données ; « Enregistrer » est une écriture. */
let mounts = 0
let sent: string[] = []
let refused = 0
let afterFirst: (() => void) | null = null
const Page = defineComponent({
  setup() {
    mounts++
    const getToken = rmmApi.useRmmToken()
    const write = async () => {
      try {
        sent.push(claims(await rmmApi.getRmmApiToken()))
      } catch {
        refused++
      }
    }
    // Écriture en deux temps (créer, puis compléter) : la suite appartient au même écran.
    const writeTwice = async () => {
      try {
        sent.push(claims(await getToken()))
        afterFirst?.()
        await settle()
        sent.push(claims(await getToken()))
      } catch {
        refused++
      }
    }
    return () => vnode('div', [vnode('button', { 'data-test': 'write', onClick: write }), vnode('button', { 'data-test': 'write-twice', onClick: writeTwice })])
  },
})
const toasts = () => useToast().toasts.value.map((t) => `${t.title} ${t.description ?? ''}`.trim())

async function openShell(identity: Identity) {
  h.server = identity
  readSession()
  h.organization.value = { data: ORGS.find((o) => o.id === identity.org) ?? null }
  const w = await mount(DefaultLayout, { slots: { default: () => vnode(Page) }, global: { stubs: { SidebarDrawer: true, SidebarGroups: true } } })
  await settle()
  // Compteurs à partir de l'écran affiché.
  Object.assign(h, { refetches: 0, tokens: 0, reloads: 0 })
  useToast().clear()
  mounts = 0
  const click = async (name = 'write') => {
    await w.get(`[data-test="${name}"]`).trigger('click')
    await settle(10)
  }
  return { w, click }
}

beforeEach(async () => {
  await resetApp()
  h.server = null
  h.tokenWithoutOrganization = false
  h.shell.value = { data: null, error: null, isPending: true }
  h.navigations = []
  sent = []
  refused = 0
  afterFirst = null
  rmmApi.resetRmmApiToken()
})
afterEach(resetApp)

describe('connexion d’une autre personne dans le même onglet', () => {
  /** La première personne a un jeton en mémoire ; sa session se termine hors de l'onglet. */
  async function previousPerson() {
    const { click } = await openShell({ user: 'u1', org: 'A' })
    await click()
    expect(sent).toEqual(['u1:A'])
    h.server = null
    await resetApp()
  }
  async function firstCall() {
    // La console s'ouvre par navigation interne : la coque lit la session de la nouvelle personne.
    readSession()
    const w = await mount(DefaultLayout, { slots: { default: () => vnode(Page) }, global: { stubs: { SidebarDrawer: true, SidebarGroups: true } } })
    await w.get('[data-test="write"]').trigger('click')
    await settle(10)
    return sent.at(-1)
  }

  it('par mot de passe : son premier appel porte son propre jeton', async () => {
    await previousPerson()
    const w = await mount(LoginPage)
    await w.get('[data-test="login-email"]').setValue('u2@exemple.test')
    await w.get('[data-test="login-password"]').setValue('mot de passe de u2')
    await w.get('[data-test="login-form"]').trigger('submit')
    await waitFor(() => h.navigations.length > 0)
    expect(await firstCall()).toBe('u2:A')
  })

  it('par second facteur : son premier appel porte son propre jeton', async () => {
    await previousPerson()
    const w = await mount(TwoFactorPage)
    await w.get('input').setValue('123456')
    await w.get('form').trigger('submit')
    await waitFor(() => h.navigations.length > 0)
    expect(await firstCall()).toBe('u2:A')
  })
})

describe('organisation changée hors de l’onglet', () => {
  it('au renouvellement du jeton : l’écriture ne part pas, l’écran est remonté une fois et le dit', async () => {
    const { click } = await openShell({ user: 'u1', org: 'A' })
    await click()
    expect(sent).toEqual(['u1:A'])
    h.server = { user: 'u1', org: 'B' }
    rmmApi.resetRmmApiToken() // échéance du jeton de A
    await click()
    expect(sent).toEqual(['u1:A'])
    expect(refused).toBe(1)
    expect(mounts).toBe(1)
    expect(toasts()).toEqual(['Organisation active : Clinique du Parc L’organisation active a changé hors de cette page. Vérifiez votre dernière action : elle n’a peut-être pas été envoyée.'])
    // Le geste suivant est fait devant l'écran de B.
    await click()
    expect(sent).toEqual(['u1:A', 'u1:B'])
    expect(mounts).toBe(1)
    expect(h.refetches).toBe(1)
  })

  it('au retour sur l’onglet : le jeton de l’organisation quittée n’est plus présenté', async () => {
    const { click } = await openShell({ user: 'u1', org: 'A' })
    await click()
    h.server = { user: 'u1', org: 'B' }
    readSession()
    await settle(10)
    expect(mounts).toBe(1)
    expect(toasts()).toEqual(['Organisation active : Clinique du Parc'])
    await click()
    expect(sent).toEqual(['u1:A', 'u1:B'])
    expect(h.refetches).toBe(0)
  })

  it('écriture en deux temps : la suite n’est pas envoyée dans la nouvelle organisation', async () => {
    const { click } = await openShell({ user: 'u1', org: 'A' })
    afterFirst = () => {
      h.server = { user: 'u1', org: 'B' }
      readSession()
    }
    await click('write-twice')
    expect(sent).toEqual(['u1:A'])
    expect(refused).toBe(1)
  })

  it('états partagés de l’organisation quittée vidés', async () => {
    await openShell({ user: 'u1', org: 'A' })
    useState<unknown>('rmm-groups').value = [{ id: 'g', name: 'Siège' }]
    useState<unknown>('rmm-billing').value = { organizationId: 'A' }
    h.server = { user: 'u1', org: 'B' }
    readSession()
    await settle()
    expect(useState('rmm-groups').value).toEqual([])
    expect(useState('rmm-billing').value).toBeNull()
  })

  it('le nom de l’organisation quittée n’est plus donné pour celui de l’active', async () => {
    await openShell({ user: 'u1', org: 'A' })
    const { activeOrganization } = useConsole()
    expect(activeOrganization.value.data?.name).toBe('Cabinet Morel')
    h.server = { user: 'u1', org: 'B' }
    readSession()
    await settle()
    expect(activeOrganization.value.data).toBeNull()
  })
})

describe('autre personne connectée hors de l’onglet', () => {
  it('rien ne part avec l’ancien jeton et la page est rechargée une seule fois', async () => {
    const { click } = await openShell({ user: 'u1', org: 'A' })
    await click()
    h.server = { user: 'u2', org: 'A' }
    readSession()
    await settle(10)
    expect(h.reloads).toBe(1)
    await click()
    expect(sent).toEqual(['u1:A', 'u2:A'])
    expect(h.reloads).toBe(1)
  })
})

describe('changement demandé dans l’onglet', () => {
  it('écran remonté une fois, annoncé, sans relecture de la session en plus', async () => {
    const { click } = await openShell({ user: 'u1', org: 'A' })
    await click()
    expect(await useConsole().switchOrganization('B')).toBe(true)
    await settle(10)
    expect(mounts).toBe(1)
    expect(toasts()).toEqual(['Organisation active : Clinique du Parc'])
    expect(h.refetches).toBe(0)
    await click()
    expect(sent).toEqual(['u1:A', 'u1:B'])
  })

  it('refusé par le serveur : dit, et rien ne change à l’écran', async () => {
    await openShell({ user: 'u1', org: 'A' })
    expect(await useConsole().switchOrganization('refusée')).toBe(false)
    await settle()
    expect(mounts).toBe(0)
    expect(toasts()).toEqual([])
  })
})

describe('usage courant', () => {
  it('même session relue, jeton renouvelé : ni remontage, ni relecture, un jeton par échéance', async () => {
    const { click } = await openShell({ user: 'u1', org: 'A' })
    await click()
    await click()
    readSession()
    await click()
    expect(h.tokens).toBe(1)
    rmmApi.resetRmmApiToken()
    await click()
    expect(h.tokens).toBe(2)
    expect(sent).toEqual(['u1:A', 'u1:A', 'u1:A', 'u1:A'])
    expect({ mounts, refetches: h.refetches, reloads: h.reloads }).toEqual({ mounts: 0, refetches: 0, reloads: 0 })
  })

  it('personne sans organisation active : pas de boucle ; en recevoir une remonte l’écran sans annonce', async () => {
    const { click } = await openShell({ user: 'u1', org: null })
    await click()
    await click()
    expect(sent).toEqual(['u1:null', 'u1:null'])
    expect({ mounts, tokens: h.tokens, refetches: h.refetches }).toEqual({ mounts: 0, tokens: 1, refetches: 0 })
    h.server = { user: 'u1', org: 'B' }
    readSession()
    await settle(10)
    expect(mounts).toBe(1)
    expect(toasts()).toEqual([])
  })

  it('appartenance désactivée : la session est relue une fois, sans boucle', async () => {
    const { click } = await openShell({ user: 'u1', org: 'A' })
    h.tokenWithoutOrganization = true
    await click()
    await click()
    expect(sent).toEqual(['u1:null', 'u1:null'])
    expect({ mounts, refetches: h.refetches, tokens: h.tokens }).toEqual({ mounts: 0, refetches: 1, tokens: 2 })
  })
})
