<script setup lang="ts">
// Étiquettes d'un appareil dans une liste (#458) : les premières, puis le nombre des autres, dites au survol
// et aux lecteurs d'écran.
const props = withDefaults(defineProps<{ tags?: readonly string[]; max?: number }>(), { tags: () => [], max: 3 })
const shown = computed(() => props.tags.slice(0, props.max))
const hidden = computed(() => props.tags.slice(props.max))
</script>

<template>
  <ul v-if="tags.length" class="m-0 p-0 list-none flex flex-wrap gap-1 min-w-0" :aria-label="$t('devices.tags.label')" data-test="tag-list">
    <li v-for="tag in shown" :key="tag" class="max-w-full min-w-0 px-2 rounded-full bg-(--surface-2) text-small text-(--text-2) truncate" :title="tag">{{ tag }}</li>
    <li v-if="hidden.length" class="px-2 rounded-full bg-(--surface-2) text-small text-(--text-2)" :title="hidden.join(', ')">
      <span aria-hidden="true">+{{ hidden.length }}</span><span class="sr-only">{{ hidden.join(', ') }}</span>
    </li>
  </ul>
</template>
