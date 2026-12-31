<script setup lang="ts">
// Onglets de la rubrique « Appareils » (#450, #451) : liste du parc, correctifs et logiciels, sur le
// modèle de PackagesTabs.
import { vScrollFade } from '~/utils/scroll-fade'

defineProps<{ active: 'devices' | 'updates' | 'software' }>()
const tabs = [
  { key: 'devices', to: '/devices', icon: 'devices' },
  { key: 'updates', to: '/devices/updates', icon: 'update' },
  { key: 'software', to: '/devices/software', icon: 'deployed-code' },
] as const
</script>

<template>
  <nav v-scroll-fade class="flex gap-1 border-b border-(--border) overflow-x-auto" :aria-label="$t('deviceSections.label')">
    <NuxtLink
      v-for="tab in tabs"
      :key="tab.key"
      :to="tab.to"
      class="flex items-center gap-2 h-11 px-3.5 -mb-px border-b-2 no-underline hover:no-underline whitespace-nowrap"
      :class="active === tab.key ? 'border-(--accent) text-(--text) font-semibold' : 'border-transparent text-(--text-2) font-normal hover:text-(--text)'"
      :aria-current="active === tab.key ? 'page' : undefined"
      :data-test="`section-tab-${tab.key}`"
    >
      <RmmIcon :name="tab.icon" :size="18" />{{ $t(`deviceSections.${tab.key}`) }}
    </NuxtLink>
  </nav>
</template>
