<script setup lang="ts">
// « Fin de support Windows » (#522) : appareils Windows actifs de l'organisation, regroupés par système et
// version, avec la date de fin de support de la table du dépôt (utils/windows-lifecycle.ts). La liste des
// appareils est lue par `GET /machines` (aucune opération propre à cet écran) ; au-delà du plafond de
// lecture, l'écran le dit et les nombres deviennent « au moins N » ; si la liste a changé pendant la lecture,
// « environ N ». Lecture en échec : aucun tableau.
import type { Schemas } from '@rmm/api-client'

import { useMachineGroups } from '~/composables/useMachineGroups'
import { apiErrorKey } from '~/utils/api-errors'
import type { MoreMenuItem } from '~/utils/more-menu'
import { intlLocale } from '~/utils/parc-format'
import { daysUntil, READ_MAX_PAGES, READ_PAGE_SIZE, SOON_DAYS, supportCsv, supportRows, type EditionGroup, type SupportRow } from '~/utils/windows-lifecycle'

type Machine = Schemas['MachineDto']

/** Appareils montrés au dépliage d'une ligne, avant « Voir tous ». */
const SHOWN_DEVICES = 50

const { t, locale } = useI18n()
const api = useRmmClient()
const { can, status: meStatus } = useRmmMe()
const { groupName } = useMachineGroups()

useBreadcrumbs(['nav.devices', 'endOfSupport.title'])
useHead({ title: () => t('endOfSupport.title') })

const machines = ref<Machine[]>([])
const truncated = ref(false)
/** La liste a changé pendant la lecture, et encore à la relecture (sous le plafond de lecture seulement). */
const changed = ref(false)
const today = ref(new Date())
const state = ref<'pending' | 'success' | 'error'>('pending')
const errorText = ref<string | null>(null)
const opened = ref<Record<string, number>>({})

// Une seule lecture à la fois : en quitter une (nouvelle lecture, écran fermé) arrête ses requêtes.
let reading: AbortController | null = null

/** Une lecture de la liste ; `null` si elle a été abandonnée. */
async function readDevices(signal: AbortSignal) {
  // Par identifiant : un appareil rendu par deux pages n'est compté qu'une fois.
  const read = new Map<string, Machine>()
  let offset: number | null = 0
  let first: number | null = null
  let total = 0
  for (let pages = 0; offset !== null && pages < READ_MAX_PAGES; pages++) {
    const res: Awaited<ReturnType<typeof readPage>> = await readPage(offset, signal)
    if (signal.aborted) return null
    if (res.error || !res.data) return { failure: res.error }
    for (const m of res.data.items) read.set(m.id, m)
    total = res.data.total
    first ??= total
    offset = res.data.next_offset ?? null
  }
  // Les pages se lisent par position : un appareil retiré entre deux pages en fait sauter un autre. Le total
  // le révèle (un retrait et un ajout simultanés restent invisibles). Au plafond de lecture, la liste est
  // incomplète de toute façon : ni relecture ni « rechargez », le message du plafond suffit.
  const capped = offset !== null
  return { devices: [...read.values()], partial: capped || total > read.size, stable: capped || first === total }
}
const readPage = (offset: number, signal: AbortSignal) => api.GET('/machines', { params: { query: { os: 'windows', limit: READ_PAGE_SIZE, offset } }, signal })

async function load() {
  reading?.abort()
  const { signal } = (reading = new AbortController())
  state.value = 'pending'
  try {
    let result = await readDevices(signal)
    if (result?.devices && !result.stable) result = await readDevices(signal)
    if (!result) return
    if (!result.devices) {
      state.value = 'error'
      errorText.value = t(apiErrorKey(result.failure))
      return
    }
    machines.value = result.devices
    changed.value = !result.stable
    truncated.value = result.partial || !result.stable
  } catch (e) {
    if (signal.aborted) return
    state.value = 'error'
    errorText.value = t(apiErrorKey(e))
    return
  }
  refreshToday()
  opened.value = {}
  state.value = 'success'
}

// Page laissée ouverte d'un jour à l'autre : le jour est relu à minuit, au retour sur l'onglet (une machine
// en veille retarde la minuterie) et avant l'export.
function refreshToday() {
  today.value = new Date()
}
let midnight: ReturnType<typeof setTimeout> | undefined
function watchMidnight() {
  const now = new Date()
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
  midnight = setTimeout(() => {
    refreshToday()
    watchMidnight()
  }, next.getTime() - now.getTime())
}
function onVisibility() {
  if (document.visibilityState === 'visible') refreshToday()
}
onMounted(() => {
  document.addEventListener('visibilitychange', onVisibility)
  watchMidnight()
  void load()
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility)
  clearTimeout(midnight)
  reading?.abort()
})

const rows = computed(() => supportRows(machines.value, today.value))

const formatDay = (day: string) => new Intl.DateTimeFormat(intlLocale(locale.value), { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`))
const editionText = (groups: EditionGroup[]) => groups.map((g) => (g === 'single' ? '' : t(`endOfSupport.editions.${g}`))).filter(Boolean).join(', ')
function endText(row: SupportRow): string {
  if (row.end === null) return t('endOfSupport.checkVendor')
  const date = formatDay(row.end)
  if (row.state === 'ended') return t('endOfSupport.since', { date })
  if (row.state === 'supported') return t('endOfSupport.until', { date })
  const n = daysUntil(row.end, today.value)
  return n === 0 ? t('endOfSupport.lastDay', { date }) : t('endOfSupport.inDays', { n, date }, n)
}
function countText(n: number) {
  const key = changed.value ? 'deviceCountAbout' : truncated.value ? 'deviceCountAtLeast' : 'deviceCount'
  return t(`endOfSupport.${key}`, { n }, n)
}

function toggle(key: string) {
  if (opened.value[key]) delete opened.value[key]
  else opened.value[key] = SHOWN_DEVICES
}

function exportCsv() {
  refreshToday()
  const header = ['device', 'group', 'system', 'osName', 'edition', 'version', 'build', 'state', 'end', 'source', 'checkedOn'].map((k) => t(`endOfSupport.csv.${k}`))
  const csv = supportCsv(rows.value, { header, group: groupName, editions: editionText, state: (s) => t(`endOfSupport.state.${s}`) })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([`﻿${csv}`], { type: 'text/csv;charset=utf-8' }))
  // Lecture incomplète : le nom du fichier le dit aussi.
  a.download = t(truncated.value ? 'endOfSupport.csv.filenamePartial' : 'endOfSupport.csv.filename')
  a.click()
  URL.revokeObjectURL(a.href)
}
const exportDisabled = computed(() => state.value !== 'success' || !machines.value.length)
const moreItems = computed<MoreMenuItem[]>(() => [
  { label: t('endOfSupport.export'), icon: 'i-material-symbols-download-outline-rounded', disabled: exportDisabled.value, test: 'more-export', onSelect: exportCsv },
])

const columns = 'grid-cols-[minmax(260px,2fr)_170px_minmax(220px,1.4fr)_minmax(170px,0.8fr)]'
</script>

<template>
  <div class="flex flex-col gap-6">
    <!-- Au téléphone, l'en-tête de la console porte déjà le retour. -->
    <BackButton to="/devices" class="max-sm:hidden!" />
    <div class="rmm-page-head">
      <div class="flex flex-col gap-1.5">
        <h1 class="rmm-h1">{{ $t('endOfSupport.title') }}</h1>
        <p class="m-0 text-(--text-2)">{{ $t('endOfSupport.subtitle') }}</p>
        <p class="m-0 text-ui text-(--text-2)" data-test="scope">{{ $t('endOfSupport.scope', { days: SOON_DAYS }) }}</p>
      </div>
      <template v-if="can('view_machines')">
        <button type="button" class="rmm-btn max-sm:hidden!" :disabled="exportDisabled" data-test="export" @click="exportCsv">
          <RmmIcon name="download" :size="18" />{{ $t('endOfSupport.export') }}
        </button>
        <RmmMoreMenu :items="moreItems" trigger-class="rmm-icon-btn grid place-items-center rounded-(--radius-sm) border border-(--border) bg-(--surface) text-(--text-2) cursor-pointer min-[640px]:hidden!" />
      </template>
    </div>

    <div v-if="meStatus === 'success' && !can('view_machines')" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="forbidden">{{ $t('parc.forbidden') }}</div>
    <ErrorState v-else-if="state === 'error'" card :title="$t('endOfSupport.loadError')" :detail="errorText" data-test="load-error" @retry="load" />
    <div v-else-if="state === 'pending'" class="rmm-card px-5 py-16 text-center text-(--text-3)" data-test="loading">{{ $t('common.loading') }}</div>
    <template v-else>
      <div v-if="truncated" class="flex items-center gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" role="note" data-test="truncated">
        <RmmIcon name="warning" :size="18" class="text-(--warn) shrink-0" />
        <span class="flex-1 min-w-0">{{ changed ? $t('endOfSupport.changed') : $t('endOfSupport.truncated', { n: machines.length }) }}</span>
      </div>

      <div v-if="!rows.length" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="empty">{{ $t('endOfSupport.empty') }}</div>
      <div v-else class="rmm-card overflow-x-auto">
        <div class="min-w-[860px] rmm-list">
          <div class="rmm-list__head grid gap-4 px-5 py-3 border-b border-(--border) text-small font-medium text-(--text-2)" :class="columns">
            <span>{{ $t('endOfSupport.columns.system') }}</span><span>{{ $t('endOfSupport.columns.state') }}</span><span>{{ $t('endOfSupport.columns.end') }}</span><span>{{ $t('endOfSupport.columns.devices') }}</span>
          </div>
          <template v-for="row in rows" :key="row.key">
            <div class="rmm-list__row grid gap-4 items-center px-5 py-3 border-b border-(--border) text-ui" :class="columns" data-test="system-row">
              <span class="rmm-list__name min-w-0 flex flex-col">
                <span class="font-medium break-words" data-test="system">{{ row.system }}</span>
                <span v-if="editionText(row.editions)" class="text-(--text-2)" data-test="editions">{{ editionText(row.editions) }}</span>
                <a v-for="(s, i) in row.sources" :key="s.url" :href="s.url" target="_blank" rel="noopener noreferrer" class="text-small inline-flex items-center min-h-11 min-[960px]:min-h-0 self-start" data-test="source">
                  {{ $t(row.sources.length > 1 ? 'endOfSupport.sourceNumbered' : 'endOfSupport.source', { n: i + 1, date: formatDay(s.checkedOn) }) }}
                </a>
              </span>
              <span class="rmm-list__state"><SupportStatusPill :state="row.state" /></span>
              <span class="text-(--text-2)" :data-label="$t('endOfSupport.columns.end')" data-test="end">{{ endText(row) }}</span>
              <span class="rmm-list__actions">
                <button type="button" class="rmm-btn h-11 min-[960px]:h-8!" :aria-expanded="!!opened[row.key]" data-test="show-devices" @click="toggle(row.key)">
                  <RmmIcon name="devices" :size="18" />{{ countText(row.machines.length) }}
                </button>
              </span>
            </div>
            <div v-if="opened[row.key]" class="px-5 py-3 border-b border-(--border) bg-(--surface-2) flex flex-col gap-2" data-test="system-devices">
              <ul class="m-0 p-0 list-none flex flex-col">
                <li v-for="m in row.machines.slice(0, opened[row.key])" :key="m.id" class="flex items-center gap-x-3 gap-y-1 flex-wrap py-1.5" data-test="system-device">
                  <NuxtLink :to="`/devices/${m.id}`" class="font-semibold inline-flex items-center min-h-11 min-[960px]:min-h-0">{{ m.hostname }}</NuxtLink>
                  <span class="text-ui text-(--text-2)">{{ [groupName(m.group_id), m.os_name, m.os_build].filter(Boolean).join(' · ') }}</span>
                </li>
              </ul>
              <button v-if="row.machines.length > (opened[row.key] ?? 0)" type="button" class="rmm-btn h-11 min-[960px]:h-8! self-start" data-test="all-devices" @click="opened[row.key] = row.machines.length">{{ $t('endOfSupport.seeAll') }}</button>
            </div>
          </template>
        </div>
      </div>
    </template>
  </div>
</template>
