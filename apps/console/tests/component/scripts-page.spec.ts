// Page « Bibliothèque de scripts » (#454) : la recherche et le filtre d'interpréteur vivent dans
// l'adresse, lus à l'ouverture et écrits à la saisie.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { h as render } from 'vue'

import { NuxtPage } from '#components'
import { useRouter } from '#imports'
import ScriptsPage from '~/pages/scripts/index.vue'

import { createFakeClient, mount, ok, resetApp, waitFor } from './helpers'

const h = await vi.hoisted(async () => {
  const { ref } = await import('vue')
  return { client: null as unknown, org: ref<string | null>('org00000000000000000000000000001') }
})

mockNuxtImport('useRmmClient', () => () => h.client)
// Session ouverte : sans elle, la garde de navigation redirige avant que la page ne lise son adresse.
mockNuxtImport('useConsole', () => () => ({ activeOrganizationId: h.org, allowed: () => true }))
vi.mock('~/utils/auth-client', () => ({ authClient: { getSession: async () => ({ data: { user: { id: 'u1' }, session: {} } }) } }))

const script = (i: number, name: string, shell: string) => ({
  id: `cccccccc-cccc-4ccc-8ccc-00000000000${i}`,
  name,
  description: '',
  shell,
  body: 'date',
  parameters: [],
  created_by: 'u1',
  created_at: '2026-11-01T10:00:00Z',
  updated_at: '2026-11-02T10:00:00Z',
})

beforeEach(async () => {
  await resetApp()
  h.client = createFakeClient({
    'GET /me': () => ok({ capabilities: ['run_commands', 'manage_scripts'], role_capabilities: [] }),
    'GET /scripts': () => ok({ items: [script(1, 'Mémoire', 'bash'), script(2, 'Disque', 'powershell'), script(3, 'Mémoire vive', 'cmd')], next_offset: null }),
  }).client
})
afterEach(async () => {
  await resetApp()
})

describe('Bibliothèque de scripts', () => {
  it('lit les filtres dans l’adresse et les y écrit', async () => {
    const w = await mount(ScriptsPage, { route: '/scripts?q=memoire&shell=bash' })
    expect(useRouter().currentRoute.value.path).toBe('/scripts')
    await waitFor(() => w.findAll('[data-script]').length === 1)
    expect((w.get('[data-test=script-search]').element as HTMLInputElement).value).toBe('memoire')

    await w.get('[data-test=script-shell-filter]').setValue('')
    await waitFor(() => useRouter().currentRoute.value.query.shell === undefined)
    expect(useRouter().currentRoute.value.query).toEqual({ q: 'memoire' })
    expect(w.findAll('[data-script]')).toHaveLength(2)

    await w.get('[data-test=script-search]').setValue('disque')
    await waitFor(() => useRouter().currentRoute.value.query.q === 'disque')
    expect(w.findAll('[data-script]')).toHaveLength(1)
  })

  // #484 : l'adresse attend la fin de la frappe ; l'écran, lui, suit chaque lettre.
  const open = async (route = '/scripts') => {
    const w = await mount(ScriptsPage, { route })
    await waitFor(() => w.find('[data-script], [data-test=script-no-match]').exists())
    const field = w.get('[data-test=script-search]')
    return { w, field, value: () => (field.element as HTMLInputElement).value }
  }
  const pause = (ms = 400) => new Promise((r) => setTimeout(r, ms))
  const address = () => useRouter().currentRoute.value.query

  it('ne change l’adresse qu’une fois pour dix lettres à la suite', async () => {
    const { w, field, value } = await open()
    const replace = vi.spyOn(useRouter(), 'replace')
    for (let i = 1; i <= 10; i++) await field.setValue('impression'.slice(0, i))
    expect(value()).toBe('impression')
    expect(w.findAll('[data-script]')).toHaveLength(0)
    await pause()
    expect(replace).toHaveBeenCalledTimes(1)
    expect(address()).toEqual({ q: 'impression' })

    // Effacer les filtres abandonne l'attente : une seule navigation de plus.
    await field.setValue('impressions')
    await w.get('[data-test=clear-filters]').trigger('click')
    await pause()
    expect(replace).toHaveBeenCalledTimes(2)
    expect(value()).toBe('')
    expect(address()).toEqual({})

    // Le démontage aussi.
    await field.setValue('disque')
    w.unmount()
    await pause()
    expect(replace).toHaveBeenCalledTimes(2)
    replace.mockRestore()
  })

  it('change aussitôt d’interpréteur, avec la recherche en cours', async () => {
    const { w, field } = await open()
    const replace = vi.spyOn(useRouter(), 'replace')
    await field.setValue('memoire')
    await w.get('[data-test=script-shell-filter]').setValue('bash')
    expect(replace).toHaveBeenCalledTimes(1)
    await pause()
    expect(replace).toHaveBeenCalledTimes(1)
    expect(address()).toEqual({ q: 'memoire', shell: 'bash' })
    replace.mockRestore()
  })

  it('ne réécrit pas le champ avec une adresse déjà dépassée par la frappe', async () => {
    const { field, value } = await open()
    // Navigation lente, comme quand la vérification de session tarde.
    const stop = useRouter().beforeEach(() => pause(300))
    await field.setValue('dis')
    await pause(350)
    await field.setValue('disqu')
    await waitFor(() => address().q === 'dis')
    expect(value()).toBe('disqu')
    await waitFor(() => address().q === 'disqu')
    stop()
  })

  it('suit l’adresse quand elle change d’ailleurs (retour, lien), même après une recherche envoyée', async () => {
    const { field, value } = await open('/scripts?q=disque')
    await field.setValue('mem')
    await pause()
    await useRouter().replace('/scripts?q=disque')
    await waitFor(() => value() === 'disque')
    await field.setValue('disques')
    await useRouter().replace('/scripts?q=mem')
    await pause()
    expect(value()).toBe('mem')
    expect(address()).toEqual({ q: 'mem' })
  })

  // #489 : l'attente est abandonnée avant les gardes globales, donc avant la vérification de session, même
  // lente. La page est montée par le routeur : une garde de page n'existe que sous un `RouterView`.
  it('n’annule pas le départ quand la vérification de session tarde', async () => {
    let slow = false
    const stop = useRouter().beforeEach(async () => {
      if (slow) await pause(400)
    })
    const w = await mount({ render: () => render(NuxtPage) }, { route: '/scripts' })
    await waitFor(() => w.find('[data-script]').exists())
    slow = true
    await w.get('[data-test=script-search]').setValue('disque')
    await useRouter().push('/executions')
    await pause(600)
    expect(useRouter().currentRoute.value.path).toBe('/executions')
    stop()
  })
})
