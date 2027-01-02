<script setup lang="ts">
// « Rapport du parc » (#553) : une page à imprimer ou à enregistrer en PDF avec le navigateur, ouverte
// depuis « Appareils ». Lectures existantes seulement (utils/fleet-report.ts) : chaque section se charge à
// part, et un refus ou un échec est écrit sur le rapport. Mise en page imprimée : assets/css/print.css.
import type { Schemas } from '@rmm/api-client'

import { useMachineGroups } from '~/composables/useMachineGroups'
import { freeSpaceText } from '~/utils/device-inventory'
import {
  loadAbsent, loadDisks, loadFleet, loadPending, loadSection, loadSoftware, loadUpdates, versionRows,
  REPORT_ABSENT_DAYS, REPORT_DISK_FREE, REPORT_LIST_MAX, REPORT_SCAN_MAX,
  type ReportFleet, type ReportUpdates, type SectionState,
} from '~/utils/fleet-report'
import { FLEET_SEVERITIES, type FleetSeverity } from '~/utils/fleet-updates'
import { formatDate, formatDateTime } from '~/utils/parc-format'

type Machine = Schemas['MachineDto']
type PendingMachine = Schemas['FleetUpdateMachineDto']

const { t, locale } = useI18n()
const api = useRmmClient()
const route = useRoute()
const router = useRouter()
const { can, status: meStatus } = useRmmMe()
const { activeOrganization } = useConsole()
const { groups, status: groupsStatus, groupName } = useMachineGroups()

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const group = computed(() => {
  const value = typeof route.query.group === 'string' ? route.query.group : ''
  return UUID_RE.test(value) ? value.toLowerCase() : ''
})
function selectGroup(value: string) {
  void router.replace({ query: value ? { group: value } : {} })
}

const orgName = computed(() => activeOrganization.value.data?.name ?? '')
const logo = computed(() => (activeOrganization.value.data as { logo?: string | null } | null | undefined)?.logo ?? '')
const logoFailed = ref(false)
watch(logo, () => { logoFailed.value = false })
const groupLabel = computed(() => (group.value ? groupName(group.value) || t('fleetReport.unknownGroup') : t('devices.filters.allGroups')))

useBreadcrumbs(['nav.devices', 'fleetReport.title'])
// Le titre de l'onglet est le nom proposé par le navigateur pour le fichier PDF.
useHead({ title: () => [t('fleetReport.title'), orgName.value].filter(Boolean).join(' · ') })

const loading = { status: 'loading' } as const
const generatedAt = ref(new Date())
const fleet = shallowRef<SectionState<ReportFleet>>(loading)
const absent = shallowRef<SectionState<{ items: Machine[], total: number }>>(loading)
const updates = shallowRef<SectionState<ReportUpdates>>(loading)
const disks = shallowRef<SectionState<{ items: Machine[], total: number, stale: number }>>(loading)
const software = shallowRef<SectionState<Schemas['SoftwareCatalogPageDto']>>(loading)
const pending = shallowRef<SectionState<Map<string, PendingMachine>>>(loading)

let sequence = 0
/** Une réponse d'un chargement dépassé (autre groupe, autre organisation) est ignorée. */
function current() {
  const seq = sequence
  const epoch = sessionScope.epoch
  return () => seq === sequence && epoch === sessionScope.epoch
}

async function run<T>(target: { value: SectionState<T> }, load: () => Promise<T>): Promise<SectionState<T>> {
  const stillCurrent = current()
  target.value = loading
  const result = await loadSection(load)
  if (stillCurrent()) target.value = result
  return result
}

const listed = (data: ReportFleet) => data.machines.slice(0, REPORT_LIST_MAX)

/** La liste des appareils, puis leurs correctifs : la seconde lecture dépend de la première. */
async function loadDevices(scope: string) {
  const stillCurrent = current()
  pending.value = loading
  const result = await run(fleet, () => loadFleet(api, scope))
  if (result.status !== 'ok' || !stillCurrent()) return
  const windows = listed(result.data).filter((m) => m.os_family === 'windows').map((m) => m.id)
  await run(pending, () => loadPending(api, scope, windows))
}

const loadAbsentSection = () => run(absent, () => loadAbsent(api, group.value))
const loadUpdatesSection = () => run(updates, () => loadUpdates(api, group.value))
const loadDisksSection = () => run(disks, () => loadDisks(api, group.value))
// Le catalogue ne se filtre pas par groupe : rien n'est demandé quand un groupe est choisi.
const loadSoftwareSection = () => (group.value ? Promise.resolve() : run(software, () => loadSoftware(api)))

function load() {
  sequence++
  generatedAt.value = new Date()
  software.value = loading
  void loadDevices(group.value)
  void loadAbsentSection()
  void loadUpdatesSection()
  void loadDisksSection()
  void loadSoftwareSection()
}
watch(group, load, { immediate: true })

const busy = computed(() => [fleet, absent, updates, disks, pending, ...(group.value ? [] : [software])].some((s) => {
  if (s === pending && fleet.value.status !== 'loading' && fleet.value.status !== 'ok') return false
  return s.value.status === 'loading'
}))

function print() {
  window.print()
}

const familyLabel = (family: string) => (['windows', 'linux', 'macos', 'android'].includes(family) ? t(`devices.os.${family}`) : t('devices.unknownOs'))
function osLabel(m: Machine): string {
  return [m.os_name, m.os_version].filter(Boolean).join(' ') || (m.os_family ? familyLabel(m.os_family) : t('devices.unknownOs'))
}
function lastSeen(m: Machine): string {
  if (m.status === 'online') return t('fleetReport.online')
  return m.last_seen_at ? formatDateTime(m.last_seen_at, locale.value) : t('devices.never')
}

const severityText = (s: FleetSeverity) => (s === 'unspecified' ? t('fleetUpdates.unspecified') : t(`updates.severity.${s}`))
const outdated = computed(() => {
  if (updates.value.status !== 'ok') return 0
  const s = updates.value.data.summary
  return s.never + s.failed + s.stale
})

/** Correctifs manquants d'un appareil : un relevé ancien, en échec ou jamais fait est toujours écrit. */
function pendingText(m: Machine): string {
  if (m.os_family !== 'windows') return t('fleetReport.pending.notWindows')
  if (pending.value.status === 'loading') return t('common.loading')
  const row = pending.value.status === 'ok' ? pending.value.data.get(m.id) : undefined
  if (!row) return t('fleetReport.pending.unavailable')
  const n = row.pending_count ?? null
  const date = formatDate(row.collected_at, locale.value)
  if (row.scan_status === 'never') return t('fleetReport.pending.never')
  if (row.scan_status === 'failed') return n === null ? t('fleetReport.pending.failed') : t('fleetReport.pending.failedWith', { n, date })
  if (n === null) return t('fleetReport.pending.unavailable')
  return row.scan_status === 'stale' ? t('fleetReport.pending.stale', { n, date }) : String(n)
}

const versions = computed(() => (fleet.value.status === 'ok' ? versionRows(fleet.value.data.machines) : []))
const families = computed(() => {
  if (fleet.value.status !== 'ok') return []
  const { byFamily, total } = fleet.value.data
  const rows = Object.entries(byFamily).map(([family, count]) => ({ family, count }))
  rows.push({ family: '', count: total - rows.reduce((sum, r) => sum + r.count, 0) })
  return rows.filter((r) => r.count > 0)
})

function inventoryDate(m: Machine): string {
  return m.inventory_at ? formatDate(m.inventory_at, locale.value) : t('devices.inventory.none')
}

const th = 'py-1.5 pr-3 text-left align-bottom text-small font-medium text-(--text-2) border-b border-(--border-strong)'
const td = 'py-1.5 pr-3 align-top border-b border-(--border) break-words'
const table = 'w-full border-collapse text-ui'
</script>

<template>
  <div class="rmm-report flex flex-col gap-6 print:gap-4">
    <div class="rmm-noprint flex flex-col gap-6">
      <DeviceSectionTabs active="devices" />
      <BackButton :to="group ? `/devices?group=${group}` : '/devices'" />
    </div>

    <div v-if="meStatus === 'success' && !can('view_machines')" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="forbidden">{{ $t('parc.forbidden') }}</div>
    <template v-else>
      <header class="rmm-page-head" data-test="page-head">
        <div class="flex flex-col gap-1.5">
          <img v-if="logo && !logoFailed" :src="logo" alt="" class="self-start max-h-14 max-w-[220px]" data-test="report-logo" @error="logoFailed = true">
          <p class="m-0 text-section font-semibold [overflow-wrap:anywhere]" data-test="report-org">{{ orgName }}</p>
          <h1 class="rmm-h1">{{ $t('fleetReport.title') }}</h1>
          <p class="m-0 text-(--text-2)" data-test="report-date">{{ $t('fleetReport.generatedAt', { date: formatDateTime(generatedAt, locale) }) }}</p>
          <p class="m-0 text-(--text-2) [overflow-wrap:anywhere]" data-test="report-group">{{ $t('fleetReport.scope', { group: groupLabel }) }}</p>
          <p class="m-0 text-small text-(--text-3)">{{ $t('fleetReport.disabledExcluded') }}</p>
        </div>
        <div class="rmm-noprint flex items-center gap-3 flex-wrap">
          <select class="rmm-input w-[220px]! h-[38px]! cursor-pointer" :value="group" :aria-label="$t('devices.filters.group')" :disabled="groupsStatus !== 'success'" data-test="filter-group" @change="selectGroup(($event.target as HTMLSelectElement).value)">
            <option value="">{{ $t('devices.filters.allGroups') }}</option>
            <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.name }}</option>
          </select>
          <button type="button" class="rmm-btn rmm-btn--primary" :disabled="busy" data-test="print" @click="print">
            <RmmIcon name="print" :size="18" />{{ $t('fleetReport.print') }}
          </button>
        </div>
      </header>

      <ReportSection :title="$t('fleetReport.systems.title')" :state="fleet" name="systems" @retry="loadDevices(group)">
        <template v-if="fleet.status === 'ok'">
          <p class="m-0">{{ $t('fleetReport.systems.total', { n: fleet.data.total }, fleet.data.total) }}</p>
          <p v-if="fleet.data.machines.length < fleet.data.total" class="m-0 text-(--warn)" data-test="versions-partial">{{ $t('fleetReport.systems.partial', { n: REPORT_SCAN_MAX }) }}</p>
          <p v-if="families.length" class="m-0 flex flex-wrap gap-x-5" data-test="families">
            <span v-for="f in families" :key="f.family"><span class="text-(--text-2)">{{ familyLabel(f.family) }}</span> <strong>{{ f.count }}</strong></span>
          </p>
          <table v-if="versions.length" :class="table">
            <thead><tr><th :class="th">{{ $t('fleetReport.columns.system') }}</th><th :class="th">{{ $t('fleetReport.columns.version') }}</th><th :class="th">{{ $t('fleetReport.columns.devices') }}</th></tr></thead>
            <tbody>
              <tr v-for="v in versions" :key="`${v.family}|${v.name}|${v.version}`" data-test="version-row">
                <td :class="td">{{ v.name || familyLabel(v.family) }}</td><td :class="td">{{ v.version || $t('fleetReport.unknownVersion') }}</td><td :class="td">{{ v.count }}</td>
              </tr>
            </tbody>
          </table>
        </template>
      </ReportSection>

      <ReportSection :title="$t('fleetReport.absent.title', { n: REPORT_ABSENT_DAYS })" :state="absent" name="absent" @retry="loadAbsentSection">
        <template v-if="absent.status === 'ok'">
          <p v-if="!absent.data.total" class="m-0 text-(--text-2)">{{ $t('fleetReport.absent.none') }}</p>
          <template v-else>
            <p class="m-0">{{ $t('fleetReport.absent.total', { n: absent.data.total }, absent.data.total) }}</p>
            <table :class="table">
              <thead><tr><th :class="th">{{ $t('fleetReport.columns.device') }}</th><th :class="th">{{ $t('fleetReport.columns.system') }}</th><th :class="th">{{ $t('fleetReport.columns.lastSeen') }}</th></tr></thead>
              <tbody>
                <tr v-for="m in absent.data.items" :key="m.id" data-test="absent-row">
                  <td :class="td">{{ m.hostname }}</td><td :class="td">{{ osLabel(m) }}</td><td :class="td">{{ lastSeen(m) }}</td>
                </tr>
              </tbody>
            </table>
            <p v-if="absent.data.total > absent.data.items.length" class="m-0 text-(--warn)">{{ $t('fleetReport.more', { n: absent.data.total - absent.data.items.length }, absent.data.total - absent.data.items.length) }}</p>
          </template>
        </template>
      </ReportSection>

      <ReportSection :title="$t('fleetReport.updates.title')" :state="updates" name="updates" @retry="loadUpdatesSection">
        <template v-if="updates.status === 'ok'">
          <p class="m-0 text-(--text-2)">{{ $t('fleetReport.updates.intro', { n: updates.data.summary.machines }, updates.data.summary.machines) }}</p>
          <p v-if="outdated" class="m-0 font-medium text-(--warn)" data-test="updates-outdated">
            {{ $t('fleetUpdates.outdated', { n: outdated, total: updates.data.summary.machines }, outdated) }}
            {{ $t('fleetUpdates.outdatedDetail', { never: updates.data.summary.never, failed: updates.data.summary.failed, stale: updates.data.summary.stale }) }}
          </p>
          <table :class="table">
            <thead><tr><th :class="th">{{ $t('updates.severity.label') }}</th><th :class="th">{{ $t('fleetReport.updates.distinct') }}</th></tr></thead>
            <tbody>
              <tr v-for="s in FLEET_SEVERITIES" :key="s" data-test="severity-row">
                <td :class="td">{{ severityText(s) }}</td><td :class="td">{{ updates.data.counts[s] }}</td>
              </tr>
            </tbody>
          </table>
        </template>
      </ReportSection>

      <ReportSection :title="$t('fleetReport.disks.title', { n: REPORT_DISK_FREE })" :state="disks" name="disks" @retry="loadDisksSection">
        <template v-if="disks.status === 'ok'">
          <p v-if="disks.data.stale" class="m-0 font-medium text-(--warn)" data-test="disks-stale">{{ $t('fleetReport.disks.stale', { n: disks.data.stale }, disks.data.stale) }}</p>
          <p v-if="!disks.data.total" class="m-0 text-(--text-2)">{{ $t('fleetReport.disks.none') }}</p>
          <template v-else>
            <p class="m-0">{{ $t('fleetReport.disks.total', { n: disks.data.total }, disks.data.total) }}</p>
            <table :class="table">
              <thead><tr><th :class="th">{{ $t('fleetReport.columns.device') }}</th><th :class="th">{{ $t('fleetReport.columns.freeSpace') }}</th><th :class="th">{{ $t('fleetReport.columns.inventory') }}</th></tr></thead>
              <tbody>
                <tr v-for="m in disks.data.items" :key="m.id" data-test="disk-row">
                  <td :class="td">{{ m.hostname }}</td><td :class="td">{{ freeSpaceText(m.inventory_summary?.fullest_volume, locale) }}</td><td :class="td">{{ inventoryDate(m) }}</td>
                </tr>
              </tbody>
            </table>
            <p v-if="disks.data.total > disks.data.items.length" class="m-0 text-(--warn)">{{ $t('fleetReport.more', { n: disks.data.total - disks.data.items.length }, disks.data.total - disks.data.items.length) }}</p>
          </template>
        </template>
      </ReportSection>

      <section v-if="group" class="rmm-card p-5 flex flex-col gap-3" data-test="section-software">
        <h2 class="rmm-h2">{{ $t('fleetReport.software.title') }}</h2>
        <p class="m-0 text-(--text-2)" data-test="software-omitted">{{ $t('fleetReport.software.noGroup') }}</p>
      </section>
      <ReportSection v-else :title="$t('fleetReport.software.title')" :state="software" name="software" @retry="loadSoftwareSection">
        <template v-if="software.status === 'ok'">
          <p class="m-0 text-(--text-2)">{{ $t('fleetReport.software.coverage', { n: software.data.coverage.machines, never: software.data.coverage.never, stale: software.data.coverage.stale }) }}</p>
          <p v-if="!software.data.items.length" class="m-0 text-(--text-2)">{{ $t('fleetReport.software.none') }}</p>
          <template v-else>
            <p class="m-0">{{ $t('fleetReport.software.shown', { n: software.data.items.length, total: software.data.total }) }}</p>
            <table :class="table">
              <thead><tr><th :class="th">{{ $t('fleetReport.columns.software') }}</th><th :class="th">{{ $t('fleetReport.columns.publisher') }}</th><th :class="th">{{ $t('fleetReport.columns.devices') }}</th></tr></thead>
              <tbody>
                <tr v-for="s in software.data.items" :key="s.name" data-test="software-row">
                  <td :class="td" class="[overflow-wrap:anywhere]">{{ s.name }}</td><td :class="td">{{ s.publisher ?? '—' }}</td><td :class="td">{{ s.machine_count }}</td>
                </tr>
              </tbody>
            </table>
          </template>
        </template>
      </ReportSection>

      <ReportSection :title="$t('fleetReport.devices.title')" :state="fleet" name="devices" @retry="loadDevices(group)">
        <template v-if="fleet.status === 'ok'">
          <p v-if="!fleet.data.total" class="m-0 text-(--text-2)">{{ $t('fleetReport.devices.none') }}</p>
          <template v-else>
            <p v-if="fleet.data.total > listed(fleet.data).length" class="m-0 font-medium text-(--warn)" data-test="list-limited">
              {{ $t('fleetReport.devices.limited', { shown: listed(fleet.data).length, total: fleet.data.total, missing: fleet.data.total - listed(fleet.data).length }) }}
            </p>
            <p v-if="pending.status === 'forbidden'" class="m-0 text-(--warn)" data-test="pending-forbidden">{{ $t('fleetReport.devices.pendingForbidden') }}</p>
            <p v-if="pending.status === 'error'" class="m-0 text-(--err)" data-test="pending-error">{{ $t('fleetReport.devices.pendingError') }}</p>
            <table :class="table">
              <thead><tr><th :class="th">{{ $t('fleetReport.columns.device') }}</th><th :class="th">{{ $t('fleetReport.columns.system') }}</th><th :class="th">{{ $t('fleetReport.columns.lastSeen') }}</th><th :class="th">{{ $t('fleetReport.columns.pending') }}</th></tr></thead>
              <tbody>
                <tr v-for="m in listed(fleet.data)" :key="m.id" data-test="device-row">
                  <td :class="td">{{ m.hostname }}</td><td :class="td">{{ osLabel(m) }}</td><td :class="td">{{ lastSeen(m) }}</td><td :class="td" data-test="pending">{{ pendingText(m) }}</td>
                </tr>
              </tbody>
            </table>
          </template>
        </template>
      </ReportSection>
    </template>
  </div>
</template>
