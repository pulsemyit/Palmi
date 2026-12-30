// Gestes d'une tâche planifiée (#460), partagés par la liste et la fiche : suspendre et reprendre par
// leurs routes, qui n'écrivent que l'activation (la modification d'un autre membre est gardée).
import type { Schemas } from '@rmm/api-client'

import { apiErrorCode, apiErrorKey } from '~/utils/api-errors'

type Task = Schemas['ScheduledTaskDto']

export function useScheduledTaskActions(changed: (task: Task) => unknown) {
  const { t } = useI18n()
  const api = useRmmClient()
  const toast = useToast()
  const pending = ref(false)

  async function setEnabled(task: Task, enabled: boolean) {
    if (pending.value) return
    pending.value = true
    const failed = (error: unknown) => {
      const code = apiErrorCode(error)
      const key = enabled && code === 'invalid' ? 'scheduledTasks.resumeRefused' : enabled && code === 'not_found' ? 'scheduledTasks.resumeMissing' : apiErrorKey(error)
      toast.add({ title: t(enabled ? 'scheduledTasks.resumeError' : 'scheduledTasks.suspendError', { name: task.name }), description: t(key), color: 'error' })
    }
    try {
      const options = { params: { path: { id: task.id } } }
      const { data, error } = enabled ? await api.POST('/scheduled-tasks/{id}/resume', options) : await api.POST('/scheduled-tasks/{id}/suspend', options)
      if (error || !data) {
        failed(error)
        return
      }
      toast.add({ title: t(enabled ? 'scheduledTasks.resumed' : 'scheduledTasks.suspended', { name: data.name }), icon: 'i-material-symbols-check-circle-outline-rounded' })
      await changed(data)
    } catch (e) {
      failed(e)
    } finally {
      pending.value = false
    }
  }

  return { pending, suspend: (task: Task) => setEnabled(task, false), resume: (task: Task) => setEnabled(task, true) }
}
