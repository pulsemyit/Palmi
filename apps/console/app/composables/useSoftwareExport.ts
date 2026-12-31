// Export CSV du catalogue et du détail d'un logiciel (#451), depuis le menu « ⋯ ».
import type { paths } from '@rmm/api-client'

import { useMachineGroups } from '~/composables/useMachineGroups'
import { apiErrorKey } from '~/utils/api-errors'
import { fleetSoftwareCsv } from '~/utils/fleet-software'

type ExportQuery = NonNullable<paths['/software/export']['get']['parameters']['query']>

export function useSoftwareExport() {
  const { t } = useI18n()
  const api = useRmmClient()
  const toast = useToast()
  const { groupName } = useMachineGroups()
  const exporting = ref(false)

  async function exportCsv(query: ExportQuery) {
    exporting.value = true
    try {
      const { data, error, response } = await api.GET('/software/export', { params: { query } })
      if (error || !data) {
        // Le seul refus propre à l'export : trop de lignes (400), rien n'est tronqué.
        toast.add({ title: response.status === 400 ? t('fleetSoftware.exportTooLarge') : t(apiErrorKey(error)), color: 'error' })
        return
      }
      const header = ['software', 'publisher', 'version', 'device', 'group', 'inventoryAt'].map((k) => t(`fleetSoftware.csv.${k}`))
      const a = document.createElement('a')
      a.href = URL.createObjectURL(new Blob([`﻿${fleetSoftwareCsv(data.rows, { header, group: groupName })}`], { type: 'text/csv;charset=utf-8' }))
      a.download = t('fleetSoftware.csv.filename')
      a.click()
      URL.revokeObjectURL(a.href)
    } catch (e) {
      toast.add({ title: t(apiErrorKey(e)), color: 'error' })
    } finally {
      exporting.value = false
    }
  }

  return { exporting, exportCsv }
}
