// @vitest-environment happy-dom
// Bibliothèque de scripts (lot 2) : ajout, modification (seuls les champs changés), suppression,
// lancement ; recherche, duplication, import et téléchargement (#454) ; actions masquées selon les
// capacités.
import { afterEach, describe, expect, it, vi } from 'vitest'

import ScriptLibrary from '../../app/components/ScriptLibrary.vue'
import { fakeApi, json, me, route } from './support/fake-api'
import { missingKeys, mountWith, settle } from './support/mount'

const S = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const script = { id: S, name: 'Espace disque', description: 'Espace libre', shell: 'powershell', body: 'Get-PSDrive', parameters: [], created_by: 'u1', created_at: '2026-11-01T10:00:00Z', updated_at: '2026-11-02T10:00:00Z' }

function setup(capabilities: string[], items: object[] = [script]) {
  const bodies: { method: string; body: unknown }[] = []
  const fake = fakeApi([
    me(capabilities),
    route('GET', '/scripts', () => json({ items, next_offset: null })),
    route('POST', '/scripts', async (r) => {
      const body = await r.json()
      bodies.push({ method: 'POST', body })
      return json({ ...script, ...(body as object), id: 'ffffffff-ffff-4fff-8fff-ffffffffffff' }, 201)
    }),
    route('PATCH', `/scripts/${S}`, async (r) => {
      const body = await r.json()
      bodies.push({ method: 'PATCH', body })
      return json({ ...script, ...(body as object) })
    }),
    route('DELETE', `/scripts/${S}`, () => new Response(null, { status: 204 })),
  ])
  return { fake, bodies }
}

/** Choisit un fichier dans le champ d'import. */
async function choose(w: ReturnType<typeof mountWith>, file: File) {
  const input = w.get('[data-test=import-file]')
  Object.defineProperty(input.element, 'files', { value: [file], configurable: true })
  await input.trigger('change')
  await settle()
}

const value = (w: ReturnType<typeof mountWith>, test: string) => (w.get(`[data-test=${test}]`).element as HTMLInputElement).value

afterEach(() => {
  vi.restoreAllMocks()
  expect(missingKeys).toEqual([])
  document.body.innerHTML = ''
})

describe('ScriptLibrary', () => {
  it('ajoute un script', async () => {
    const { fake, bodies } = setup(['manage_scripts', 'run_commands'])
    const w = mountWith(ScriptLibrary, fake)
    await settle()
    await w.find('[data-test=new-script]').trigger('click')
    expect(w.find('[data-test=modal-primary]').attributes('disabled')).toBeDefined()
    await w.find('[data-test=script-name]').setValue('Redémarrer le spouleur')
    await w.find('[data-test=script-shell]').setValue('cmd')
    await w.find('[data-test=script-body]').setValue('net stop spooler && net start spooler')
    await w.find('[data-test=modal-primary]').trigger('click')
    await settle()
    expect(bodies).toEqual([{ method: 'POST', body: { name: 'Redémarrer le spouleur', description: '', shell: 'cmd', body: 'net stop spooler && net start spooler', parameters: [] } }])
    expect(w.find('[role=status]').text()).toContain('Redémarrer le spouleur')
  })

  it('modifie seulement les champs changés, puis supprime', async () => {
    const { fake, bodies } = setup(['manage_scripts'])
    const w = mountWith(ScriptLibrary, fake)
    await settle()
    await w.find('[data-test=more-edit-script]').trigger('click')
    await w.find('[data-test=script-body]').setValue('Get-PSDrive -PSProvider FileSystem')
    await w.find('[data-test=modal-primary]').trigger('click')
    await settle()
    expect(bodies).toEqual([{ method: 'PATCH', body: { body: 'Get-PSDrive -PSProvider FileSystem' } }])

    await w.find('[data-test=more-delete-script]').trigger('click')
    expect(w.find('[data-test=modal]').text()).toContain('Espace disque')
    await w.find('[data-test=modal-primary]').trigger('click')
    await settle()
    expect(fake.calls('DELETE', `/scripts/${S}`)).toHaveLength(1)
  })

  it('déclare des paramètres, sans valeur par défaut pour un secret, et refuse un nom réservé', async () => {
    const { fake, bodies } = setup(['manage_scripts'])
    const w = mountWith(ScriptLibrary, fake)
    await settle()
    await w.find('[data-test=new-script]').trigger('click')
    await w.find('[data-test=script-name]').setValue('Wi-Fi')
    await w.find('[data-test=script-body]').setValue('netsh wlan connect name=$env:RESEAU')
    await w.find('[data-test=add-parameter]').trigger('click')
    await w.find('[data-test=add-parameter]').trigger('click')
    const names = w.findAll('[data-test=parameter-name]')
    await names[0]!.setValue('PATH')
    expect(w.find('[data-test=parameter-problem]').exists()).toBe(true)
    expect(w.find('[data-test=modal-primary]').attributes('disabled')).toBeDefined()
    await names[0]!.setValue('RESEAU')
    await w.findAll('[data-test=parameter-default]')[0]!.setValue('Bureau')
    await names[1]!.setValue('WIFI_KEY')
    await w.findAll('[data-test=parameter-default]')[1]!.setValue('ne-doit-pas-partir')
    await w.findAll('[data-test=parameter-secret]')[1]!.setValue(true)
    expect(w.findAll('[data-test=parameter-default]')[1]!.attributes('disabled')).toBeDefined()
    await w.find('[data-test=modal-primary]').trigger('click')
    await settle()
    expect(bodies).toEqual([
      {
        method: 'POST',
        body: {
          name: 'Wi-Fi',
          description: '',
          shell: 'powershell',
          body: 'netsh wlan connect name=$env:RESEAU',
          parameters: [
            { name: 'RESEAU', description: '', secret: false, default: 'Bureau' },
            { name: 'WIFI_KEY', description: '', secret: true },
          ],
        },
      },
    ])
  })

  it('Modifier et Supprimer dans le « ⋯ » de chaque ligne, à toutes les largeurs ; jamais de corbeille seule (#125)', async () => {
    const { fake } = setup(['manage_scripts', 'run_commands'])
    const w = mountWith(ScriptLibrary, fake)
    await settle()
    const more = w.get('[data-test=more-actions]')
    expect(more.classes().join(' ')).not.toMatch(/sm:hidden/)
    expect(more.attributes('aria-label')).toBe('Autres actions pour « Espace disque »')
    expect(w.find('[data-test=delete-script]').exists()).toBe(false)
    expect(w.find('[data-test=edit-script]').exists()).toBe(false)
    // Supprimer en dernier, en rouge.
    const items = w.get('[data-test=more-actions-menu]').findAll('[data-menu-item]')
    expect(items.map((i) => i.attributes('data-menu-item'))).toEqual(['Modifier', 'Dupliquer', 'Télécharger', 'Supprimer le script'])
    expect(items.at(-1)!.attributes('data-danger')).toBe('true')
    // Supprimer ouvre la confirmation, qui nomme le script, sans appel.
    await items.at(-1)!.trigger('click')
    await settle()
    expect(w.get('[data-test=modal]').text()).toContain('« Espace disque »')
    expect(fake.calls('DELETE', /\/scripts\//)).toHaveLength(0)
  })

  it('sans la gestion des scripts : Consulter et Télécharger, ni duplication ni import', async () => {
    const { fake } = setup(['run_commands'])
    const w = mountWith(ScriptLibrary, fake)
    await settle()
    expect(w.findAll('[data-menu-item]').map((i) => i.attributes('data-menu-item'))).toEqual(['Consulter', 'Télécharger'])
    expect(w.find('[data-test=import-script]').exists()).toBe(false)
    expect(w.find('[data-test=import-file]').exists()).toBe(false)
  })

  it('sans le droit de lire les scripts, pas de téléchargement', async () => {
    const { fake } = setup(['manage_scripts'])
    const w = mountWith(ScriptLibrary, fake)
    await settle()
    expect(w.find('[data-test=more-download-script]').exists()).toBe(false)
  })

  it('télécharge le corps seul, sous un nom tiré du script', async () => {
    let blob: Blob | undefined
    vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => {
      blob = b as Blob
      return 'blob:test'
    })
    let name = ''
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      name = this.download
    })
    const { fake } = setup(['run_commands'], [{ ...script, parameters: [{ name: 'CLE', description: '', secret: true, default: 'jamais' }] }])
    const w = mountWith(ScriptLibrary, fake)
    await settle()
    await w.get('[data-test=more-download-script]').trigger('click')
    expect(name).toBe('Espace disque.ps1')
    expect(await blob!.text()).toBe('Get-PSDrive')
  })

  it('duplique avec un nom libre et les paramètres, sans valeur pour un secret, puis enregistre au clic', async () => {
    const source = {
      ...script,
      parameters: [
        { name: 'RESEAU', description: 'SSID', default: 'Bureau', secret: false },
        { name: 'CLE', description: '', secret: true, default: 'jamais' },
      ],
    }
    const { fake, bodies } = setup(['manage_scripts', 'run_commands'], [source, { ...script, id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'Espace disque (copie)' }])
    const w = mountWith(ScriptLibrary, fake)
    await settle()
    await w.get(`[data-script="${S}"] [data-test=more-duplicate-script]`).trigger('click')
    expect(value(w, 'script-name')).toBe('Espace disque (copie 2)')
    expect(bodies).toEqual([])
    await w.get('[data-test=modal-primary]').trigger('click')
    await settle()
    expect(bodies).toEqual([
      {
        method: 'POST',
        body: {
          name: 'Espace disque (copie 2)',
          description: 'Espace libre',
          shell: 'powershell',
          body: 'Get-PSDrive',
          parameters: [
            { name: 'RESEAU', description: 'SSID', secret: false, default: 'Bureau' },
            { name: 'CLE', description: '', secret: true },
          ],
        },
      },
    ])
  })

  it('importe un fichier dans le formulaire, sans rien enregistrer avant le clic', async () => {
    const { fake, bodies } = setup(['manage_scripts', 'run_commands'])
    const w = mountWith(ScriptLibrary, fake)
    await settle()
    await choose(w, new File(['\uFEFFecho déjà\r\necho fin\r\n'], 'Espace disque.bat'))
    expect(value(w, 'script-name')).toBe('Espace disque (2)')
    expect(value(w, 'script-shell')).toBe('cmd')
    expect(bodies).toEqual([])
    await w.get('[data-test=modal-primary]').trigger('click')
    await settle()
    expect(bodies).toEqual([{ method: 'POST', body: { name: 'Espace disque (2)', description: '', shell: 'cmd', body: 'echo déjà\necho fin\n', parameters: [] } }])
  })

  it('refuse un fichier illisible avec un message, sans ouvrir le formulaire', async () => {
    const { fake, bodies } = setup(['manage_scripts'])
    const w = mountWith(ScriptLibrary, fake)
    await settle()
    for (const [file, message] of [
      [new File([new Uint8Array([0, 1, 2])], 'outil.ps1'), 'n’est pas un fichier texte'],
      [new File([''], 'vide.sh'), 'est vide'],
      [new File(['x'.repeat(2 * 1024 * 1024)], 'gros.sh'), 'trop gros'],
      [new File(['x'], 'notes.txt'), '.ps1, .cmd, .bat ou .sh'],
    ] as const) {
      await choose(w, file)
      expect(w.get('[role=alert]').text()).toContain(message)
      expect(w.find('[data-test=modal]').exists()).toBe(false)
    }
    expect(bodies).toEqual([])
  })

  it('cherche et filtre, l’annonce à la page et suit son adresse', async () => {
    const { fake } = setup(['manage_scripts'], [script, { ...script, id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'Mémoire', description: '', shell: 'bash' }])
    const w = mountWith(ScriptLibrary, fake, { q: 'MEMOIRE' })
    await settle()
    const rows = () => w.findAll('[data-script]').map((r) => r.text())
    expect(rows()).toHaveLength(1)
    expect(rows()[0]).toContain('Mémoire')
    expect(w.get('[data-test=script-count]').text()).toBe('1 sur 2')
    await w.get('[data-test=script-shell-filter]').setValue('powershell')
    expect(w.emitted('filter')?.at(-1)).toEqual([{ q: 'MEMOIRE', shell: 'powershell' }])
    expect(w.find('[data-test=script-no-match]').exists()).toBe(true)
    await w.get('[data-test=clear-filters]').trigger('click')
    expect(w.emitted('filter')?.at(-1)).toEqual([{ q: '', shell: '' }])
    expect(rows()).toHaveLength(2)
    await w.setProps({ q: 'espace', shell: '' })
    expect(rows()).toHaveLength(1)
    expect(value(w, 'script-search')).toBe('espace')
  })

  it('lance un script et masque la gestion sans la capacité dédiée', async () => {
    const { fake } = setup(['run_commands'])
    const w = mountWith(ScriptLibrary, fake)
    await settle()
    expect(w.find('[data-test=new-script]').exists()).toBe(false)
    expect(w.find('[data-test=delete-script]').exists()).toBe(false)
    await w.find('[data-test=run-script]').trigger('click')
    expect((w.emitted('run')?.[0]?.[0] as { id: string }).id).toBe(S)
  })
})
