<script setup lang="ts">
// Un logiciel du parc (#451) : ses versions d'abord, puis les appareils de la version choisie (tous
// par défaut), chacun une fois. Nom, version et page vivent dans l'adresse.
import type { Schemas } from '@rmm/api-client'

import { useMachineGroups } from '~/composables/useMachineGroups'
import { useSoftwareExport } from '~/composables/useSoftwareExport'
import { apiErrorKey } from '~/utils/api-errors'
import { backToList } from '~/utils/back-to-list'
import { parseDetailQuery, SOFTWARE_PAGE_SIZE, toDetailQuery, versionParams, type DetailFilters } from '~/utils/fleet-software'
import type { MoreMenuItem } from '~/utils/more-menu'
import { formatDateTime } from '~/utils/parc-format'

type Version = Schemas['SoftwareVersionDto']
type Machine = Schemas['SoftwareMachineDto']

const { t, locale } = useI18n()
const api = useRmmClient()
const route = useRoute()
const router = useRouter()
const { can, status: meStatus } = useRmmMe()
const { groupName } = useMachineGroups()
const { exporting, exportCsv } = useSoftwareExport()

const back = backToList(router.options.history.state.back, '/devices/software')

const filters = computed(() => parseDetailQuery(route.query))
function update(patch: Partial<DetailFilters>) {
  void router.replace({ path: route.path, query: toDetailQuery({ ...filters.value, page: 1, ...patch }) })
}

const software = ref<Schemas['CatalogSoftwareDto'] | null>(null)
const coverage = ref<Schemas['InventoryCoverageDto'] | null>(null)
const versions = ref<Version[]>([])
const nextVersion = ref<number | null>(null)
const machines = ref<Machine[]>([])
const total = ref(0)
const state = ref<'pending' | 'success' | 'error'>('pending')
// La liste des appareils a son propre état d'erreur : la lecture des versions ne doit pas l'effacer.
const machinesState = ref<'pending' | 'success' | 'error'>('pending')
const machinesError = ref<string | null>(null)
const errorText = ref<string | null>(null)

const title = computed(() => software.value?.name ?? filters.value.name)
const crumbs = useBreadcrumbs()
watchEffect(() => {
  crumbs.value = ['nav.devices', { key: 'fleetSoftware.title', to: '/devices/software' }, { text: title.value }]
})
useHead({ title: () => title.value })

function fail(error: unknown) {
  state.value = 'error'
  errorText.value = t(apiErrorKey(error))
}

// Seule la réponse à la dernière demande est affichée.
let versionSequence = 0
async function loadVersions(append = false) {
  const ticket = ++versionSequence
  const name = filters.value.name
  if (!append) state.value = 'pending'
  try {
    const { data, error } = await api.GET('/software/versions', { params: { query: { name, limit: SOFTWARE_PAGE_SIZE, offset: append ? nextVersion.value ?? 0 : 0 } } })
    if (ticket !== versionSequence) return
    if (error || !data) return fail(error)
    software.value = data.software ?? null
    coverage.value = data.coverage
    versions.value = append ? [...versions.value, ...data.items] : data.items
    nextVersion.value = data.next_offset ?? null
    state.value = 'success'
  } catch (e) {
    if (ticket === versionSequence) fail(e)
  }
}

function failMachines(error: unknown) {
  machinesState.value = 'error'
  machinesError.value = t(apiErrorKey(error))
}

let sequence = 0
async function loadMachines() {
  const ticket = ++sequence
  const f = filters.value
  machinesState.value = 'pending'
  try {
    const { data, error } = await api.GET('/software/machines', {
      params: { query: { name: f.name, ...versionParams(f.version), limit: SOFTWARE_PAGE_SIZE, offset: (f.page - 1) * SOFTWARE_PAGE_SIZE } },
    })
    if (ticket !== sequence) return
    if (error || !data) return failMachines(error)
    const last = Math.ceil(data.total / SOFTWARE_PAGE_SIZE)
    if (!data.items.length && data.total > 0 && f.page > last) return update({ page: last })
    machines.value = data.items
    total.value = data.total
    machinesState.value = 'success'
  } catch (e) {
    if (ticket === sequence) failMachines(e)
  }
}

if (!filters.value.name) void router.replace('/devices/software')
watch(() => filters.value.name, (name) => {
  if (name) void loadVersions()
}, { immediate: true })
watch(() => JSON.stringify(filters.value), () => {
  if (filters.value.name) void loadMachines()
}, { immediate: true })
function reload() {
  void loadVersions()
  void loadMachines()
}

const outdatedCount = computed(() => (coverage.value ? coverage.value.never + coverage.value.stale : 0))
const versionText = (v: string | null) => v ?? t('fleetSoftware.noVersion')
const selected = (v: string | null) => filters.value.version === (v ?? '')
const devicesTitle = computed(() => {
  const v = filters.value.version
  return v === null ? t('fleetSoftware.allDevices') : t('fleetSoftware.devicesOfVersion', { version: versionText(v || null) })
})

const moreItems = computed<MoreMenuItem[]>(() => [
  {
    label: t('fleetSoftware.export'),
    icon: 'i-material-symbols-download-outline-rounded',
    disabled: exporting.value || machinesState.value !== 'success' || !total.value,
    test: 'more-export',
    onSelect: () => void exportCsv({ name: filters.value.name, ...versionParams(filters.value.version) }),
  },
])

const versionClass = (on: boolean) => ['flex items-center justify-between gap-3 w-full min-h-11 px-5 py-2 border-0 border-b border-(--border) text-left text-ui text-(--text) cursor-pointer', on ? 'bg-(--surface-2) font-semibold' : 'bg-transparent']
const deviceColumns = 'grid-cols-[minmax(200px,1.6fr)_minmax(130px,1fr)_minmax(150px,1.2fr)_minmax(150px,1fr)]'
</script>

<template>
  <div class="flex flex-col gap-6">
    <!-- Au téléphone, l'en-tête de la console porte déjà le retour. -->
    <BackButton :to="back" class="max-sm:hidden!" />
    <div class="rmm-page-head">
      <div class="flex flex-col gap-1.5 min-w-0">
        <h1 class="rmm-h1 break-words">{{ title }}</h1>
        <p v-if="software" class="m-0 text-(--text-2)" data-test="summary">
          <span v-if="software.publisher">{{ software.publisher }} · </span>{{ $t('fleetSoftware.deviceCount', { n: software.machine_count }, software.machine_count) }} · {{ $t('fleetSoftware.versionCount', { n: software.version_count }, software.version_count) }}
        </p>
      </div>
      <RmmMoreMenu v-if="can('view_machines')" :items="moreItems" />
    </div>

    <div v-if="meStatus === 'success' && !can('view_machines')" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="forbidden">{{ $t('parc.forbidden') }}</div>
    <template v-else>
      <div v-if="outdatedCount" class="flex items-center gap-2.5 flex-wrap px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" role="note" data-test="outdated">
        <RmmIcon name="warning" :size="18" class="text-(--warn) shrink-0" />
        <span class="flex-1 min-w-[200px]">{{ $t('fleetSoftware.outdated', { n: outdatedCount }, outdatedCount) }}. {{ $t('fleetSoftware.outdatedUnknown') }}</span>
        <NuxtLink to="/devices/software?inventory=outdated" class="rmm-btn h-11 min-[960px]:h-8! no-underline hover:no-underline" data-test="see-outdated">{{ $t('fleetSoftware.seeDevices') }}</NuxtLink>
      </div>

      <ErrorState v-if="state === 'error'" card :title="$t('fleetSoftware.loadError')" :detail="errorText" data-test="load-error" @retry="reload" />
      <div v-else-if="state === 'pending'" class="rmm-card px-5 py-10 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
      <div v-else-if="!software" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="unknown">{{ $t('fleetSoftware.unknown') }}</div>
      <template v-else>
        <section class="flex flex-col gap-2">
          <h2 class="rmm-h2 m-0">{{ $t('fleetSoftware.columns.versions') }}</h2>
          <div class="rmm-card overflow-hidden flex flex-col">
            <button type="button" :class="versionClass(filters.version === null)" :aria-pressed="filters.version === null" data-test="all-versions" @click="update({ version: null })">
              <span>{{ $t('fleetSoftware.allVersions') }}</span><span class="font-mono text-(--text-2)">{{ software.machine_count }}</span>
            </button>
            <button v-for="v in versions" :key="v.version ?? ''" type="button" :class="versionClass(selected(v.version ?? null))" :aria-pressed="selected(v.version ?? null)" data-test="version-row" @click="update({ version: v.version ?? '' })">
              <span class="font-mono break-all">{{ versionText(v.version ?? null) }}</span>
              <span class="shrink-0 text-(--text-2)">{{ $t('fleetSoftware.deviceCount', { n: v.machine_count }, v.machine_count) }}</span>
            </button>
            <button v-if="nextVersion !== null" type="button" class="rmm-btn self-start m-3 h-11 min-[960px]:h-8!" data-test="more-versions" @click="loadVersions(true)">{{ $t('fleetSoftware.moreVersions') }}</button>
          </div>
        </section>

        <section class="flex flex-col gap-2">
          <h2 class="rmm-h2 m-0 break-words" data-test="devices-title">{{ devicesTitle }}</h2>
          <ErrorState v-if="machinesState === 'error'" card :title="$t('fleetSoftware.devicesLoadError')" :detail="machinesError" data-test="devices-error" @retry="loadMachines" />
          <div v-else class="rmm-card overflow-x-auto">
            <div class="min-w-[760px] rmm-list">
              <div class="rmm-list__head grid gap-4 px-5 py-3 border-b border-(--border) text-small font-medium text-(--text-2)" :class="deviceColumns">
                <span>{{ $t('devices.columns.device') }}</span><span>{{ $t('devices.columns.group') }}</span><span>{{ $t('fleetSoftware.columns.installed') }}</span><span>{{ $t('fleetSoftware.columns.inventoryAt') }}</span>
              </div>
              <div v-for="m in machines" :key="m.machine_id" class="rmm-list__row grid gap-4 items-center px-5 py-3 border-b border-(--border) text-ui" :class="[deviceColumns, machinesState === 'pending' ? 'opacity-60' : '']" data-test="device-row">
                <NuxtLink :to="`/devices/${m.machine_id}/software`" class="rmm-list__name rmm-list__link rmm-list__title font-semibold truncate">{{ m.hostname }}</NuxtLink>
                <span class="text-(--text-2) truncate" :data-label="$t('devices.columns.group')">{{ groupName(m.group_id) }}</span>
                <span class="font-mono break-all" :data-label="$t('fleetSoftware.columns.installed')">{{ m.versions.map((v) => versionText(v)).join(', ') }}</span>
                <span class="text-(--text-2)" :data-label="$t('fleetSoftware.columns.inventoryAt')">{{ m.inventory_at ? formatDateTime(m.inventory_at, locale) : $t('fleetSoftware.noInventory') }}</span>
              </div>
              <div v-if="machinesState === 'success' && !machines.length" class="px-5 py-16 text-center text-(--text-2)" data-test="empty">{{ $t('fleetSoftware.noDeviceForVersion') }}</div>
            </div>
          </div>
          <ListPager v-if="machinesState !== 'error' && total > 0" :page="filters.page" :total="total" :page-size="SOFTWARE_PAGE_SIZE" :label="$t('fleetSoftware.total.devices', { n: total }, total)" @go="update({ page: $event })" />
        </section>
      </template>
    </template>
  </div>
</template>
