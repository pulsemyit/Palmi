<script setup lang="ts">
// Section du « Rapport du parc » (#553) : chargement, refus et échec sont écrits à sa place, à l'écran
// comme à l'impression ; le contenu n'est rendu que lu.
import type { SectionState } from '~/utils/fleet-report'

defineProps<{ title: string, name: string, state: SectionState<unknown> }>()
const emit = defineEmits<{ retry: [] }>()
</script>

<template>
  <section class="rmm-card p-5 flex flex-col gap-3" :data-test="`section-${name}`">
    <h2 class="rmm-h2">{{ title }}</h2>
    <p v-if="state.status === 'loading'" class="m-0 text-(--text-3)">{{ $t('common.loading') }}</p>
    <p v-else-if="state.status === 'forbidden'" class="m-0 text-(--text-2)" data-test="section-forbidden">{{ $t('fleetReport.forbidden') }}</p>
    <ErrorState v-else-if="state.status === 'error'" compact :title="$t('fleetReport.failed')" :detail="$t(state.errorKey)" data-test="section-error" @retry="emit('retry')" />
    <slot v-else />
  </section>
</template>
