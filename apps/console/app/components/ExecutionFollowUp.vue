<script setup lang="ts">
// Suites d'une exécution (#455), sur son détail : « Relancer… » une fois terminée (appareils en échec,
// non exécutés ou tous, vers le formulaire de lancement prérempli : rien ne part d'ici) et « Exporter
// les résultats (CSV) », qui porte sur tous les appareils.
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import RmmIcon from '~/components/RmmIcon.vue'
import RmmModal from '~/components/RmmModal.vue'
import { useCapabilities } from '~/composables/useCapabilities'
import { notRunBecauseOffline } from '~/utils/deployment-events'
import { saveBlob } from '~/utils/event-log-query'
import { exportCsv, loadExportRows } from '~/utils/execution-export'
import { inScope, isGone, RERUN_SCOPES, rerunLink, type RerunScope, SNAPSHOT_MAX_RESULTS } from '~/utils/execution-rerun'
import type { MachineRun } from '~/utils/execution-state'
import { useRmmClient } from '~/utils/rmm-client'

const props = defineProps<{ executionId: string; runs: MachineRun[]; settled: boolean }>()
const emit = defineEmits<{ rerun: [to: string] }>()

const { t } = useI18n()
const client = useRmmClient()
const { has } = useCapabilities()

const open = ref(false)
const scope = ref<RerunScope>('failed')
const exporting = ref(false)
const exportError = ref(false)

const counts = computed(() => {
  const present = props.runs.filter((r) => !isGone(r))
  return Object.fromEntries(RERUN_SCOPES.map((s) => [s, present.filter((r) => inScope(s, r.status, r.exitCode)).length])) as Record<RerunScope, number>
})
const gone = computed(() => props.runs.filter(isGone).length)
// L'écran ne suit que les premiers appareils : au-delà, les comptes sont partiels et aucun choix n'est fermé.
const partial = computed(() => props.runs.length >= SNAPSHOT_MAX_RESULTS)
const choosable = (s: RerunScope) => partial.value || counts.value[s] > 0

function choose() {
  scope.value = RERUN_SCOPES.find((s) => counts.value[s] > 0) ?? 'all'
  open.value = true
}

function prepare() {
  if (!choosable(scope.value)) return
  open.value = false
  emit('rerun', rerunLink(props.executionId, scope.value))
}

async function download() {
  if (exporting.value) return
  exporting.value = true
  exportError.value = false
  try {
    const rows = await loadExportRows(client, props.executionId)
    if (!rows) {
      exportError.value = true
      return
    }
    const csv = exportCsv(rows, {
      header: ['device', 'status', 'exitCode', 'duration', 'started', 'finished', 'truncated', 'stdout', 'stderr'].map((k) => t(`executions.export.columns.${k}`)),
      device: (r) => {
        const name = r.hostname ?? r.machine_id
        return r.machine_deleted ? t('executions.export.deleted', { name }) : name
      },
      // « Terminé » avec un code non nul est un échec, comme à l'écran.
      status: (r) => {
        if (r.status === 'completed' && r.exit_code !== 0) return t('executions.export.completedWithError')
        // Non exécuté pour une autre cause que l'absence de l'appareil : même libellé que la pastille.
        if (r.status === 'offline' && !notRunBecauseOffline(r.failure_reason)) return t('executions.notRun')
        return t(`executions.status.${r.status}`)
      },
      truncated: { no: t('executions.export.truncated.no'), agent: t('executions.export.truncated.agent'), export: t('executions.export.truncated.export') },
    })
    saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), t('executions.export.filename', { id: props.executionId.slice(0, 8) }))
  } catch {
    exportError.value = true
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <div class="flex items-center gap-2 flex-wrap">
    <button v-if="settled && runs.length && has('run_commands')" type="button" class="rmm-btn" data-test="rerun" @click="choose">
      <RmmIcon name="sync" :size="18" />{{ t('executions.rerun.action') }}
    </button>
    <button v-if="runs.length" type="button" class="rmm-btn" :disabled="exporting" data-test="export-results" @click="download">
      <RmmIcon name="download" :size="18" />{{ exporting ? t('executions.export.pending') : t('executions.export.action') }}
    </button>
    <p v-if="exportError" class="m-0 w-full text-ui text-(--err)" role="alert" data-test="export-error">{{ t('executions.export.error') }}</p>
    <RmmModal v-model:open="open" icon="sync" :title="t('executions.rerun.title')" :description="t('executions.rerun.description')" :primary-label="t('executions.rerun.prepare')" :primary-disabled="!choosable(scope)" width="480px" @primary="prepare">
      <fieldset class="m-0 p-0 border-0 flex flex-col gap-1" data-test="rerun-scopes">
        <legend class="sr-only">{{ t('executions.rerun.title') }}</legend>
        <label v-for="s in RERUN_SCOPES" :key="s" class="flex items-center gap-3 min-h-11 text-ui" :class="choosable(s) ? 'cursor-pointer' : 'opacity-60'">
          <input v-model="scope" type="radio" name="rerun-scope" :value="s" class="size-[18px] accent-(--accent)" :disabled="!choosable(s)" :data-scope="s">
          {{ t(`executions.rerun.scopes.${s}`, { n: counts[s] }) }}
        </label>
      </fieldset>
      <p v-if="partial" class="m-0 text-ui text-(--text-2)" data-test="rerun-scope-partial">{{ t('executions.rerun.partial', { n: runs.length }) }}</p>
      <p v-if="gone" class="m-0 text-ui text-(--warn)" data-test="rerun-scope-gone">{{ t('executions.rerun.goneCount', { count: gone }, gone) }}</p>
    </RmmModal>
  </div>
</template>
