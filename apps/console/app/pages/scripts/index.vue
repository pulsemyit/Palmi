<script setup lang="ts">
// Bibliothèque de scripts (lot 2) ; « Lancer » ouvre le formulaire d'exécution avec le script choisi.
// La recherche et le filtre d'interpréteur vivent dans l'adresse (`?q=&shell=`, #454).
import type { Schemas } from '@rmm/api-client'

import ExecutionsTabs from '~/components/ExecutionsTabs.vue'
import ScriptLibrary from '~/components/ScriptLibrary.vue'
import { executionLink } from '~/utils/execution-route'
import { type ScriptFilters, parseScriptQuery, toScriptQuery } from '~/utils/script-library'

const { t } = useI18n()
useBreadcrumbs(['nav.executions', 'scripts.title'])
useHead({ title: () => t('scripts.title') })

const route = useRoute()
const router = useRouter()
const filters = computed(() => parseScriptQuery(route.query))
function filter(next: ScriptFilters) {
  void router.replace({ path: route.path, query: toScriptQuery(next) })
}

const library = ref<InstanceType<typeof ScriptLibrary> | null>(null)
// L'ancienne page reste montée tant que la suivante se charge : sans cet abandon, la recherche en
// attente partirait alors et annulerait le départ. La garde de départ passe avant les gardes globales,
// donc avant la vérification de session.
onBeforeRouteLeave(() => library.value?.cancelSearch())

async function run(script: Schemas['ScriptDto']) {
  await navigateTo(executionLink([], script.id))
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <div class="rmm-page-head" data-test="page-head">
      <div class="flex flex-col gap-1.5">
        <h1 class="rmm-h1">{{ $t('scripts.title') }}</h1>
        <p class="m-0 text-(--text-2)">{{ $t('scripts.subtitle') }}</p>
      </div>
      <!-- Bouton principal en haut à droite (#125) : il ouvre le formulaire de la bibliothèque. -->
      <div v-if="library?.canManage" class="flex gap-2 flex-wrap">
        <button type="button" class="rmm-btn" data-test="import-script" @click="library?.openImport()">
          <RmmIcon name="upload" :size="18" />{{ $t('scripts.import.action') }}
        </button>
        <button type="button" class="rmm-btn rmm-btn--primary" data-test="new-script" @click="library?.openNew()">
          <RmmIcon name="add" :size="18" />{{ $t('scripts.new') }}
        </button>
      </div>
    </div>
    <ExecutionsTabs active="library" />
    <ScriptLibrary ref="library" new-in-header :q="filters.q" :shell="filters.shell" @run="run" @filter="filter" />
  </div>
</template>
