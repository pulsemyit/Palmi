<script setup lang="ts">
// Onglet « Logiciels » du détail (inventaire, lot 1) : logiciels installés, avec recherche. L'API les
// sert par pages et sans filtre (`/machines/{id}/software`) : on charge toutes les pages (200 par
// requête), puis la recherche filtre localement sur le nom, l'éditeur et la version.
import type { Schemas } from '@rmm/api-client'

import { useDeviceContext } from '~/composables/useDeviceContext'
import { apiErrorKey } from '~/utils/api-errors'
import { deviceSoftwareCsv, isoInstallDate, softwareFileName, softwareInstallDate } from '~/utils/device-software'
import { saveBlob } from '~/utils/event-log-query'
import { formatDate } from '~/utils/parc-format'

type Software = Schemas['SoftwareDto']

const MAX_ITEMS = 10000
// Borne du serveur par inventaire (`MAX_SOFTWARE_PER_INVENTORY`) : au-delà, il ne garde que les premiers.
const SOFTWARE_LIMIT = 5000
const { t, locale } = useI18n()
const api = useRmmClient()
const { machine } = useDeviceContext()

const items = ref<Software[]>([])
const state = ref<'pending' | 'success' | 'error'>('pending')
const errorText = ref<string | null>(null)
const search = ref('')
// Appareil et date d'inventaire des lignes lues, pour l'export : la fiche peut être rechargée après elles.
const listed = ref<{ hostname: string; inventory_at?: string | null } | null>(null)
let reading = 0

async function load() {
  const m = machine.value
  if (!m) return
  state.value = 'pending'
  // Une lecture dépassée (autre appareil affiché entre-temps) n'écrit plus rien.
  const current = ++reading
  try {
    const all: Software[] = []
    let offset: number | null = 0
    while (offset !== null && all.length < MAX_ITEMS) {
      const from: number = offset
      const { data, error } = await api.GET('/machines/{id}/software', { params: { path: { id: m.id }, query: { limit: 200, offset: from } } })
      if (current !== reading) return
      if (error || !data) {
        state.value = 'error'
        errorText.value = t(apiErrorKey(error))
        return
      }
      all.push(...data.items)
      offset = data.next_offset ?? null
    }
    items.value = all.sort((a, b) => a.name.localeCompare(b.name))
    listed.value = { hostname: m.hostname, inventory_at: m.inventory_at }
    state.value = 'success'
  } catch (e) {
    if (current !== reading) return
    state.value = 'error'
    errorText.value = t(apiErrorKey(e))
  }
}
watch(() => machine.value?.id, () => void load(), { immediate: true })

const filtered = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return items.value
  return items.value.filter((s) => [s.name, s.publisher ?? '', s.version ?? ''].some((v) => v.toLowerCase().includes(q)))
})

function installDate(value: string | null | undefined): string {
  if (!value) return ''
  // La chaîne, pas un `Date` : `formatDate` reconnaît ainsi une date sans heure.
  const iso = isoInstallDate(value)
  return softwareInstallDate(iso) ? formatDate(iso, locale.value) : value
}

function exportCsv() {
  if (!listed.value) return
  const header = ['device', 'inventoryAt', 'name', 'publisher', 'version', 'installed'].map((k) => t(`devices.software.csv.${k}`))
  const csv = deviceSoftwareCsv(listed.value, filtered.value, header)
  saveBlob(new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }), softwareFileName(t('devices.software.csv.filename'), listed.value.hostname))
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="flex items-center gap-3 flex-wrap">
      <span class="text-(--text-2) text-ui" data-test="software-count">{{ state === 'success' ? $t('devices.software.count', { shown: filtered.length, total: items.length }) : '' }}</span>
      <div class="flex-1" />
      <label class="flex items-center gap-2 w-[280px] h-[38px] px-3 rounded-(--radius-sm) bg-(--surface) border border-(--border) text-(--text-3)">
        <RmmIcon name="filter-list" :size="18" />
        <input v-model="search" class="flex-1 min-w-0 border-none bg-transparent outline-none text-(--text) text-ui" :placeholder="$t('devices.software.search')" :aria-label="$t('devices.software.search')" data-test="software-search">
      </label>
      <button v-if="state === 'success' && items.length" type="button" class="rmm-btn" :disabled="!filtered.length" data-test="software-export" @click="exportCsv">
        <RmmIcon name="download" :size="18" />{{ $t('devices.software.export') }}
      </button>
    </div>
    <p v-if="state === 'success' && items.length >= SOFTWARE_LIMIT" class="m-0 text-ui text-(--text-2)" data-test="software-limited">{{ $t('devices.software.limited') }}</p>
    <ErrorState v-if="state === 'error'" card :title="$t('devices.software.loadError')" :detail="errorText" data-test="load-error" @retry="load" />
    <div v-else class="rmm-card overflow-x-auto">
      <div class="min-w-[720px] rmm-list">
        <div class="rmm-list__head grid grid-cols-[minmax(220px,2fr)_minmax(160px,1.3fr)_140px_130px] gap-4 px-5 py-3 border-b border-(--border) text-small font-medium text-(--text-2)">
          <span>{{ $t('devices.software.columns.name') }}</span><span>{{ $t('devices.software.columns.publisher') }}</span><span>{{ $t('devices.software.columns.version') }}</span><span>{{ $t('devices.software.columns.installed') }}</span>
        </div>
        <div v-if="state === 'pending'" class="px-5 py-10 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
        <template v-else>
          <div v-for="(s, i) in filtered" :key="`${s.name}-${s.version}-${i}`" class="rmm-list__row grid grid-cols-[minmax(220px,2fr)_minmax(160px,1.3fr)_140px_130px] gap-4 items-center px-5 py-3 border-b border-(--border)" data-test="software-row">
            <span class="font-medium truncate" :title="s.name">{{ s.name }}</span>
            <span class="text-(--text-2) truncate" :data-label="$t('devices.software.columns.publisher')">{{ s.publisher }}</span>
            <span class="font-mono text-ui text-(--text-2) truncate" :data-label="$t('devices.software.columns.version')">{{ s.version }}</span>
            <span class="text-ui text-(--text-2)" :data-label="$t('devices.software.columns.installed')">{{ installDate(s.install_date) }}</span>
          </div>
          <div v-if="filtered.length === 0" class="px-5 py-16 text-center text-(--text-2)" data-test="empty">{{ items.length ? $t('devices.software.noMatch') : machine?.inventory_at ? $t('devices.software.empty') : $t('devices.software.neverCollected') }}</div>
        </template>
      </div>
    </div>
  </div>
</template>
