// Carte « Inscription libre » de l'écran « Serveur » (ADR 0046) : états, réglages manquants, confirmation avant
// d'ouvrir, identité redemandée, fermeture. Serveur simulé : ses règles sont prouvées par
// tests/integration/open-signup.spec.ts.
import { mockNuxtImport, registerEndpoint } from '@nuxt/test-utils/runtime'
import { createError, readBody, type H3Event } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { InstanceSignupStatus } from '#shared/signup'
import InstanceSignupCard from '~/components/InstanceSignupCard.vue'
import { formatDateTime } from '~/utils/parc-format'

import { mount, resetApp, settle, waitFor } from './helpers'

const OFFER: InstanceSignupStatus['offer'] = {
  networks: ['10.20.0.0/16', '2001:db8::/32'],
  maxPerIpPerDay: 3,
  maxPerDay: 12,
  maxOrgs: 7,
  documents: [
    { document: 'cgu', url: 'https://pages.example.test/cgu', version: '2026-12' },
    { document: 'privacy', url: 'https://pages.example.test/privacy', version: '4' },
  ],
}

const h = vi.hoisted(() => ({
  status: null as unknown,
  /** Statut HTTP de la lecture. */
  read: 200,
  posts: [] as unknown[],
  /** Refus des ouvertures et fermetures, dans l'ordre ; ensuite, elles passent. */
  refusals: [] as { status: number; code: string }[],
  /** Administrateurs que le courriel d'une ouverture n'atteint pas. */
  unnotified: [] as string[] | null,
  codes: [] as string[],
  totp: null as null | { code?: string; status?: number },
  signedOut: 0,
  navigations: [] as unknown[],
  toasts: [] as { title?: string }[],
}))

mockNuxtImport('navigateTo', () => (to: unknown) => void h.navigations.push(to))
mockNuxtImport('useToast', () => () => ({ add: (toast: { title?: string }) => h.toasts.push(toast) }))
vi.mock('~/utils/auth-client', () => ({
  authClient: {
    getSession: async () => ({ data: { user: { id: 'u1', role: 'admin' }, session: {} } }),
    signOut: async () => void h.signedOut++,
    twoFactor: {
      verifyTotp: async ({ code }: { code: string }) => {
        h.codes.push(code)
        return { data: null, error: h.totp }
      },
    },
  },
}))

const current = () => h.status as InstanceSignupStatus
registerEndpoint('/api/console/instance/signup', () => {
  if (h.read !== 200) throw createError({ statusCode: h.read })
  return h.status
})
registerEndpoint('/api/console/instance/signup', {
  method: 'POST',
  handler: async (event: H3Event) => {
    const body = (await readBody(event)) as { open: boolean }
    h.posts.push(body)
    const refusal = h.refusals.shift()
    if (refusal) throw createError({ statusCode: refusal.status, statusMessage: refusal.code, data: { code: refusal.code } })
    h.status = { ...current(), state: body.open ? 'open' : 'closed', changedAt: '2026-12-28T10:00:00Z', unnotified: body.open ? h.unnotified : [] }
    return h.status
  },
})

const inBody = (id: string) => document.body.querySelector<HTMLElement>(`[data-test="${id}"]`)
const button = (label: string) => [...document.body.querySelectorAll('button')].filter((b) => b.textContent?.trim() === label).at(-1)!
const card = async (status: Partial<InstanceSignupStatus> = {}) => {
  h.status = { state: 'closed', changedAt: null, unnotified: [], problems: [], offer: OFFER, twoFactorEnabled: true, twoFactorReadyAt: null, ...status }
  const w = await mount(InstanceSignupCard, { route: '/server' })
  await waitFor(() => w.find('[data-test="signup-state"]').exists())
  return w
}
type Card = Awaited<ReturnType<typeof card>>
const state = (w: Card) => w.get('[data-test="signup-state"]').attributes('data-state')
async function confirmOpening(w: Card) {
  await w.get('[data-test="signup-open"]').trigger('click')
  await waitFor(() => !!inBody('signup-confirm'))
  button('Ouvrir').click()
}
async function enterCode() {
  await waitFor(() => !!inBody('signup-step-up-code'))
  const code = inBody('signup-step-up-code') as HTMLInputElement
  code.value = '123456'
  code.dispatchEvent(new Event('input', { bubbles: true }))
  await settle()
  button('Confirmer').click()
}

beforeEach(async () => {
  Object.assign(h, { read: 200, posts: [], refusals: [], unnotified: [], codes: [], totp: null, signedOut: 0, navigations: [], toasts: [] })
  await resetApp()
})
afterEach(async () => {
  await resetApp()
})

describe('carte « Inscription libre »', () => {
  it('mode hébergé (404) : aucune carte ; panne : le dit, et propose de réessayer', async () => {
    h.read = 404
    const hosted = await mount(InstanceSignupCard, { route: '/server' })
    await settle(20)
    expect(hosted.text()).toBe('')
    await resetApp()

    h.read = 500
    const w = await mount(InstanceSignupCard, { route: '/server' })
    await waitFor(() => w.find('[data-error-state]').exists())
    h.read = 200
    h.status = { state: 'closed', changedAt: null, unnotified: [], problems: [], offer: OFFER, twoFactorEnabled: true, twoFactorReadyAt: null }
    await w.get('[data-error-state] button').trigger('click')
    await waitFor(() => w.find('[data-test="signup-state"]').exists())
  })

  it('réglage manquant : nomme la variable et la raison, sans bouton d’ouverture utilisable', async () => {
    const w = await card({ offer: null, problems: [{ variable: 'RMM_SIGNUP_MAX_ORGS', problem: 'missing' }, { variable: 'RMM_CONSOLE_ALLOWED_CIDRS', problem: 'too_wide' }] })
    expect(state(w)).toBe('closed')
    expect(w.findAll('[data-test="signup-problem"]').map((p) => p.text().replace(/\s+/g, ' '))).toEqual(['RMM_SIGNUP_MAX_ORGS à renseigner', 'RMM_CONSOLE_ALLOWED_CIDRS plage d’adresses trop large'])
    expect(w.get('[data-test="signup-open"]').attributes('disabled')).toBeDefined()
  })

  it('sans second facteur : mène aux réglages de sécurité, sans bouton d’ouverture utilisable', async () => {
    const w = await card({ twoFactorEnabled: false })
    expect(w.get('[data-test="signup-two-factor"] a').attributes('href')).toBe('/settings/security')
    expect(w.get('[data-test="signup-open"]').attributes('disabled')).toBeDefined()
  })

  it('second facteur actif depuis moins de 24 heures : dit pourquoi et à partir de quand, sans bouton d’ouverture utilisable', async () => {
    const w = await card({ twoFactorReadyAt: '2026-12-29T14:30:00Z' })
    const notice = w.get('[data-test="signup-two-factor-recent"]').text()
    expect(notice).toContain('24 heures')
    expect(notice).toContain(formatDateTime('2026-12-29T14:30:00Z', 'fr'))
    expect(w.find('[data-test="signup-two-factor"]').exists()).toBe(false)
    expect(w.get('[data-test="signup-open"]').attributes('disabled')).toBeDefined()
    await resetApp()

    // Ouverte par un autre administrateur : fermer ne demande rien.
    const open = await card({ state: 'open', twoFactorReadyAt: '2026-12-29T14:30:00Z' })
    expect(open.find('[data-test="signup-two-factor-recent"]').exists()).toBe(false)
    expect(open.get('[data-test="signup-close"]').attributes('disabled')).toBeUndefined()
  })

  it('second facteur réactivé dans un autre onglet : refus expliqué, date affichée', async () => {
    h.refusals = [{ status: 403, code: 'SIGNUP_TWO_FACTOR_TOO_RECENT' }]
    const w = await card()
    h.status = { ...current(), twoFactorReadyAt: '2026-12-29T14:30:00Z' }
    await confirmOpening(w)
    await waitFor(() => w.find('[data-test="signup-two-factor-recent"]').exists())
    expect(w.text()).toContain('active depuis moins de 24 heures')
    expect(state(w)).toBe('closed')
  })

  it('ouvrir : montre d’abord réseaux, plafonds et textes, puis ouvre', async () => {
    const w = await card()
    await w.get('[data-test="signup-open"]').trigger('click')
    await waitFor(() => !!inBody('signup-confirm'))
    expect(h.posts).toEqual([])
    const shown = inBody('signup-confirm')!
    for (const text of ['10.20.0.0/16', '2001:db8::/32', '3', '12', '7', '2026-12']) expect(shown.textContent).toContain(text)
    expect([...shown.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(OFFER!.documents.map((d) => d.url))
    button('Ouvrir').click()
    await waitFor(() => state(w) === 'open')
    expect(h.posts).toEqual([{ open: true }])
    expect(h.toasts).toHaveLength(1)
  })

  it('la fenêtre annonce le courriel aux administrateurs ; tous prévenus : aucune alerte', async () => {
    const w = await card()
    await w.get('[data-test="signup-open"]').trigger('click')
    await waitFor(() => !!inBody('signup-confirm'))
    expect(document.body.textContent).toContain('Tous les administrateurs de l’instance seront prévenus par courriel')
    button('Ouvrir').click()
    await waitFor(() => state(w) === 'open')
    expect(w.find('[data-test="signup-unnotified"]').exists()).toBe(false)
  })

  it.each<[string, string[] | null, string[]]>([
    ['un administrateur non prévenu : ouverte, et son adresse', ['bo@b.example'], ['bo@b.example']],
    ['résultat inconnu : ouverte, et rien n’est dit confirmé', null, []],
  ])('courriel en échec, %s ; toujours là après un rechargement', async (_name, unnotified, addresses) => {
    h.unnotified = unnotified
    const w = await card()
    await confirmOpening(w)
    await waitFor(() => state(w) === 'open')
    const shown = (page: Card) => {
      expect(page.get('[data-test="signup-unnotified"]').attributes('role')).toBe('alert')
      expect(page.findAll('[data-test="signup-unnotified"] li').map((li) => li.text())).toEqual(addresses)
    }
    shown(w)
    await resetApp()
    const reloaded = await mount(InstanceSignupCard, { route: '/server' })
    await waitFor(() => reloaded.find('[data-test="signup-state"]').exists())
    shown(reloaded)
    // Fermée : l'alerte n'a plus d'objet.
    await reloaded.get('[data-test="signup-close"]').trigger('click')
    await waitFor(() => state(reloaded) === 'closed')
    expect(reloaded.find('[data-test="signup-unnotified"]').exists()).toBe(false)
  })

  it('identité à confirmer : le code, puis l’ouverture repart', async () => {
    h.refusals = [{ status: 403, code: 'REAUTH_REQUIRED' }]
    const w = await card()
    await confirmOpening(w)
    await enterCode()
    await waitFor(() => state(w) === 'open')
    expect(h.codes).toEqual(['123456'])
    expect(h.posts).toEqual([{ open: true }, { open: true }])
  })

  it('code faux : message, rien ne repart ; session perdue : reconnexion, puis retour ici', async () => {
    h.refusals = [{ status: 403, code: 'REAUTH_REQUIRED' }]
    h.totp = { code: 'INVALID_CODE', status: 401 }
    const w = await card()
    await confirmOpening(w)
    await enterCode()
    await waitFor(() => !!document.body.querySelector('[role="alert"]'))
    expect(h.posts).toEqual([{ open: true }])
    expect(h.navigations).toEqual([])
    h.totp = { code: 'SESSION_EXPIRED', status: 401 }
    await enterCode()
    await waitFor(() => h.navigations.length > 0)
    expect(h.signedOut).toBe(1)
    expect(h.navigations).toEqual([{ path: '/login', query: { redirect: '/server' } }])
    expect(state(w)).toBe('closed')
  })

  it('refus du serveur : message traduit, état relu', async () => {
    h.refusals = [{ status: 503, code: 'SIGNUP_CHANGE_FAILED' }]
    const w = await card()
    await confirmOpening(w)
    await waitFor(() => w.text().includes('L’inscription n’a pas changé d’état'))
    expect(state(w)).toBe('closed')
    expect(h.toasts).toEqual([])
  })

  it('ouverte ou suspendue : se ferme en un geste, sans confirmation', async () => {
    const open = await card({ state: 'open', changedAt: '2026-12-28T09:00:00Z' })
    expect(open.find('[data-test="signup-open"]').exists()).toBe(false)
    await open.get('[data-test="signup-close"]').trigger('click')
    await waitFor(() => state(open) === 'closed')
    expect(h.posts).toEqual([{ open: false }])
    await resetApp()

    const suspended = await card({ state: 'suspended', offer: null, problems: [{ variable: 'RMM_SIGNUP_DOCUMENTS', problem: 'invalid' }] })
    expect(state(suspended)).toBe('suspended')
    expect(suspended.get('[data-test="signup-close"]').attributes('disabled')).toBeUndefined()
  })
})
