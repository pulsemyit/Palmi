// « Rapport du parc » (#553) : nombre de requêtes borné (compté pour 5 000 appareils de démonstration),
// refus et échec distingués, et règles d'impression A4.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  loadAbsent, loadDisks, loadFleet, loadPending, loadSection, loadSoftware, loadUpdates, versionRows,
  REPORT_LIST_MAX, type ReportClient,
} from '../../app/utils/fleet-report'

const root = fileURLToPath(new URL('../..', import.meta.url))

/** Faux parc : `n` appareils Windows ; chaque appel est compté. */
function demo(n: number) {
  const calls: string[] = []
  const machines = Array.from({ length: n }, (_, i) => ({ id: `m${i}`, hostname: `PC-${String(i).padStart(5, '0')}`, os_family: 'windows', os_name: 'Windows 11 Pro', os_version: i % 4 ? '24H2' : '23H2' }))
  const page = <T>(items: T[], query: { limit: number, offset?: number }) => ({ items: items.slice(query.offset ?? 0, (query.offset ?? 0) + query.limit), total: items.length, next_offset: null })
  const api = {
    GET: async (path: string, options: { params: { query: Record<string, never> } }) => {
      calls.push(path)
      const query = options.params.query as unknown as { limit: number, offset?: number, os?: string }
      let data: unknown
      if (path === '/machines') data = page(query.os && query.os !== 'windows' ? [] : machines, query)
      // Pire cas : le serveur trie les relevés dans l'ordre inverse de la liste des appareils.
      else if (path === '/windows-updates/machines') data = page([...machines].reverse().map((m) => ({ machine_id: m.id, scan_status: 'current', pending_count: 1 })), query)
      else if (path === '/windows-updates') data = { ...page([], query), summary: { machines: n, never: 0, failed: 0, stale: 0 } }
      else data = { ...page([], query), coverage: { machines: n, never: 0, stale: 0 } }
      return { data, response: new Response(null, { status: 200 }) }
    },
  } as unknown as ReportClient
  return { api, calls }
}

async function fullReport(n: number) {
  const { api, calls } = demo(n)
  const [fleet] = await Promise.all([loadFleet(api, ''), loadAbsent(api, ''), loadDisks(api, ''), loadUpdates(api, ''), loadSoftware(api)])
  const pending = await loadPending(api, '', fleet.machines.slice(0, REPORT_LIST_MAX).map((m) => m.id))
  return { fleet, pending, calls }
}

describe('rapport du parc : requêtes', () => {
  it('5 000 appareils : 63 requêtes, durée affichée', async () => {
    const started = performance.now()
    const { fleet, pending, calls } = await fullReport(5000)
    console.info(`rapport, 5 000 appareils (API simulée) : ${calls.length} requêtes, ${Math.round(performance.now() - started)} ms côté console`)
    expect(fleet.machines).toHaveLength(5000)
    expect(pending.size).toBe(REPORT_LIST_MAX)
    expect(calls).toHaveLength(63)
  })

  it('bornées au-delà de 10 000 appareils', async () => {
    const { fleet, calls } = await fullReport(30_000)
    expect(fleet.total).toBe(30_000)
    expect(fleet.machines).toHaveLength(10_000)
    expect(calls.length).toBeLessThanOrEqual(113)
  })

  it('petit parc : une page de chaque', async () => {
    const { calls } = await fullReport(8)
    expect(calls).toHaveLength(15)
  })
})

describe('rapport du parc : lecture d’une section', () => {
  const failing = (status: number, code: string) => ({ GET: async () => ({ error: { code, message: code }, response: new Response(null, { status }) }) }) as unknown as ReportClient

  it('distingue le refus (rôle, politique) de l’échec', async () => {
    expect(await loadSection(() => loadSoftware(failing(403, 'forbidden')))).toEqual({ status: 'forbidden' })
    expect(await loadSection(() => loadSoftware(failing(403, 'ip_not_allowed')))).toEqual({ status: 'forbidden' })
    expect(await loadSection(() => loadSoftware(failing(500, 'internal')))).toEqual({ status: 'error', errorKey: 'parc.errors.internal' })
    expect(await loadSection(async () => { throw new TypeError('réseau') })).toEqual({ status: 'error', errorKey: 'parc.errors.generic' })
  })

  it('regroupe par système et par version, le plus répandu d’abord', () => {
    const m = (os_version: string) => ({ os_family: 'windows', os_name: 'Windows 11 Pro', os_version }) as never
    expect(versionRows([m('23H2'), m('24H2'), m('24H2')]).map((r) => [r.version, r.count])).toEqual([['24H2', 2], ['23H2', 1]])
  })
})

describe('rapport du parc : impression', () => {
  const read = (path: string) => readFileSync(join(root, path), 'utf8')

  it('A4, sans menu ni bouton, en-têtes répétés, lignes entières', () => {
    const css = read('app/assets/css/print.css')
    for (const rule of ['size: A4', '.rmm-noprint', '.rmm-report button', 'display: table-header-group', 'break-inside: avoid']) expect(css).toContain(rule)
    expect(read('app/assets/css/main.css')).toContain('@import "./print.css";')
    expect(read('app/layouts/default.vue')).toContain('<header class="rmm-noprint')
    expect(read('app/components/SidebarDrawer.vue')).toContain('class="rmm-noprint rmm-side')
  })

  it('le thème sombre ne vaut qu’à l’écran', () => {
    expect(read('app/assets/css/main.css')).toMatch(/@media not print \{\n\/\*[^\n]*\*\/\n\.dark \{/)
  })
})
