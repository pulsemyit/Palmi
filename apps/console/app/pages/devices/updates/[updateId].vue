<script setup lang="ts">
// Un correctif du parc (#450, #451) : sa fiche et les appareils où il manque.
//
// La création d'un déploiement reçoit des appareils mais pas une sélection de correctifs : elle installe
// tous les correctifs en attente. L'écran le dit avant le clic ; pour en choisir, la fiche d'un appareil.
import type { Schemas } from '@rmm/api-client'

import { useMachineGroups } from '~/composables/useMachineGroups'
import { apiErrorKey } from '~/utils/api-errors'
import { backToList } from '~/utils/back-to-list'
import { MAX_SELECTION } from '~/utils/device-query'
import { FLEET_PAGE_SIZE, kbText, parseFleetQuery, type FleetSeverity } from '~/utils/fleet-updates'
import { deploymentLink } from '~/utils/packages'
import { formatDateTime } from '~/utils/parc-format'
import { SEVERITY_PILL } from '~/utils/windows-updates'

type Machine = Schemas['FleetUpdateMachineDto']

const { t, locale } = useI18n()
const api = useRmmClient()
const route = useRoute()
const router = useRouter()
const { can, status: meStatus } = useRmmMe()
const { groupName } = useMachineGroups()

const back = backToList(router.options.history.state.back, '/devices/updates')
const updateId = String((route.params as { updateId?: string }).updateId ?? '')
const group = parseFleetQuery(route.query).group

const update = ref<Schemas['FleetUpdateDto'] | null>(null)
const items = ref<Machine[]>([])
const next = ref<number | null>(null)
const total = ref(0)
const pending = ref(true)
const errorText = ref<string | null>(null)

const title = computed(() => update.value?.title ?? t('fleetUpdates.columns.update'))
const crumbs = useBreadcrumbs()
watchEffect(() => {
  crumbs.value = ['nav.devices', { key: 'fleetUpdates.title', to: '/devices/updates' }, { text: title.value }]
})
useHead({ title: () => title.value })

async function load(limit = FLEET_PAGE_SIZE) {
  pending.value = true
  errorText.value = null
  const query = { ...(group ? { group_id: group } : {}), limit, offset: next.value ?? 0 }
  try {
    const { data, error } = await api.GET('/windows-updates/{update_id}/machines', { params: { path: { update_id: updateId }, query } })
    if (error || !data) {
      errorText.value = t(apiErrorKey(error))
      return
    }
    update.value = data.update ?? null
    items.value = [...items.value, ...data.items]
    next.value = data.next_offset ?? null
    total.value = data.total
  } catch (e) {
    errorText.value = t(apiErrorKey(e))
  } finally {
    pending.value = false
  }
}
void load()
// « Voir tous » : les pages restantes, à la taille la plus grande que l'API accepte.
async function loadAll() {
  do {
    await load(200)
  } while (!errorText.value && next.value !== null)
}

const installLink = computed(() => deploymentLink(items.value.slice(0, MAX_SELECTION).map((m) => m.machine_id), { kind: 'windows_updates' }))

const STATUS_PILL: Record<Machine['scan_status'], string> = {
  never: 'bg-(--warn-soft) text-(--warn)',
  failed: 'bg-(--err-soft) text-(--err)',
  stale: 'bg-(--warn-soft) text-(--warn)',
  current: 'bg-(--neutral-soft) text-(--neutral)',
}
const severityClass = (s: FleetSeverity) => (s === 'unspecified' ? 'bg-(--neutral-soft) text-(--neutral)' : SEVERITY_PILL[s])
const severityText = (s: FleetSeverity) => (s === 'unspecified' ? t('fleetUpdates.unspecified') : t(`updates.severity.${s}`))
const scanDate = (m: Machine) => (m.collected_at ? formatDateTime(m.collected_at, locale.value) : t('fleetUpdates.noScan'))
</script>

<template>
  <div class="flex flex-col gap-6">
    <!-- Au téléphone, l'en-tête de la console porte déjà le retour. -->
    <BackButton :to="back" class="max-sm:hidden!" />
    <div class="flex flex-col gap-1.5 min-w-0">
      <h1 class="rmm-h1 break-words">{{ title }}</h1>
      <p v-if="update" class="m-0 flex items-center gap-2 flex-wrap text-(--text-2)" data-test="summary">
        <span class="font-mono">{{ kbText(update.kb_article_ids) || '—' }}</span>
        <span class="rmm-pill h-[22px]!" :class="severityClass(update.severity)">{{ severityText(update.severity) }}</span>
        <span v-if="update.reboot_required" class="rmm-pill h-[22px]! bg-(--warn-soft) text-(--warn)">{{ $t('updates.reboot') }}</span>
        <span>{{ $t('fleetUpdates.deviceCount', { n: update.machine_count }, update.machine_count) }}</span>
        <span v-if="update.min_revision !== update.max_revision" data-test="revisions">{{ $t('fleetUpdates.revisions', { min: update.min_revision, max: update.max_revision }) }}</span>
        <span v-if="group">{{ groupName(group) }}</span>
      </p>
    </div>

    <div v-if="meStatus === 'success' && !can('view_machines')" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="forbidden">{{ $t('parc.forbidden') }}</div>
    <ErrorState v-else-if="errorText && !items.length" card :title="$t('fleetUpdates.loadError')" :detail="errorText" data-test="load-error" @retry="load()" />
    <div v-else-if="pending && !items.length" class="rmm-card px-5 py-10 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
    <div v-else-if="!items.length" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="empty">{{ $t('fleetUpdates.unknownUpdate') }}</div>
    <div v-else class="rmm-card px-5 py-3 flex flex-col gap-2" data-test="update-devices">
      <ul class="m-0 p-0 list-none flex flex-col">
        <li v-for="m in items" :key="m.machine_id" class="flex items-center gap-x-3 gap-y-1 flex-wrap py-1.5" data-test="update-device">
          <NuxtLink :to="`/devices/${m.machine_id}/updates`" class="font-semibold inline-flex items-center min-h-11 min-[960px]:min-h-0">{{ m.hostname }}</NuxtLink>
          <span class="text-ui text-(--text-2)">{{ groupName(m.group_id) }} · {{ $t('fleetUpdates.scannedAt', { date: scanDate(m) }) }}</span>
          <span v-if="m.scan_status !== 'current'" class="rmm-pill h-[22px]!" :class="STATUS_PILL[m.scan_status]" data-test="scan-status">{{ $t(`fleetUpdates.status.${m.scan_status}`) }}</span>
        </li>
      </ul>
      <span v-if="pending" class="text-ui text-(--text-3)">{{ $t('common.loading') }}</span>
      <FormError :message="errorText" />
      <div v-if="!pending && (next !== null || errorText)" class="flex items-center gap-3 flex-wrap">
        <span class="text-ui text-(--text-2)" data-test="shown-of">{{ $t('fleetUpdates.shownOf', { shown: items.length, total }) }}</span>
        <button type="button" class="rmm-btn h-11 min-[960px]:h-8!" data-test="all-devices" @click="loadAll">{{ $t('fleetUpdates.seeAll') }}</button>
      </div>
      <div v-if="can('install_patches')" class="flex items-center gap-3 flex-wrap pt-1">
        <span class="text-ui text-(--text-2)" data-test="install-warning">{{ $t('fleetUpdates.installWarning') }}</span>
        <span v-if="items.length > MAX_SELECTION" class="text-ui text-(--warn)" data-test="install-truncated">{{ $t('fleetUpdates.installTruncated', { max: MAX_SELECTION }) }}</span>
        <NuxtLink :to="installLink" class="rmm-btn h-11 min-[960px]:h-8! no-underline hover:no-underline" data-test="install">
          <RmmIcon name="update" :size="18" />{{ $t('devices.selection.updates') }}
        </NuxtLink>
      </div>
    </div>
  </div>
</template>
