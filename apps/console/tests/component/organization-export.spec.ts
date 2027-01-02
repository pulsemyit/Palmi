// « Exporter les données » (issue #552, ADR 0051) : propriétaire seul, confirmation, identité redemandée, arrêt en
// quittant la page, fichier coupé jamais enregistré. Serveur simulé : ses règles sont prouvées par
// crates/server-api/tests/organization_export.rs.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useNuxtApp, useState } from '#imports'

import OrganizationPage from '~/pages/settings/organization.vue'
import { organizationExportRequest } from '~/utils/organization-export'

import { createFakeClient, fail, type FakeResponse, ok, resetApp, settle, mount, waitFor } from './helpers'

const MEMBER = { memberId: 'm1', userId: 'u1', name: 'Paul Fondateur', email: 'paul@example.test', image: null, role: 'owner', twoFactorEnabled: true, joinedAt: '2026-01-02T03:04:05.000Z', lastSignInAt: null, disabled: false }
/** Archive vide : la fin d'un ZIP et rien d'autre. */
const END = new Uint8Array(22)
END.set([0x50, 0x4b, 0x05, 0x06])
const archive = () => ok(new Blob([END]))

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    client: null as unknown,
    /** Réponses de l'export, dans l'ordre. */
    answers: [] as ((options: Record<string, unknown>) => unknown)[],
    saved: [] as { name: string; size: number }[],
    codes: [] as string[],
    totp: null as null | { code?: string; status?: number },
    signedOut: 0,
    tokenResets: 0,
    navigations: [] as unknown[],
    toasts: [] as { title?: string }[],
    user: ref({ name: 'Paul Fondateur', twoFactorEnabled: true }),
  }
})

mockNuxtImport('navigateTo', () => (to: unknown) => void h.navigations.push(to))
mockNuxtImport('useToast', () => () => ({ add: (toast: { title?: string }) => h.toasts.push(toast) }))
mockNuxtImport('useBilling', () => () => ({ state: { value: 'unavailable' } }))
mockNuxtImport('useRmmClient', () => () => h.client)
mockNuxtImport('resetRmmApiToken', () => () => void h.tokenResets++)
mockNuxtImport('$fetch', () => async (path: string) => (path === '/api/console/members' ? [MEMBER] : {}))
vi.mock('~/utils/event-log-query', async (original) => ({
  ...(await original<object>()),
  saveBlob: (blob: Blob, name: string) => void h.saved.push({ name, size: blob.size }),
}))
vi.mock('~/utils/auth-client', async () => {
  const { ref, computed } = await import('vue')
  return {
    authClient: {
      useSession: () => computed(() => ({ data: { user: h.user.value, session: { activeOrganizationId: 'org1' } } })),
      useActiveOrganization: () => ref({ data: { id: 'org1', name: 'Cabinet Morel', slug: 'cabinet-morel' } }),
      useListOrganizations: () => ref({ data: [{ id: 'org1' }], isPending: false }),
      getSession: async () => ({ data: null, error: null }),
      signOut: async () => void h.signedOut++,
      twoFactor: {
        verifyTotp: async ({ code }: { code: string }) => {
          h.codes.push(code)
          return { data: null, error: h.totp }
        },
      },
      organization: { getActiveMemberRole: async () => ({ data: { role: 'owner' }, error: null }) },
    },
  }
})

const inBody = (id: string) => document.body.querySelector<HTMLElement>(`[data-test="${id}"]`)
const button = (label: string) => [...document.body.querySelectorAll('button')].filter((b) => b.textContent?.trim() === label).at(-1)!
const alerts = () => [...document.body.querySelectorAll('[role="alert"]')].map((a) => a.textContent?.trim())
const text = (key: string) => (useNuxtApp().$i18n as unknown as { t: (key: string) => string }).t(`settings.organization.export.${key}`)
let fake: ReturnType<typeof createFakeClient>
const exports = () => fake.callsTo('POST', '/organization/export')

async function open(role = 'owner') {
  useState('rmm-active-role').value = role
  const w = await mount(OrganizationPage, { route: '/settings/organization', attachTo: document.body })
  await settle()
  return w
}
async function start() {
  inBody('organization-export-open')!.click()
  await waitFor(() => !!inBody('organization-export-confirm'))
  button('Exporter').click()
  await settle(10)
}

beforeEach(async () => {
  await resetApp()
  Object.assign(h, { answers: [], saved: [], codes: [], totp: null, signedOut: 0, tokenResets: 0, navigations: [], toasts: [] })
  h.user.value = { name: 'Paul Fondateur', twoFactorEnabled: true }
  fake = createFakeClient({ 'POST /organization/export': (options) => (h.answers.shift() ?? archive)(options) as FakeResponse })
  h.client = fake.client
})
afterEach(resetApp)

describe('export des données de l’organisation', () => {
  it.each(['admin', 'technician', 'viewer'])('%s : l’action n’est pas proposée', async (role) => {
    await open(role)
    expect(inBody('organization-export')).toBeNull()
  })

  it('propriétaire : confirme, joint les membres, enregistre le fichier', async () => {
    await open()
    inBody('organization-export-open')!.click()
    await waitFor(() => !!inBody('organization-export-confirm'))
    expect(exports()).toHaveLength(0)
    button('Exporter').click()
    await waitFor(() => h.saved.length === 1)
    expect(exports()[0]!.options.body).toEqual({
      organization_id: 'org1',
      name: 'Cabinet Morel',
      members: [{ user_id: 'u1', name: 'Paul Fondateur', email: 'paul@example.test', role: 'owner', two_factor_enabled: true, disabled: false, joined_at: '2026-01-02T03:04:05.000Z', last_sign_in_at: null }],
    })
    expect(h.saved[0]!.name).toMatch(/^export-cabinet-morel-\d{4}-\d{2}-\d{2}\.zip$/)
    expect(h.toasts.map((toast) => toast.title)).toEqual([text('done')])
  })

  it('nom trop long pour le serveur : abrégé, l’export part', () => {
    const { members } = organizationExportRequest({ id: 'org1', name: 'Cabinet Morel' }, [{ ...MEMBER, name: '😀'.repeat(300) }])
    expect([...members[0]!.name]).toHaveLength(256)
    expect(members[0]!.name.endsWith('…')).toBe(true)
  })

  it('connexion ancienne : le code, un jeton neuf, puis l’export repart', async () => {
    h.answers = [() => fail(403, 'reauth_required')]
    await open()
    await start()
    await waitFor(() => !!inBody('organization-export-code'))
    expect(h.saved).toEqual([])
    const input = inBody('organization-export-code') as HTMLInputElement
    input.value = '123456'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    button('Confirmer').click()
    await waitFor(() => h.saved.length === 1)
    expect(h.codes).toEqual(['123456'])
    expect(h.tokenResets).toBe(1)
    expect(exports()).toHaveLength(2)
  })

  it('connexion ancienne sans second facteur : reconnexion, puis retour ici', async () => {
    h.user.value = { name: 'Paul Fondateur', twoFactorEnabled: false }
    h.answers = [() => fail(403, 'reauth_required')]
    await open()
    await start()
    await waitFor(() => !!button('Me reconnecter'))
    expect(inBody('organization-export-code')).toBeNull()
    button('Me reconnecter').click()
    await waitFor(() => h.navigations.length === 1)
    expect(h.signedOut).toBe(1)
    expect(h.navigations).toEqual([{ path: '/login', query: { redirect: '/settings/organization' } }])
  })

  it.each<[string, () => unknown]>([
    ['réseau coupé pendant l’envoi', () => Promise.reject(new TypeError('network error'))],
    ['fichier sans sa fin', () => ok(new Blob([new Uint8Array(5_000)]))],
  ])('%s : rien n’est enregistré, et la page le dit', async (_name, answer) => {
    h.answers = [answer]
    await open()
    await start()
    await waitFor(() => alerts().length > 0)
    expect(alerts()).toEqual([text('errors.interrupted')])
    expect(h.saved).toEqual([])
    expect(inBody('organization-export-open')).not.toBeNull()
  })

  it.each(['export_in_progress', 'exports_busy', 'organization_changed', 'invalid'] as const)('refus %s : dit en clair', async (code) => {
    h.answers = [() => fail(409, code)]
    await open()
    await start()
    await waitFor(() => alerts().length > 0)
    expect(alerts()).toEqual([text(`errors.${code}`)])
  })

  it.each(['arrêter', 'quitter la page'])('%s : la requête est abandonnée, sans message d’erreur', async (how) => {
    let signal: AbortSignal | undefined
    h.answers = [(options) => {
      signal = options.signal as AbortSignal
      return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new DOMException('arrêt', 'AbortError'))))
    }]
    const w = await open()
    await start()
    await waitFor(() => !!inBody('organization-export-running') && !!signal)
    if (how === 'arrêter') inBody('organization-export-stop')!.click()
    else w.unmount()
    await settle(10)
    expect(signal!.aborted).toBe(true)
    expect(h.saved).toEqual([])
    expect(alerts()).toEqual([])
  })
})
