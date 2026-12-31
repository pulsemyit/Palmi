// Activité d'un appareil (`GET /machines/{id}/activity`, issue #456) : filtres portés par l'URL de l'onglet,
// et présentation de chaque ligne (icône, libellé, couleur du résultat, lien vers le détail).
import type { Schemas } from '@rmm/api-client'
import type { LocationQuery, LocationQueryRaw } from 'vue-router'

import { parseAuditQuery, toAuditApiQuery, toAuditRouteQuery } from '~/utils/audit-query'
import { REBOOT_OS, rebootAnswer, type RebootOs } from '~/utils/reboot'

export type ActivityEntry = Schemas['ActivityEntryDto']
export type ActivityKind = Schemas['ActivityKindDto']
export type ActivityOutcome = Schemas['ActivityOutcomeDto']

export const ACTIVITY_KINDS: readonly ActivityKind[] = ['script', 'remote_control', 'terminal', 'file', 'package', 'patch', 'group', 'help_request']
/** Natures tirées du seul journal d'audit : l'API les refuse sans `view_audit`, l'écran ne les propose pas. */
export const JOURNAL_KINDS: readonly ActivityKind[] = ['remote_control', 'terminal', 'file', 'group']

export interface ActivityFilters {
  kind: ActivityKind | ''
  /** Jours `AAAA-MM-JJ` (fuseau du navigateur), bornes incluses. */
  since: string
  until: string
  offset: number
  limit: number
}

export function activityKinds(canViewAudit: boolean): readonly ActivityKind[] {
  return canViewAudit ? ACTIVITY_KINDS : ACTIVITY_KINDS.filter((k) => !JOURNAL_KINDS.includes(k))
}

/** Filtres de l'URL ; une nature que le rôle ne peut pas lire est ignorée. Dates et page : règles du journal. */
export function parseActivityQuery(query: LocationQuery, canViewAudit: boolean): ActivityFilters {
  const { since, until, offset, limit } = parseAuditQuery(query)
  const kind = activityKinds(canViewAudit).find((k) => k === query.kind) ?? ''
  return { kind, since, until, offset, limit }
}

export function toActivityRouteQuery(f: ActivityFilters): LocationQueryRaw {
  const query = toAuditRouteQuery({ ...parseAuditQuery({}), since: f.since, until: f.until, offset: f.offset })
  return f.kind ? { kind: f.kind, ...query } : query
}

export function toActivityApiQuery(f: ActivityFilters) {
  const { since, until, limit, offset } = toAuditApiQuery({ ...parseAuditQuery({}), since: f.since, until: f.until, offset: f.offset, limit: f.limit })
  return { ...(f.kind ? { kind: f.kind } : {}), ...(since ? { since } : {}), ...(until ? { until } : {}), limit, offset }
}

export const ACTIVITY_ICONS: Record<ActivityKind, string> = {
  script: 'code',
  remote_control: 'desktop-windows',
  terminal: 'terminal',
  file: 'folder',
  package: 'apps',
  patch: 'update',
  group: 'drive-file-move',
  help_request: 'help',
}

const OK = 'bg-(--ok-soft) text-(--ok)'
const WARN = 'bg-(--warn-soft) text-(--warn)'
const NEUTRAL = 'bg-(--surface-2) text-(--text-2)'
/** Ton de « Sans effet » ({@link activityNoEffectKey}). */
export const NO_EFFECT_TONE = NEUTRAL
export const ACTIVITY_TONE: Record<ActivityOutcome, string> = {
  pending: NEUTRAL,
  running: 'bg-(--accent-soft) text-(--accent-strong)',
  succeeded: OK,
  succeeded_reboot_required: OK,
  failed: 'bg-(--err-soft) text-(--err)',
  offline: WARN,
  cancelled: NEUTRAL,
  not_applicable: NEUTRAL,
  unfinished: NEUTRAL,
  open: WARN,
  closed: NEUTRAL,
}

/** Redémarrage demandé ou annulé, tel que la fiche l'écrit (#459) : reconnu par le serveur (limite : ADR 0050). */
const isReboot = (e: Pick<ActivityEntry, 'action'>) => e.action === 'reboot' || e.action === 'cancel_reboot'

/** Clé du titre d'une ligne : le geste s'il est connu, sinon la nature. */
export function activityTitleKey(e: Pick<ActivityEntry, 'kind' | 'action'>): string {
  if (e.action === 'join') return `devices.activity.join.${e.kind}`
  if (e.action) return `devices.activity.action.${e.action}`
  // Transfert dont le journal ne dit pas le sens : on ne l'affirme pas.
  return e.kind === 'file' ? 'devices.activity.transfer' : `devices.activity.kind.${e.kind}`
}

/** Libellé affiché ; le marqueur technique d'un redémarrage n'en est pas un. */
export function activityLabel(e: Pick<ActivityEntry, 'action' | 'label'>): string | null {
  return isReboot(e) ? null : (e.label ?? null)
}

/**
 * Redémarrage sans effet et non en échec : un autre était déjà prévu, ou il n'y avait rien à annuler. Même
 * lecture du code de retour que la fiche (`rebootAnswer`), mais des textes au passé : l'historique se lit après
 * coup, souvent par quelqu'un d'autre. `null` pour toute autre ligne.
 */
export function activityNoEffectKey(e: Pick<ActivityEntry, 'action' | 'outcome' | 'exit_code'>, os: string | null | undefined): string | null {
  if (!isReboot(e) || e.outcome !== 'failed' || e.exit_code == null || !os || !REBOOT_OS.includes(os)) return null
  const answer = rebootAnswer(e.action === 'reboot' ? 'reboot' : 'cancel', os as RebootOs, { status: 'completed', exit_code: e.exit_code })
  if (answer === 'already') return 'devices.activity.noEffectReason.already'
  return answer === 'nothing' ? 'devices.activity.noEffectReason.nothing' : null
}

/** Page du détail, avec la clé du lien ; `null` si l'activité n'en a pas. */
export function activityLink(e: Pick<ActivityEntry, 'execution_id' | 'deployment_id' | 'recording_id'>): { to: string; key: string } | null {
  if (e.execution_id) return { to: `/executions/${e.execution_id}`, key: 'devices.activity.openExecution' }
  if (e.deployment_id) return { to: `/deployments/${e.deployment_id}`, key: 'devices.activity.openDeployment' }
  if (e.recording_id) return { to: `/terminal-recordings/${e.recording_id}`, key: 'audit.replay' }
  return null
}
