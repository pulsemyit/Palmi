<script setup lang="ts">
// Nouvelle tâche planifiée (issue #98) ; à l'enregistrement, le détail s'ouvre avec le prochain passage.
// Largeur `max-w-read` (1 080 px) et non `max-w-form` : le formulaire contient le tableau des postes
// (MachinePicker), arbitrage du brandbook (#122, #133).
// `?from=<id>` : duplication d'une tâche (#460).
import type { Schemas } from '@rmm/api-client'

import { apiErrorKey } from '~/utils/api-errors'

const { t } = useI18n()
const toast = useToast()
const { can, status: meStatus } = useRmmMe()

const route = useRoute()
const api = useRmmClient()

const from = typeof route.query.from === 'string' ? route.query.from : ''
const template = ref<Schemas['ScheduledTaskDto'] | null>(null)
const errorText = ref<string | null>(null)
const title = computed(() => (from ? 'scheduledTasks.duplicateTitle' : 'scheduledTasks.new'))

useBreadcrumbs(['nav.executions', 'scheduledTasks.title', from ? 'scheduledTasks.duplicate' : 'scheduledTasks.new'])
useHead({ title: () => t(title.value) })

async function load() {
  if (!from) return
  errorText.value = null
  try {
    const { data, error } = await api.GET('/scheduled-tasks/{id}', { params: { path: { id: from } } })
    if (error || !data) errorText.value = t(apiErrorKey(error))
    else template.value = data
  } catch (e) {
    errorText.value = t(apiErrorKey(e))
  }
}
onMounted(load)

async function onSaved(task: Schemas['ScheduledTaskDto']) {
  toast.add({ title: t('scheduledTasks.created', { name: task.name }), icon: 'i-material-symbols-check-circle-outline-rounded' })
  await navigateTo(`/scheduled-tasks/${task.id}`)
}
</script>

<template>
  <div class="flex flex-col gap-6 max-w-read">
    <BackButton to="/scheduled-tasks" />
    <div class="flex items-start gap-3.5">
      <span class="size-10 shrink-0 grid place-items-center rounded-(--radius-sm) bg-(--accent-soft) text-(--accent-strong)"><RmmIcon name="event-repeat" :size="22" /></span>
      <div class="flex flex-col gap-1.5">
        <h1 class="rmm-h1">{{ $t(title) }}</h1>
        <p class="m-0 text-(--text-2)">{{ $t(from ? 'scheduledTasks.duplicateHelp' : 'scheduledTasks.form.subtitle') }}</p>
      </div>
    </div>
    <div v-if="meStatus === 'success' && !can('run_commands')" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="forbidden">{{ $t('executions.launch.notAllowed') }}</div>
    <ErrorState v-else-if="errorText" card :title="$t('scheduledTasks.duplicateError')" :detail="errorText" data-test="load-error" @retry="load" />
    <div v-else-if="from && !template" class="px-5 py-10 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
    <ScheduledTaskForm v-else :template="template" @saved="onSaved" />
  </div>
</template>
