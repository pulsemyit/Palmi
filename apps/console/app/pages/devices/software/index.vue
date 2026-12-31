<script setup lang="ts">
// « Logiciels » (#451) : catalogue des logiciels du parc de l'organisation active, lu dans les
// derniers inventaires (aucun agent n'est interrogé). Recherche sur une partie du nom ; recherche,
// vue et page vivent dans l'adresse (utils/fleet-software.ts). Les anciens liens
// `?name=…&version=…` ouvrent les appareils concernés.
//
// Un appareil sans inventaire récent n'est jamais compté comme « n'ayant pas » un logiciel : le
// bandeau dit combien ils sont et mène à leur liste.
import type { Schemas } from '@rmm/api-client'

import { useMachineGroups } from '~/composables/useMachineGroups'
import { useSoftwareExport } from '~/composables/useSoftwareExport'
import { apiErrorKey } from '~/utils/api-errors'
import { legacySearchTarget, parseCatalogQuery, SOFTWARE_PAGE_SIZE, toCatalogQuery, toDetailQuery, type CatalogFilters } from '~/utils/fleet-software'
import type { MoreMenuItem } from '~/utils/more-menu'
import { formatDateTime } from '~/utils/parc-format'

type Software = Schemas['CatalogSoftwareDto']
type Machine = Schemas['SoftwareMachineDto']

const { t, locale } = useI18n()
const api = useRmmClient()
const route = useRoute()
const router = useRouter()
const { can, status: meStatus } = useRmmMe()
const { groupName } = useMachineGroups()
const { exporting, exportCsv } = useSoftwareExport()

useBreadcrumbs(['nav.devices', 'fleetSoftware.title'])
useHead({ title: () => t('fleetSoftware.title') })

const legacy = legacySearchTarget(route.query)
if (legacy) void router.replace({ path: '/devices/software/detail', query: legacy })

// Dernière recherche que la page a portée à l'adresse : son retour ne réécrit pas le champ, où la frappe
// a pu continuer (même règle que la liste des appareils, #491, et les scripts, #492).
let sent = ''
const filters = computed(() => parseCatalogQuery(route.query))
function update(patch: Partial<CatalogFilters>, resetPage = true) {
  const next = { ...filters.value, ...(resetPage ? { page: 1 } : {}), ...patch }
  sent = next.q
  void router.replace({ path: route.path, query: toCatalogQuery(next) })
}

const software = ref<Software[]>([])
const machines = ref<Machine[]>([])
const total = ref(0)
const coverage = ref<Schemas['InventoryCoverageDto'] | null>(null)
const state = ref<'pending' | 'success' | 'error'>('pending')
const errorText = ref<string | null>(null)

// Seule la réponse à la dernière demande est affichée.
let sequence = 0
async function load() {
  const ticket = ++sequence
  const f = filters.value
  state.value = 'pending'
  const page = { limit: SOFTWARE_PAGE_SIZE, offset: (f.page - 1) * SOFTWARE_PAGE_SIZE }
  try {
    const res = f.outdated
      ? await api.GET('/software/outdated-machines', { params: { query: page } })
      : await api.GET('/software/catalog', { params: { query: { ...page, ...(f.q.trim() ? { q: f.q.trim() } : {}) } } })
    if (ticket !== sequence) return
    if (res.error || !res.data) {
      state.value = 'error'
      errorText.value = t(apiErrorKey(res.error))
      return
    }
    // Page au-delà de la dernière : revenir à la dernière, jamais dire « aucun ».
    const last = Math.ceil(res.data.total / SOFTWARE_PAGE_SIZE)
    if (!res.data.items.length && res.data.total > 0 && f.page > last) return update({ page: last }, false)
    if (f.outdated) machines.value = res.data.items as Machine[]
    else software.value = res.data.items as Software[]
    if ('coverage' in res.data) coverage.value = res.data.coverage
    total.value = res.data.total
    state.value = 'success'
  } catch (e) {
    if (ticket !== sequence) return
    state.value = 'error'
    errorText.value = t(apiErrorKey(e))
  }
}
if (!legacy) watch(() => JSON.stringify(filters.value), () => void load(), { immediate: true })

const outdatedCount = computed(() => (coverage.value ? coverage.value.never + coverage.value.stale : 0))
const detailLink = (s: Software) => ({ path: '/devices/software/detail', query: toDetailQuery({ name: s.name, version: null, page: 1 }) })

const search = ref(filters.value.q)
sent = filters.value.q
let debounce: ReturnType<typeof setTimeout> | undefined
watch(search, (value) => {
  clearTimeout(debounce)
  if (value.trim() === sent) return
  debounce = setTimeout(() => update({ q: value.trim() }), 300)
})
// Une adresse venue d'ailleurs (bouton Précédent, lien) remplace la saisie.
watch(() => filters.value.q, (q) => {
  if (q === sent) return
  sent = q
  if (q !== search.value.trim()) search.value = q
})
onBeforeUnmount(() => clearTimeout(debounce))
function clearSearch() {
  search.value = ''
  update({ q: '' })
}
// La recherche ne s'applique pas à cette liste : le champ est vidé au clic, l'adresse ne le fera pas.
function showOutdated() {
  search.value = ''
  update({ outdated: true, q: '' })
}

// États vides distincts : aucun appareil, aucun inventaire, recherche sans résultat, aucun logiciel.
const emptyText = computed(() => {
  if (filters.value.outdated) return t('fleetSoftware.noOutdated')
  const c = coverage.value
  if (!c?.machines) return t('fleetSoftware.noDevices')
  if (c.never === c.machines) return t('fleetSoftware.noInventoryYet')
  return filters.value.q ? t('fleetSoftware.emptyFiltered') : t('fleetSoftware.empty')
})

const moreItems = computed<MoreMenuItem[]>(() => [
  {
    label: t('fleetSoftware.export'),
    icon: 'i-material-symbols-download-outline-rounded',
    disabled: exporting.value || state.value !== 'success' || !total.value,
    test: 'more-export',
    onSelect: () => void exportCsv(filters.value.outdated ? { outdated: true } : filters.value.q.trim() ? { q: filters.value.q.trim() } : {}),
  },
])

const softwareColumns = 'grid-cols-[minmax(260px,3fr)_minmax(110px,1fr)_minmax(110px,1fr)]'
const deviceColumns = 'grid-cols-[minmax(220px,2fr)_minmax(140px,1fr)_minmax(180px,1fr)]'
</script>

<template>
  <div class="flex flex-col gap-6">
    <DeviceSectionTabs active="software" />
    <div class="rmm-page-head">
      <div class="flex flex-col gap-1.5">
        <h1 class="rmm-h1">{{ $t('fleetSoftware.title') }}</h1>
        <p class="m-0 text-(--text-2)">{{ $t('fleetSoftware.subtitle') }}</p>
      </div>
      <RmmMoreMenu v-if="can('view_machines')" :items="moreItems" />
    </div>

    <div v-if="meStatus === 'success' && !can('view_machines')" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="forbidden">{{ $t('parc.forbidden') }}</div>
    <template v-else>
      <div v-if="!filters.outdated && outdatedCount" class="flex items-center gap-2.5 flex-wrap px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" role="note" data-test="outdated">
        <RmmIcon name="warning" :size="18" class="text-(--warn) shrink-0" />
        <span class="flex-1 min-w-[200px]">{{ $t('fleetSoftware.outdated', { n: outdatedCount }, outdatedCount) }}</span>
        <button type="button" class="rmm-btn h-11 min-[960px]:h-8!" data-test="see-outdated" @click="showOutdated">{{ $t('fleetSoftware.seeDevices') }}</button>
      </div>

      <div v-if="filters.outdated" class="flex items-center justify-between gap-3 flex-wrap">
        <h2 class="rmm-h2 m-0" data-test="outdated-title">{{ $t('fleetSoftware.outdatedTitle') }}</h2>
        <button type="button" class="rmm-btn h-11 min-[960px]:h-8!" data-test="back-to-catalog" @click="update({ outdated: false })">{{ $t('fleetSoftware.backToCatalog') }}</button>
      </div>
      <label v-else class="flex items-center gap-2 w-[320px] max-sm:w-full h-[38px] px-3 rounded-(--radius-sm) bg-(--surface) border border-(--border) text-(--text-3)">
        <RmmIcon name="search" :size="18" />
        <input v-model="search" maxlength="300" class="flex-1 min-w-0 border-none bg-transparent outline-none text-(--text) text-ui" :placeholder="$t('fleetSoftware.search')" :aria-label="$t('fleetSoftware.search')" data-test="search">
      </label>

      <ErrorState v-if="state === 'error'" card :title="$t('fleetSoftware.loadError')" :detail="errorText" data-test="load-error" @retry="load" />
      <div v-else class="rmm-card overflow-x-auto">
        <div class="min-w-[640px] rmm-list">
          <template v-if="filters.outdated">
            <div class="rmm-list__head grid gap-4 px-5 py-3 border-b border-(--border) text-small font-medium text-(--text-2)" :class="deviceColumns">
              <span>{{ $t('devices.columns.device') }}</span><span>{{ $t('devices.columns.group') }}</span><span>{{ $t('fleetSoftware.columns.inventoryAt') }}</span>
            </div>
            <div v-for="m in machines" :key="m.machine_id" class="rmm-list__row grid gap-4 items-center px-5 py-3 border-b border-(--border) text-ui" :class="[deviceColumns, state === 'pending' ? 'opacity-60' : '']" data-test="device-row">
              <NuxtLink :to="`/devices/${m.machine_id}/software`" class="rmm-list__name rmm-list__link rmm-list__title font-semibold truncate">{{ m.hostname }}</NuxtLink>
              <span class="text-(--text-2) truncate" :data-label="$t('devices.columns.group')">{{ groupName(m.group_id) }}</span>
              <span class="text-(--text-2)" :data-label="$t('fleetSoftware.columns.inventoryAt')">{{ m.inventory_at ? formatDateTime(m.inventory_at, locale) : $t('fleetSoftware.noInventory') }}</span>
            </div>
          </template>
          <template v-else>
            <div class="rmm-list__head grid gap-4 px-5 py-3 border-b border-(--border) text-small font-medium text-(--text-2)" :class="softwareColumns">
              <span>{{ $t('fleetSoftware.columns.software') }}</span><span>{{ $t('fleetSoftware.columns.versions') }}</span><span>{{ $t('fleetSoftware.columns.devices') }}</span>
            </div>
            <div v-for="s in software" :key="s.name" class="rmm-list__row grid gap-4 items-center px-5 py-3 border-b border-(--border) text-ui" :class="[softwareColumns, state === 'pending' ? 'opacity-60' : '']" data-test="software-row">
              <span class="rmm-list__name min-w-0 flex flex-col">
                <NuxtLink :to="detailLink(s)" class="rmm-list__link rmm-list__title font-semibold break-words">{{ s.name }}</NuxtLink>
                <span v-if="s.publisher" class="text-small text-(--text-3) break-words" data-test="publisher">{{ s.publisher }}</span>
              </span>
              <span class="font-mono" :data-label="$t('fleetSoftware.columns.versions')" data-test="version-count">{{ s.version_count }}</span>
              <span class="font-mono" :data-label="$t('fleetSoftware.columns.devices')" data-test="machine-count">{{ s.machine_count }}</span>
            </div>
          </template>
          <div v-if="state === 'pending' && !(filters.outdated ? machines : software).length" class="px-5 py-10 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
          <div v-if="state === 'success' && !(filters.outdated ? machines : software).length" class="flex flex-col items-center gap-3 px-5 py-16 text-center text-(--text-2)" data-test="empty">
            <span>{{ emptyText }}</span>
            <button v-if="!filters.outdated && filters.q" type="button" class="rmm-btn h-11" data-test="clear-filters" @click="clearSearch">{{ $t('fleetSoftware.clearSearch') }}</button>
          </div>
        </div>
      </div>

      <ListPager v-if="total > 0" :page="filters.page" :total="total" :page-size="SOFTWARE_PAGE_SIZE" :label="$t(filters.outdated ? 'fleetSoftware.total.devices' : 'fleetSoftware.total.software', { n: total }, total)" @go="update({ page: $event }, false)" />
    </template>
  </div>
</template>
