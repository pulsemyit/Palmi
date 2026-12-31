<script setup lang="ts">
// Liste signée des versions d'agent certifiées (ADR 0049 § 7) : date de la liste en place, avertissement au-delà
// de 180 jours, et import par l'administrateur de l'instance. N'est rendue par le serveur que dans un profil
// d'instance. Le fichier part tel quel : le serveur vérifie sa signature et trace le refus.
import type { Schemas } from '@rmm/api-client'

import { MAX_CERTIFIED_LIST_BYTES, certificationErrorKey } from '~/utils/agent-updates'
import { formatDateTime } from '~/utils/parc-format'

defineProps<{ certification: Schemas['AgentCertificationDto']; canImport: boolean }>()
const emit = defineEmits<{ imported: [] }>()

const { t, locale } = useI18n()
const api = useRmmClient()
const toast = useToast()

const importing = ref(false)
const importError = ref<string | null>(null)

async function importList(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file || importing.value) return
  importing.value = true
  importError.value = null
  try {
    if (file.size > MAX_CERTIFIED_LIST_BYTES) {
      importError.value = t(certificationErrorKey({ code: 'certified_list_too_large' }))
      return
    }
    const text = await file.text()
    const { data, error } = await api.PUT('/agent-certification', { body: text as never, bodySerializer: () => text })
    if (error || !data) {
      importError.value = t(certificationErrorKey(error))
      return
    }
    toast.add({ title: t('agentUpdates.certification.imported', { number: data.list?.number ?? '' }), icon: 'i-material-symbols-check-circle-outline-rounded' })
    emit('imported')
  } catch (e) {
    importError.value = t(certificationErrorKey(e))
  } finally {
    importing.value = false
    // Le même fichier peut être choisi de nouveau.
    input.value = ''
  }
}
</script>

<template>
  <div class="rmm-card px-5 py-4 flex flex-col gap-3" data-test="certification">
    <div class="flex items-start justify-between gap-4 flex-wrap">
      <div class="flex flex-col gap-1 max-w-[760px]">
        <h3 class="m-0 font-medium">{{ $t('agentUpdates.certification.title') }}</h3>
        <p class="m-0 text-ui text-(--text-2)">{{ $t('agentUpdates.certification.help') }}</p>
        <p v-if="certification.list" class="m-0 text-ui" data-test="certification-issued">
          {{ $t('agentUpdates.certification.issued', { number: certification.list.number, date: formatDateTime(certification.list.issued_at, locale) }) }}
        </p>
        <p v-else-if="!certification.list_refused" class="m-0 text-ui" data-test="certification-none">{{ $t('agentUpdates.certification.none') }}</p>
        <p v-if="!certification.keys_available" class="m-0 text-ui" data-test="certification-no-keys">{{ $t('agentUpdates.certification.noKeys') }}</p>
      </div>
      <label v-if="canImport && certification.keys_available" class="rmm-btn cursor-pointer">
        <RmmIcon name="upload" :size="18" />{{ $t('agentUpdates.certification.import') }}
        <input type="file" accept=".json,application/json" class="sr-only" :disabled="importing" data-test="certification-file" @change="importList">
      </label>
    </div>
    <div v-if="certification.list_refused || certification.list?.stale" role="status" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" data-test="certification-warning">
      <RmmIcon name="warning" :size="18" class="text-(--warn)" />
      <span>{{ certification.list_refused ? $t('agentUpdates.certification.refused') : $t('agentUpdates.certification.stale') }}</span>
    </div>
    <FormError :message="importError" />
  </div>
</template>
