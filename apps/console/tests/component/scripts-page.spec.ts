// Page « Bibliothèque de scripts » (#454) : la recherche et le filtre d'interpréteur vivent dans
// l'adresse, lus à l'ouverture et écrits à la saisie.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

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
})
