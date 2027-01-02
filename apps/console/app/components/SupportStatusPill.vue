<script setup lang="ts">
// État de support d'un système (#522) : toujours une icône et un mot, la date est affichée à côté.
// Jamais « à jour » : un système sans date connue le dit.
import type { SupportState } from '~/utils/windows-lifecycle'

const props = defineProps<{ state: SupportState }>()

const tone = computed(() => {
  switch (props.state) {
    case 'ended':
      return { cls: 'bg-(--err-soft) text-(--err)', icon: 'event-busy', filled: false }
    case 'soon':
      return { cls: 'bg-(--warn-soft) text-(--warn)', icon: 'event-upcoming', filled: false }
    case 'supported':
      return { cls: 'bg-(--ok-soft) text-(--ok)', icon: 'event-available', filled: false }
    default:
      // « question-mark » n'existe pas en variante « outline ».
      return { cls: 'bg-(--neutral-soft) text-(--neutral)', icon: 'question-mark', filled: true }
  }
})
</script>

<template>
  <span class="rmm-pill" :class="tone.cls" data-test="support-state" :data-status="state">
    <RmmIcon :name="tone.icon" :filled="tone.filled" :size="14" />{{ $t(`endOfSupport.state.${state}`) }}
  </span>
</template>
