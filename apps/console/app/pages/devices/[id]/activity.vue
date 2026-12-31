<script setup lang="ts">
// Onglet « Activité » du détail d'un appareil (issue #456) : ce qui a été fait sur lui, du plus récent au
// plus ancien, filtrable par type et par période (filtres dans l'URL). Prises en main, terminaux, fichiers et
// changements de groupe viennent du journal d'audit : sans le droit de le lire, l'API ne les rend pas, et
// l'écran le dit au lieu de laisser croire qu'il n'y en a pas eu.
import { useDeviceContext } from '~/composables/useDeviceContext'
import { apiErrorKey } from '~/utils/api-errors'
import { ACTIVITY_ICONS, ACTIVITY_TONE, activityKinds, activityLabel, activityLink, activityNoEffectKey, activityTitleKey, NO_EFFECT_TONE, parseActivityQuery, toActivityApiQuery, toActivityRouteQuery, type ActivityEntry, type ActivityFilters } from '~/utils/device-activity'
import type { FilterChip } from '~/utils/filter-chips'
import { formatDate, formatTime } from '~/utils/parc-format'
import { SCHEDULER_AUTHOR } from '~/utils/scheduled-tasks'
import { formatClock } from '~/utils/terminal-recording'

const { t, locale } = useI18n()
const api = useRmmClient()
const route = useRoute()
const router = useRouter()
const { machine } = useDeviceContext()
const { can, status: meStatus } = useRmmMe()

const ready = computed(() => meStatus.value !== 'idle' && meStatus.value !== 'pending')
const canViewAudit = computed(() => can('view_audit'))
const kinds = computed(() => activityKinds(canViewAudit.value))
const filters = computed(() => parseActivityQuery(route.query, canViewAudit.value))
const filtered = computed(() => !!(filters.value.kind || filters.value.since || filters.value.until))
function update(patch: Partial<ActivityFilters>) {
  void router.replace({ path: route.path, query: toActivityRouteQuery({ ...filters.value, offset: 0, ...patch }) })
}

const filtersOpen = ref(false)
const chips = computed<FilterChip[]>(() =>
  (['since', 'until'] as const).filter((key) => filters.value[key]).map((key) => ({ key, label: t('common.filterChip', { label: t(`audit.filters.${key}`), value: filters.value[key] }) })),
)

const entries = ref<ActivityEntry[]>([])
const nextOffset = ref<number | null>(null)
const journalIncluded = ref(true)
const historyDays = ref<number | null>(null)
const state = ref<'pending' | 'success' | 'error'>('pending')
const errorText = ref<string | null>(null)
let seq = 0

async function load() {
  const id = machine.value?.id
  if (!id || !ready.value) return
  const mine = ++seq
  state.value = 'pending'
  try {
    const { data, error } = await api.GET('/machines/{id}/activity', { params: { path: { id }, query: toActivityApiQuery(filters.value) } })
    if (mine !== seq) return
    if (error || !data) {
      state.value = 'error'
      errorText.value = t(apiErrorKey(error))
      return
    }
    entries.value = data.items
    nextOffset.value = data.next_offset ?? null
    journalIncluded.value = data.journal_included
    historyDays.value = data.history_days ?? null
    state.value = 'success'
  } catch (e) {
    if (mine !== seq) return
    state.value = 'error'
    errorText.value = t(apiErrorKey(e))
  }
}
watch(() => JSON.stringify([machine.value?.id, ready.value, toActivityApiQuery(filters.value)]), () => void load(), { immediate: true })

// Noms des auteurs : membres de l'organisation, servis par la console ; à défaut, l'identifiant.
const members = ref<Record<string, string>>({})
onMounted(async () => {
  try {
    const list = await $fetch<{ userId: string; name: string; email: string }[]>('/api/console/members')
    members.value = Object.fromEntries(list.map((m) => [m.userId, m.name || m.email]))
  } catch {
    members.value = {}
  }
})

function actorLabel(e: ActivityEntry): string {
  if (e.actor_kind === 'device') return t('devices.activity.actor.device')
  if (e.actor_kind === 'system') return t(e.actor_id === SCHEDULER_AUTHOR ? 'scheduledTasks.author' : 'audit.actorKind.system')
  const name = members.value[e.actor_id ?? ''] ?? e.actor_id ?? ''
  return e.via_ai ? t('devices.activity.actor.ai', { name }) : name
}

/** Passage d'une tâche planifiée lancé par une personne (#460). */
const byHand = (e: ActivityEntry) => !!e.scheduled_task_id && e.actor_kind === 'user'

const noEffect = (e: ActivityEntry) => activityNoEffectKey(e, machine.value?.os_family)

const days = computed(() => {
  const groups: { label: string; items: ActivityEntry[] }[] = []
  for (const e of entries.value) {
    const label = formatDate(e.occurred_at, locale.value)
    const last = groups[groups.length - 1]
    if (last?.label === label) last.items.push(e)
    else groups.push({ label, items: [e] })
  }
  return groups
})
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="flex flex-col gap-0.5">
      <h2 class="rmm-h2">{{ $t('devices.activity.title') }}</h2>
      <p v-if="historyDays !== null" class="m-0 text-ui text-(--text-2)" data-test="activity-history">{{ $t('devices.activity.history', { n: historyDays }, historyDays) }}</p>
    </div>

    <div class="flex items-center gap-3 flex-wrap">
      <select class="rmm-input w-auto! cursor-pointer" :value="filters.kind" :aria-label="$t('devices.activity.filterKind')" data-test="activity-kind" @change="update({ kind: ($event.target as HTMLSelectElement).value as ActivityFilters['kind'] })">
        <option value="">{{ $t('devices.activity.anyKind') }}</option>
        <option v-for="k in kinds" :key="k" :value="k">{{ $t(`devices.activity.kind.${k}`) }}</option>
      </select>
      <FilterPanel v-model:open="filtersOpen" :count="chips.length">
        <div class="grid grid-cols-[repeat(auto-fit,minmax(200px,1fr))] gap-3">
          <label class="flex flex-col gap-1.5">
            <span class="rmm-label">{{ $t('audit.filters.since') }}</span>
            <input type="date" class="rmm-input" :value="filters.since" data-test="activity-since" @change="update({ since: ($event.target as HTMLInputElement).value })">
          </label>
          <label class="flex flex-col gap-1.5">
            <span class="rmm-label">{{ $t('audit.filters.until') }}</span>
            <input type="date" class="rmm-input" :value="filters.until" data-test="activity-until" @change="update({ until: ($event.target as HTMLInputElement).value })">
          </label>
        </div>
      </FilterPanel>
    </div>
    <FilterChips :chips="chips" @remove="(key) => update(key === 'since' ? { since: '' } : { until: '' })" />

    <div v-if="state === 'success' && !journalIncluded" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--surface-2) text-ui text-(--text-2)" role="note" data-test="activity-restricted">
      <RmmIcon name="info" :size="18" class="shrink-0" />
      <span>{{ $t('devices.activity.restricted') }}</span>
    </div>

    <ErrorState v-if="state === 'error'" card :title="$t('devices.activity.loadError')" :detail="errorText" data-test="load-error" @retry="load" />
    <div v-else-if="state === 'pending' && entries.length === 0" class="rmm-card px-5 py-16 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
    <!-- Page au-delà de la fin (lien ancien, historique purgé) : l'appareil peut avoir une activité. -->
    <div v-else-if="entries.length === 0 && filters.offset > 0" class="rmm-card px-5 py-16 flex flex-col items-center gap-3 text-center text-(--text-2)" data-test="activity-past-end">
      {{ $t('devices.activity.pastEnd') }}
      <button type="button" class="rmm-btn" data-test="activity-first" @click="update({})">{{ $t('devices.activity.firstPage') }}</button>
    </div>
    <div v-else-if="entries.length === 0" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="activity-empty">{{ $t(filtered ? 'devices.activity.emptyFiltered' : 'devices.activity.empty') }}</div>
    <template v-else>
      <section v-for="d in days" :key="d.label" class="flex flex-col gap-2.5" :class="state === 'pending' ? 'opacity-60' : ''">
        <h3 class="m-0 text-ui font-semibold text-(--text-2)">{{ d.label }}</h3>
        <ul class="rmm-card m-0 p-0 list-none">
          <li
            v-for="(e, i) in d.items"
            :key="`${e.kind}-${e.id}`"
            class="grid grid-cols-[44px_32px_minmax(0,1fr)] sm:grid-cols-[56px_32px_minmax(0,1fr)_auto] items-start gap-x-3 sm:gap-x-4 gap-y-2 px-4 sm:px-5 py-3.5"
            :class="i > 0 ? 'border-t border-(--border)' : ''"
            :data-kind="e.kind"
            data-test="activity-row"
          >
            <span class="font-mono text-ui text-(--text-2) pt-1.5">{{ formatTime(e.occurred_at, locale) }}</span>
            <span class="size-8 grid place-items-center rounded-(--radius-sm) bg-(--surface-2) text-(--text-2)"><RmmIcon :name="ACTIVITY_ICONS[e.kind]" :size="18" /></span>
            <div class="min-w-0 flex flex-col gap-0.5 [overflow-wrap:anywhere]">
              <span class="font-medium">{{ $t(activityTitleKey(e)) }}</span>
              <span v-if="activityLabel(e)" class="text-ui" :class="e.kind === 'script' || e.kind === 'file' ? 'font-mono' : ''" data-test="activity-label">{{ activityLabel(e) }}</span>
              <span v-if="noEffect(e)" class="text-ui" data-test="activity-no-effect">{{ $t(noEffect(e)!) }}</span>
              <!-- Le « · » termine l'élément qui le précède : il ne commence jamais une ligne (#125). -->
              <span class="flex gap-x-1.5 flex-wrap text-ui text-(--text-2)">
                <span data-test="activity-actor">{{ actorLabel(e) }}<span v-if="byHand(e) || e.duration_ms != null" aria-hidden="true">&nbsp;·</span></span>
                <span v-if="byHand(e)" data-test="activity-manual">{{ $t('scheduledTasks.manual') }}<span v-if="e.duration_ms != null" aria-hidden="true">&nbsp;·</span></span>
                <span v-if="e.duration_ms != null" data-test="activity-duration">{{ $t('devices.activity.duration', { duration: formatClock(e.duration_ms) }) }}</span>
              </span>
              <NuxtLink v-if="activityLink(e)" :to="activityLink(e)!.to" class="self-start inline-flex items-center min-h-11 min-[960px]:min-h-0 text-ui" data-test="activity-link">{{ $t(activityLink(e)!.key) }}</NuxtLink>
            </div>
            <span class="rmm-pill max-sm:col-start-3 justify-self-start" :class="noEffect(e) ? NO_EFFECT_TONE : ACTIVITY_TONE[e.outcome]" data-test="activity-outcome">{{ $t(noEffect(e) ? 'devices.activity.noEffect' : `devices.activity.outcome.${e.outcome}`) }}</span>
          </li>
        </ul>
      </section>
    </template>

    <div v-if="filters.offset > 0 || nextOffset !== null" class="flex justify-end gap-2">
      <button type="button" class="rmm-btn" :disabled="filters.offset === 0" data-test="activity-previous" @click="update({ offset: Math.max(0, filters.offset - filters.limit) })"><RmmIcon name="chevron-left" :size="18" />{{ $t('parc.previous') }}</button>
      <button type="button" class="rmm-btn" :disabled="nextOffset === null" data-test="activity-next" @click="update({ offset: nextOffset ?? filters.offset })">{{ $t('parc.next') }}<RmmIcon name="chevron-right" :size="18" /></button>
    </div>
  </div>
</template>
