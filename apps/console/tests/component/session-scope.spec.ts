// Personne et organisation de l'écran (#290), dans la vraie coque : le jeton d'API suit la session, l'écran
// est remonté quand elle change hors de l'onglet, et rien n'est envoyé dans une organisation que la
// personne ne voyait pas. Better Auth est simulé : `h.server` est la session du serveur, commune aux
// onglets ; `h.shell` est ce que cet onglet en a lu.
import { mockNuxtImport, registerEndpoint } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h as vnode, ref } from 'vue'

import { useConsole, useState, useToast } from '#imports'
import * as rmmApi from '~/composables/useRmmApi'
import OrgSwitcher from '~/components/OrgSwitcher.vue'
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
    /** La session du serveur se termine avant la prochaine relecture. */
    endsAtRefetch: false,
    shell: ref<{ data: unknown; error: unknown; isPending: boolean }>({ data: null, error: null, isPending: true }),
    organization: ref<{ data: { id: string; name: string } | null }>({ data: null }),
    refetches: 0,
    tokens: 0,
    reloads: 0,
    navigations: [] as unknown[],
    /** Organisations résiliées en cours d'essai (une résiliation peut être annulée). */
    terminated: [] as string[],
    none: ref(0),
  }
})
const ORGS = [{ id: 'A', name: 'Cabinet Morel' }, { id: 'B', name: 'Clinique du Parc' }, { id: 'résiliée', name: 'Atelier Nadar' }, { id: 'refusée', name: 'Refusée' }]
/** Ce que dit toute annonce d'un changement d'organisation (#433). */
const LOST = 'Dans tous vos onglets, une saisie en cours est perdue. Un terminal ou une prise en main ouverts sont fermés.'
const SWITCHED = `Organisation active : Clinique du Parc ${LOST}`
const session = (of: Identity | null) => of && { user: { id: of.user, name: of.user, email: `${of.user}@exemple.test` }, session: { activeOrganizationId: of.org } }
/** L'onglet relit la session du serveur (retour sur l'onglet, signal du client Better Auth). */
function readSession() {
  h.shell.value = { data: session(h.server), error: null, isPending: false }
}

mockNuxtImport('useRmmMe', () => () => ({ canStop: () => false, can: () => false, ready: async () => {}, status: ref('success') }))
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
      $store: { atoms: { session: { get: () => ({ ...h.shell.value, refetch: async () => { h.refetches++; await Promise.resolve(); if (h.endsAtRefetch) h.server = null; readSession() } }) } } },
      signIn: { email: async () => { h.server = { user: 'u2', org: 'A' }; return { data: {}, error: null } } },
      twoFactor: { verifyTotp: async () => { h.server = { user: 'u2', org: 'A' }; return { data: {}, error: null } } },
      organization: {
        getActiveMemberRole: async () => ({ data: { role: 'owner' }, error: null }),
        setActive: async ({ organizationId }: { organizationId: string }) => {
          if (h.terminated.includes(organizationId)) return { data: null, error: { status: 403, code: 'ORGANIZATION_CLOSED' } }
          if (organizationId === 'résiliée') return { data: null, error: { status: 403, code: 'ORGANIZATION_CLOSED' } }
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
  h.endsAtRefetch = false
  h.terminated = []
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
    expect(toasts()).toEqual([`${SWITCHED} L’organisation active a changé hors de cette page. Vérifiez votre dernière action : elle n’a peut-être pas été envoyée.`])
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
    expect(toasts()).toEqual([SWITCHED])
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
    expect(await useConsole().switchOrganization('B')).toBeNull()
    await settle(10)
    expect(mounts).toBe(1)
    expect(toasts()).toEqual([SWITCHED])
    expect(h.refetches).toBe(0)
    await click()
    expect(sent).toEqual(['u1:A', 'u1:B'])
  })

  it('refusé par le serveur : dit, et rien ne change à l’écran', async () => {
    await openShell({ user: 'u1', org: 'A' })
    expect(await useConsole().switchOrganization('refusée')).toBe('org.switchError')
    await settle()
    expect(mounts).toBe(0)
    expect(toasts()).toEqual([])
  })

  it.each([
    ['résiliée', 'Cette organisation est résiliée : elle n’accepte plus de membres et ne s’ouvre plus.'],
    ['refusée', 'Impossible de changer d’organisation. Réessayez.'],
  ])('refus au sélecteur d’organisation (%s) : le motif est dit', async (id, message) => {
    await openShell({ user: 'u1', org: 'A' })
    // Menu déroulant remplacé par ses entrées : le geste est le même, sans la mécanique d'ouverture.
    const Menu = defineComponent({
      props: { items: { type: Array, required: true } },
      setup: (props) => () => vnode('div', (props.items as { label: string; onSelect: () => void }[][]).flat().map((i) => vnode('button', { 'data-label': i.label, onClick: i.onSelect }))),
    })
    const w = await mount(OrgSwitcher, { global: { stubs: { UDropdownMenu: Menu, DropdownMenu: Menu } } })
    await w.get(`[data-label="${ORGS.find((o) => o.id === id)!.name}"]`).trigger('click')
    await settle(10)
    expect(toasts()).toEqual([message])
    expect(useToast().toasts.value[0]?.color).toBe('error')
    // Seule la résiliation est retenue comme définitive (#442).
    expect(useConsole().closedOrganizations.value).toEqual(id === 'résiliée' ? ['résiliée'] : [])
  })
})

describe('refus d’une organisation résiliée retenu (#442)', () => {
  it('retenu une fois, et oublié quand l’organisation s’ouvre de nouveau', async () => {
    await openShell({ user: 'u1', org: 'A' })
    const { switchOrganization, closedOrganizations } = useConsole()
    h.terminated = ['B']
    await switchOrganization('B')
    await switchOrganization('B')
    expect(closedOrganizations.value).toEqual(['B'])
    h.terminated = []
    expect(await switchOrganization('B')).toBeNull()
    expect(closedOrganizations.value).toEqual([])
  })

  it('gardé à un changement d’organisation, pas transmis à la personne suivante de l’onglet', async () => {
    await openShell({ user: 'u1', org: 'A' })
    const { switchOrganization, closedOrganizations } = useConsole()
    await switchOrganization('résiliée')
    expect(await switchOrganization('B')).toBeNull()
    await settle(10)
    expect(closedOrganizations.value).toEqual(['résiliée'])
    h.server = { user: 'u2', org: 'A' }
    readSession()
    await settle(10)
    expect(closedOrganizations.value).toEqual([])
  })
})

describe('fermeture du menu des organisations', () => {
  it('laisse le focus là où un refus l’a placé, le rend au déclencheur sinon', async () => {
    await openShell({ user: 'u1', org: 'A' })
    let close: ((event: Event) => void) | undefined
    const Menu = defineComponent({
      props: { content: { type: Object, required: true } },
      setup: (props) => () => {
        close = (props.content as { onCloseAutoFocus?: (event: Event) => void }).onCloseAutoFocus
        return vnode('div')
      },
    })
    await mount(OrgSwitcher, { global: { stubs: { UDropdownMenu: Menu, DropdownMenu: Menu } } })
    const closing = () => {
      const event = new Event('closeAutoFocus', { cancelable: true })
      close!(event)
      return event.defaultPrevented
    }
    expect(closing()).toBe(false)
    const box = document.body.appendChild(document.createElement('div'))
    box.tabIndex = -1
    box.setAttribute('data-keeps-focus', '')
    box.focus()
    expect(closing()).toBe(true)
    box.remove()
  })
})

describe('session terminée pendant qu’un appel était retenu', () => {
  it('la même personne reconnectée sans recharger : le changement suivant ne parle plus de sa dernière action', async () => {
    const { click } = await openShell({ user: 'u1', org: 'A' })
    await click()
    h.server = { user: 'u1', org: 'B' }
    rmmApi.resetRmmApiToken()
    h.endsAtRefetch = true
    await click()
    expect(sent).toEqual(['u1:A'])
    expect(refused).toBe(1)
    h.endsAtRefetch = false
    h.server = { user: 'u1', org: 'A' }
    readSession()
    await settle()
    useToast().clear()
    h.server = { user: 'u1', org: 'B' }
    readSession()
    await settle(10)
    expect(toasts()).toHaveLength(1)
    expect(toasts()[0]).toContain('Organisation active : Clinique du Parc')
    expect(toasts()[0]).not.toContain('Vérifiez votre dernière action')
  })
})

describe('recherche rapide (#457)', () => {
  it('vidée et refermée au changement d’organisation', async () => {
    await openShell({ user: 'u1', org: 'A' })
    const input = () => document.body.querySelector<HTMLInputElement>('[data-test="quick-search-input"]')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true }))
    await waitFor(() => input() !== null)
    input()!.value = 'compta'
    input()!.dispatchEvent(new Event('input', { bubbles: true }))
    h.server = { user: 'u1', org: 'B' }
    readSession()
    await waitFor(() => input() === null)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, cancelable: true }))
    await waitFor(() => input() !== null)
    expect(input()!.value).toBe('')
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
