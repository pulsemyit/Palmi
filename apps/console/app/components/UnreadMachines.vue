<script setup lang="ts">
// Appareils demandés que le formulaire n'a pas lus (voir useMachineSelection) : combien, lesquels, les
// relire ou les retirer. Un appareil qui n'est plus dans le parc est dit à part.
import { useI18n } from 'vue-i18n'

import ErrorState from '~/components/ErrorState.vue'
import RmmIcon from '~/components/RmmIcon.vue'

defineProps<{ unread: string[]; gone: number; fixed?: boolean; loading?: boolean; attempted?: boolean }>()
const emit = defineEmits<{ retry: []; remove: [id: string] }>()
const { t } = useI18n()
</script>

<template>
  <div v-if="loading" class="flex flex-col gap-1 text-small" role="status" data-test="selection-loading">
    <span class="text-(--text-2)">{{ t('common.loading') }}</span>
    <span v-if="attempted" class="text-(--err)">{{ t('executions.machines.waitForRead') }}</span>
  </div>
  <div v-if="unread.length" class="flex flex-col gap-2" data-test="unread-machines">
    <ErrorState card compact :title="t(fixed ? 'executions.machines.unreadFixed' : 'executions.machines.unread', { n: unread.length }, unread.length)" @retry="emit('retry')" />
    <div class="flex flex-wrap items-center gap-1.5">
      <span v-for="id in unread" :key="id" class="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-(--surface-2) text-ui font-mono" :class="{ 'pr-1!': !fixed }" :data-machine="id">
        {{ id.slice(0, 8) }}
        <button v-if="!fixed" type="button" class="rmm-touch size-5 grid place-items-center rounded-full bg-transparent text-(--text-2) cursor-pointer hover:bg-(--border)" :title="t('executions.machines.remove')" :aria-label="t('executions.machines.remove')" @click="emit('remove', id)">
          <RmmIcon name="close" :size="14" />
        </button>
      </span>
    </div>
  </div>
  <p v-if="gone" class="m-0 text-small text-(--warn)" role="status" data-test="gone-machines">{{ t('executions.machines.gone', { n: gone }, gone) }}</p>
</template>
