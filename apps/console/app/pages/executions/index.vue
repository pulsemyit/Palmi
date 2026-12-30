<script setup lang="ts">
// Exécutions de scripts (lot 2) : historique de l'organisation ; « Nouvelle exécution » ouvre le
// formulaire de lancement, chaque ligne le détail (sortie, code de retour, durée par machine).
import ExecutionHistory from '~/components/ExecutionHistory.vue'
import ExecutionsTabs from '~/components/ExecutionsTabs.vue'
import { useCapabilities } from '~/composables/useCapabilities'

const { t } = useI18n()
const { has } = useCapabilities()

useBreadcrumbs(['nav.executions'])
useHead({ title: () => t('executions.title') })

const authorName = await useExecutionAuthor()
</script>

<template>
  <div class="flex flex-col gap-6">
    <div class="rmm-page-head" data-test="page-head">
      <div class="flex flex-col gap-1.5">
        <h1 class="rmm-h1">{{ $t('executions.title') }}</h1>
        <p class="m-0 text-(--text-2)">{{ $t('executions.subtitle') }}</p>
      </div>
      <NuxtLink v-if="has('run_commands')" to="/executions/new" class="rmm-btn rmm-btn--primary no-underline hover:no-underline">
        <RmmIcon name="play-arrow" :size="18" />{{ $t('executions.new') }}
      </NuxtLink>
    </div>
    <ExecutionsTabs active="history" />
    <ExecutionHistory :author-name="authorName" />
  </div>
</template>
