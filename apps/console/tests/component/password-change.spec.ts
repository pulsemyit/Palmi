// Paramètres › Sécurité, « Modifier le mot de passe » (#67, décision D1 de l'ADR 0043) : les autres sessions sont
// fermées d'office par le serveur. L'écran n'a plus de choix, il l'annonce avant l'envoi.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useNuxtApp } from '#imports'
import SecurityPage from '~/pages/settings/security.vue'

import en from '../../i18n/locales/en.json'
import { mount, resetApp, settle, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { sent: [] as unknown[], session: ref({ data: { user: {} } }) }
})

mockNuxtImport('useConsole', () => () => ({ session: h.session, allowed: () => true }))
mockNuxtImport('useBilling', () => () => ({ state: { value: 'unavailable' } }))
vi.mock('~/utils/auth-client', () => ({
  authClient: {
    useSession: () => h.session,
    getSession: async () => ({ data: { user: {}, session: {} }, error: null }),
    changePassword: async (input: unknown) => {
      h.sent.push(input)
      return { data: {}, error: null }
    },
  },
}))

beforeEach(async () => {
  await resetApp()
  h.sent = []
})
afterEach(resetApp)

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')

async function openPassword(opener = 'Modifier') {
  const w = await mount(SecurityPage, { route: '/settings/security' })
  await settle()
  w.findAll('button').find((b) => b.text() === opener)!.element.click()
  await waitFor(() => !!dialog()?.querySelector('input'))
}

describe('modifier le mot de passe', () => {
  it.each([
    ['fr', 'Modifier', 'Vos autres sessions seront fermées. Celle-ci reste ouverte.'],
    ['en', 'Change', 'Your other sessions will be closed. This one stays open.'],
  ])('%s : ni case ni interrupteur, la fermeture des autres sessions est annoncée avant l’envoi', async (locale, opener, notice) => {
    const i18n = useNuxtApp().$i18n as unknown as { setLocaleMessage: (code: string, messages: unknown) => void; locale: { value: string } }
    i18n.setLocaleMessage('en', en)
    i18n.locale.value = locale
    await openPassword(opener)
    expect(dialog()!.querySelectorAll('[role="switch"], [role="checkbox"], input[type="checkbox"]')).toHaveLength(0)
    expect(dialog()!.querySelector('[data-test="password-other-sessions"]')?.textContent?.trim()).toBe(notice)
    expect(h.sent).toEqual([])
  })

  it('l’envoi ne porte aucun choix sur les autres sessions', async () => {
    await openPassword()
    const values = ['Ancien-mot2passe!', 'Nouveau-mot2passe!', 'Nouveau-mot2passe!']
    dialog()!.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach((input, i) => {
      input.value = values[i]!
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await settle()
    dialog()!.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await waitFor(() => h.sent.length > 0)
    expect(h.sent).toEqual([{ currentPassword: 'Ancien-mot2passe!', newPassword: 'Nouveau-mot2passe!' }])
  })
})
