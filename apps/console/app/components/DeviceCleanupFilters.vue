<script setup lang="ts">
// Filtres de nettoyage du parc (#452), dans le panneau « Filtres » de l'écran « Appareils » : pas vu
// depuis, disque presque plein, inventaire ancien ou absent. Des filtres, pas une alerte (CDC, N1).
import { useI18n } from 'vue-i18n'

import { DISK_FREE_BELOW, NOT_SEEN_DAYS, type DeviceFilters } from '~/utils/device-query'

defineProps<{ filters: DeviceFilters }>()
const emit = defineEmits<{ update: [patch: Partial<DeviceFilters>] }>()
const { t } = useI18n()

const value = (event: Event) => (event.target as HTMLSelectElement).value
</script>

<template>
  <select class="rmm-input w-full! h-[38px]! cursor-pointer" :value="filters.notSeen ?? ''" :aria-label="t('devices.filters.notSeen')" data-test="filter-not-seen" @change="emit('update', { notSeen: NOT_SEEN_DAYS.find((d) => String(d) === value($event)) ?? null })">
    <option value="">{{ t('devices.filters.notSeenAny') }}</option>
    <option v-for="d in NOT_SEEN_DAYS" :key="d" :value="d">{{ t('devices.filters.notSeenDays', { n: d }) }}</option>
  </select>
  <select class="rmm-input w-full! h-[38px]! cursor-pointer" :value="filters.diskFree ?? ''" :aria-label="t('devices.filters.disk')" data-test="filter-disk" @change="emit('update', { diskFree: DISK_FREE_BELOW.find((p) => String(p) === value($event)) ?? null })">
    <option value="">{{ t('devices.filters.diskAny') }}</option>
    <option v-for="p in DISK_FREE_BELOW" :key="p" :value="p">{{ t('devices.filters.diskBelow', { n: p }) }}</option>
  </select>
  <label class="flex items-center gap-2 text-ui text-(--text-2) cursor-pointer">
    <input type="checkbox" class="accent-(--accent)" :checked="filters.stale" data-test="filter-stale" @change="emit('update', { stale: ($event.target as HTMLInputElement).checked })">
    {{ t('devices.filters.stale') }}
  </label>
  <p class="m-0 text-small text-(--text-3)">{{ t('devices.filters.inventoryHint') }}</p>
</template>
