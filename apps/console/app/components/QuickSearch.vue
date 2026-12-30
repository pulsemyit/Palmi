<script setup lang="ts">
// Recherche rapide de l'en-tête, ouverte aussi par Ctrl+K ou ⌘K (#457, écart E29) : appareils, scripts,
// paquets, tâches planifiées et pages de la console (utils/quick-search.ts). La coque la place sous
// `SessionScopeBoundary` : elle parle avec le jeton de l'organisation affichée et repart vide quand
// celle-ci change.
//
// Les appareils sont cherchés par le serveur, à chaque recherche. Scripts, paquets et tâches sont lus une
// fois par ouverture, à la première recherche, puis filtrés ici : rien n'en reste après la fermeture ni
// d'une organisation à l'autre. Une lecture en échec est retentée à la recherche suivante.
// Dernière frappe gagnante : chaque frappe annule la recherche d'appareils et ferme la porte aux réponses
// de la précédente.
// Le focus reste dans le champ ; ↑ ↓ changent de résultat, ← → d'action sur un appareil, Entrée ouvre.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'

import { apiErrorKey } from '~/utils/api-errors'
import {
  allowedFamilies,
  deviceActions,
  isSearchShortcut,
  keyboardIsCaptured,
  LIST_LIMIT,
  matching,
  MAX_QUERY,
  MAX_SHOWN,
  type RemoteFamily,
  REMOTE_FAMILIES,
  SEARCH_DELAY_MS,
  searchable,
  visiblePages,
} from '~/utils/quick-search'

interface Choice {
  id: string
  label: string
  /** Nom lu par un lecteur d'écran, quand le libellé seul ne dit pas de quoi il s'agit. */
  name?: string
  icon: string
  to: string
}
interface Row {
  key: string
  title: string
  detail?: string
  choices: Choice[]
  /** Appareil : ses pages sont proposées côte à côte sous son nom. */
  device?: boolean
}
interface FamilyResult {
  rows: Row[]
  /** Résultats trouvés mais non affichés. */
  more: number
  /** Liste plus longue que la page lue : la recherche n'en a vu que le début. */
  partial: boolean
  error: string | null
}
interface Group extends FamilyResult {
  family: RemoteFamily | 'pages'
}

const { t } = useI18n()
const route = useRoute()
const client = useRmmClient()
const { can, canStop, ready, status: meStatus } = useRmmMe()
const { isInstanceAdmin, allowed } = useConsole()
// Lu sans charger : interroger la facturation sans y avoir droit enverrait un appel refusé.
const billingState = useState<string>('rmm-billing-state', () => 'idle')

const open = ref(false)
const query = ref('')
const results = shallowRef<Partial<Record<RemoteFamily, FamilyResult>>>({})
const pending = ref(false)
/** Choix désigné au clavier ou à la souris ; `null` : le premier. */
const activeId = ref<string | null>(null)

const trigger = ref<HTMLButtonElement | null>(null)
const input = ref<HTMLInputElement | null>(null)
const mac = import.meta.client && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

// ---------------------------------------------------------------- requêtes

let current: AbortController | null = null
let timer: ReturnType<typeof setTimeout> | undefined

function cancel() {
  clearTimeout(timer)
  current?.abort()
  current = null
}

function reset() {
  cancel()
  results.value = {}
  pending.value = false
  activeId.value = null
}

function found<T>(items: readonly T[], row: (item: T) => Row, more: number, partial = false): FamilyResult {
  return { rows: items.map(row), more, partial, error: null }
}

const failed = (error: unknown): FamilyResult => ({ rows: [], more: 0, partial: false, error: t(apiErrorKey(error)) })

// Listes lues pour l'ouverture en cours : seuls les textes cherchés et les lignes sont gardés.
type ListFamily = Exclude<RemoteFamily, 'devices'>
interface Entry {
  texts: string[]
  row: Row
}
type ListRead = { entries: Entry[]; partial: boolean } | { error: unknown }

const lists = new Map<ListFamily, Promise<ListRead>>()
/** Coupe les lectures de listes à la fermeture ; une frappe, elle, ne les annule pas. */
let opening = new AbortController()

function forgetLists() {
  opening.abort()
  opening = new AbortController()
  lists.clear()
}

async function readList(family: ListFamily, signal: AbortSignal): Promise<ListRead> {
  const read = <T,>(data: { items: T[]; next_offset?: number | null }, entry: (item: T) => Entry): ListRead => ({
    entries: data.items.map(entry),
    partial: data.next_offset != null,
  })
  try {
    switch (family) {
      case 'scripts': {
        const { data, error } = await client.GET('/scripts', { params: { query: { limit: LIST_LIMIT } }, signal })
        if (!data) return { error }
        return read(data, (s) => ({
          texts: [s.name, s.description],
          row: single(`scripts-${s.id}`, s.name, s.description, 'code', `/scripts?${new URLSearchParams({ q: s.name })}`),
        }))
      }
      case 'packages': {
        const { data, error } = await client.GET('/packages', { params: { query: { limit: LIST_LIMIT } }, signal })
        if (!data) return { error }
        return read(data, (p) => ({ texts: [p.name, p.description], row: single(`packages-${p.id}`, p.name, p.description, 'deployed-code', `/packages/${p.id}`) }))
      }
      case 'scheduledTasks': {
        const { data, error } = await client.GET('/scheduled-tasks', { params: { query: { limit: LIST_LIMIT } }, signal })
        if (!data) return { error }
        return read(data, (task) => ({ texts: [task.name], row: single(`tasks-${task.id}`, task.name, undefined, 'event-repeat', `/scheduled-tasks/${task.id}`) }))
      }
    }
  } catch (error) {
    return { error }
  }
}

function list(family: ListFamily): Promise<ListRead> {
  const known = lists.get(family)
  if (known) return known
  const read = readList(family, opening.signal)
  lists.set(family, read)
  void read.then((result) => {
    if ('error' in result && lists.get(family) === read) lists.delete(family)
  })
  return read
}

async function searchDevices(term: string, signal: AbortSignal): Promise<FamilyResult> {
  try {
    const { data, error } = await client.GET('/machines', { params: { query: { q: term, limit: MAX_SHOWN } }, signal })
    if (!data) return failed(error)
    return found(
      data.items.slice(0, MAX_SHOWN),
      (m) => ({
        key: `devices-${m.id}`,
        device: true,
        title: m.hostname,
        detail: [t(`devices.status.${m.disabled_at ? 'disabled' : m.status}`), m.os_name].filter(Boolean).join(' · '),
        choices: deviceActions(m, can).map((action) => ({
          id: `${m.id}-${action.key}`,
          label: t(`quickSearch.actions.${action.key}`),
          name: t(`quickSearch.actionNamed.${action.key}`, { name: m.hostname }),
          icon: action.icon,
          to: action.to,
        })),
      }),
      Math.max(0, data.total - MAX_SHOWN),
    )
  } catch (error) {
    return failed(error)
  }
}

async function fetchFamily(family: RemoteFamily, term: string, signal: AbortSignal): Promise<FamilyResult> {
  if (family === 'devices') return searchDevices(term, signal)
  const read = await list(family)
  if ('error' in read) return failed(read.error)
  const hits = matching(read.entries, term, (entry) => entry.texts)
  return found(hits.slice(0, MAX_SHOWN), (entry) => entry.row, Math.max(0, hits.length - MAX_SHOWN), read.partial)
}

function single(key: string, title: string, detail: string | undefined, icon: string, to: string): Row {
  return { key, title, detail: detail || undefined, choices: [{ id: key, label: title, icon, to }] }
}

async function search(term: string, controller: AbortController) {
  await ready()
  if (controller !== current) return
  await Promise.all(
    allowedFamilies(can).map(async (family) => {
      const result = await fetchFamily(family, term, controller.signal)
      // Réponse d'une frappe dépassée : ignorée, même si elle arrive après la plus récente.
      if (controller === current) results.value = { ...results.value, [family]: result }
    }),
  )
  if (controller === current) pending.value = false
}

watch(query, (value) => {
  reset()
  if (!open.value || !searchable(value)) return
  const controller = new AbortController()
  current = controller
  pending.value = true
  timer = setTimeout(() => void search(value.trim(), controller), SEARCH_DELAY_MS)
})

// ---------------------------------------------------------------- résultats

/** Écran où voir la suite d'une famille. */
const ALL: Record<RemoteFamily, (term: string) => string> = {
  devices: (term) => `/devices?${new URLSearchParams({ q: term })}`,
  scripts: (term) => `/scripts?${new URLSearchParams({ q: term })}`,
  packages: () => '/packages',
  scheduledTasks: () => '/scheduled-tasks',
}

const pages = computed<FamilyResult>(() => {
  const rights = { can, canStop, isInstanceAdmin: isInstanceAdmin.value, billing: billingState.value === 'available' && allowed('billing', 'manage') }
  // Liste courte et fixe : toutes les pages trouvées sont montrées.
  const hits = matching(visiblePages(rights), query.value, (page) => [t(page.label)])
  return found(hits, (page) => single(`pages-${page.to}`, t(page.label), page.section ? t(page.section) : undefined, page.icon, page.to), 0)
})

const groups = computed<Group[]>(() => {
  if (!searchable(query.value)) return []
  const remote: Group[] = REMOTE_FAMILIES.flatMap((family) => {
    const result = results.value[family]
    if (!result) return []
    // « Voir les autres » est un résultat comme un autre : les flèches l'atteignent.
    const to = ALL[family](query.value.trim())
    const rest = result.more ? [single(`${family}-more`, t('quickSearch.more', result.more), undefined, 'arrow-forward', to)] : []
    return [{ family, ...result, rows: [...result.rows, ...rest] }]
  })
  return [...remote, { family: 'pages' as const, ...pages.value }].filter((g) => g.rows.length || g.error || g.partial)
})

const rows = computed(() => groups.value.flatMap((g) => g.rows))
const count = computed(() => rows.value.filter((row) => !row.key.endsWith('-more')).length)

const position = computed(() => {
  for (const [row, value] of rows.value.entries()) {
    const col = value.choices.findIndex((c) => c.id === activeId.value)
    if (col >= 0) return { row, col }
  }
  return { row: 0, col: 0 }
})
const active = computed(() => rows.value[position.value.row]?.choices[position.value.col] ?? null)
const optionId = (choice: Choice) => `quick-search-option-${choice.id.replace(/[^\w-]/g, '_')}`

const announcement = computed(() => {
  if (!open.value) return ''
  if (!searchable(query.value)) return t('quickSearch.hint')
  if (pending.value) return t('quickSearch.searching')
  if (meStatus.value === 'error') return t('quickSearch.rightsError')
  return count.value ? t('quickSearch.count', count.value) : t('quickSearch.empty')
})

watch(active, (choice) => {
  if (choice && import.meta.client) document.getElementById(optionId(choice))?.scrollIntoView?.({ block: 'nearest' })
}, { flush: 'post' })

// ---------------------------------------------------------------- ouverture et fermeture

/** Élément qui avait le focus à l'ouverture : il le retrouve à la fermeture, sauf si l'on change de page. */
let opener: HTMLElement | null = null
let restoreFocus = true

function show(from: Element | null = document.activeElement) {
  opener = from instanceof HTMLElement && from !== document.body ? from : trigger.value
  restoreFocus = true
  query.value = ''
  reset()
  open.value = true
}

function close(restore = true) {
  restoreFocus = restore
  open.value = false
}

watch(open, (value) => {
  if (!value) {
    query.value = ''
    reset()
    forgetLists()
  }
})

function onCloseAutoFocus(event: Event) {
  event.preventDefault()
  if (restoreFocus) opener?.focus()
}

function onOpenAutoFocus(event: Event) {
  event.preventDefault()
  input.value?.focus()
}

watch(() => route.fullPath, () => { if (open.value) close(false) })

function go(to: string) {
  const elsewhere = to !== route.fullPath
  close(!elsewhere)
  if (elsewhere) void navigateTo(to)
}

/** Clic sur un lien de résultat : le lien navigue lui-même ; avec une touche, il ouvre un autre onglet. */
function followed(event: MouseEvent, to: string) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return
  close(to === route.fullPath)
}

function move(rowStep: number) {
  const n = rows.value.length
  if (!n) return
  const row = (position.value.row + rowStep + n) % n
  activeId.value = rows.value[row]?.choices[0]?.id ?? null
}

function moveChoice(event: KeyboardEvent, step: number) {
  const choices = rows.value[position.value.row]?.choices ?? []
  const col = position.value.col + step
  const field = event.target as HTMLInputElement
  // → ne quitte le texte qu'à sa fin ; ← n'y revient que depuis la première action.
  const atEnd = field.selectionStart === field.value.length && field.selectionEnd === field.value.length
  if (choices.length < 2 || col < 0 || col >= choices.length || (position.value.col === 0 && !atEnd)) return
  event.preventDefault()
  activeId.value = choices[col]?.id ?? null
}

function onInputKey(event: KeyboardEvent) {
  if (event.isComposing) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    move(event.key === 'ArrowDown' ? 1 : -1)
  } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
    moveChoice(event, event.key === 'ArrowRight' ? 1 : -1)
  } else if (event.key === 'Enter') {
    event.preventDefault()
    // Des résultats arrivent encore et rien n'est désigné : Entrée n'ouvre pas au hasard de l'arrivée.
    if (pending.value && activeId.value === null) return
    if (active.value) go(active.value.to)
  }
}

function onWindowKey(event: KeyboardEvent) {
  if (!isSearchShortcut(event)) return
  if (open.value) {
    event.preventDefault()
    close()
    return
  }
  if (event.defaultPrevented || keyboardIsCaptured(event.target)) return
  event.preventDefault()
  show()
}

onMounted(() => window.addEventListener('keydown', onWindowKey))
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onWindowKey)
  cancel()
  forgetLists()
})
</script>

<template>
  <div class="flex-none flex">
    <button
      ref="trigger"
      type="button"
      class="h-[44px] min-w-[44px] min-[960px]:h-[38px] px-2.5 flex items-center justify-center gap-2 rounded-(--radius-sm) bg-transparent text-(--text-2) cursor-pointer hover:bg-(--surface-2) hover:text-(--text) min-[960px]:border min-[960px]:border-(--border) min-[960px]:bg-(--surface)"
      :title="$t('quickSearch.open', { shortcut: mac ? '⌘K' : 'Ctrl+K' })"
      :aria-label="$t('quickSearch.title')"
      aria-haspopup="dialog"
      :aria-keyshortcuts="mac ? 'Meta+K' : 'Control+K'"
      data-test="quick-search-open"
      @click="show(trigger)"
    >
      <RmmIcon name="search" />
      <span class="max-[959.98px]:hidden text-ui">{{ $t('quickSearch.button') }}</span>
      <kbd class="max-[959.98px]:hidden font-mono text-caption px-1.5 rounded-(--radius-sm) border border-(--border)">{{ mac ? '⌘K' : 'Ctrl K' }}</kbd>
    </button>

    <UModal
      v-model:open="open"
      :title="t('quickSearch.title')"
      :description="t('quickSearch.hint')"
      :content="{ onOpenAutoFocus, onCloseAutoFocus }"
      :ui="{ content: 'top-3 sm:top-[10vh] translate-y-0 w-[calc(100vw-1.5rem)] sm:max-w-[640px] max-h-[calc(100dvh-1.5rem)] sm:max-h-[75vh] rounded-(--radius) bg-(--surface) ring-0 border border-(--border) divide-y-0' }"
    >
      <template #content>
        <div class="flex flex-col min-h-0 max-h-[inherit]" data-test="quick-search">
          <div class="flex items-center gap-2 pl-4 pr-2 py-2 border-b border-(--border)">
            <RmmIcon name="search" class="text-(--text-3)" />
            <input
              ref="input"
              v-model="query"
              type="text"
              class="flex-1 min-w-0 h-11 bg-transparent border-none outline-none text-(--text) text-read"
              role="combobox"
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"
              :maxlength="MAX_QUERY"
              :placeholder="$t('quickSearch.placeholder')"
              :aria-label="$t('quickSearch.title')"
              aria-autocomplete="list"
              aria-controls="quick-search-results"
              :aria-expanded="count > 0"
              :aria-activedescendant="active ? optionId(active) : undefined"
              data-test="quick-search-input"
              @keydown="onInputKey"
            >
            <button type="button" class="rmm-icon-btn grid place-items-center rounded-(--radius-sm) bg-transparent text-(--text-2) cursor-pointer hover:bg-(--surface-2)" :title="$t('common.close')" :aria-label="$t('common.close')" data-test="quick-search-close" @click="close()">
              <RmmIcon name="close" />
            </button>
          </div>

          <p role="status" class="m-0 px-4 py-2 text-small text-(--text-3)" data-test="quick-search-status">{{ announcement }}</p>

          <div id="quick-search-results" role="listbox" :aria-label="$t('quickSearch.results')" class="flex-1 min-h-0 overflow-y-auto pb-2">
            <div v-for="g in groups" :key="g.family" role="group" :aria-labelledby="`quick-search-group-${g.family}`" :data-test="`quick-search-group-${g.family}`">
              <div :id="`quick-search-group-${g.family}`" role="presentation" class="px-4 pt-3 pb-1 rmm-section-title">{{ $t(`quickSearch.groups.${g.family}`) }}</div>
              <p v-if="g.error" role="presentation" class="m-0 px-4 py-2 text-ui text-(--err)">{{ g.error }}</p>
              <div v-for="(row, i) in g.rows" :key="row.key" role="presentation" :data-test="`quick-search-row-${g.family}-${i}`" :class="active && row.choices.includes(active) ? 'bg-(--surface-2)' : ''">
                <!-- Une ligne à une seule destination est une option ; un appareil porte une option par page. -->
                <NuxtLink
                  v-if="!row.device"
                  :id="optionId(row.choices[0]!)"
                  :to="row.choices[0]!.to"
                  role="option"
                  tabindex="-1"
                  :aria-selected="active === row.choices[0]"
                  class="flex items-center gap-2.5 min-h-[44px] px-4 py-1.5 no-underline hover:no-underline text-(--text) hover:text-(--text)"
                  :class="active === row.choices[0] ? 'shadow-[inset_3px_0_0_var(--accent)]' : ''"
                  data-test="quick-search-option"
                  @mousemove="activeId = row.choices[0]!.id"
                  @click="followed($event, row.choices[0]!.to)"
                >
                  <RmmIcon :name="row.choices[0]!.icon" :size="18" class="text-(--text-3)" />
                  <span class="flex-1 min-w-0 flex flex-col leading-[1.3]">
                    <span class="truncate">{{ row.title }}</span>
                    <span v-if="row.detail" class="truncate text-small text-(--text-3)">{{ row.detail }}</span>
                  </span>
                </NuxtLink>
                <div v-else role="presentation" class="flex flex-col gap-1 px-4 py-2" :class="active && row.choices.includes(active) ? 'shadow-[inset_3px_0_0_var(--accent)]' : ''">
                  <span role="presentation" class="flex items-baseline gap-2 min-w-0">
                    <span class="truncate font-semibold">{{ row.title }}</span>
                    <span class="truncate text-small text-(--text-3)">{{ row.detail }}</span>
                  </span>
                  <span role="presentation" class="flex flex-wrap gap-1.5">
                    <NuxtLink
                      v-for="choice in row.choices"
                      :id="optionId(choice)"
                      :key="choice.id"
                      :to="choice.to"
                      role="option"
                      tabindex="-1"
                      :aria-selected="active === choice"
                      :aria-label="choice.name"
                      :title="choice.label"
                      class="inline-flex items-center justify-center gap-1.5 h-11 min-w-11 min-[960px]:h-8 min-[960px]:min-w-0 px-2.5 rounded-(--radius-sm) border text-ui no-underline hover:no-underline text-(--text) hover:text-(--text)"
                      :class="active === choice ? 'border-(--accent) bg-(--accent-soft)' : 'border-(--border) bg-(--surface)'"
                      data-test="quick-search-option"
                      @mousemove="activeId = choice.id"
                      @click="followed($event, choice.to)"
                    >
                      <!-- Au téléphone, l'icône seule : les pages d'un appareil tiennent sur une ligne. -->
                      <RmmIcon :name="choice.icon" :size="16" /><span class="max-[639.98px]:hidden">{{ choice.label }}</span>
                    </NuxtLink>
                  </span>
                </div>
              </div>
              <p v-if="g.partial" role="presentation" class="m-0 px-4 py-1 text-small text-(--text-3)" data-test="quick-search-partial">{{ $t('quickSearch.partial', { n: LIST_LIMIT }) }}</p>
            </div>
          </div>
          <p class="m-0 px-4 py-2 border-t border-(--border) text-caption text-(--text-3) max-[959.98px]:hidden">{{ $t('quickSearch.keys') }}</p>
        </div>
      </template>
    </UModal>
  </div>
</template>
