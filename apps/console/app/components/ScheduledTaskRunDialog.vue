<script setup lang="ts">
// « Lancer maintenant » (#460) : confirmation, puis le détail de l'exécution créée. Le serveur garantit
// qu'une double demande ne crée qu'un passage ; hors fenêtre de maintenance, la boîte dit la prochaine
// ouverture et reste ouverte.
import type { Schemas } from '@rmm/api-client'

import { apiErrorKey } from '~/utils/api-errors'
import { formatInZone } from '~/utils/packages'

type Task = Schemas['ScheduledTaskDto']

/** Tâche à lancer ; `null` : boîte fermée. */
const task = defineModel<Task | null>('task', { default: null })

const { t, locale } = useI18n()
const api = useRmmClient()
const toast = useToast()

const open = computed({ get: () => task.value !== null, set: (v) => { if (!v) task.value = null } })
const pending = ref(false)
const errorText = ref<string | null>(null)
watch(task, () => { errorText.value = null })

function refusal(error: unknown, timeZone: string): string {
  const { code, next_opening_at: next } = (error ?? {}) as { code?: string; next_opening_at?: string | null }
  if (code === 'window_closed') {
    return next ? t('scheduledTasks.runErrors.windowClosed', { date: formatInZone(next, timeZone, locale.value) }) : t('scheduledTasks.runErrors.windowClosedUnknown')
  }
  if (code === 'no_active_machine') return t('scheduledTasks.runErrors.noActiveMachine')
  if (code === 'script_not_schedulable') return t('scheduledTasks.runErrors.notSchedulable')
  return t(apiErrorKey(error))
}

async function run() {
  const current = task.value
  if (!current || pending.value) return
  pending.value = true
  errorText.value = null
  try {
    const { data, error } = await api.POST('/scheduled-tasks/{id}/run', { params: { path: { id: current.id } } })
    if (error || !data) {
      errorText.value = refusal(error, current.timezone)
      return
    }
    toast.add({ title: t(data.created ? 'scheduledTasks.runStarted' : 'scheduledTasks.runRecent', { name: current.name }), icon: 'i-material-symbols-check-circle-outline-rounded' })
    task.value = null
    await navigateTo(`/executions/${data.execution_id}`)
  } catch (e) {
    errorText.value = t(apiErrorKey(e))
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <RmmModal
    v-model:open="open"
    icon="play-arrow"
    width="480px"
    :title="$t('scheduledTasks.runTitle', { name: task?.name ?? '' })"
    :description="$t('scheduledTasks.runDescription')"
    :primary-label="$t('scheduledTasks.run')"
    :primary-disabled="pending"
    @primary="run"
  >
    <p class="m-0 text-ui text-(--text-2)">{{ $t('scheduledTasks.runNote') }}</p>
    <FormError :message="errorText" />
  </RmmModal>
</template>
