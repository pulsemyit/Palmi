// Issue #501 : invitations de la page Utilisateurs, rendues réellement : renvoi, invitation expirée, liste non lue.
// Les règles du serveur sont prouvées par tests/integration/invitation-resend.spec.ts.
import { mockNuxtImport, registerEndpoint } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import RmmMoreMenu from '~/components/RmmMoreMenu.vue'
import UsersPage from '~/pages/users.vue'
import type { MoreMenuItem } from '~/utils/more-menu'

import { mount, resetApp, settle, waitFor } from './helpers'

interface Answer { data: unknown; error: { code?: string; status?: number } | null }

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    toasts: [] as { title?: string; description?: string; color?: string }[],
    me: ref<Record<string, unknown>>({ id: 'u1' }),
    role: ref('owner'),
    org: ref('org1'),
    organization: ref({ data: { name: 'Clinique Nord' } }),
    may: (() => true) as (resource: string, action: string) => boolean,
    invited: [] as unknown[],
    cancelled: [] as string[],
    list: (async () => ({ data: [], error: null })) as (organizationId: string) => Promise<Answer>,
    invite: (async () => ({ data: {}, error: null })) as () => Promise<Answer>,
  }
})

mockNuxtImport('navigateTo', () => () => {})
mockNuxtImport('useToast', () => () => ({ add: (toast: { title?: string }) => h.toasts.push(toast) }))
mockNuxtImport('useConsole', () => () => ({
  user: h.me,
  role: h.role,
  activeOrganizationId: h.org,
  activeOrganization: h.organization,
  allowed: (resource: string, action: string) => h.may(resource, action),
}))
vi.mock('~/utils/auth-client', () => ({
  authClient: {
    signOut: async () => ({ data: {}, error: null }),
    organization: {
      listInvitations: (input: { query: { organizationId: string } }) => h.list(input.query.organizationId),
      cancelInvitation: async (input: { invitationId: string }) => {
        h.cancelled.push(input.invitationId)
        return { data: {}, error: null }
      },
      inviteMember: (input: unknown) => {
        h.invited.push(input)
        return h.invite()
      },
    },
    twoFactor: { verifyTotp: async () => ({ data: {}, error: null }) },
  },
}))
registerEndpoint('/api/console/members', () => [{ memberId: 'm2', userId: 'u2', name: 'Paul Martin', email: 'paul@exemple.fr', role: 'technician', twoFactorEnabled: false, joinedAt: '2026-12-01T09:00:00Z', lastSignInAt: null }])

const DAY = 24 * 3600 * 1000
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString()
const row = (id: string, days: number, extra: Record<string, unknown> = {}) => ({ id, email: `${id}@exemple.fr`, role: 'technician', status: 'pending', expiresAt: inDays(days), ...extra })
const lists = (...invitations: unknown[]) => { h.list = async () => ({ data: invitations, error: null }) }

beforeEach(async () => {
  await resetApp()
  Object.assign(h, { toasts: [], invited: [], cancelled: [], may: () => true, invite: async () => ({ data: {}, error: null }) })
  h.me.value = { id: 'u1' }
  h.role.value = 'owner'
  h.org.value = 'org1'
  lists()
})
afterEach(resetApp)

type Wrapper = Awaited<ReturnType<typeof mount>>
async function open(): Promise<Wrapper> {
  const w = await mount(UsersPage)
  await waitFor(() => w.text().includes('Paul Martin'))
  await settle()
  return w
}
const rowOf = (w: Wrapper, email: string) => w.findAll('.rmm-list__row').find((r) => r.text().includes(email))!
const entry = (w: Wrapper, email: string, test: string): MoreMenuItem | undefined =>
  (rowOf(w, email).findComponent(RmmMoreMenu).props('items') as MoreMenuItem[]).find((i) => i.test === test)
const head = (w: Wrapper) => w.get('[data-test="page-head"]').text()
const inBody = (name: string) => document.body.querySelector<HTMLElement>(`[data-test="${name}"]`)

describe('invitation expirée', () => {
  it('pastille « Expirée », hors du compte « en attente » ; une seule ligne par adresse', async () => {
    lists(row('attente', 3), row('echue', -1), row('double', -2), row('double', 5, { id: 'double-2' }), row('paul', -4), row('annulee', 4, { status: 'canceled' }))
    const w = await open()
    expect(rowOf(w, 'echue@').get('[data-test="invitation-account-pill"]').text()).toBe('Expirée')
    expect(rowOf(w, 'echue@').text()).toContain('Expirée depuis le')
    expect(rowOf(w, 'attente@').get('[data-test="invitation-account-pill"]').text()).toBe('Invité')
    expect(w.findAll('.rmm-list__row').filter((r) => r.text().includes('double@'))).toHaveLength(1)
    // L'adresse est déjà celle d'un membre ; l'autre est annulée.
    expect(w.findAll('[data-test="invitation-actions"]')).toHaveLength(3)
    expect(head(w)).toContain('2 invitations en attente')
  })
})

describe('renvoyer', () => {
  it('adresse, rôle et organisation d’origine, sans autre champ ; confirmation et date neuve', async () => {
    lists(row('echue', -1, { role: 'viewer' }))
    const w = await open()
    h.invite = async () => {
      lists(row('echue', 7, { id: 'neuve', role: 'viewer' }))
      return { data: { expiresAt: inDays(7) }, error: null }
    }
    entry(w, 'echue@', 'more-resend-invitation')!.onSelect!()
    await waitFor(() => rowOf(w, 'echue@').text().includes('Expire le'))
    expect(h.invited).toEqual([{ email: 'echue@exemple.fr', role: 'viewer', organizationId: 'org1' }])
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0]).toMatchObject({ title: 'Invitation renvoyée à echue@exemple.fr', description: expect.stringContaining('Expire le') })
    expect(head(w)).toContain('1 invitation en attente')
  })

  it('un second appui pendant l’envoi n’en fait pas un second', async () => {
    lists(row('echue', -1))
    const w = await open()
    let answer: (a: Answer) => void = () => {}
    h.invite = () => new Promise((resolve) => (answer = resolve))
    const item = entry(w, 'echue@', 'more-resend-invitation')!
    item.onSelect!()
    item.onSelect!()
    await settle()
    expect(entry(w, 'echue@', 'more-resend-invitation')!.disabled).toBe(true)
    answer({ data: {}, error: null })
    await waitFor(() => h.toasts.length === 1)
    expect(h.invited).toHaveLength(1)
  })

  it('courriel du renvoi non parti : dit aussi que l’ancien lien ne fonctionne plus (#520)', async () => {
    lists(row('echue', -1))
    const w = await open()
    h.invite = async () => ({ data: { mailSent: false }, error: null })
    entry(w, 'echue@', 'more-resend-invitation')!.onSelect!()
    await waitFor(() => h.toasts.length === 1)
    expect(h.toasts[0]).toMatchObject({ color: 'error', description: expect.stringContaining('L’ancien lien ne fonctionne plus') })
  })

  it('formulaire « Inviter », courriel non parti : l’ancien lien n’est dit caduc que pour une adresse déjà invitée (#520)', async () => {
    lists(row('attente', 3))
    const w = await open()
    h.invite = async () => ({ data: { mailSent: false }, error: null })
    await w.get('[data-test="page-head"] button').trigger('click')
    await waitFor(() => !!document.body.querySelector('input[type="email"]'))
    const input = document.body.querySelector<HTMLInputElement>('input[type="email"]')!
    input.value = 'Attente@exemple.fr, nouvelle@exemple.fr'
    input.dispatchEvent(new Event('input'))
    input.dispatchEvent(new Event('blur'))
    await settle()
    const send = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.includes('Envoyer 2 invitations'))!
    send.click()
    await waitFor(() => h.toasts.length === 2)
    const toastFor = (email: string) => h.toasts.find((t) => t.title?.includes(email))!
    expect(toastFor('nouvelle@exemple.fr').description).not.toContain('L’ancien lien')
    expect(toastFor('Attente@exemple.fr').description).toContain('L’ancien lien ne fonctionne plus')
  })

  it('refus du serveur et réseau coupé : dits, la ligne reste', async () => {
    lists(row('echue', -1))
    const w = await open()
    h.invite = async () => ({ data: null, error: { code: 'INVITATION_RATE_LIMITED', status: 429 } })
    entry(w, 'echue@', 'more-resend-invitation')!.onSelect!()
    await waitFor(() => h.toasts.length === 1)
    expect(h.toasts[0]).toMatchObject({ title: 'Invitation de echue@exemple.fr non renvoyée', color: 'error', description: expect.stringContaining('3 au maximum') })
    h.invite = async () => { throw new TypeError('Failed to fetch') }
    await settle()
    entry(w, 'echue@', 'more-resend-invitation')!.onSelect!()
    await waitFor(() => h.toasts.length === 2)
    expect(h.toasts[1]?.description).toContain('Impossible de joindre le serveur')
    expect(rowOf(w, 'echue@').get('[data-test="invitation-account-pill"]').text()).toBe('Expirée')
  })

  it('identité à confirmer : « Me reconnecter » sans 2FA, sinon le code puis l’envoi repart', async () => {
    const stale = async (): Promise<Answer> => ({ data: null, error: { code: 'REAUTH_REQUIRED', status: 403 } })
    lists(row('echue', -1, { role: 'admin' }))
    h.invite = stale
    const w = await open()
    entry(w, 'echue@', 'more-resend-invitation')!.onSelect!()
    await waitFor(() => w.find('[data-test="resend-reauth-button"]').exists())
    expect(h.toasts).toEqual([])

    await resetApp()
    h.me.value = { id: 'u1', twoFactorEnabled: true }
    h.invited = []
    const again = await open()
    entry(again, 'echue@', 'more-resend-invitation')!.onSelect!()
    await waitFor(() => !!inBody('member-step-up-code'))
    h.invite = async () => ({ data: {}, error: null })
    const code = inBody('member-step-up-code') as HTMLInputElement
    code.value = '123456'
    code.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    ;[...document.body.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Confirmer').at(-1)!.click()
    await waitFor(() => h.toasts.length === 1)
    expect(h.invited).toEqual([1, 2].map(() => ({ email: 'echue@exemple.fr', role: 'admin', organizationId: 'org1' })))
  })

  it('proposé seulement pour un rôle que la personne peut attribuer', async () => {
    lists(row('patron', -1, { role: 'owner' }), row('tech', -1))
    h.role.value = 'admin'
    const w = await open()
    expect(entry(w, 'patron@', 'more-resend-invitation')).toBeUndefined()
    expect(entry(w, 'patron@', 'more-cancel-invitation')).toBeDefined()
    expect(entry(w, 'tech@', 'more-resend-invitation')).toBeDefined()
  })
})

describe('courriel non parti', () => {
  const unsent = async (): Promise<Answer> => ({ data: { expiresAt: inDays(7), mailSent: false }, error: null })
  const said = { title: 'Invitation créée, mais l’e-mail n’est pas parti : echue@exemple.fr', color: 'error', description: expect.stringContaining('Renvoyer l’invitation') }

  it('renvoi : dit, jamais « renvoyée », et la liste montre la nouvelle invitation', async () => {
    lists(row('echue', -1))
    const w = await open()
    h.invite = () => {
      lists(row('echue', 7, { id: 'neuve' }))
      return unsent()
    }
    entry(w, 'echue@', 'more-resend-invitation')!.onSelect!()
    await waitFor(() => rowOf(w, 'echue@').text().includes('Expire le'))
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0]).toMatchObject(said)
  })

  it('première invitation : dit, jamais « envoyée », et l’adresse n’est pas à refaire', async () => {
    const w = await open()
    h.invite = unsent
    await w.get('[data-test="page-head"] button').trigger('click')
    await waitFor(() => !!document.body.querySelector('input[type="email"]'))
    const input = document.body.querySelector<HTMLInputElement>('input[type="email"]')!
    input.value = 'echue@exemple.fr'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    ;[...document.body.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Envoyer l’invitation').at(-1)!.click()
    await waitFor(() => h.toasts.length > 0)
    await settle()
    expect(h.toasts).toHaveLength(1)
    expect(h.toasts[0]).toMatchObject(said)
    expect(h.invited).toHaveLength(1)
  })
})

describe('renvoi au résultat inconnu', () => {
  it.each([
    ['réponse perdue', async (): Promise<Answer> => { throw new TypeError('Failed to fetch') }],
    ['erreur du serveur', async (): Promise<Answer> => ({ data: null, error: { status: 500 } })],
  ])('%s : la liste est relue, « Annuler » vise l’invitation en place', async (_name, failure) => {
    lists(row('echue', -1, { id: 'ancienne' }))
    const w = await open()
    h.invite = () => {
      lists(row('echue', 7, { id: 'neuve' }))
      return failure()
    }
    entry(w, 'echue@', 'more-resend-invitation')!.onSelect!()
    await waitFor(() => rowOf(w, 'echue@').text().includes('Expire le'))
    expect(h.toasts[0]).toMatchObject({ title: 'Invitation de echue@exemple.fr non renvoyée', color: 'error' })
    entry(w, 'echue@', 'more-cancel-invitation')!.onSelect!()
    await waitFor(() => h.cancelled.length === 1)
    expect(h.cancelled).toEqual(['neuve'])
  })
})

describe('liste non lue', () => {
  it.each([
    ['refus du serveur', async (): Promise<Answer> => ({ data: null, error: { status: 500 } })],
    ['réseau coupé', async (): Promise<Answer> => { throw new TypeError('Failed to fetch') }],
  ])('%s : erreur et « Réessayer », jamais « 0 invitation »', async (_name, failure) => {
    h.list = failure
    const w = await open()
    await waitFor(() => w.find('[data-test="invitations-error"]').exists())
    expect(w.text()).toContain('Impossible de charger les invitations.')
    expect(head(w)).not.toContain('invitation en attente')
    lists(row('attente', 3))
    await w.get('[data-test="invitations-error"] [data-test="error-retry"]').trigger('click')
    await waitFor(() => w.text().includes('attente@exemple.fr'))
    expect(w.find('[data-test="invitations-error"]').exists()).toBe(false)
    expect(head(w)).toContain('1 invitation en attente')
  })

  it('qui n’invite pas : rien n’est lu, et aucun nombre n’est annoncé', async () => {
    h.may = () => false
    h.role.value = 'technician'
    const list = vi.fn(h.list)
    h.list = list
    const w = await open()
    expect(list).not.toHaveBeenCalled()
    expect(head(w)).not.toContain('invitation')
    expect(w.find('[data-test="invitations-error"]').exists()).toBe(false)
  })

  it('réponse tardive d’une autre organisation : ignorée', async () => {
    let late: (a: Answer) => void = () => {}
    h.list = (organizationId) => (organizationId === 'org1' ? new Promise((resolve) => (late = resolve)) : Promise.resolve({ data: [row('ici', 3)], error: null }))
    const w = await open()
    h.org.value = 'org2'
    await waitFor(() => w.text().includes('ici@exemple.fr'))
    late({ data: [row('ailleurs', 3)], error: null })
    await settle()
    expect(w.text()).not.toContain('ailleurs@exemple.fr')
    expect(w.text()).toContain('ici@exemple.fr')
  })
})
