// Export CSV des résultats d'une exécution (#455) : tous les appareils, lus page par page de
// `GET /executions/{id}/results` (mêmes droits et même cloisonnement que l'écran), cellules protégées
// contre les formules (`toCsv`).

import type { RmmApiClient, Schemas } from '@rmm/api-client'

import { toCsv } from '~/utils/device-query'

/**
 * Sortie gardée au plus par cellule, en caractères : un tableur refuse au-delà de 32 767 (la marge
 * couvre les apostrophes ajoutées contre les formules), et l'export reste borné en mémoire.
 */
export const MAX_CELL_CHARS = 32_000

export interface ExportRow {
  result: Schemas['ExecutionResultDto']
  /** La sortie ou les erreurs ont été coupées pour tenir dans une cellule. */
  cut: boolean
}

function cut(text: string): string {
  if (text.length <= MAX_CELL_CHARS) return text
  // Jamais entre les deux moitiés d'un caractère hors du plan de base.
  const last = text.charCodeAt(MAX_CELL_CHARS - 1)
  return text.slice(0, last >= 0xD800 && last <= 0xDBFF ? MAX_CELL_CHARS - 1 : MAX_CELL_CHARS)
}

/** Tous les résultats, ou `null` si une page manque : pas de fichier partiel. */
export async function loadExportRows(client: RmmApiClient, executionId: string): Promise<ExportRow[] | null> {
  const rows: ExportRow[] = []
  let offset = 0
  for (;;) {
    const { data } = await client.GET('/executions/{id}/results', { params: { path: { id: executionId }, query: { limit: 200, offset } } })
    if (!data) return null
    for (const result of data.items) {
      const stdout = cut(result.stdout)
      const stderr = cut(result.stderr)
      rows.push({ result: { ...result, stdout, stderr }, cut: stdout.length < result.stdout.length || stderr.length < result.stderr.length })
    }
    if (data.next_offset === undefined || data.next_offset === null) return rows
    if (data.next_offset <= offset) return null
    offset = data.next_offset
  }
}

export interface ExportLabels {
  /** En-têtes, dans l'ordre des colonnes de [`exportCsv`]. */
  header: string[]
  status: (result: Schemas['ExecutionResultDto']) => string
  device: (result: Schemas['ExecutionResultDto']) => string
  truncated: { no: string; agent: string; export: string }
}

/** Fichier CSV (avec indicateur UTF-8 pour les tableurs). */
export function exportCsv(rows: readonly ExportRow[], labels: ExportLabels): string {
  const lines = rows.map(({ result, cut: exportCut }) => [
    labels.device(result),
    labels.status(result),
    result.exit_code,
    result.duration_ms,
    result.started_at,
    result.finished_at,
    exportCut ? labels.truncated.export : result.output_truncated ? labels.truncated.agent : labels.truncated.no,
    result.stdout,
    result.stderr,
  ])
  return `\uFEFF${toCsv([labels.header, ...lines])}`
}
