// Langue et thème (recette P021, RL-5 et RL-8 à RL-13) : chargement d'une langue lent ou impossible, dernier
// choix gagnant, thème fixé même s'il est déjà affiché, portée « ce navigateur » annoncée, deux onglets d'accord,
// message d'erreur traduit avec la page. L'application, i18n et le gestionnaire de thème sont les vrais ; seul le
// téléchargement du fichier anglais est remplacé, pour le ralentir ou le faire échouer.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { h as vnode } from 'vue'

import { useColorMode, useNuxtApp, useState, useToast } from '#imports'
import { localeLoaders } from '#build/i18n-options.mjs'
import SegmentedControl from '~/components/SegmentedControl.vue'
import DefaultLayout from '~/layouts/default.vue'
import PublicDownloadPage from '~/pages/d/[slug].vue'
import ProfilePage from '~/pages/settings/profile.vue'
import type { DownloadGrant } from '~/utils/download-page'

import { mount, resetApp, settle, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return {
    user: ref({ id: 'u1', name: 'Lucie Lecture', email: 'lucie@exemple.test' }),
    none: ref(null),
    session: ref({ data: null, error: null, isPending: true }),
    organizations: ref({ data: [] }),
    active: ref({ data: { name: 'Atelier Vannes' } }),
    count: ref(0),
    update: null as unknown as () => Promise<{ error: { code?: string; status?: number } | null }>,
    grant: null as unknown as DownloadGrant,
  }
})

mockNuxtImport('useConsole', () => () => ({
  session: h.session, organizations: h.organizations,
  user: h.user, role: h.none, isInstanceAdmin: h.none, activeOrganizationId: h.none, activeOrganization: h.active,
  refreshRole: async () => {}, allowed: () => false, signOut: async () => {},
}))
mockNuxtImport('useRmmMe', () => () => ({ canStop: () => false, can: () => false, ready: async () => {} }))
mockNuxtImport('watchPendingAiActions', () => () => ({ count: h.count }))
mockNuxtImport('watchHelpRequests', () => () => ({ count: h.count }))
mockNuxtImport('useBilling', () => () => ({ state: { value: 'unavailable' } }))
mockNuxtImport('usePublicDownload', () => () => ({
  client: { page: async () => ({ kind: 'ok', passwordRequired: true, apk: null }), link: async () => h.grant },
  open: () => {},
}))
vi.mock('~/utils/auth-client', () => ({
  authClient: { getSession: async () => ({ data: { user: {}, session: {} } }), updateUser: () => h.update() },
}))

// Lus sur le disque : importés, les fichiers de langue arrivent compilés, sans leurs textes.
const texts = (code: string) => JSON.parse(readFileSync(resolve(process.cwd(), `i18n/locales/${code}.json`), 'utf8'))
const fr = texts('fr')
const en = texts('en')

interface Loader { key: string; load: () => Promise<unknown>; cache: boolean }
interface I18n {
  locale: { value: string }
  setLocaleMessage: (code: string, messages: unknown) => void
  setLocaleCookie: (code: string) => void
}
const loaders = localeLoaders as Record<string, Loader[]>
const realEnglish = loaders.en!
let localeConfigs: unknown
const i18n = () => useNuxtApp().$i18n as unknown as I18n

/** Prochains téléchargements du fichier anglais, jamais chargé jusque-là. */
function englishFile(load: () => Promise<unknown>) {
  loaders.en = [{ key: 'essai', load, cache: false }]
}
const offline = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module'))
/** Fichier anglais qui n'arrive qu'à l'appel de `arrive()`. */
function slowEnglish() {
  const waiting: (() => void)[] = []
  englishFile(() => new Promise((resolve) => waiting.push(() => resolve(en))))
  return { asked: () => waiting.length, arrive: () => waiting.splice(0).forEach((f) => f()) }
}

const localeCookie = () => /(?:^|; )rmm_locale=([^;]*)/.exec(document.cookie)?.[1]
const messages = () => useToast().toasts.value.map((t) => `${t.title} ${t.description ?? ''}`)
const list = (w: Awaited<ReturnType<typeof mount>>) => w.get('main select, select').element as HTMLSelectElement
const quiet = async () => { await settle(10); await flushPromises() }

const mountProfile = () => mount(ProfilePage, { route: '/settings/profile' })
/** La page Profil dans la coque : l'en-tête et la liste « Langue » commandent la même langue. */
const mountShell = () => mount(DefaultLayout, {
  route: '/settings/profile',
  slots: { default: () => vnode(ProfilePage) },
  global: { stubs: { SidebarDrawer: true } },
})
function pickInHeader(w: Awaited<ReturnType<typeof mount>>, name: string) {
  const menu = ['UDropdownMenu', 'DropdownMenu'].map((n) => w.findComponent({ name: n })).find((c) => c.exists())!
  const items = menu.props('items') as { label: string; onSelect: () => void }[]
  items.find((i) => i.label === name)!.onSelect()
}

beforeEach(async () => {
  localeConfigs ??= useState('i18n:cached-locale-configs').value
  await resetApp()
  // `resetApp` vide aussi l'état d'i18n et du gestionnaire de thème, créé une fois au démarrage : sans lui, aucune
  // langue ne se charge et le thème n'existe plus.
  useState('i18n:cached-locale-configs').value = localeConfigs
  useState('color-mode').value = useNuxtApp().$colorMode
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  i18n().setLocaleMessage('en', {})
  i18n().setLocaleCookie('fr')
  englishFile(async () => en)
  useColorMode().preference = 'light'
  h.update = async () => ({ error: null })
  await quiet()
  document.cookie = 'rmm_locale=fr; path=/'
})
afterEach(async () => {
  await resetApp()
  vi.restoreAllMocks()
})
afterAll(() => { loaders.en = realEnglish })

describe('langue impossible à charger (RL-12)', () => {
  it('l’ancienne langue reste affichée et gardée, un message le dit, un nouvel essai suffit', async () => {
    englishFile(offline)
    const w = await mountProfile()
    await w.get('select').setValue('en')
    await quiet()
    expect(w.text()).toContain(fr.settings.preferences.title)
    expect(w.text()).not.toContain('settings.')
    expect(i18n().locale.value).toBe('fr')
    expect(localeCookie()).toBe('fr')
    // La liste revient sur la langue affichée : sinon, rechoisir « English » n'enverrait rien.
    expect(list(w).value).toBe('fr')
    expect(messages()).toEqual([expect.stringContaining('« English » n’a pas pu être chargé')])

    englishFile(async () => en)
    await w.get('select').setValue('en')
    await waitFor(() => w.text().includes(en.settings.preferences.title))
    await quiet()
    expect(list(w).value).toBe('en')
    expect(localeCookie()).toBe('en')
    // Le message de l'échec, devenu faux, s'en va.
    await waitFor(() => messages().length === 0)
  })

  it('depuis l’en-tête et depuis la page publique de téléchargement aussi', async () => {
    englishFile(offline)
    const shell = await mountShell()
    pickInHeader(shell, 'English')
    await quiet()
    expect(i18n().locale.value).toBe('fr')
    expect(messages()).toHaveLength(1)
    await resetApp()

    const page = await mount(PublicDownloadPage, { route: '/d/AbCdEfGhIjKlMnOpQrStUvWxYz012-_9' })
    await waitFor(() => page.find('[data-test="download-password"]').exists())
    await page.get('[data-test="lang-en"]').trigger('click')
    await quiet()
    expect(i18n().locale.value).toBe('fr')
    expect(page.text()).toContain(fr.downloadPage.public.heading)
    expect(messages()).toHaveLength(1)
  })
})

describe('deux langues choisies de suite sur un réseau lent (RL-11)', () => {
  it('« English » puis « Français » : le français reste, à l’écran et dans le cookie', async () => {
    const file = slowEnglish()
    const w = await mountProfile()
    await w.get('select').setValue('en')
    await waitFor(() => file.asked() > 0)
    // Pendant le chargement, la liste montre le choix fait et la page reste lisible.
    expect(list(w).value).toBe('en')
    expect(w.text()).toContain(fr.settings.preferences.title)
    await w.get('select').setValue('fr')
    await quiet()
    file.arrive()
    await quiet()
    expect(i18n().locale.value).toBe('fr')
    expect(localeCookie()).toBe('fr')
    expect(list(w).value).toBe('fr')
    expect(w.text()).toContain(fr.settings.preferences.title)
  })

  it('l’en-tête et la liste partagent le dernier choix', async () => {
    const file = slowEnglish()
    const w = await mountShell()
    pickInHeader(w, 'English')
    await waitFor(() => file.asked() > 0)
    await w.get('select').setValue('fr')
    await quiet()
    file.arrive()
    await quiet()
    expect(i18n().locale.value).toBe('fr')
    expect(localeCookie()).toBe('fr')
  })

  it('« English », « Français », « English » : l’anglais gagne, sans message d’échec d’un essai dépassé', async () => {
    const answers: { resolve: (v: unknown) => void; reject: (e: Error) => void }[] = []
    englishFile(() => new Promise((resolve, reject) => answers.push({ resolve, reject })))
    const w = await mountProfile()
    await w.get('select').setValue('en')
    await waitFor(() => answers.length === 1)
    await w.get('select').setValue('fr')
    await w.get('select').setValue('en')
    await waitFor(() => answers.length === 2)
    answers[0]!.reject(new TypeError('Failed to fetch'))
    await quiet()
    expect(messages()).toEqual([])
    expect(list(w).value).toBe('en')
    answers[1]!.resolve(en)
    await waitFor(() => w.text().includes(en.settings.preferences.title))
    await quiet()
    expect(localeCookie()).toBe('en')
  })
})

describe('thème déjà affiché (RL-5)', () => {
  it.each([['light', 'Clair'], ['dark', 'Sombre']])('réglage « système » affiché en %s : cliquer « %s » fixe ce thème', async (value, label) => {
    const mode = useColorMode()
    mode.preference = 'system'
    const w = await mountProfile()
    mode.value = value
    await quiet()
    const button = w.findAll('[role="radio"]').find((b) => b.text() === label)!
    expect(button.attributes('aria-checked')).toBe('true')
    await button.trigger('click')
    expect(mode.preference).toBe(value)
  })

  it('SegmentedControl : ailleurs, recliquer le segment actif ne change toujours pas la valeur', async () => {
    const w = await mount(SegmentedControl, { props: { modelValue: 'a', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] } })
    await w.findAll('[role="radio"]')[0]!.trigger('click')
    expect(w.emitted('update:modelValue')).toBeUndefined()
    await w.findAll('[role="radio"]')[1]!.trigger('click')
    expect(w.emitted('update:modelValue')).toEqual([['b']])
  })
})

describe('portée des préférences (RL-8, RL-9 : gardées par navigateur)', () => {
  it('la page Profil le dit, dans les deux langues', async () => {
    const w = await mountProfile()
    expect(w.text()).toContain('Ces choix valent pour ce navigateur, pas pour votre compte.')
    await w.get('select').setValue('en')
    await waitFor(() => w.text().includes('These choices apply to this browser, not to your account.'))
  })
})

describe('deux onglets (RL-10)', () => {
  it('l’onglet retrouvé reprend la langue et le thème choisis dans l’autre', async () => {
    const w = await mountProfile()
    window.dispatchEvent(new StorageEvent('storage', { key: 'rmm-color-mode', newValue: 'dark' }))
    document.cookie = 'rmm_locale=en; path=/'
    document.dispatchEvent(new Event('visibilitychange'))
    await waitFor(() => w.text().includes(en.settings.preferences.title))
    expect(useColorMode().preference).toBe('dark')
    expect(i18n().locale.value).toBe('en')
  })

  it('valeurs inconnues ou absentes : rien ne change', async () => {
    await mountProfile()
    for (const newValue of ['violet', null]) window.dispatchEvent(new StorageEvent('storage', { key: 'rmm-color-mode', newValue }))
    document.cookie = 'rmm_locale=de; path=/'
    window.dispatchEvent(new Event('focus'))
    await quiet()
    expect(useColorMode().preference).toBe('light')
    expect(i18n().locale.value).toBe('fr')
  })
})

describe('message d’erreur déjà affiché (RL-13)', () => {
  it('Profil : il suit la langue', async () => {
    h.update = async () => ({ error: { status: 401 } })
    const w = await mountProfile()
    await w.findAll('button').find((b) => b.text() === fr.settings.saveChanges)!.trigger('click')
    await waitFor(() => w.find('[role="alert"]').exists())
    expect(w.get('[role="alert"]').text()).toBe(fr.errors.generic)
    await w.get('select').setValue('en')
    await waitFor(() => w.text().includes(en.settings.preferences.title))
    expect(w.get('[role="alert"]').text()).toBe(en.errors.generic)
  })

  it('page publique de téléchargement : il suit la langue, durée comprise', async () => {
    h.grant = { kind: 'locked', retryAfterSecs: 420 }
    const w = await mount(PublicDownloadPage, { route: '/d/AbCdEfGhIjKlMnOpQrStUvWxYz012-_9' })
    await waitFor(() => w.find('[data-test="download-password"]').exists())
    await w.get('[data-test="download-password"]').setValue('essai')
    await w.get('form').trigger('submit')
    await waitFor(() => w.text().includes('réessayez dans 7 min'))
    await w.get('[data-test="lang-en"]').trigger('click')
    await waitFor(() => w.text().includes(en.downloadPage.public.heading))
    expect(w.text()).not.toContain('réessayez')
    expect(w.get('[role="alert"]').text()).toBe(en.downloadPage.public.locked.replace('{minutes}', '7'))
  })
})
