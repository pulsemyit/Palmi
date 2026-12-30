// Explorateur de fichiers hors connexion (#487) : ce qui échoue est dit par son nom, la liste est relue,
// aucun transfert ne reste « en cours » ; recherche sans résultat et dossier lent.
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import FileBrowser from '~/components/FileBrowser.vue'

import { createFakeClient, fail, machine, mount, ok, resetApp, waitFor, type Handler } from './helpers'

const h = vi.hoisted(() => ({ client: null as unknown }))

mockNuxtImport('useRmmClient', () => () => h.client)

const M = machine(2)
const names = Array.from({ length: 10 }, (_, i) => `f${i + 1}`)
const listing = {
  result: 'listing',
  path: '/data',
  parent: '/',
  truncated: false,
  skipped: 0,
  entries: names.map((name) => ({ name, path: `/data/${name}`, kind: 'file', size: 1, modified: null })),
}
const offline = (): never => {
  throw new TypeError('Failed to fetch')
}

interface Exposed {
  selected: Set<string>
  newFolderName: string
  createFolder: () => Promise<void>
  remove: () => Promise<void>
  download: () => void
  load: (path: string) => Promise<void>
}

async function browser(routes: Record<string, Handler> = {}) {
  const fake = createFakeClient({ 'GET /machines/{id}/files': () => ok(listing), ...routes })
  h.client = fake.client
  const w = await mount(FileBrowser, { props: { machine: M as never, apiBase: 'https://console.exemple.fr/api/v1', getToken: async () => 'jeton' } })
  await waitFor(() => w.findAll('[data-test="files-row"]').length === names.length)
  const vm = w.vm as unknown as Exposed
  const lists = () => fake.callsTo('GET', '/machines/{id}/files').length
  return { fake, w, vm, lists }
}

const select = (vm: Exposed, count: number) => {
  vm.selected = new Set(names.slice(0, count).map((n) => `/data/${n}`))
}

beforeEach(resetApp)
afterEach(async () => {
  vi.restoreAllMocks()
  await resetApp()
})

describe('suppression (#487)', () => {
  it('coupure au 4e sur 10 : arrêt, ce qui reste est nommé, liste relue', async () => {
    let calls = 0
    const { fake, w, vm, lists } = await browser({ 'POST /machines/{id}/files/delete': () => (++calls === 4 ? offline() : ok({ result: 'done' })) })
    select(vm, 10)
    await vm.remove().catch(() => {})
    await waitFor(() => lists() === 2)
    expect(w.get('[data-test="files-action-error"]').text()).toBe('Suppression arrêtée, le serveur ne répond pas. Non supprimés ou sans confirmation : f4, f5, f6 et 4 autres.')
    expect(fake.callsTo('POST', '/machines/{id}/files/delete')).toHaveLength(4)
  })

  it('refus sur plusieurs éléments : tous essayés, chacun nommé, motifs dits', async () => {
    const answers = [ok({ result: 'done' }), ok({ result: 'failed', code: 'not_empty', message: 'x', canonical: null }), ok({ result: 'done' }), fail(403, 'forbidden'), ok({ result: 'done' })]
    const { fake, w, vm, lists } = await browser({ 'POST /machines/{id}/files/delete': () => answers.shift() ?? offline() })
    select(vm, 5)
    await vm.remove()
    await waitFor(() => lists() === 2)
    expect(w.get('[data-test="files-action-error"]').text()).toBe('Non supprimés : f2, f4. Le dossier n’est pas vide. Action non autorisée.')
    expect(fake.callsTo('POST', '/machines/{id}/files/delete')).toHaveLength(5)
  })
})

describe('création d’un dossier (#487)', () => {
  it('serveur injoignable : dit, par son nom, et liste relue', async () => {
    const { w, vm, lists } = await browser({ 'POST /machines/{id}/files/directories': offline })
    vm.newFolderName = 'Archives'
    await vm.createFolder().catch(() => {})
    await waitFor(() => lists() === 2)
    expect(w.get('[data-test="files-action-error"]').text()).toBe('Création du dossier « Archives » sans confirmation : le serveur ne répond pas.')
  })
})

describe('transferts, recherche et chargement (#487)', () => {
  it('une erreur imprévue termine le transfert en échec, sans le laisser « en cours »', async () => {
    const { w, vm } = await browser()
    vi.spyOn(crypto, 'randomUUID').mockImplementation(offline)
    select(vm, 1)
    vm.download()
    const status = () => w.find('[data-test="files-transfer-status"]')
    await waitFor(() => status().exists() && status().text() === 'L’opération a échoué.')
    expect(w.get('[data-test="files-transfers"]').find('button').exists()).toBe(false)
  })

  it('recherche sans résultat : « Aucun résultat », pas « dossier vide »', async () => {
    const { w } = await browser()
    await w.get('[data-test="files-search"]').trigger('click')
    await w.get('[data-test="files-search-input"]').setValue('introuvable')
    expect(w.get('[data-test="files-empty"]').text()).toBe('Aucun résultat')
  })

  it('dossier lent : le chargement se voit, puis disparaît', async () => {
    let release: () => void = () => {}
    const { w, vm, fake } = await browser()
    fake.routes['GET /machines/{id}/files'] = () => new Promise((resolve) => (release = () => resolve(ok(listing))))
    const done = vm.load('/data/lent')
    await waitFor(() => w.find('[data-test="files-loading"]').exists())
    release()
    await done
    await waitFor(() => !w.find('[data-test="files-loading"]').exists())
  })
})
