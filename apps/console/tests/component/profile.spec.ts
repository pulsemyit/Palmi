// Paramètres › Profil : nom contrôlé avant l'envoi, avec la règle du serveur (shared/person-name.ts) ; message
// sous le champ, comme sur les écrans d'authentification.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useNuxtApp } from '#imports'
import ProfilePage from '~/pages/settings/profile.vue'

import en from '../../i18n/locales/en.json'
import { mount, resetApp, settle } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { sent: [] as unknown[], user: ref({ name: 'Paul Fondateur', email: 'paul@example.test' }) }
})

mockNuxtImport('useConsole', () => () => ({ user: h.user, allowed: () => true }))
mockNuxtImport('useColorMode', () => () => ({ value: 'light', preference: 'light' }))
mockNuxtImport('useBilling', () => () => ({ state: { value: 'unavailable' } }))
vi.mock('~/utils/auth-client', () => ({
  authClient: {
    getSession: async () => ({ data: { user: {}, session: {} }, error: null }),
    updateUser: async (input: unknown) => {
      h.sent.push(input)
      return { data: { status: true }, error: null }
    },
  },
}))

beforeEach(async () => {
  await resetApp()
  h.sent = []
  h.user.value = { name: 'Paul Fondateur', email: 'paul@example.test' }
})
afterEach(resetApp)

async function open(locale = 'fr') {
  const i18n = useNuxtApp().$i18n as unknown as { setLocaleMessage: (code: string, messages: unknown) => void; locale: { value: string }; t: (key: string) => string }
  i18n.setLocaleMessage('en', en)
  i18n.locale.value = locale
  const w = await mount(ProfilePage, { route: '/settings/profile', attachTo: document.body })
  await settle()
  const save = async () => {
    await w.findAll('button').find((b) => b.text() === i18n.t('settings.saveChanges'))!.trigger('click')
    await settle()
  }
  return { w, input: w.get('input[autocomplete="name"]'), save, message: () => w.find('[data-test="profile-name-error"]') }
}

describe('nom', () => {
  it.each([
    ['fr', 'x'.repeat(101), 'Le nom doit compter 100 caractères au plus.'],
    ['en', 'x'.repeat(101), 'The name must be 100 characters or fewer.'],
    ['fr', 'Alix \u202Eissa', 'Le nom contient un caractère non accepté, par exemple un retour à la ligne ou un caractère invisible.'],
  ])('%s : refusé sous le champ, sans envoi, puis corrigé', async (locale, value, text) => {
    const { input, save, message } = await open(locale)
    await input.setValue(value)
    expect(message().exists()).toBe(false)
    await save()
    expect(h.sent).toEqual([])
    expect(message().text()).toBe(text)
    expect([input.attributes('aria-invalid'), input.attributes('aria-describedby')]).toEqual(['true', message().attributes('id')])
    expect(document.activeElement).toBe(input.element)

    await input.setValue(' Alix Essai ')
    expect([message().exists(), input.attributes('aria-invalid')]).toEqual([false, undefined])
    await save()
    expect(h.sent).toEqual([{ name: 'Alix Essai' }])
  })

  it('nom enregistré trop long : la page s’ouvre avec ce nom, sans reproche avant l’envoi', async () => {
    h.user.value = { name: 'x'.repeat(2000), email: 'paul@example.test' }
    const { input, save, message } = await open()
    expect((input.element as HTMLInputElement).value).toHaveLength(2000)
    expect(message().exists()).toBe(false)
    await save()
    expect([h.sent, message().exists()]).toEqual([[], true])
  })
})
