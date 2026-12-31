<script setup lang="ts">
// Pied de liste paginée : total, page courante, précédent et suivant.
const props = defineProps<{ page: number, total: number, pageSize: number, label: string }>()
const emit = defineEmits<{ go: [page: number] }>()
const count = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))
</script>

<template>
  <div class="flex items-center justify-between gap-4 text-(--text-2) text-ui">
    <span data-test="page-label">{{ label }}</span>
    <div class="flex items-center gap-2">
      <button type="button" class="rmm-icon-btn grid place-items-center rounded-(--radius-sm) border border-(--border) bg-(--surface) cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed" :disabled="page <= 1" :title="$t('parc.previous')" :aria-label="$t('parc.previous')" data-test="previous-page" @click="emit('go', page - 1)"><RmmIcon name="chevron-left" :size="18" /></button>
      <span class="font-mono text-small min-w-14 text-center">{{ page }} / {{ count }}</span>
      <button type="button" class="rmm-icon-btn grid place-items-center rounded-(--radius-sm) border border-(--border) bg-(--surface) cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed" :disabled="page >= count" :title="$t('parc.next')" :aria-label="$t('parc.next')" data-test="next-page" @click="emit('go', page + 1)"><RmmIcon name="chevron-right" :size="18" /></button>
    </div>
  </div>
</template>
