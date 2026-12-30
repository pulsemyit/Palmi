// @vitest-environment happy-dom
// Relance d'une exécution et export des résultats (#455).
import { afterEach, describe, expect, it, vi } from 'vitest'

import ExecutionFollowUp from '../../app/components/ExecutionFollowUp.vue'
import ExecutionLauncher from '../../app/components/ExecutionLauncher.vue'
import { exportCsv, loadExportRows, MAX_CELL_CHARS } from '../../app/utils/execution-export'
import { inScope, libraryDiffers, loadResultStates, parseRerun, rerunLink, SNAPSHOT_MAX_RESULTS } from '../../app/utils/execution-rerun'
import { errorBody, fakeApi, json, me, route } from './support/fake-api'
import { missingKeys, mountWith, settle } from './support/mount'

const saved = vi.hoisted(() => ({ files: [] as { blob: Blob; name: string }[] }))
vi.mock('../../app/utils/event-log-query', () => ({ saveBlob: (blob: Blob, name: string) => saved.files.push({ blob, name }) }))

const EXEC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
const SCRIPT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const TASK = '99999999-9999-4999-8999-999999999999'
const WINDOW = '88888888-8888-4888-8888-888888888888'
const uuid = (n: number) => `${n.toString(16).padStart(8, '0')}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`

const machine = (n: number) => ({
  id: uuid(n),
  agent_id: 'ab'.repeat(32),
  group_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  hostname: `PC-${n}`,
  agent_version: '0.1.0',
  status: 'online',
  enrolled_at: '2026-11-01T10:00:00Z',
})
const result = (n: number, status: string, extra: Record<string, unknown> = {}) => ({
  machine_id: uuid(n),
  hostname: `PC-${n}`,
  machine_deleted: false,
  status,
  exit_code: status === 'completed' ? 0 : null,
  stdout: '',
  stderr: '',
  output_truncated: false,
  ...extra,
})
const execution = (extra: Record<string, unknown> = {}) => ({
  id: EXEC,
  author: 'system:scheduled_task',
  ai_action_request_id: 'abababab-abab-4bab-8bab-abababababab',
  shell: 'powershell',
  context: 'logged_on_user',
  script: 'Get-Date # exécuté',
  parameters: [
    { name: 'CIBLE', value: 'C:', secret: false },
    { name: 'CLE', secret: true },
  ],
  timeout_secs: 900,
  max_output_bytes: 1048576,
  created_at: '2026-11-27T10:00:00Z',
  ...extra,
})
const libraryScript = (extra: Record<string, unknown> = {}) => ({
  id: SCRIPT,
  name: 'Disque',
  description: '',
  shell: 'powershell',
  body: 'Get-Date # exécuté',
  parameters: [
    { name: 'CIBLE', description: '', default: 'D:', secret: false },
    { name: 'CLE', description: '', secret: true },
  ],
  created_by: 'u1',
  created_at: '2026-11-01T10:00:00Z',
  updated_at: '2026-11-02T10:00:00Z',
  ...extra,
})

interface Options {
  results?: ReturnType<typeof result>[]
  park?: ReturnType<typeof machine>[]
  exec?: ReturnType<typeof execution>
  script?: () => ReturnType<typeof libraryScript> | null
  capabilities?: string[]
  /** Tâche planifiée d'origine et sa fenêtre de maintenance, telles que l'API les rend (`null` : en échec). */
  task?: { maintenance_window_id?: string | null } | null
  window?: { next_opening_at: string | null } | null
}

function api({ results = [], park = [], exec = execution(), script, capabilities = ['view_machines', 'run_commands'], task, window }: Options) {
  const posted: Record<string, unknown>[] = []
  const fake = fakeApi([
    me(capabilities),
    route('GET', `/executions/${EXEC}`, () => json(exec)),
    route('GET', `/executions/${EXEC}/events`, () =>
      new Response(`event: snapshot\ndata: ${JSON.stringify({ type: 'snapshot', results })}\n\nevent: end\ndata: {"type":"end"}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })),
    route('GET', `/executions/${EXEC}/results`, (_r, url) => {
      const offset = Number(url.searchParams.get('offset') ?? 0)
      // Deux résultats par page : l'export doit les suivre jusqu'au bout.
      return json({ items: results.slice(offset, offset + 2), next_offset: offset + 2 < results.length ? offset + 2 : null })
    }),
    route('GET', '/machines', (_r, url) => {
      const offset = Number(url.searchParams.get('offset') ?? 0)
      const limit = Number(url.searchParams.get('limit') ?? 50)
      return json({ items: park.slice(offset, offset + limit), total: park.length, next_offset: offset + limit < park.length ? offset + limit : null })
    }),
    route('GET', '/scripts', () => json({ items: [], next_offset: null })),
    route('GET', `/scheduled-tasks/${TASK}`, () => (task ? json({ id: TASK, name: 'Nettoyage', ...task }) : errorBody(task === null ? 500 : 404, task === null ? 'internal' : 'not_found'))),
    route('GET', `/maintenance-windows/${WINDOW}`, () =>
      window ? json({ id: WINDOW, name: 'Nuits de semaine', timezone: 'Europe/Paris', duration_minutes: 120, ...window }) : errorBody(500, 'internal')),
    route('GET', `/scripts/${SCRIPT}`, () => {
      const found = script?.()
      return found ? json(found) : errorBody(404, 'not_found')
    }),
    route('POST', '/executions', async (request) => {
      posted.push((await request.json()) as Record<string, unknown>)
      return json({ execution: execution(), dispatched: [], offline: [], unsupported: [] }, 201)
    }),
  ])
  return { ...fake, posted }
}

const rerun = (scope: 'failed' | 'notRun' | 'all') => ({ rerun: { executionId: EXEC, scope }, retryDelaysMs: [] })
const value = (el: { element: Element }) => (el.element as HTMLInputElement).value

async function launcher(options: Options, scope: 'failed' | 'notRun' | 'all' = 'all') {
  const fake = api(options)
  const w = mountWith(ExecutionLauncher, fake, rerun(scope))
  await settle(12)
  return { fake, w }
}

afterEach(() => {
  expect(missingKeys).toEqual([])
  document.body.innerHTML = ''
  saved.files = []
})

describe('règles de la relance', () => {
  it('sépare les échecs des appareils qui n’ont pas exécuté le script', () => {
    expect(inScope('failed', 'completed', 1)).toBe(true)
    expect(inScope('failed', 'timed_out', null)).toBe(true)
    expect(inScope('failed', 'completed', 0)).toBe(false)
    expect(inScope('failed', 'offline', null)).toBe(false)
    expect(inScope('notRun', 'offline', null)).toBe(true)
    expect(inScope('notRun', 'cancelled', null)).toBe(true)
    expect(inScope('notRun', 'failed', null)).toBe(false)
  })

  it('ne porte dans l’adresse que l’exécution et le périmètre', () => {
    expect(rerunLink(EXEC, 'failed')).toBe(`/executions/new?rerun=${EXEC}&scope=failed`)
    expect(parseRerun({ rerun: EXEC, scope: 'notRun' })).toEqual({ executionId: EXEC, scope: 'notRun' })
    expect(parseRerun({ rerun: EXEC, scope: 'tout' })).toBeNull()
    expect(parseRerun({ rerun: '../scripts', scope: 'all' })).toBeNull()
  })

  it('compare le texte, l’interpréteur et les paramètres, pas les valeurs par défaut', () => {
    const executed = execution() as never
    expect(libraryDiffers(executed, libraryScript() as never)).toBe(false)
    expect(libraryDiffers(executed, libraryScript({ body: 'autre' }) as never)).toBe(true)
    expect(libraryDiffers(executed, libraryScript({ shell: 'cmd' }) as never)).toBe(true)
    expect(libraryDiffers(executed, libraryScript({ parameters: [] }) as never)).toBe(true)
  })
})

describe('formulaire de lancement prérempli', () => {
  it('reprend tous les appareils d’une grande sélection, script exécuté, contexte et délai ; le secret est redemandé', async () => {
    const results = Array.from({ length: 450 }, (_, i) => result(i + 1, 'completed', { exit_code: 1 }))
    const { fake, w } = await launcher({ results, park: results.map((_, i) => machine(i + 1)) }, 'failed')

    expect(w.findAll('[data-test=selected-machines] [data-machine]')).toHaveLength(450)
    expect(value(w.get('[data-test=script-body]'))).toBe('Get-Date # exécuté')
    expect(w.get('[data-context=logged_on_user]').attributes('aria-checked')).toBe('true')
    expect(value(w.get('[data-test=timeout]'))).toBe('900')
    const inputs = w.findAll('[data-test=inline-parameter-value]')
    expect(inputs.map(value)).toEqual(['C:', ''])
    expect(inputs[1]!.attributes('type')).toBe('password')
    expect(w.get('[data-test=run]').attributes('disabled')).toBeDefined()
    expect(fake.posted).toEqual([])

    await inputs[1]!.setValue('nouvelle-cle')
    await w.get('form').trigger('submit')
    await settle()
    expect(fake.posted).toHaveLength(1)
    // Lancement ordinaire : rien de l'agent IA ni de la tâche planifiée d'origine.
    expect(Object.keys(fake.posted[0]!).sort()).toEqual(['context', 'machine_ids', 'parameters', 'script', 'shell', 'timeout_secs'])
    expect(fake.posted[0]!.machine_ids).toHaveLength(450)
  })

  it('écarte et signale les appareils retirés ou déplacés', async () => {
    const results = [
      result(1, 'offline'),
      result(2, 'offline', { machine_deleted: true }),
      result(3, 'cancelled', { hostname: null }),
      // Encore nommé, mais absent du parc de l'organisation au moment de la relance.
      result(4, 'offline'),
      result(5, 'completed'),
    ]
    const { w } = await launcher({ results, park: [machine(1), machine(5)] }, 'notRun')

    expect(w.findAll('[data-test=selected-machines] [data-machine]').map((m) => m.attributes('data-machine'))).toEqual([uuid(1)])
    const notice = w.get('[data-test=rerun-gone]').text()
    expect(notice).toContain('3 appareils')
    expect(notice).toContain('PC-2')
    expect(notice).toContain('PC-4')
  })

  it('cite la bibliothèque quand le script n’a pas changé, avec les valeurs exécutées', async () => {
    const { fake, w } = await launcher({ results: [result(1, 'completed')], park: [machine(1)], exec: execution({ script_id: SCRIPT }), script: () => libraryScript() })

    expect(w.find('[data-test=rerun-changed]').exists()).toBe(false)
    const inputs = w.findAll('[data-test=parameter-value]')
    expect(inputs.map(value)).toEqual(['C:', ''])
    await inputs[1]!.setValue('k')
    await w.get('form').trigger('submit')
    await settle()
    expect(fake.posted[0]).toMatchObject({ script_id: SCRIPT, parameters: [{ name: 'CIBLE', value: 'C:', secret: false }, { name: 'CLE', value: 'k', secret: true }] })
    expect(fake.posted[0]!.script).toBeUndefined()
  })

  it('dit que la bibliothèque a changé, propose le script exécuté et laisse choisir', async () => {
    const { w } = await launcher({ results: [result(1, 'completed')], park: [machine(1)], exec: execution({ script_id: SCRIPT }), script: () => libraryScript({ body: 'Remove-Item tout' }) })

    expect(w.get('[data-test=rerun-changed]').text()).toContain('a changé')
    expect(value(w.get('[data-test=script-body]'))).toBe('Get-Date # exécuté')
    await w.get('[data-test=rerun-current]').trigger('change')
    await settle()
    expect(w.text()).toContain('Remove-Item tout')
    expect(w.findAll('[data-test=parameter-value]').map(value)).toEqual(['C:', ''])
    await w.get('[data-test=rerun-executed]').trigger('change')
    expect(value(w.get('[data-test=script-body]'))).toBe('Get-Date # exécuté')
  })

  it('n’envoie rien si le script change pendant que le formulaire est ouvert', async () => {
    let current = libraryScript()
    const { fake, w } = await launcher({ results: [result(1, 'completed')], park: [machine(1)], exec: execution({ script_id: SCRIPT }), script: () => current })
    await w.findAll('[data-test=parameter-value]')[1]!.setValue('k')

    current = libraryScript({ body: 'autre', updated_at: '2026-12-01T00:00:00Z' })
    await w.get('form').trigger('submit')
    await settle()
    expect(fake.posted).toEqual([])
    expect(w.find('[data-test=rerun-changed]').exists()).toBe(true)
    expect(value(w.get('[data-test=script-body]'))).toBe('Get-Date # exécuté')
  })

  it('reprend le texte exécuté quand le script a été supprimé', async () => {
    const { w } = await launcher({ results: [result(1, 'completed')], park: [machine(1)], exec: execution({ script_id: SCRIPT }), script: () => null })
    expect(w.find('[data-test=rerun-library-missing]').exists()).toBe(true)
    expect(value(w.get('[data-test=script-body]'))).toBe('Get-Date # exécuté')
  })

  it('dit la limite de 1 000 appareils avant l’envoi, sans rien tronquer (#489)', async () => {
    const results = Array.from({ length: 1001 }, (_, i) => result(i + 1, 'completed'))
    const fake = api({ results, park: results.map((_, i) => machine(i + 1)) })
    const w = mountWith(ExecutionLauncher, fake, rerun('all'))
    await vi.waitFor(() => expect(w.findAll('[data-test=selected-machines] [data-machine]')).toHaveLength(1001), { timeout: 30_000, interval: 100 })
    await w.findAll('[data-test=inline-parameter-value]')[1]!.setValue('k')

    const notice = w.get('[data-test=too-many]').text()
    expect(notice).toContain('1000')
    expect(notice).toContain('1001')
    expect(w.get('[data-test=run]').attributes('disabled')).toBeDefined()
    await w.get('form').trigger('submit')
    await settle()
    expect(fake.posted).toEqual([])

    await w.get('[data-test=selected-machines] [data-machine] button').trigger('click')
    expect(w.find('[data-test=too-many]').exists()).toBe(false)
    await w.get('form').trigger('submit')
    await settle()
    expect(fake.posted[0]!.machine_ids).toHaveLength(1000)
  }, 60_000)

  it('relecture impossible à l’envoi : rien ne part, et le script n’est pas dit supprimé (#489)', async () => {
    let cut = false
    const { fake, w } = await launcher({
      results: [result(1, 'completed')],
      park: [machine(1)],
      exec: execution({ script_id: SCRIPT }),
      script: () => {
        if (cut) throw new TypeError('network')
        return libraryScript()
      },
    })
    await w.findAll('[data-test=parameter-value]')[1]!.setValue('k')

    cut = true
    await w.get('form').trigger('submit')
    await settle()
    expect(fake.posted).toEqual([])
    expect(w.find('[data-test=rerun-library-missing]').exists()).toBe(false)
    expect(w.text()).toContain('n’a pas pu être consultée : rien n’a été envoyé')
    expect(w.findAll('[data-test=parameter-value]').map(value)).toEqual(['C:', 'k'])

    cut = false
    await w.get('form').trigger('submit')
    await settle()
    expect(fake.posted[0]).toMatchObject({ script_id: SCRIPT })
  })

  const scheduled = { results: [result(1, 'offline')], park: [machine(1)], exec: execution({ scheduled_task_id: TASK }), task: { maintenance_window_id: WINDOW } }
  const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString()

  it('passage planifié, fenêtre fermée : la nomme, dit que la relance part tout de suite, et la laisse possible (#520)', async () => {
    const { fake, w } = await launcher({ ...scheduled, window: { next_opening_at: inMinutes(90) } })
    const notice = w.get('[data-test=rerun-window-closed]').text()
    expect(notice).toContain('Nuits de semaine')
    expect(notice).toContain('part tout de suite')
    // Le secret est redemandé à toute relance : sans lui, rien ne part, fenêtre ou non.
    await w.findAll('[data-test=inline-parameter-value]')[1]!.setValue('k')
    await w.get('form').trigger('submit')
    await settle()
    expect(fake.posted).toHaveLength(1)
  })

  it('passage planifié, fenêtre ouverte ou tâche sans fenêtre : aucun avertissement', async () => {
    for (const options of [{ window: { next_opening_at: inMinutes(-30) } }, { task: { maintenance_window_id: null } }, { task: undefined }]) {
      const { w } = await launcher({ ...scheduled, ...options })
      expect(w.find('[data-test=rerun-window-closed]').exists()).toBe(false)
      expect(w.find('[data-test=rerun-window-unread]').exists()).toBe(false)
      expect(w.find('[data-test=rerun-notice]').exists()).toBe(true)
      w.unmount()
    }
  })

  it('passage planifié, tâche ou fenêtre illisible : le dit sans bloquer la relance', async () => {
    for (const options of [{ task: null }, { window: null }]) {
      const { w } = await launcher({ ...scheduled, ...options })
      expect(w.get('[data-test=rerun-window-unread]').text()).toContain('part tout de suite')
      await w.findAll('[data-test=inline-parameter-value]')[1]!.setValue('k')
      expect(w.get('[data-test=run]').attributes('disabled')).toBeUndefined()
      w.unmount()
    }
  })

  it('formulaire resté ouvert : la fenêtre est relue quand l’ouverture connue est passée, une seule fois (#520)', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      const t0 = Date.parse('2026-12-07T10:00:00Z')
      vi.setSystemTime(t0)
      const at = (minutes: number) => new Date(t0 + minutes * 60_000).toISOString()
      /** Horloge portée à `minutes` après le départ, puis un battement du formulaire. */
      const tick = async (minutes: number) => {
        vi.setSystemTime(t0 + minutes * 60_000)
        vi.advanceTimersByTime(30_000)
        await settle()
      }
      let opening = at(60)
      let reads = 0
      let down = false
      const window = {
        duration_minutes: 1440,
        get next_opening_at() {
          reads++
          if (down) throw new TypeError('network')
          return opening
        },
      }
      const { w } = await launcher({ ...scheduled, window })
      const closed = () => w.find('[data-test=rerun-window-closed]').exists()
      expect([closed(), reads]).toEqual([true, 1])

      // Fermée puis ouverte : calculé sur place, sans relecture.
      await tick(61)
      expect([closed(), reads]).toEqual([false, 1])

      // Fenêtre de 24 h chaque jour : à la fin de l'ouverture connue, la suivante a commencé.
      opening = at(60 + 1440)
      await tick(61 + 1440)
      expect([closed(), reads]).toEqual([false, 2])

      // Réponse inchangée après la fin : une relecture, pas davantage.
      await tick(61 + 2880)
      await tick(62 + 2880)
      expect([closed(), reads]).toEqual([true, 3])
      w.unmount()

      // Relecture en échec : dite, sans nouvelle tentative.
      opening = at(62 + 2880)
      const second = await launcher({ ...scheduled, window })
      reads = 0
      down = true
      await tick(63 + 4320)
      await tick(64 + 4320)
      expect(second.w.find('[data-test=rerun-window-unread]').exists()).toBe(true)
      expect(reads).toBe(1)
      second.w.unmount()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ne préremplit rien d’une exécution que l’organisation ne voit pas', async () => {
    const fake = fakeApi([me(['view_machines', 'run_commands']), route('GET', '/machines', () => json({ items: [], total: 0, next_offset: null })), route('GET', '/scripts', () => json({ items: [], next_offset: null }))])
    const w = mountWith(ExecutionLauncher, fake, rerun('all'))
    await settle(12)
    expect(w.find('[data-test=rerun-error]').exists()).toBe(true)
    expect(w.find('[data-test=selected-machines]').exists()).toBe(false)
    expect(w.get('[data-test=run]').attributes('disabled')).toBeDefined()
  })
})

describe('suites d’une exécution', () => {
  const run = (n: number, status: string, exitCode: number | null = null, machineDeleted = false) => ({
    machineId: uuid(n),
    hostname: `PC-${n}`,
    machineDeleted,
    status,
    waitingReason: null,
    output: [],
    exitCode,
    durationMs: null,
    failureReason: null,
    outputTruncated: false,
    lastSeq: -1,
  })
  const runs = [run(1, 'completed', 0), run(2, 'offline'), run(3, 'cancelled'), run(4, 'completed', 2, true)]

  it('propose la relance avec les comptes des appareils encore là, et mène au formulaire', async () => {
    const w = mountWith(ExecutionFollowUp, api({}), { executionId: EXEC, runs, settled: true })
    await settle()
    await w.get('[data-test=rerun]').trigger('click')
    expect(w.get('[data-test=rerun-scopes]').text()).toContain('en échec (0)')
    expect(w.get('[data-scope=failed]').attributes('disabled')).toBeDefined()
    expect(w.get('[data-test=rerun-scope-gone]').text()).toContain('1 appareil')
    await w.get('[data-test=modal-primary]').trigger('click')
    expect(w.emitted('rerun')).toEqual([[`/executions/new?rerun=${EXEC}&scope=notRun`]])
  })

  it('n’offre pas la relance sans le droit d’exécuter, ni avant la fin ; l’export reste', async () => {
    const reader = mountWith(ExecutionFollowUp, api({ capabilities: ['view_machines'] }), { executionId: EXEC, runs, settled: true })
    const busy = mountWith(ExecutionFollowUp, api({}), { executionId: EXEC, runs, settled: false })
    await settle()
    expect(reader.find('[data-test=rerun]').exists()).toBe(false)
    expect(busy.find('[data-test=rerun]').exists()).toBe(false)
    expect(reader.find('[data-test=export-results]').exists()).toBe(true)
  })

  it('exporte tous les appareils, signale les sorties tronquées et neutralise les formules', async () => {
    const results = [
      result(1, 'completed', { stdout: '=HYPERLINK("x")', duration_ms: 12 }),
      result(2, 'completed', { exit_code: 3, stdout: 'a', output_truncated: true }),
      result(3, 'offline', { machine_deleted: true }),
      result(4, 'completed', { stdout: 'é'.repeat(MAX_CELL_CHARS + 10) }),
      result(5, 'cancelled', { hostname: '=cmd' }),
    ]
    const fake = api({ results })
    const w = mountWith(ExecutionFollowUp, fake, { executionId: EXEC, runs, settled: true })
    await settle()
    await w.get('[data-test=export-results]').trigger('click')
    await settle(12)

    expect(fake.calls('GET', `/executions/${EXEC}/results`)).toHaveLength(3)
    expect(saved.files).toHaveLength(1)
    expect(saved.files[0]!.name).toBe('execution-dddddddd.csv')
    const lines = (await saved.files[0]!.blob.text()).split('\r\n')
    expect(lines).toHaveLength(6)
    expect(lines[0]).toContain('Appareil,État,Code de retour')
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")"`)
    expect(lines[2]).toContain('PC-2,Échec,3,')
    expect(lines[2]).toContain('oui : à l’exécution')
    expect(lines[3]).toContain('PC-3 (retiré du parc)')
    expect(lines[4]).toContain('oui : coupée à l’export')
    expect(lines[4]!.length).toBeLessThan(MAX_CELL_CHARS + 200)
    expect(lines[5]).toMatch(/^'=cmd,/)
  })

  it('ne produit aucun fichier si une page manque', async () => {
    const fake = fakeApi([me(['view_machines']), route('GET', `/executions/${EXEC}/results`, (_r, url) => (url.searchParams.get('offset') === '0' ? json({ items: [result(1, 'completed')], next_offset: 1 }) : errorBody(500, 'internal')))])
    expect(await loadExportRows(fake.client, EXEC)).toBeNull()
    const w = mountWith(ExecutionFollowUp, fake, { executionId: EXEC, runs, settled: true })
    await settle()
    await w.get('[data-test=export-results]').trigger('click')
    await settle()
    expect(saved.files).toEqual([])
    expect(w.find('[data-test=export-error]').exists()).toBe(true)
  })

  it('ne ferme aucun choix quand l’écran ne suit qu’une partie des appareils', async () => {
    const many = Array.from({ length: SNAPSHOT_MAX_RESULTS }, (_, n) => run(n + 1, 'completed', 0))
    const w = mountWith(ExecutionFollowUp, api({}), { executionId: EXEC, runs: many, settled: true })
    await settle()
    await w.get('[data-test=rerun]').trigger('click')
    expect(w.find('[data-test=rerun-scope-partial]').exists()).toBe(true)
    expect(w.get('[data-scope=failed]').attributes('disabled')).toBeUndefined()
  })

  it('relit toutes les pages quand l’instantané est plein, pour ne rien tronquer', async () => {
    const all = Array.from({ length: SNAPSHOT_MAX_RESULTS + 1 }, (_, n) => result(n + 1, 'completed'))
    const fake = fakeApi([
      route('GET', `/executions/${EXEC}/events`, () =>
        new Response(`event: snapshot\ndata: ${JSON.stringify({ type: 'snapshot', results: all.slice(0, SNAPSHOT_MAX_RESULTS) })}\n\nevent: end\ndata: {"type":"end"}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })),
      route('GET', `/executions/${EXEC}/results`, (_r, url) => {
        const offset = Number(url.searchParams.get('offset') ?? 0)
        return json({ items: all.slice(offset, offset + 200), next_offset: offset + 200 < all.length ? offset + 200 : null })
      }),
    ])
    expect(await loadResultStates(fake.client, EXEC, [])).toHaveLength(SNAPSHOT_MAX_RESULTS + 1)
  })

  it('nomme « Non exécuté » un appareil écarté pour une autre cause que son absence', async () => {
    const fake = api({ results: [result(1, 'offline', { failure_reason: 'machine désactivée' })] })
    const w = mountWith(ExecutionFollowUp, fake, { executionId: EXEC, runs, settled: true })
    await settle()
    await w.get('[data-test=export-results]').trigger('click')
    await settle(12)
    const line = (await saved.files[0]!.blob.text()).split('\r\n')[1]!
    expect(line.startsWith('PC-1,Non exécuté,')).toBe(true)
  })

  it('commence le fichier par l’indicateur UTF-8', () => {
    expect(exportCsv([], { header: ['a'], status: () => '', device: () => '', truncated: { no: '', agent: '', export: '' } })).toBe('\uFEFFa')
  })
})
