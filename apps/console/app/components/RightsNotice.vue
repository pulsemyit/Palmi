<script setup lang="ts">
// Droits non lus : une panne se retente et ne dit rien du rôle ; un refus du serveur (organisation fermée, adresse
// refusée, rôle inconnu) dit son motif, sans « Réessayer », sauf session expirée : relire reprend un jeton.
import { useI18n } from 'vue-i18n'

import ErrorState from '~/components/ErrorState.vue'
import type { RightsFailure } from '~/utils/rights-failure'

defineProps<{ failure: RightsFailure | null }>()
const emit = defineEmits<{ retry: [] }>()
const { t } = useI18n()
</script>

<template>
  <ErrorState v-if="failure && !failure.outage && failure.retryable" card compact :title="t('rights.refused')" :detail="failure.reasonKey ? t(failure.reasonKey) : null" data-test="rights-refused" @retry="emit('retry')" />
  <div v-else-if="failure && !failure.outage" role="alert" class="rmm-card px-5 py-8 flex flex-col gap-1 text-center text-(--text-2)" data-test="rights-refused">
    <p class="m-0 font-semibold text-(--text)">{{ t('rights.refused') }}</p>
    <p v-if="failure.reasonKey" class="m-0 text-ui">{{ t(failure.reasonKey) }}</p>
  </div>
  <ErrorState v-else card compact :title="t('rights.unreadable')" :detail="t('rights.unreadableDetail')" data-test="rights-unreadable" @retry="emit('retry')" />
</template>
