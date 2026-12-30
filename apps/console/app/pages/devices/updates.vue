<script setup lang="ts">
// « Correctifs du parc » (#450) : correctifs Windows manquants de toute l'organisation active, lus dans
// les derniers relevés (aucun agent n'est interrogé). Deux vues, par correctif et par appareil ; vue,
// filtres et page vivent dans l'adresse (utils/fleet-updates.ts).
//
// Un relevé ancien, en échec ou jamais fait se voit partout : il ne doit jamais passer pour « à jour ».
//
// La création d'un déploiement reçoit des appareils mais pas une sélection de correctifs : elle installe
// tous les correctifs en attente. L'écran le dit avant le clic ; pour en choisir, la fiche d'un appareil.
import type { Schemas } from '@rmm/api-client'

import { useMachineGroups } from '~/composables/useMachineGroups'
import { apiErrorKey } from '~/utils/api-errors'
import { MAX_SELECTION } from '~/utils/device-query'
import type { FilterChip } from '~/utils/filter-chips'
import { FLEET_PAGE_SIZE, FLEET_SEVERITIES, fleetMachinesCsv, fleetUpdatesCsv, kbText, parseFleetQuery, toFleetApiFilters, toFleetQuery, type FleetCsvLabels, type FleetFilters, type FleetSeverity } from '~/utils/fleet-updates'
import type { MoreMenuItem } from '~/utils/more-menu'
import { deploymentLink } from '~/utils/packages'
import { formatDateTime } from '~/utils/parc-format'
import { usePhone } from '~/utils/phone'
import { SEVERITY_PILL } from '~/utils/windows-updates'

type Update = Schemas['FleetUpdateDto']
type Machine = Schemas['FleetUpdateMachineDto']

const { t, locale } = useI18n()
const api = useRmmClient()
const route = useRoute()
const router = useRouter()
const toast = useToast()
const phone = usePhone()
const { can, status: meStatus } = useRmmMe()
const { groups, groupName } = useMachineGroups()

useBreadcrumbs(['nav.devices', 'fleetUpdates.title'])
useHead({ title: () => t('fleetUpdates.title') })

const filters = computed(() => parseFleetQuery(route.query))
function update(patch: Partial<FleetFilters>, resetPage = true) {
  const next = { ...filters.value, ...(resetPage ? { page: 1 } : {}), ...patch }
  void router.replace({ path: route.path, query: toFleetQuery(next) })
}

const updates = ref<Update[]>([])
const machines = ref<Machine[]>([])
const total = ref(0)
const summary = ref<Schemas['FleetScanSummaryDto'] | null>(null)
const state = ref<'pending' | 'success' | 'error'>('pending')
const errorText = ref<string | null>(null)

// Seule la réponse à la dernière demande est affichée.
let sequence = 0
async function load() {
  const ticket = ++sequence
  const f = filters.value
  state.value = 'pending'
  const query = { ...toFleetApiFilters(f), limit: FLEET_PAGE_SIZE, offset: (f.page - 1) * FLEET_PAGE_SIZE }
  try {
    const res = f.view === 'updates'
      ? await api.GET('/windows-updates', { params: { query } })
      : await api.GET('/windows-updates/machines', { params: { query } })
    if (ticket !== sequence) return
    if (res.error || !res.data) {
      state.value = 'error'
      errorText.value = t(apiErrorKey(res.error))
      return
    }
    // Page au-delà de la dernière (adresse partagée, correctifs installés depuis) : revenir à la
    // dernière, jamais dire « aucun correctif ».
    const last = Math.ceil(res.data.total / FLEET_PAGE_SIZE)
    if (!res.data.items.length && res.data.total > 0 && f.page > last) return update({ page: last }, false)
    if (f.view === 'updates') updates.value = res.data.items as Update[]
    else machines.value = res.data.items as Machine[]
    total.value = res.data.total
    summary.value = res.data.summary
    opened.value = {}
    state.value = 'success'
  } catch (e) {
    if (ticket !== sequence) return
    state.value = 'error'
    errorText.value = t(apiErrorKey(e))
  }
}
watch(() => JSON.stringify(filters.value), () => void load(), { immediate: true })

const rows = computed(() => (filters.value.view === 'updates' ? updates.value : machines.value))
const pageCount = computed(() => Math.max(1, Math.ceil(total.value / FLEET_PAGE_SIZE)))

// Machines d'un correctif, dépliées à la demande, par pages.
interface Opened { items: Machine[], next: number | null, total: number, pending: boolean, error: string | null }
const opened = ref<Record<string, Opened>>({})
async function loadMachines(id: string, limit = FLEET_PAGE_SIZE) {
  const current = opened.value[id]
  if (!current || current.pending) return
  current.pending = true
  current.error = null
  const ticket = sequence
  const query = { ...(filters.value.group ? { group_id: filters.value.group } : {}), limit, offset: current.next ?? 0 }
  try {
    const { data, error } = await api.GET('/windows-updates/{update_id}/machines', { params: { path: { update_id: id }, query } })
    if (ticket !== sequence) return
    if (error || !data) {
      current.error = t(apiErrorKey(error))
      return
    }
    current.items = [...current.items, ...data.items]
    current.next = data.next_offset ?? null
    current.total = data.total
  } catch (e) {
    current.error = t(apiErrorKey(e))
  } finally {
    current.pending = false
  }
}
// « Voir tous » : les pages restantes, à la taille la plus grande que l'API accepte.
async function loadAllMachines(id: string) {
  const ticket = sequence
  do {
    // Une autre lecture de ce correctif court (replié, déplié, redemandé) : `loadMachines` rendrait la main
    // sans rien lire et la boucle tournerait sans attendre.
    if (opened.value[id]?.pending) return
    await loadMachines(id, 200)
  } while (ticket === sequence && opened.value[id] && !opened.value[id].error && opened.value[id].next !== null)
}
const installLink = (items: Machine[]) => deploymentLink(items.slice(0, MAX_SELECTION).map((m) => m.machine_id), { kind: 'windows_updates' })
function toggle(id: string) {
  if (opened.value[id]) {
    delete opened.value[id]
    return
  }
  opened.value[id] = { items: [], next: null, total: 0, pending: false, error: null }
  void loadMachines(id)
}

const outdated = computed(() => {
  const s = summary.value
  return s ? s.never + s.failed + s.stale : 0
})

const STATUS_PILL: Record<Machine['scan_status'], string> = {
  never: 'bg-(--warn-soft) text-(--warn)',
  failed: 'bg-(--err-soft) text-(--err)',
  stale: 'bg-(--warn-soft) text-(--warn)',
  current: 'bg-(--neutral-soft) text-(--neutral)',
}
function severityClass(s: FleetSeverity): string {
  return s === 'unspecified' ? 'bg-(--neutral-soft) text-(--neutral)' : SEVERITY_PILL[s]
}
const severityText = (s: FleetSeverity) => (s === 'unspecified' ? t('fleetUpdates.unspecified') : t(`updates.severity.${s}`))
function failureText(m: Machine): string | null {
  if (!m.last_failure_at) return null
  const code = m.last_failure_code ?? 'agent'
  const reason = code.startsWith('0x') ? t('updates.failureReason.windows', { code }) : t(code === 'timeout' ? 'updates.failureReason.timeout' : 'updates.failureReason.agent')
  return t('fleetUpdates.failedAt', { date: formatDateTime(m.last_failure_at, locale.value), reason })
}
const scanDate = (m: Machine) => (m.collected_at ? formatDateTime(m.collected_at, locale.value) : t('fleetUpdates.noScan'))

const search = ref(filters.value.q)
let debounce: ReturnType<typeof setTimeout> | undefined
watch(search, (value) => {
  clearTimeout(debounce)
  if (value.trim() === filters.value.q) return
  debounce = setTimeout(() => update({ q: value.trim() }), 300)
})
watch(() => filters.value.q, (q) => {
  if (q !== search.value.trim()) search.value = q
})
onBeforeUnmount(() => clearTimeout(debounce))

const filtersOpen = ref(false)
const filterChips = computed<FilterChip[]>(() => {
  const f = filters.value
  const chips: FilterChip[] = []
  if (f.severity) chips.push({ key: 'severity', label: t('common.filterChip', { label: t('updates.severity.label'), value: severityText(f.severity) }) })
  if (f.group) chips.push({ key: 'group', label: groupName(f.group) })
  if (f.outdated && f.view === 'devices') chips.push({ key: 'outdated', label: t('fleetUpdates.outdatedFilter') })
  return chips
})
function removeFilter(key: string) {
  if (key === 'severity') update({ severity: '' })
  else if (key === 'group') update({ group: '' })
  else if (key === 'outdated') update({ outdated: false })
}
const hasFilters = computed(() => !!filters.value.q || filterChips.value.length > 0)
function clearFilters() {
  search.value = ''
  update({ q: '', severity: '', group: '', outdated: false })
}

// Au téléphone, sans icônes : « Filtres » et la bascule tiennent sur une ligne.
const viewOptions = computed(() => [
  { value: 'updates', label: t('fleetUpdates.views.updates'), icon: phone.value ? undefined : 'update' },
  { value: 'devices', label: t('fleetUpdates.views.devices'), icon: phone.value ? undefined : 'devices' },
])

// États vides distincts : aucun appareil Windows, aucun relevé, filtres sans résultat, rien en attente
// sur les appareils relevés récemment (jamais « à jour »).
const emptyText = computed(() => {
  const s = summary.value
  if (!s?.machines) return t('fleetUpdates.noDevices')
  if (s.never === s.machines) return t('fleetUpdates.noScanYet')
  if (hasFilters.value) return t('fleetUpdates.emptyFiltered')
  const recent = s.machines - outdated.value
  return recent ? t('fleetUpdates.empty', { n: recent }, recent) : t('fleetUpdates.emptyIncomplete')
})

function csvLabels(columns: string[]): FleetCsvLabels {
  return {
    header: columns.map((k) => t(`fleetUpdates.csv.${k}`)),
    severity: severityText,
    status: (s) => t(`fleetUpdates.status.${s}`),
    yes: t('fleetUpdates.csv.yes'),
    no: t('fleetUpdates.csv.no'),
    group: groupName,
  }
}

const exporting = ref(false)
async function exportCsv() {
  exporting.value = true
  const f = filters.value
  const params = { params: { query: toFleetApiFilters(f) } }
  try {
    let csv: string
    if (f.view === 'updates') {
      const { data, error, response } = await api.GET('/windows-updates/export', params)
      if (error || !data) return fail(response.status, error)
      csv = fleetUpdatesCsv(data.rows, csvLabels(['update', 'kb', 'severity', 'reboot', 'updateId', 'device', 'group', 'status', 'collectedAt']))
    } else {
      const { data, error, response } = await api.GET('/windows-updates/machines/export', params)
      if (error || !data) return fail(response.status, error)
      csv = fleetMachinesCsv(data.rows, csvLabels(['device', 'group', 'pending', 'status', 'collectedAt', 'failedAt']))
    }
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' }))
    a.download = t(`fleetUpdates.csv.filename.${f.view}`)
    a.click()
    URL.revokeObjectURL(a.href)
  } catch (e) {
    toast.add({ title: t(apiErrorKey(e)), color: 'error' })
  } finally {
    exporting.value = false
  }
}
const exportDisabled = computed(() => exporting.value || state.value !== 'success' || !total.value)
const moreItems = computed<MoreMenuItem[]>(() => [
  { label: t('fleetUpdates.export'), icon: 'i-material-symbols-download-outline-rounded', disabled: exportDisabled.value, test: 'more-export', onSelect: () => void exportCsv() },
])
// Le seul refus propre à l'export : trop de lignes (400), rien n'est tronqué.
function fail(status: number, error: unknown) {
  toast.add({ title: status === 400 ? t('fleetUpdates.exportTooLarge') : t(apiErrorKey(error)), color: 'error' })
}

const updateColumns = 'grid-cols-[minmax(280px,2.4fr)_minmax(110px,1fr)_110px_150px_minmax(150px,0.8fr)]'
const deviceColumns = 'grid-cols-[minmax(200px,1.6fr)_minmax(130px,1fr)_110px_minmax(180px,1.2fr)_150px]'
</script>

<template>
  <div class="flex flex-col gap-6">
    <!-- Au téléphone, l'en-tête de la console porte déjà le retour. -->
    <BackButton to="/devices" class="max-sm:hidden!" />
    <div class="rmm-page-head">
      <div class="flex flex-col gap-1.5">
        <h1 class="rmm-h1">{{ $t('fleetUpdates.title') }}</h1>
        <p class="m-0 text-(--text-2)">{{ $t('fleetUpdates.subtitle') }}</p>
      </div>
      <template v-if="can('view_machines')">
        <button type="button" class="rmm-btn max-sm:hidden!" :disabled="exportDisabled" data-test="export" @click="exportCsv">
          <RmmIcon name="download" :size="18" />{{ $t('fleetUpdates.export') }}
        </button>
        <RmmMoreMenu :items="moreItems" trigger-class="rmm-icon-btn grid place-items-center rounded-(--radius-sm) border border-(--border) bg-(--surface) text-(--text-2) cursor-pointer min-[640px]:hidden!" />
      </template>
    </div>

    <div v-if="meStatus === 'success' && !can('view_machines')" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="forbidden">{{ $t('parc.forbidden') }}</div>
    <template v-else>
      <div v-if="summary && outdated && !(filters.view === 'devices' && filters.outdated)" class="flex items-center gap-2.5 flex-wrap px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" role="note" data-test="outdated">
        <RmmIcon name="warning" :size="18" class="text-(--warn) shrink-0" />
        <span class="flex-1 min-w-[200px]">
          {{ $t('fleetUpdates.outdated', { n: outdated, total: summary.machines }, outdated) }}
          <span class="text-(--text-2)">{{ $t('fleetUpdates.outdatedDetail', { never: summary.never, failed: summary.failed, stale: summary.stale }) }}</span>
        </span>
        <button type="button" class="rmm-btn h-11 min-[960px]:h-8!" data-test="see-outdated" @click="update({ view: 'devices', outdated: true, q: '', severity: '' })">{{ $t('fleetUpdates.seeDevices') }}</button>
      </div>

      <div class="flex items-center gap-3 flex-wrap">
        <label class="flex items-center gap-2 w-[280px] max-sm:w-full h-[38px] px-3 rounded-(--radius-sm) bg-(--surface) border border-(--border) text-(--text-3)">
          <RmmIcon name="search" :size="18" />
          <input v-model="search" maxlength="200" class="flex-1 min-w-0 border-none bg-transparent outline-none text-(--text) text-ui" :placeholder="$t('fleetUpdates.search')" :aria-label="$t('fleetUpdates.search')" data-test="search">
        </label>
        <FilterPanel v-model:open="filtersOpen" :count="filterChips.length">
          <select class="rmm-input w-full! h-[38px]! cursor-pointer" :value="filters.severity" :aria-label="$t('updates.severity.label')" data-test="filter-severity" @change="update({ severity: ($event.target as HTMLSelectElement).value as FleetFilters['severity'] })">
            <option value="">{{ $t('fleetUpdates.allSeverities') }}</option>
            <option v-for="s in FLEET_SEVERITIES" :key="s" :value="s">{{ severityText(s) }}</option>
          </select>
          <select class="rmm-input w-full! h-[38px]! cursor-pointer" :value="filters.group" :aria-label="$t('devices.filters.group')" data-test="filter-group" @change="update({ group: ($event.target as HTMLSelectElement).value })">
            <option value="">{{ $t('devices.filters.allGroups') }}</option>
            <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.name }}</option>
          </select>
        </FilterPanel>
        <div class="flex-1 max-sm:hidden" />
        <SegmentedControl :model-value="filters.view" :options="viewOptions" data-test="view" @update:model-value="update({ view: $event as FleetFilters['view'], outdated: false })" />
      </div>
      <FilterChips :chips="filterChips" @remove="removeFilter" />

      <ErrorState v-if="state === 'error'" card :title="$t('fleetUpdates.loadError')" :detail="errorText" data-test="load-error" @retry="load" />
      <template v-else-if="filters.view === 'updates'">
        <p class="m-0 text-ui text-(--text-2)">{{ $t('fleetUpdates.installElsewhere') }}</p>
        <div class="rmm-card overflow-x-auto">
          <div class="min-w-[860px] rmm-list">
            <div class="rmm-list__head grid gap-4 px-5 py-3 border-b border-(--border) text-small font-medium text-(--text-2)" :class="updateColumns">
              <span>{{ $t('fleetUpdates.columns.update') }}</span><span>{{ $t('updates.columns.kb') }}</span><span>{{ $t('updates.severity.label') }}</span><span>{{ $t('updates.columns.flags') }}</span><span>{{ $t('fleetUpdates.columns.devices') }}</span>
            </div>
            <div v-if="state === 'pending' && !rows.length" class="px-5 py-10 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
            <template v-for="u in updates" :key="u.update_id">
              <div class="rmm-list__row grid gap-4 items-center px-5 py-3 border-b border-(--border) text-ui" :class="[updateColumns, state === 'pending' ? 'opacity-60' : '']" data-test="update-row" :data-update="u.update_id">
                <span class="rmm-list__name min-w-0 flex flex-col">
                  <span class="font-medium break-words">{{ u.title }}</span>
                  <span v-if="u.min_revision !== u.max_revision" class="text-small text-(--text-3)" data-test="revisions">{{ $t('fleetUpdates.revisions', { min: u.min_revision, max: u.max_revision }) }}</span>
                </span>
                <span class="font-mono text-(--text-2)" :data-label="$t('updates.columns.kb')">{{ kbText(u.kb_article_ids) || '—' }}</span>
                <span :data-label="$t('updates.severity.label')"><span class="rmm-pill h-[22px]!" :class="severityClass(u.severity)">{{ severityText(u.severity) }}</span></span>
                <span :data-label="$t('updates.columns.flags')">
                  <span v-if="u.reboot_required" class="rmm-pill bg-(--warn-soft) text-(--warn)">{{ $t('updates.reboot') }}</span>
                  <span v-else class="text-(--text-2)">—</span>
                </span>
                <span class="rmm-list__actions">
                  <button type="button" class="rmm-btn h-11 min-[960px]:h-8!" :aria-expanded="!!opened[u.update_id]" data-test="show-devices" @click="toggle(u.update_id)">
                    <RmmIcon name="devices" :size="18" />{{ $t('fleetUpdates.deviceCount', { n: u.machine_count }, u.machine_count) }}
                  </button>
                </span>
              </div>
              <div v-if="opened[u.update_id]" class="px-5 py-3 border-b border-(--border) bg-(--surface-2) flex flex-col gap-2" data-test="update-devices">
                <ul class="m-0 p-0 list-none flex flex-col">
                  <li v-for="m in opened[u.update_id]?.items" :key="m.machine_id" class="flex items-center gap-x-3 gap-y-1 flex-wrap py-1.5" data-test="update-device">
                    <NuxtLink :to="`/devices/${m.machine_id}/updates`" class="font-semibold inline-flex items-center min-h-11 min-[960px]:min-h-0">{{ m.hostname }}</NuxtLink>
                    <span class="text-ui text-(--text-2)">{{ groupName(m.group_id) }} · {{ $t('fleetUpdates.scannedAt', { date: scanDate(m) }) }}</span>
                    <span v-if="m.scan_status !== 'current'" class="rmm-pill h-[22px]!" :class="STATUS_PILL[m.scan_status]" data-test="scan-status">{{ $t(`fleetUpdates.status.${m.scan_status}`) }}</span>
                  </li>
                </ul>
                <span v-if="opened[u.update_id]?.pending" class="text-ui text-(--text-3)">{{ $t('common.loading') }}</span>
                <FormError :message="opened[u.update_id]?.error ?? null" />
                <div v-if="!opened[u.update_id]?.pending && (opened[u.update_id]?.next !== null || opened[u.update_id]?.error)" class="flex items-center gap-3 flex-wrap">
                  <span v-if="opened[u.update_id]?.total" class="text-ui text-(--text-2)" data-test="shown-of">{{ $t('fleetUpdates.shownOf', { shown: opened[u.update_id]?.items.length, total: opened[u.update_id]?.total }) }}</span>
                  <button type="button" class="rmm-btn h-11 min-[960px]:h-8!" data-test="all-devices" @click="loadAllMachines(u.update_id)">{{ $t('fleetUpdates.seeAll') }}</button>
                </div>
                <div v-if="can('install_patches') && opened[u.update_id]?.items.length" class="flex items-center gap-3 flex-wrap pt-1">
                  <span class="text-ui text-(--text-2)" data-test="install-warning">{{ $t('fleetUpdates.installWarning') }}</span>
                  <span v-if="(opened[u.update_id]?.items.length ?? 0) > MAX_SELECTION" class="text-ui text-(--warn)" data-test="install-truncated">{{ $t('fleetUpdates.installTruncated', { max: MAX_SELECTION }) }}</span>
                  <NuxtLink :to="installLink(opened[u.update_id]?.items ?? [])" class="rmm-btn h-11 min-[960px]:h-8! no-underline hover:no-underline" data-test="install">
                    <RmmIcon name="update" :size="18" />{{ $t('devices.selection.updates') }}
                  </NuxtLink>
                </div>
              </div>
            </template>
            <div v-if="state === 'success' && !updates.length" class="flex flex-col items-center gap-3 px-5 py-16 text-center text-(--text-2)" data-test="empty">
              <span>{{ emptyText }}</span>
              <button v-if="hasFilters" type="button" class="rmm-btn h-11" data-test="clear-filters" @click="clearFilters">{{ $t('fleetUpdates.clearFilters') }}</button>
            </div>
          </div>
        </div>
      </template>
      <div v-else class="rmm-card overflow-x-auto">
        <div class="min-w-[860px] rmm-list">
          <div class="rmm-list__head grid gap-4 px-5 py-3 border-b border-(--border) text-small font-medium text-(--text-2)" :class="deviceColumns">
            <span>{{ $t('devices.columns.device') }}</span><span>{{ $t('devices.columns.group') }}</span><span>{{ $t('fleetUpdates.columns.pending') }}</span><span>{{ $t('fleetUpdates.columns.lastScan') }}</span><span>{{ $t('fleetUpdates.columns.scanStatus') }}</span>
          </div>
          <div v-if="state === 'pending' && !rows.length" class="px-5 py-10 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
          <div v-for="m in machines" :key="m.machine_id" class="rmm-list__row grid gap-4 items-center px-5 py-3 border-b border-(--border) text-ui" :class="[deviceColumns, state === 'pending' ? 'opacity-60' : '']" data-test="device-row">
            <NuxtLink :to="`/devices/${m.machine_id}/updates`" class="rmm-list__name rmm-list__link rmm-list__title font-semibold truncate">{{ m.hostname }}</NuxtLink>
            <span class="text-(--text-2) truncate" :data-label="$t('devices.columns.group')">{{ groupName(m.group_id) }}</span>
            <span :data-label="$t('fleetUpdates.columns.pending')" data-test="pending-count">
              <span v-if="m.pending_count === 0 && !filters.q && !filters.severity" class="text-(--text-2)">{{ $t('fleetUpdates.nonePending') }}</span>
              <span v-else class="font-mono">{{ m.pending_count ?? '—' }}</span>
            </span>
            <span class="min-w-0 flex flex-col text-(--text-2) max-sm:whitespace-normal! max-sm:overflow-visible!" :data-label="$t('fleetUpdates.columns.lastScan')">
              <span>{{ scanDate(m) }}</span>
              <span v-if="failureText(m)" class="text-small text-(--err)">{{ failureText(m) }}</span>
            </span>
            <span class="rmm-list__state"><span class="rmm-pill" :class="STATUS_PILL[m.scan_status]" data-test="scan-status">{{ $t(`fleetUpdates.status.${m.scan_status}`) }}</span></span>
          </div>
          <div v-if="state === 'success' && !machines.length" class="flex flex-col items-center gap-3 px-5 py-16 text-center text-(--text-2)" data-test="empty">
            <span>{{ emptyText }}</span>
            <button v-if="hasFilters" type="button" class="rmm-btn h-11" data-test="clear-filters" @click="clearFilters">{{ $t('fleetUpdates.clearFilters') }}</button>
          </div>
        </div>
      </div>

      <div v-if="total > 0" class="flex items-center justify-between gap-4 text-(--text-2) text-ui">
        <span data-test="page-label">{{ $t(`fleetUpdates.total.${filters.view}`, { n: total }, total) }}</span>
        <div class="flex items-center gap-2">
          <button type="button" class="rmm-icon-btn grid place-items-center rounded-(--radius-sm) border border-(--border) bg-(--surface) cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed" :disabled="filters.page <= 1" :title="$t('parc.previous')" :aria-label="$t('parc.previous')" data-test="previous-page" @click="update({ page: filters.page - 1 }, false)"><RmmIcon name="chevron-left" :size="18" /></button>
          <span class="font-mono text-small min-w-14 text-center">{{ filters.page }} / {{ pageCount }}</span>
          <button type="button" class="rmm-icon-btn grid place-items-center rounded-(--radius-sm) border border-(--border) bg-(--surface) cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed" :disabled="filters.page >= pageCount" :title="$t('parc.next')" :aria-label="$t('parc.next')" data-test="next-page" @click="update({ page: filters.page + 1 }, false)"><RmmIcon name="chevron-right" :size="18" /></button>
        </div>
      </div>
    </template>
  </div>
</template>
