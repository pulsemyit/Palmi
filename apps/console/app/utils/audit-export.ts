// Export CSV du journal d'audit (`POST /audit/export`) : mêmes filtres que la liste, et les mots de
// l'écran envoyés au serveur, qui ne lit ni les traductions ni les noms des membres (ADR 0031).
import type { Schemas } from '@rmm/api-client'

import { AUDIT_OUTCOMES, AUDIT_TARGET_KINDS, toAuditApiQuery, type AuditFilters } from './audit-query'

/** Limite annoncée à l'écran ; celle du serveur (`ApiConfig::audit_export_max_records`). */
export const AUDIT_EXPORT_MAX = 50_000

/** Colonnes du fichier, dans l'ordre du serveur. */
export const AUDIT_EXPORT_COLUMNS = ['date', 'actor', 'actorId', 'action', 'code', 'targetKind', 'target', 'targetId', 'outcome', 'ip', 'details'] as const

/** Filtres affichés, sur toutes les pages. */
export function toAuditExportQuery(filters: AuditFilters) {
  const { limit: _limit, offset: _offset, ...query } = toAuditApiQuery(filters)
  return query
}

export interface AuditExportWords {
  t: (key: string) => string
  te: (key: string) => boolean
  tm: (key: string) => unknown
}

/** Libellés de toutes les actions connues, par code (`machine.disable`). */
function actionLabels({ t, te, tm }: AuditExportWords): Record<string, string> {
  const labels: Record<string, string> = {}
  const walk = (prefix: string, node: unknown) => {
    if (typeof node !== 'object' || node === null) return
    for (const [name, child] of Object.entries(node)) {
      const code = prefix ? `${prefix}.${name}` : name
      const key = `audit.actions.${code}`
      if (te(key)) labels[code] = t(key)
      else walk(code, child)
    }
  }
  walk('', tm('audit.actions'))
  return labels
}

/** Bornes du serveur (`LABEL_LIMITS`, routes/audit.rs), longueurs en caractères Unicode. */
export const AUDIT_LABEL_LIMITS = { entries: 10_000, keyChars: 128, labelChars: 256 } as const
/** Part des membres dans le corps de la requête, que l'API borne à 2 Mio. */
const ACTORS_MAX_BYTES = 1.5 * 1024 * 1024

/**
 * Noms des membres, dans les bornes du serveur : un nom trop long est abrégé ; un membre en trop est
 * omis, le fichier porte alors son identifiant.
 */
function boundedActors(actors: Record<string, string>): Record<string, string> {
  const encoder = new TextEncoder()
  const kept: [string, string][] = []
  let bytes = 0
  for (const [id, name] of Object.entries(actors)) {
    if ([...id].length > AUDIT_LABEL_LIMITS.keyChars) continue
    const chars = [...name]
    const label = chars.length > AUDIT_LABEL_LIMITS.labelChars ? `${chars.slice(0, AUDIT_LABEL_LIMITS.labelChars - 1).join('')}…` : name
    bytes += encoder.encode(JSON.stringify({ [id]: label })).length
    if (kept.length >= AUDIT_LABEL_LIMITS.entries || bytes > ACTORS_MAX_BYTES) break
    kept.push([id, label])
  }
  return Object.fromEntries(kept)
}

export function auditExportLabels(words: AuditExportWords, actors: Record<string, string>): Schemas['AuditExportLabelsDto'] {
  const { t, te } = words
  return {
    columns: AUDIT_EXPORT_COLUMNS.map((c) => t(`audit.export.columns.${c}`)),
    actions: actionLabels(words),
    actors: boundedActors(actors),
    actor_kinds: { system: t('audit.actorKind.system'), agent: t('audit.actorKind.agent') },
    target_kinds: Object.fromEntries(AUDIT_TARGET_KINDS.filter((k) => te(`audit.targetKind.${k}`)).map((k) => [k, t(`audit.targetKind.${k}`)])),
    outcomes: Object.fromEntries(AUDIT_OUTCOMES.map((o) => [o, t(`audit.outcome.${o}`)])),
  }
}

/** Refus propres à l'export (`audit.export.errors.*`) ; les autres codes suivent `apiErrorKey`. */
const EXPORT_ERRORS = ['invalid', 'export_too_many_records', 'export_too_large', 'export_in_progress', 'exports_busy', 'export_timeout']

export function auditExportErrorKey(error: unknown): string | null {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' && EXPORT_ERRORS.includes(code) ? `audit.export.errors.${code}` : null
}
