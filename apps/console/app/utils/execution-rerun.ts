// Relance d'une exécution terminée (#455). La sélection ne passe pas par l'adresse (jusqu'à 1 000
// identifiants la tronqueraient) : l'adresse ne porte que l'exécution d'origine et le périmètre, le
// formulaire de lancement relit les résultats et en déduit les appareils.

import type { RmmApiClient, Schemas } from '@rmm/api-client'

import { type ResultStatus, resultOutcome } from '~/utils/execution-state'
import { errorCode } from '~/utils/rmm-client'
import { followExecution } from '~/utils/sse'

export const RERUN_SCOPES = ['failed', 'notRun', 'all'] as const
export type RerunScope = (typeof RERUN_SCOPES)[number]

export interface Rerun {
  executionId: string
  scope: RerunScope
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Lien vers le lancement prérempli d'après une exécution. */
export function rerunLink(executionId: string, scope: RerunScope): string {
  return `/executions/new?${new URLSearchParams({ rerun: executionId, scope })}`
}

/** Paramètres `?rerun=&scope=` de la page de lancement, ou `null` s'ils sont absents ou illisibles. */
export function parseRerun(query: Record<string, unknown>): Rerun | null {
  const { rerun, scope } = query
  if (typeof rerun !== 'string' || !UUID.test(rerun)) return null
  if (!RERUN_SCOPES.includes(scope as RerunScope)) return null
  return { executionId: rerun.toLowerCase(), scope: scope as RerunScope }
}

/** « Non exécutés » : hors ligne (ou rattrapage échu) et annulés ; un échec a, lui, exécuté le script. */
export function inScope(scope: RerunScope, status: ResultStatus, exitCode: number | null | undefined): boolean {
  if (scope === 'all') return true
  const outcome = resultOutcome(status, exitCode)
  return scope === 'failed' ? outcome === 'failed' : outcome === 'offline' || outcome === 'cancelled'
}

/**
 * La fenêtre est-elle ouverte à `now` ? Pendant une ouverture, `next_opening_at` en est le début (calcul du
 * serveur, celui de « Lancer maintenant ») ; sinon il désigne une ouverture à venir.
 */
export function windowIsOpen(window: Pick<Schemas['MaintenanceWindowDto'], 'next_opening_at' | 'duration_minutes'>, now: number): boolean {
  const start = window.next_opening_at ? Date.parse(window.next_opening_at) : Number.NaN
  return start <= now && now < start + window.duration_minutes * 60_000
}

/** L'ouverture connue est passée : `next_opening_at` ne dit plus rien de la suivante, la fenêtre est à relire. */
export function openingHasEnded(window: Pick<Schemas['MaintenanceWindowDto'], 'next_opening_at' | 'duration_minutes'>, now: number): boolean {
  return !!window.next_opening_at && now >= Date.parse(window.next_opening_at) + window.duration_minutes * 60_000
}

/** Fenêtre de maintenance d'une tâche planifiée ; `null` : aucune (ou tâche supprimée), `'unread'` : non lue. */
export async function loadTaskWindow(client: RmmApiClient, taskId: string): Promise<Schemas['MaintenanceWindowDto'] | 'unread' | null> {
  try {
    const { data: task, error } = await client.GET('/scheduled-tasks/{id}', { params: { path: { id: taskId } } })
    if (!task) return errorCode(error) === 'not_found' ? null : 'unread'
    if (!task.maintenance_window_id) return null
    const { data } = await client.GET('/maintenance-windows/{id}', { params: { path: { id: task.maintenance_window_id } } })
    return data ?? 'unread'
  } catch {
    return 'unread'
  }
}

/** Retiré du parc, ou passé dans une autre organisation (le serveur ne rend alors plus son nom). */
export function isGone(device: { machineDeleted: boolean; hostname: string | null | undefined }): boolean {
  return device.machineDeleted || !device.hostname
}

/**
 * Lignes que l'instantané du suivi porte au plus (`MAX_MACHINES_PER_JOB` du serveur). Un passage planifié
 * sur un groupe peut viser davantage d'appareils (#463).
 */
export const SNAPSHOT_MAX_RESULTS = 1_000

/**
 * Résultats de tous les appareils d'une exécution. L'instantané du suivi en direct les porte en une
 * requête (sorties bornées en volume par le serveur), et le flux est abandonné dès qu'il est reçu. S'il
 * est plein, il peut en manquer : tout est alors relu page par page, sinon la sélection serait tronquée.
 */
export async function loadResultStates(client: RmmApiClient, executionId: string, retryDelaysMs?: number[]): Promise<Schemas['ExecutionResultDto'][] | null> {
  const controller = new AbortController()
  let snapshot: Schemas['ExecutionResultDto'][] | null = null
  await followExecution(
    client,
    executionId,
    (event) => {
      if (event.type !== 'snapshot') return
      snapshot = event.results
      controller.abort()
    },
    { signal: controller.signal, retryDelaysMs },
  )
  const results = snapshot as Schemas['ExecutionResultDto'][] | null
  return results && results.length >= SNAPSHOT_MAX_RESULTS ? loadAllResults(client, executionId) : results
}

/** Tous les résultats, page par page, ou `null` si une page manque. */
export async function loadAllResults(client: RmmApiClient, executionId: string): Promise<Schemas['ExecutionResultDto'][] | null> {
  const results: Schemas['ExecutionResultDto'][] = []
  let offset = 0
  for (;;) {
    const { data } = await client.GET('/executions/{id}/results', { params: { path: { id: executionId }, query: { limit: 200, offset } } })
    if (!data) return null
    // Les sorties ne servent pas à la relance : elles ne sont pas gardées.
    results.push(...data.items.map((r) => ({ ...r, stdout: '', stderr: '' })))
    if (data.next_offset === undefined || data.next_offset === null) return results
    if (data.next_offset <= offset) return null
    offset = data.next_offset
  }
}

/** Pages de `GET /machines` lues au plus (200 appareils chacune). */
const MAX_MACHINE_PAGES = 250

/**
 * Appareils d'une liste d'identifiants encore présents dans le parc de l'organisation, désactivés
 * compris (ils seront signalés hors ligne). `null` si la liste ne peut pas être lue en entier : mieux
 * vaut ne rien présélectionner qu'une sélection tronquée.
 */
export async function loadParkMachines(client: RmmApiClient, ids: readonly string[]): Promise<Schemas['MachineDto'][] | null> {
  const wanted = new Set(ids)
  const found = new Map<string, Schemas['MachineDto']>()
  let offset = 0
  for (let page = 0; page < MAX_MACHINE_PAGES && found.size < wanted.size; page++) {
    const { data } = await client.GET('/machines', { params: { query: { include_disabled: true, limit: 200, offset } } })
    if (!data) return null
    for (const machine of data.items) if (wanted.has(machine.id)) found.set(machine.id, machine)
    if (data.next_offset === null || data.next_offset === undefined) return ids.flatMap((id) => found.get(id) ?? [])
    offset = data.next_offset
  }
  return found.size === wanted.size ? ids.flatMap((id) => found.get(id) ?? []) : null
}

/**
 * La bibliothèque diffère-t-elle de ce qui a été exécuté ? Interpréteur, texte, noms des paramètres et
 * caractère secret. Les valeurs par défaut ne comptent pas : la relance reprend les valeurs exécutées.
 */
export function libraryDiffers(
  executed: Pick<Schemas['ExecutionDto'], 'script' | 'shell' | 'parameters'>,
  script: Pick<Schemas['ScriptDto'], 'body' | 'shell' | 'parameters'>,
): boolean {
  if (script.body !== executed.script || script.shell !== executed.shell) return true
  const declared = new Map((script.parameters ?? []).map((p) => [p.name, p.secret ?? false]))
  const used = executed.parameters ?? []
  if (declared.size !== used.length) return true
  // Un paramètre passé secret à l'exécution sans l'être dans la bibliothèque reste compatible : le
  // formulaire le garde secret.
  return used.some((p) => !declared.has(p.name) || (declared.get(p.name)! && !p.secret))
}
