// Issue #462 : page Utilisateurs sans connexion, rendue réellement. L'appel REJETTE (`TypeError` de `fetch`,
// relancé par le client Better Auth) au lieu de rendre `{ error }`.
import { mockNuxtImport, registerEndpoint } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import RmmMoreMenu from '~/components/RmmMoreMenu.vue'
import UsersPage from '~/pages/users.vue'

import { mount, resetApp, settle, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    navigations: [] as unknown[],
    toasts: [] as { title?: string }[],
    me: ref<Record<string, unknown>>({ id: 'u1' }),
    role: ref('owner'),
    org: ref('org1'),
    organization: ref({ data: { name: 'Clinique Nord' } }),
    calls: [] as string[],
    /** Rôle refusé tant que l'identité n'est pas confirmée. */
    fresh: true,
    /** Appels qui rejettent. */
    down: [] as string[],
    invitations: [] as Record<string, unknown>[],
  }
})

mockNuxtImport('navigateTo', () => (to: unknown) => {
  h.navigations.push(to)
})
mockNuxtImport('useToast', () => () => ({ add: (toast: { title?: string }) => h.toasts.push(toast) }))
mockNuxtImport('useConsole', () => () => ({
  user: h.me,
  role: h.role,
  activeOrganizationId: h.org,
  activeOrganization: h.organization,
  allowed: () => true,
}))
vi.mock('~/utils/auth-client', () => {
  const call = (name: string, data: () => unknown = () => ({})) => async () => {
    h.calls.push(name)
    if (h.down.includes(name)) throw new TypeError('Failed to fetch')
    return { data: data(), error: null }
  }
  return {
    authClient: {
      signOut: call('signOut'),
      organization: {
        listInvitations: call('listInvitations', () => h.invitations),
        cancelInvitation: call('cancelInvitation'),
        inviteMember: call('inviteMember'),
        removeMember: call('removeMember'),
        updateMemberRole: async () => {
          h.calls.push('updateMemberRole')
          if (h.down.includes('updateMemberRole')) throw new TypeError('Failed to fetch')
          return h.fresh ? { data: {}, error: null } : { data: null, error: { code: 'REAUTH_REQUIRED', status: 403 } }
        },
      },
      twoFactor: { verifyTotp: call('verifyTotp') },
    },
  }
})

const PAUL = { memberId: 'm2', userId: 'u2', name: 'Paul Martin', email: 'paul@exemple.fr', role: 'technician', twoFactorEnabled: false, joinedAt: '2026-12-01T09:00:00Z', lastSignInAt: null, disabled: false, membershipDisabled: false, twoFactorRequired: false, passwordChangeRequired: false }
registerEndpoint('/api/console/members', () => [{ ...PAUL }])

const inBody = (name: string) => document.body.querySelector<HTMLElement>(`[data-test="${name}"]`)
const dialogs = () => [...document.body.querySelectorAll<HTMLElement>('[role="dialog"]')]
const confirmation = (title: string) => dialogs().find((d) => d.textContent?.includes(title))

beforeEach(async () => {
  await resetApp()
  Object.assign(h, { navigations: [], toasts: [], calls: [], fresh: true, down: [], invitations: [] })
  h.me.value = { id: 'u1' }
})
afterEach(resetApp)

async function openPaul() {
  const w = await mount(UsersPage)
  await waitFor(() => w.text().includes('Paul Martin'))
  const row = w.findAll('.rmm-list__row').find((r) => r.text().includes('Paul Martin'))
  await row!.trigger('click')
  await waitFor(() => !!inBody('member-actions'))
}

describe('page Utilisateurs sans connexion', () => {
  const NETWORK = 'Impossible de joindre le serveur. Vérifiez votre connexion réseau, puis réessayez.'
  const button = (label: string) => [...document.body.querySelectorAll('button')].filter((b) => b.textContent?.trim() === label).at(-1)!
  const alerts = () => [...document.body.querySelectorAll('[role="alert"]')].map((a) => a.textContent?.trim())
  const toastTitles = () => h.toasts.map((t) => t.title)
  function type(input: HTMLInputElement, value: string) {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  async function mountUsers() {
    const w = await mount(UsersPage)
    await waitFor(() => w.text().includes('Paul Martin'))
    return w
  }

  it('invitation : message, adresse conservée, nouvel essai', async () => {
    h.down = ['inviteMember']
    const w = await mountUsers()
    await w.get('[data-test="page-head"] button').trigger('click')
    await waitFor(() => !!document.body.querySelector('input[type="email"]'))
    type(document.body.querySelector<HTMLInputElement>('input[type="email"]')!, 'nouvelle@exemple.fr')
    await settle()
    button('Envoyer l’invitation').click()
    await waitFor(() => alerts().includes(`nouvelle@exemple.fr : ${NETWORK}`))
    expect(dialogs()[0]?.textContent).toContain('nouvelle@exemple.fr')
    expect(h.toasts).toEqual([])
    h.down = []
    await settle()
    button('Envoyer l’invitation').click()
    await waitFor(() => toastTitles().length === 1)
    expect(h.calls.filter((c) => c === 'inviteMember')).toHaveLength(2)
  })

  it('annulation d’une invitation, et liste des invitations illisible', async () => {
    h.invitations = [{ id: 'i1', email: 'attente@exemple.fr', role: 'viewer', status: 'pending', expiresAt: '2027-01-15T09:00:00Z' }]
    h.down = ['cancelInvitation']
    const w = await mountUsers()
    await waitFor(() => w.text().includes('attente@exemple.fr'))
    w.findComponent(RmmMoreMenu).props('items').find((i: { test?: string }) => i.test === 'more-cancel-invitation').onSelect()
    await waitFor(() => toastTitles().includes(NETWORK))

    await resetApp()
    Object.assign(h, { toasts: [], down: ['listInvitations'] })
    const again = await mountUsers()
    await waitFor(() => again.find('[data-test="invitations-error"]').exists())
    expect(again.get('[data-test="invitations-error"]').text()).toContain(NETWORK)
  })

  it('changement de rôle : message dans la fiche, choix conservé, nouvel essai', async () => {
    h.down = ['updateMemberRole']
    await openPaul()
    const select = () => inBody('member-actions')!.parentElement!.querySelector('select')!
    select().value = 'viewer'
    select().dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    button('Enregistrer').click()
    await waitFor(() => alerts().includes(NETWORK))
    expect(select().value).toBe('viewer')
    h.down = []
    button('Enregistrer').click()
    await waitFor(() => toastTitles().length === 1)
  })

  it('retrait : la confirmation se ferme, message dans la fiche, nouvel essai', async () => {
    h.down = ['removeMember']
    await openPaul()
    const confirm = () => confirmation('Retirer Paul Martin')
    const remove = async () => {
      button('Retirer de l’organisation').click()
      await waitFor(() => !!confirm() && confirm()!.dataset.state !== 'closed')
      ;[...confirm()!.querySelectorAll('button')].filter((b) => b.textContent?.trim() === 'Retirer de l’organisation').at(-1)!.click()
    }
    await remove()
    await waitFor(() => alerts().includes(NETWORK))
    await waitFor(() => !confirm() || confirm()!.dataset.state === 'closed')
    h.down = []
    await remove()
    await waitFor(() => toastTitles().length === 1)
  })

  it('code à six chiffres : message, code conservé ; « Me reconnecter » sans réseau le dit aussi', async () => {
    h.fresh = false
    h.down = ['verifyTotp']
    h.me.value = { id: 'u1', twoFactorEnabled: true }
    await openPaul()
    const select = inBody('member-actions')!.parentElement!.querySelector('select')!
    select.value = 'viewer'
    select.dispatchEvent(new Event('change', { bubbles: true }))
    await settle()
    button('Enregistrer').click()
    await waitFor(() => !!inBody('member-step-up-code'))
    type(inBody('member-step-up-code') as HTMLInputElement, '123456')
    await settle()
    button('Confirmer').click()
    await waitFor(() => alerts().includes(NETWORK))
    expect((inBody('member-step-up-code') as HTMLInputElement).value).toBe('123456')
    h.down = ['signOut']
    inBody('member-step-up-reconnect')!.click()
    await waitFor(() => toastTitles().includes(NETWORK))
    expect(h.navigations).toEqual([])
  })
})
