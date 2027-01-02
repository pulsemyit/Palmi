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
  uploadFiles: File[]
  overwrite: boolean
  openUpload: () => void
  openDelete: () => void
  upload: () => void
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
    vm.openDelete()
    await vm.remove().catch(() => {})
    await waitFor(() => lists() === 2)
    expect(w.get('[data-test="files-action-error"]').text()).toBe('Suppression arrêtée, le serveur ne répond pas. Non supprimés ou sans confirmation : f4, f5, f6 et 4 autres.')
    expect(fake.callsTo('POST', '/machines/{id}/files/delete')).toHaveLength(4)
  })

  it('refus sur plusieurs éléments : tous essayés, chacun nommé, motifs dits', async () => {
    const answers = [ok({ result: 'done' }), ok({ result: 'failed', code: 'not_empty', message: 'x', canonical: null }), ok({ result: 'done' }), fail(403, 'forbidden'), ok({ result: 'done' })]
    const { fake, w, vm, lists } = await browser({ 'POST /machines/{id}/files/delete': () => answers.shift() ?? offline() })
    select(vm, 5)
    vm.openDelete()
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

// Fenêtre d'envoi, sélection et file des transferts (#555).
const files = (count: number) => Array.from({ length: count }, (_, i) => new File(['x'], `envoi${i + 1}.txt`))
const inModal = <T extends Element = HTMLElement>(selector: string) => Array.from(document.body.querySelectorAll<T>(selector))
const POST_TRANSFER = 'POST /machines/{id}/file-transfers'

/** Ouvertures de transfert retenues : chacune n'aboutit (en refus, sans WebSocket) qu'à la demande. */
function heldTransfers() {
  const held: (() => void)[] = []
  const handler: Handler = () => new Promise((resolve) => held.push(() => resolve(fail(403, 'forbidden'))))
  const release = () => held.splice(0).forEach((done) => done())
  return { held, handler, release }
}

describe('fenêtre d’envoi (#555)', () => {
  it('chaque ouverture repart d’une liste vide et d’une case décochée', async () => {
    const { w, vm } = await browser()
    await w.get('[data-test="files-upload"]').trigger('click')
    vm.uploadFiles = files(2)
    vm.overwrite = true
    await w.get('[data-test="files-upload"]').trigger('click')
    expect(vm.uploadFiles).toEqual([])
    expect(vm.overwrite).toBe(false)
  })

  it('un bouton retire un fichier de la liste, qui ne part pas', async () => {
    const transfers = heldTransfers()
    const { fake, vm } = await browser({ [POST_TRANSFER]: transfers.handler })
    vm.openUpload()
    vm.uploadFiles = files(3)
    await waitFor(() => inModal('[data-test="files-upload-remove"]').length === 3)
    const remove = inModal('[data-test="files-upload-remove"]')[1]!
    expect(remove.getAttribute('aria-label')).toBe('Retirer envoi2.txt')
    remove.click()
    await waitFor(() => inModal('[data-test="files-upload-item"]').length === 2)
    vm.upload()
    await waitFor(() => transfers.held.length === 2)
    expect(fake.callsTo('POST', '/machines/{id}/file-transfers').map((c) => (c.options.body as { path: string }).path).sort()).toEqual(['/data/envoi1.txt', '/data/envoi3.txt'])
  })

  it('un envoi en attente garde l’option choisie à son lancement', async () => {
    const transfers = heldTransfers()
    const { fake, vm } = await browser({ [POST_TRANSFER]: transfers.handler })
    vm.openUpload()
    vm.uploadFiles = files(5)
    vm.overwrite = true
    vm.upload()
    await waitFor(() => transfers.held.length === 4)
    vm.openUpload()
    expect(vm.overwrite).toBe(false)
    transfers.release()
    await waitFor(() => transfers.held.length === 1)
    const bodies = fake.callsTo('POST', '/machines/{id}/file-transfers').map((c) => (c.options.body as { overwrite: boolean }).overwrite)
    expect(bodies).toEqual([true, true, true, true, true])
  })
})

describe('sélection au rafraîchissement (#555)', () => {
  it('même dossier : les fichiers cochés encore présents le restent ; autre dossier : rien', async () => {
    const { fake, vm } = await browser()
    select(vm, 2)
    fake.routes['GET /machines/{id}/files'] = () => ok({ ...listing, entries: listing.entries.slice(1) })
    await vm.load('/data')
    expect([...vm.selected]).toEqual(['/data/f2'])
    fake.routes['GET /machines/{id}/files'] = () => ok({ ...listing, path: '/autre' })
    await vm.load('/autre')
    expect(vm.selected.size).toBe(0)
  })

  it('« Supprimer » agit sur ce que la fenêtre a annoncé, même si la sélection change ensuite', async () => {
    const { fake, vm } = await browser({ 'POST /machines/{id}/files/delete': () => ok({ result: 'done' }) })
    select(vm, 2)
    vm.openDelete()
    vm.selected = new Set()
    await waitFor(() => inModal('h2').some((h2) => h2.textContent === 'Supprimer 2 éléments'))
    await vm.remove()
    expect(fake.callsTo('POST', '/machines/{id}/files/delete').map((c) => (c.options.body as { path: string }).path)).toEqual(['/data/f1', '/data/f2'])
  })
})

describe('beaucoup de fichiers d’un coup (#555)', () => {
  it('40 fichiers : quatre transferts à la fois, les autres « en attente » ; aucun refus pour saturation', async () => {
    // Plafond simulé : au-delà de 16 transferts ouverts, l'ouverture est refusée.
    const transfers = heldTransfers()
    let most = 0
    const { fake, w, vm } = await browser({
      [POST_TRANSFER]: (options) => {
        if (transfers.held.length >= 16) return fail(503, 'relay_busy')
        const answer = transfers.handler(options)
        most = Math.max(most, transfers.held.length)
        return answer
      },
    })
    vm.openUpload()
    vm.uploadFiles = files(40)
    vm.upload()
    const statuses = () => w.findAll('[data-test="files-transfer-status"]').map((s) => s.text())
    const opened = () => fake.callsTo('POST', '/machines/{id}/file-transfers').length
    await waitFor(() => transfers.held.length === 4)
    expect(statuses().filter((s) => s === 'En attente')).toHaveLength(36)
    for (let done = 4; done <= 40; done += 4) {
      await waitFor(() => opened() === done && transfers.held.length === 4)
      transfers.release()
    }
    await waitFor(() => statuses().every((s) => s === 'Action non autorisée.'))
    expect(most).toBe(4)
  })

  it('un transfert en attente s’annule sans jamais partir', async () => {
    const transfers = heldTransfers()
    const { fake, w, vm } = await browser({ [POST_TRANSFER]: transfers.handler })
    vm.openUpload()
    vm.uploadFiles = files(6)
    vm.upload()
    await waitFor(() => transfers.held.length === 4)
    // Liste du plus récent au plus ancien : la première ligne est le dernier fichier, encore en attente.
    await w.findAll('[data-test="files-transfer-cancel"]')[0]!.trigger('click')
    expect(w.findAll('[data-test="files-transfer-status"]')[0]!.text()).toBe('Transfert annulé.')
    transfers.release()
    await waitFor(() => transfers.held.length === 1)
    expect(fake.callsTo('POST', '/machines/{id}/file-transfers').map((c) => (c.options.body as { path: string }).path)).not.toContain('/data/envoi6.txt')
    expect(fake.callsTo('POST', '/machines/{id}/file-transfers')).toHaveLength(5)
  })
})
