<script setup lang="ts">
// « À traiter » (#523) : cinq compteurs du parc, chacun ouvrant la liste déjà filtrée. État lu à
// l'ouverture et sur « Actualiser » : ni seuil réglable, ni alerte, ni notification (N1).
//
// Six lectures en parallèle, aucune en boucle : quatre `GET /machines` d'une ligne, `GET /windows-updates`
// et `GET /features` (la ligne des correctifs disparaît quand « Paquets et correctifs » est coupé). Chaque
// ligne échoue et se relit seule ; un nombre relu en échec est effacé, jamais gardé ni remplacé par 0.
//
// L'état est local à la page : un changement d'organisation la remonte (SessionScopeBoundary), rien de la
// précédente n'y reste.
import { apiErrorKey } from '~/utils/api-errors'
import { ATTENTION_LINES, machineCountQuery, updatesCountQuery, type AttentionKey, type AttentionLine } from '~/utils/needs-attention'
import { formatDateTime, intlLocale } from '~/utils/parc-format'

interface LineState {
  pending: boolean
  failed: boolean
  value: number | null
  /** Correctifs : appareils Windows sans relevé récent, à côté du nombre. */
  outdated: number
}

const { t, locale } = useI18n()
const api = useRmmClient()
const { can, status: meStatus } = useRmmMe()

useBreadcrumbs(['attention.title'])
useHead({ title: () => t('attention.title') })

const blank = (): LineState => ({ pending: true, failed: false, value: null, outdated: 0 })
const states = reactive<Record<AttentionKey, LineState>>({ help: blank(), disk: blank(), absent: blank(), updates: blank(), inventory: blank() })
/**
 * « Paquets et correctifs », d'après la dernière réponse de `GET /features` : la ligne des correctifs n'est
 * montrée qu'une fois cette réponse connue (`failed` : lecture en échec, la ligne le dit).
 */
const packages = ref<'unknown' | 'on' | 'off' | 'failed'>('unknown')
const readAt = ref<string | null>(null)
const errorText = ref<string | null>(null)
/** Bilan de la dernière lecture, pour la seule zone annoncée aux lecteurs d'écran. */
const announcement = ref('')

const allowed = computed(() => ATTENTION_LINES.filter((line) => can(line.capability)))
const lines = computed(() => allowed.value.filter((line) => !line.feature || packages.value === 'on' || packages.value === 'failed'))
// Une ligne encore masquée compte : on ne conclut pas avant sa réponse.
const pending = computed(() => allowed.value.some((line) => states[line.key].pending))
const allFailed = computed(() => !pending.value && lines.value.length > 0 && lines.value.every((line) => states[line.key].failed))

interface Count { value: number, outdated: number }

async function countMachines(line: AttentionLine): Promise<Count> {
  const { data, error } = await api.GET('/machines', { params: { query: machineCountQuery(line.to) } })
  if (error || !data) throw error
  return { value: data.total, outdated: 0 }
}

/** `null` : fonctionnalité coupée, la ligne est masquée quel que soit le sort de la lecture des correctifs. */
async function countUpdates(line: AttentionLine, current: () => boolean): Promise<Count | null> {
  // Les deux lectures partent ensemble ; la réponse des fonctionnalités est appliquée sans attendre l'autre.
  const updates = Promise.allSettled([api.GET('/windows-updates', { params: { query: updatesCountQuery(line.to) } })])
  const features = await api.GET('/features')
  if (features.error || !features.data) throw features.error
  if (current()) packages.value = features.data.packages ? 'on' : 'off'
  if (!features.data.packages) return null
  const [result] = await updates
  if (result.status === 'rejected') throw result.reason
  const { data, error } = result.value
  if (error || !data) throw error
  return { value: data.total, outdated: data.summary.never + data.summary.failed + data.summary.stale }
}

// Seule la réponse à la dernière demande d'une ligne est affichée.
const tickets: Record<AttentionKey, number> = { help: 0, disk: 0, absent: 0, updates: 0, inventory: 0 }

/** Lit une ligne ; vrai si elle a abouti. */
async function read(line: AttentionLine): Promise<boolean> {
  const ticket = ++tickets[line.key]
  const current = () => ticket === tickets[line.key]
  const state = states[line.key]
  state.pending = true
  state.failed = false
  try {
    const count = line.unit === 'updates' ? await countUpdates(line, current) : await countMachines(line)
    if (!current()) return false
    state.value = count?.value ?? null
    state.outdated = count?.outdated ?? 0
    state.pending = false
    return true
  } catch (error) {
    if (!current()) return false
    // Sans réponse sur les fonctionnalités, la ligne est montrée « Indisponible ».
    if (line.feature) packages.value = 'failed'
    state.value = null
    state.outdated = 0
    state.failed = true
    state.pending = false
    errorText.value = t(apiErrorKey(error))
    return false
  }
}

let loads = 0
async function load() {
  const mine = ++loads
  errorText.value = null
  announcement.value = ''
  await Promise.all(allowed.value.map(read))
  if (mine !== loads) return
  // L'heure date des valeurs affichées : une ligne masquée ou encore relue par « Réessayer » n'en donne aucune.
  readAt.value = lines.value.some((line) => states[line.key].value !== null) ? new Date().toISOString() : null
  announce()
}

function announce() {
  if (pending.value) return
  const failed = lines.value.filter((line) => states[line.key].failed).length
  announcement.value = t('attention.summary', { read: num(lines.value.length - failed), failed: num(failed) })
}
// Le droit de lecture arrive avec `GET /me` : rien n'est demandé avant.
watch(meStatus, (status) => {
  if (status === 'success') void load()
}, { immediate: true })

// Le bouton « Réessayer » disparaît dès la relecture : le focus reste sur la ligne, pour le clavier.
async function retry(line: AttentionLine, event: Event) {
  ;(event.currentTarget as HTMLElement).closest('li')?.querySelector('a')?.focus()
  announcement.value = ''
  await read(line)
  announce()
}

const num = (n: number) => new Intl.NumberFormat(intlLocale(locale.value)).format(n)
</script>

<template>
  <div class="flex flex-col gap-6">
    <!-- Seule zone annoncée, toujours présente : le bilan d'une lecture ou d'une relecture. -->
    <p class="sr-only" role="status" data-test="attention-status">{{ announcement }}</p>
    <div class="rmm-page-head" data-test="page-head">
      <div class="flex flex-col gap-1.5">
        <h1 class="rmm-h1">{{ $t('attention.title') }}</h1>
        <p class="m-0 text-(--text-2)">{{ $t('attention.subtitle') }}</p>
      </div>
      <div v-if="meStatus === 'success' && lines.length" class="flex items-center gap-3 flex-wrap">
        <span v-if="readAt" class="text-ui text-(--text-3)" :class="{ 'opacity-50': pending }" data-test="attention-read-at">{{ $t('attention.readAt', { date: formatDateTime(readAt, locale) }) }}</span>
        <button type="button" class="rmm-btn" :disabled="pending" data-test="attention-refresh" @click="load">
          <RmmIcon name="refresh" :size="18" />{{ $t('attention.refresh') }}
        </button>
      </div>
    </div>

    <RightsUnreadable v-if="meStatus === 'error'" />
    <div v-else-if="meStatus !== 'success'" class="rmm-card px-5 py-16 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
    <div v-else-if="!allowed.length" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="forbidden">{{ $t('parc.forbidden') }}</div>
    <ErrorState v-else-if="allFailed" card :title="$t('attention.loadError')" :detail="errorText" data-test="attention-error" @retry="load" />
    <section v-else class="rmm-card overflow-hidden">
      <ul class="rmm-list m-0 p-0 list-none" :aria-busy="pending">
        <li
          v-for="line in lines"
          :key="line.key"
          class="rmm-list__row relative grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-4 px-5 py-4 border-b border-(--border) last:border-b-0 hover:bg-(--surface-2)"
          :data-test="`attention-line-${line.key}`"
        >
          <span class="rmm-list__inline text-(--text-2)"><RmmIcon :name="line.icon" :size="22" /></span>
          <div class="rmm-list__name flex flex-col gap-0.5 min-w-0">
            <NuxtLink
              :to="line.to"
              class="rmm-list__link font-semibold text-(--text) no-underline hover:no-underline after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:outline-(--accent) focus-visible:after:-outline-offset-2"
              :aria-describedby="`attention-${line.key}-value attention-${line.key}-hint`"
            >{{ $t(`attention.lines.${line.key}.label`) }}</NuxtLink>
            <!--
              Au téléphone, « sans relevé récent » passe sous la précision : à côté du nombre, il écraserait le
              libellé. Le lien décrit les deux conteneurs, jamais ces textes : seul celui affiché est lu.
            -->
            <div :id="`attention-${line.key}-hint`" class="flex flex-col gap-0.5">
              <span class="text-ui text-(--text-2)">{{ $t(`attention.lines.${line.key}.hint`) }}</span>
              <span v-if="states[line.key].outdated" class="sm:hidden text-small text-(--warn)" data-test="attention-outdated-phone">{{ $t('attention.outdated', { n: num(states[line.key].outdated) }, states[line.key].outdated) }}</span>
            </div>
          </div>
          <div class="rmm-list__state flex items-center gap-3">
            <!-- Au téléphone, « Réessayer » passe sous « Indisponible » : côte à côte, ils écrasent le libellé. -->
            <div class="flex flex-col items-end gap-1.5 sm:flex-row sm:items-center sm:gap-3">
              <div :id="`attention-${line.key}-value`" class="flex flex-col items-end text-right" :class="{ 'opacity-50': states[line.key].pending }" data-test="attention-value">
                <template v-if="states[line.key].value !== null">
                  <span v-if="states[line.key].value === 0" class="flex flex-col items-end sm:flex-row sm:items-baseline sm:gap-2 text-(--text-3)">
                    <span class="rmm-h2 text-(--text-3)">{{ num(0) }}</span>{{ ' ' }}
                    <span class="text-ui">{{ $t(`attention.none.${line.unit}`) }}</span>
                  </span>
                  <span v-else class="flex flex-col items-end sm:flex-row sm:items-baseline sm:gap-1.5">
                    <span class="rmm-h2">{{ num(states[line.key].value!) }}</span>{{ ' ' }}
                    <span class="text-ui text-(--text-2)">{{ $t(`attention.unit.${line.unit}`, states[line.key].value!) }}</span>
                  </span>
                  <span v-if="states[line.key].outdated" class="max-sm:hidden text-small text-(--warn)" data-test="attention-outdated">{{ $t('attention.outdated', { n: num(states[line.key].outdated) }, states[line.key].outdated) }}</span>
                </template>
                <span v-else-if="states[line.key].failed" class="text-ui text-(--err)" data-test="attention-unavailable">{{ $t('attention.unavailable') }}</span>
                <span v-else class="text-ui text-(--text-3)">{{ $t('common.loading') }}</span>
              </div>
              <button
                v-if="states[line.key].failed"
                type="button"
                class="rmm-btn relative z-1"
                :aria-label="$t('attention.retryLine', { line: $t(`attention.lines.${line.key}.label`) })"
                data-test="attention-retry"
                @click="retry(line, $event)"
              >{{ $t('common.retry') }}</button>
            </div>
            <RmmIcon name="chevron-right" :size="18" class="text-(--text-3)" />
          </div>
        </li>
      </ul>
    </section>
  </div>
</template>
