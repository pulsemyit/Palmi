<script setup lang="ts">
// Lancement d'un script (lot 2) : maquette « Exécuter un script », corrigée sur deux points.
// - Le contexte d'exécution n'a pas de valeur par défaut : SYSTEM ou utilisateur connecté est choisi
//   explicitement et affiché en clair avant l'envoi (lot 2 critère 4, CDC C.6).
// - Une machine hors ligne est signalée comme telle et rien n'est mis en file d'attente (critère 5,
//   écart E16) : le serveur la marque `offline` et l'audite ; la console l'annonce avant et après.
// - Paramètres (#97) : variables d'environnement du script ; une valeur secrète est saisie masquée et
//   n'est jamais conservée.
// - Relance (#455, `rerun`) : appareils, script tel qu'il a été exécuté, contexte et délai repris de
//   l'exécution d'origine ; rien ne part sans validation, un secret est redemandé, et l'écart avec la
//   bibliothèque est dit et laissé au choix. L'ordre est un lancement ordinaire, au nom de qui valide : relancer
//   un passage planifié part tout de suite, et la fenêtre fermée de sa tâche est dite (#520).
import type { Schemas } from '@rmm/api-client'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import ErrorState from '~/components/ErrorState.vue'
import FormError from '~/components/FormError.vue'
import MachinePicker from '~/components/MachinePicker.vue'
import RightsNotice from '~/components/RightsNotice.vue'
import RmmIcon from '~/components/RmmIcon.vue'
import UnreadMachines from '~/components/UnreadMachines.vue'
import { useCapabilities } from '~/composables/useCapabilities'
import { useMachineSelection } from '~/composables/useMachineSelection'
import { inScope, isGone, libraryDiffers, loadParkMachines, loadResultStates, loadTaskWindow, openingHasEnded, type Rerun } from '~/utils/execution-rerun'
import { CONTEXTS, SHELLS } from '~/utils/execution-state'
import { windowOpening } from '~/utils/packages'
import { readAllScripts } from '~/utils/script-library'
import { errorCode, useRmmClient } from '~/utils/rmm-client'
import { type InlineParameter, MAX_PARAMETERS, initialValues, inlineParameters, libraryParameters, nameProblem } from '~/utils/script-parameters'

type Shell = Schemas['ShellDto']
type Context = Schemas['ExecContextDto']
type Script = Schemas['ScriptDto']

const props = withDefaults(
  defineProps<{
    /** Sélection reçue (paramètre `?machines=` ou liste des appareils). */
    initialMachineIds?: string[]
    /** Script de la bibliothèque présélectionné (`?script=`). */
    initialScriptId?: string | null
    /** Machine imposée (onglet du détail d'appareil) : pas de sélecteur. */
    fixedMachineId?: string | null
    /** Relance d'une exécution (`?rerun=&scope=`). */
    rerun?: Rerun | null
    /** Délais de reconnexion de la lecture des résultats (tests). */
    retryDelaysMs?: number[]
  }>(),
  { initialMachineIds: () => [], initialScriptId: null, fixedMachineId: null, rerun: null, retryDelaysMs: undefined },
)
const emit = defineEmits<{ started: [created: Schemas['CreatedExecutionDto']] }>()

const MAX_TIMEOUT = 86_400
/** Appareils par lancement, borne du serveur (`MAX_MACHINES_PER_JOB`). */
const MAX_MACHINES = 1_000

const { t } = useI18n()
const client = useRmmClient()
const { has, capabilities, failure: rightsFailure, reload: reloadRights } = useCapabilities()
const { selected, unread, goneCount, loading: readingSelection, machineIds, load, retry: retrySelection, forget } = useMachineSelection()

const source = ref<'inline' | 'library'>('inline')
const shell = ref<Shell>('powershell')
const body = ref('')
const scripts = ref<Script[]>([])
const scriptId = ref<string | null>(null)
const context = ref<Context | null>(null)
const timeoutSecs = ref(300)
const pending = ref(false)
/** Envoi tenté pendant la première lecture des appareils demandés. */
const attempted = ref(false)
const error = ref<string | null>(null)

const loadSelection = () => load(props.fixedMachineId ? [props.fixedMachineId] : props.initialMachineIds)

const libraryRead = ref<'loading' | 'ready' | 'error'>('loading')
async function loadScripts() {
  libraryRead.value = 'loading'
  const all = await readAllScripts(client)
  // Un script cité par la relance, déjà ajouté à la liste, y reste.
  if (all) scripts.value = [...all, ...scripts.value.filter((s) => !all.some((a) => a.id === s.id))]
  libraryRead.value = all ? 'ready' : 'error'
  // Script demandé : l'onglet « Bibliothèque » le montre, ou dit pourquoi il manque. Rien d'écrit n'est masqué.
  if (!props.initialScriptId || body.value || scriptId.value) return
  source.value = 'library'
  if (scripts.value.some((s) => s.id === props.initialScriptId)) scriptId.value = props.initialScriptId
}
const scriptNotFound = computed(() => libraryRead.value === 'ready' && !!props.initialScriptId && !scripts.value.some((s) => s.id === props.initialScriptId))

// Relance : exécution d'origine, script de la bibliothèque cité et appareils écartés.
const origin = ref<Schemas['ExecutionDto'] | null>(null)
const originLibrary = ref<Script | null>(null)
/** `changed` : le texte, l'interpréteur ou les paramètres diffèrent ; `missing` : script supprimé. */
const libraryState = ref<'same' | 'changed' | 'missing' | 'unknown' | null>(null)
const gone = ref<{ id: string; hostname: string | null }[]>([])
const rerunState = ref<'none' | 'loading' | 'ready' | 'error'>(props.rerun ? 'loading' : 'none')

// Passage planifié relancé : la fenêtre de sa tâche, et l'heure qui dit si elle est ouverte.
const taskWindow = ref<Awaited<ReturnType<typeof loadTaskWindow>>>(null)
const now = ref(Date.now())
const clock = setInterval(() => (now.value = Date.now()), 30_000)
onBeforeUnmount(() => clearInterval(clock))
const closedWindow = computed(() => (taskWindow.value && taskWindow.value !== 'unread' && !windowOpening(taskWindow.value, now.value)?.open ? taskWindow.value : null))

// Ouverture passée pendant que le formulaire reste ouvert : la fenêtre est relue, une fois par ouverture
// connue (une réponse inchangée ou illisible ne relance pas de lecture).
let rereadFor: string | null = null
watch(now, async () => {
  const known = taskWindow.value
  const task = origin.value?.scheduled_task_id
  if (!task || !known || known === 'unread' || !openingHasEnded(known, now.value) || rereadFor === known.next_opening_at) return
  rereadFor = known.next_opening_at ?? null
  taskWindow.value = await loadTaskWindow(client, task)
})

async function fetchLibraryScript(id: string): Promise<{ script: Script | null; missing: boolean }> {
  try {
    const { data, error: err } = await client.GET('/scripts/{id}', { params: { path: { id } } })
    return { script: data ?? null, missing: !data && errorCode(err) === 'not_found' }
  } catch {
    return { script: null, missing: false }
  }
}

function rememberScript(script: Script) {
  scripts.value = scripts.value.some((s) => s.id === script.id) ? scripts.value.map((s) => (s.id === script.id ? script : s)) : [...scripts.value, script]
}

async function loadRerun() {
  const rerun = props.rerun
  if (!rerun) return
  rerunState.value = 'loading'
  try {
    const [{ data: execution }, results] = await Promise.all([
      client.GET('/executions/{id}', { params: { path: { id: rerun.executionId } } }),
      loadResultStates(client, rerun.executionId, props.retryDelaysMs),
    ])
    if (!execution || !results) {
      rerunState.value = 'error'
      return
    }
    const picked = results.filter((r) => inScope(rerun.scope, r.status, r.exit_code))
    const present = picked.filter((r) => !isGone({ machineDeleted: r.machine_deleted, hostname: r.hostname }))
    const park = await loadParkMachines(client, present.map((r) => r.machine_id))
    if (!park) {
      rerunState.value = 'error'
      return
    }
    const found = new Set(park.map((m) => m.id))
    taskWindow.value = execution.scheduled_task_id ? await loadTaskWindow(client, execution.scheduled_task_id) : null
    now.value = Date.now()
    gone.value = picked.filter((r) => !found.has(r.machine_id)).map((r) => ({ id: r.machine_id, hostname: r.hostname ?? null }))
    selected.value = park
    origin.value = execution
    context.value = execution.context
    timeoutSecs.value = execution.timeout_secs
    if (execution.script_id) {
      const { script, missing } = await fetchLibraryScript(execution.script_id)
      originLibrary.value = script
      if (script) rememberScript(script)
      libraryState.value = script ? (libraryDiffers(execution, script) ? 'changed' : 'same') : missing ? 'missing' : 'unknown'
    }
    // Inchangé : la bibliothèque reste citée. Sinon, le script exécuté, en clair.
    if (libraryState.value === 'same') await useCurrent()
    else useExecuted()
    rerunState.value = 'ready'
  } catch {
    rerunState.value = 'error'
  }
}

onMounted(async () => {
  await Promise.all([loadSelection(), loadScripts()])
  await loadRerun()
})
watch(() => [props.fixedMachineId, props.initialMachineIds.join(',')], loadSelection)

const libraryScript = computed(() => scripts.value.find((s) => s.id === scriptId.value) ?? null)

/** Paramètres saisis en secret lors de l'exécution relancée : ils le restent, et sont redemandés. */
const executedSecrets = computed(() => new Set((origin.value?.parameters ?? []).filter((p) => p.secret).map((p) => p.name)))
const rerunsLibrary = computed(() => !!libraryScript.value && libraryScript.value.id === origin.value?.script_id)
const librarySpecs = computed(() => {
  const specs = libraryScript.value?.parameters ?? []
  if (!rerunsLibrary.value) return specs
  return specs.map((p) => (executedSecrets.value.has(p.name) ? { ...p, secret: true, default: undefined } : p))
})

/** Valeurs de départ : celles de l'exécution relancée pour son script, hors secrets. */
function startValues(): Record<string, string> {
  const start = initialValues(librarySpecs.value)
  if (!rerunsLibrary.value) return start
  for (const p of origin.value?.parameters ?? []) {
    const spec = librarySpecs.value.find((s) => s.name === p.name)
    if (spec && !spec.secret && !p.secret && p.value != null) start[p.name] = p.value
  }
  return start
}

// Paramètres : valeurs des paramètres déclarés (bibliothèque), lignes libres (script en clair).
const values = ref<Record<string, string>>({})
/** `required` : secret d'une exécution relancée, à saisir de nouveau (jamais envoyé vide). */
const inlineRows = ref<(InlineParameter & { required?: boolean })[]>([])
watch(librarySpecs, () => {
  values.value = startValues()
}, { immediate: true })
const parameters = computed(() =>
  source.value === 'library' ? libraryParameters(librarySpecs.value, values.value) : inlineParameters(inlineRows.value),
)
const secretMissing = computed(() => source.value === 'inline' && inlineRows.value.some((r) => r.required && r.secret && r.value === ''))
function inlineProblem(index: number): string | null {
  const names = inlineRows.value.map((r) => r.name.trim())
  const problem = nameProblem(names[index] ?? '', names.filter((_, j) => j !== index))
  return problem ? t(`scripts.parameters.problems.${problem}`) : null
}
function addInlineRow() {
  if (inlineRows.value.length < MAX_PARAMETERS) inlineRows.value.push({ name: '', value: '', secret: false })
}
const effectiveShell = computed<Shell>(() => (source.value === 'library' ? (libraryScript.value?.shell ?? shell.value) : shell.value))

/** Copie le script de la bibliothèque dans l'éditeur : l'exécution ne citera plus la bibliothèque. */
function editCopy() {
  if (!libraryScript.value) return
  shell.value = libraryScript.value.shell
  body.value = libraryScript.value.body
  // Les paramètres déclarés deviennent des lignes libres (les secrets restent à saisir).
  inlineRows.value = librarySpecs.value.map((p) => ({ name: p.name, value: values.value[p.name] ?? '', secret: p.secret ?? false, required: executedSecrets.value.has(p.name) }))
  scriptId.value = null
  source.value = 'inline'
}

/** Script tel qu'il a été exécuté : texte en clair, paramètres en lignes libres, secrets vides. */
function useExecuted() {
  const executed = origin.value
  if (!executed) return
  source.value = 'inline'
  scriptId.value = null
  shell.value = executed.shell
  body.value = executed.script
  inlineRows.value = (executed.parameters ?? []).map((p) => ({ name: p.name, value: p.secret ? '' : (p.value ?? ''), secret: p.secret, required: p.secret }))
}

/** Version actuelle de la bibliothèque, avec les valeurs exécutées des paramètres qui existent encore. */
async function useCurrent() {
  if (!originLibrary.value) return
  source.value = 'library'
  scriptId.value = originLibrary.value.id
  await nextTick()
  values.value = startValues()
}

const choice = computed<'executed' | 'current'>(() => (source.value === 'library' && rerunsLibrary.value ? 'current' : 'executed'))

const offlineSelected = computed(() => selected.value.filter((m) => m.status !== 'online'))
const timeoutValid = computed(() => Number.isInteger(timeoutSecs.value) && timeoutSecs.value >= 1 && timeoutSecs.value <= MAX_TIMEOUT)
const scriptValid = computed(() => (source.value === 'library' ? !!libraryScript.value : body.value.trim().length > 0))
const canRun = computed(() => has('run_commands'))
// Au-delà, le serveur refuse tout : dit avant l'envoi, la sélection n'est pas tronquée (#489).
const tooMany = computed(() => machineIds.value.length > MAX_MACHINES)
const ready = computed(
  () =>
    canRun.value && machineIds.value.length > 0 && !tooMany.value && context.value !== null && scriptValid.value && parameters.value !== null && !secretMissing.value && timeoutValid.value && !pending.value && (rerunState.value === 'none' || rerunState.value === 'ready'),
)

const contextNotice = computed(() => {
  if (!context.value) return t('executions.context.required')
  const name = t(`executions.context.${context.value}`)
  return machineIds.value.length > 1 ? t('executions.context.noticeMany', { context: name, count: machineIds.value.length }) : t('executions.context.noticeOne', { context: name })
})

const primaryLabel = computed(() => (machineIds.value.length > 1 ? t('executions.launch.runMany', { count: machineIds.value.length }) : t('executions.launch.run')))

function launchErrorKey(code: string | undefined): string {
  switch (code) {
    case 'invalid':
      return 'executions.errors.invalid'
    case 'not_found':
      return 'executions.errors.notFound'
    case 'forbidden':
      return 'executions.errors.forbidden'
    case 'ai_session_open':
      return 'executions.errors.aiSessionOpen'
    default:
      return 'executions.errors.generic'
  }
}

async function submit() {
  if (readingSelection.value) {
    attempted.value = true
    return
  }
  if (!ready.value || !context.value) return
  pending.value = true
  error.value = null
  const request: Schemas['NewExecutionDto'] = {
    machine_ids: machineIds.value,
    context: context.value,
    timeout_secs: timeoutSecs.value,
  }
  if (parameters.value?.length) request.parameters = parameters.value
  if (source.value === 'library' && libraryScript.value) request.script_id = libraryScript.value.id
  else {
    request.shell = shell.value
    request.script = body.value
  }
  try {
    // Relance par la bibliothèque : le script a pu changer depuis que le formulaire l'affiche.
    if (request.script_id && rerunsLibrary.value && libraryScript.value) {
      const shown = libraryScript.value
      const { script, missing } = await fetchLibraryScript(shown.id)
      // Non lu n'est pas supprimé : rien ne part et le formulaire reste tel quel.
      if (!script && !missing) {
        error.value = t('executions.rerun.notChecked')
        return
      }
      if (!script || script.updated_at !== shown.updated_at) {
        if (script) {
          originLibrary.value = script
          rememberScript(script)
        }
        libraryState.value = script ? 'changed' : 'missing'
        useExecuted()
        error.value = t('executions.rerun.changedMeanwhile')
        return
      }
    }
    const { data, error: err } = await client.POST('/executions', { body: request })
    if (!data) {
      error.value = t(launchErrorKey(errorCode(err)))
      return
    }
    // Les valeurs secrètes ne restent pas dans le formulaire.
    if (source.value === 'library') values.value = startValues()
    inlineRows.value = inlineRows.value.map((r) => (r.secret ? { ...r, value: '' } : r))
    emit('started', data)
  } catch {
    error.value = t('executions.errors.generic')
  } finally {
    pending.value = false
  }
}

const contextIcon: Record<Context, string> = { system: 'shield', logged_on_user: 'person' }
</script>

<template>
  <form class="flex flex-col gap-[18px]" @submit.prevent="submit">
    <RightsNotice v-if="rightsFailure" :failure="rightsFailure" @retry="reloadRights" />
    <div v-else-if="capabilities && !canRun" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" role="note" data-test="no-capability">
      <RmmIcon name="lock" :size="18" class="text-(--warn)" />
      <span>{{ t('executions.launch.notAllowed') }}</span>
    </div>

    <div v-if="rerunState === 'loading'" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--surface-2) text-ui" role="status" data-test="rerun-loading">
      <RmmIcon name="progress-activity" :size="18" class="animate-spin text-(--text-2)" /><span>{{ t('executions.rerun.loading') }}</span>
    </div>
    <ErrorState v-else-if="rerunState === 'error'" card compact :title="t('executions.rerun.loadError')" data-test="rerun-error" @retry="loadRerun" />
    <div v-else-if="rerunState === 'ready' && rerun" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--accent-soft) text-ui" role="note" data-test="rerun-notice">
      <RmmIcon name="sync" :size="18" class="text-(--accent-strong)" />
      <span>
        {{ t(`executions.rerun.from.${rerun.scope}`) }}
        <NuxtLink :to="`/executions/${rerun.executionId}`">{{ t('executions.rerun.origin') }}</NuxtLink>
      </span>
    </div>
    <div v-if="gone.length" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" role="alert" data-test="rerun-gone">
      <RmmIcon name="warning" :size="18" class="text-(--warn)" />
      <span class="min-w-0 break-words">{{ t('executions.rerun.gone', { count: gone.length, names: gone.map((m) => m.hostname ?? m.id.slice(0, 8)).join(', ') }, gone.length) }}</span>
    </div>
    <p v-if="rerunState === 'ready' && !machineIds.length" class="m-0 text-ui text-(--text-2)" data-test="rerun-empty">{{ t('executions.rerun.empty') }}</p>

    <UnreadMachines :unread="unread" :gone="goneCount" :loading="readingSelection" :attempted="attempted" :fixed="!!fixedMachineId" @retry="retrySelection" @remove="forget" />
    <div v-if="!fixedMachineId" class="flex flex-col gap-2">
      <span class="rmm-label">{{ t('executions.launch.machines') }}</span>
      <MachinePicker v-model="selected" />
    </div>

    <fieldset v-if="libraryState === 'changed'" class="m-0 flex flex-col gap-2 px-3.5 py-3 rounded-(--radius-sm) border border-(--warn) bg-(--warn-soft) text-ui" data-test="rerun-changed">
      <legend class="sr-only">{{ t('executions.rerun.choose') }}</legend>
      <span>{{ t('executions.rerun.changed') }}</span>
      <label class="flex items-center gap-2 min-h-11 min-[960px]:min-h-8 cursor-pointer">
        <input type="radio" name="rerun-version" class="size-[18px] accent-(--accent)" :checked="choice === 'executed'" data-test="rerun-executed" @change="useExecuted">{{ t('executions.rerun.executed') }}
      </label>
      <label class="flex items-center gap-2 min-h-11 min-[960px]:min-h-8 cursor-pointer">
        <input type="radio" name="rerun-version" class="size-[18px] accent-(--accent)" :checked="choice === 'current'" data-test="rerun-current" @change="useCurrent">{{ t('executions.rerun.current') }}
      </label>
    </fieldset>
    <div v-else-if="libraryState === 'missing' || libraryState === 'unknown'" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--surface-2) text-ui" role="note" :data-test="`rerun-library-${libraryState}`">
      <RmmIcon name="info" :size="18" class="text-(--text-2)" /><span>{{ t(`executions.rerun.${libraryState}`) }}</span>
    </div>

    <div class="flex flex-col gap-2">
      <span class="rmm-label">{{ t('executions.launch.source') }}</span>
      <div class="flex gap-0.5 p-[3px] rounded-[calc(var(--radius-sm)+3px)] bg-(--surface-2) self-start" role="radiogroup">
        <button
          v-for="s in (['inline', 'library'] as const)"
          :key="s"
          type="button"
          role="radio"
          :aria-checked="source === s"
          class="flex items-center gap-1.5 h-11 min-[960px]:h-8 px-3.5 rounded-(--radius-sm) font-medium cursor-pointer"
          :class="source === s ? 'bg-(--surface) text-(--text) shadow-(--shadow-sm)' : 'bg-transparent text-(--text-2)'"
          :data-source="s"
          @click="source = s"
        >
          <RmmIcon :name="s === 'inline' ? 'edit-note' : 'library-books'" :size="17" />{{ t(`executions.launch.sources.${s}`) }}
        </button>
      </div>
    </div>

    <template v-if="source === 'inline'">
      <div class="flex flex-col gap-2">
        <span class="rmm-label">{{ t('executions.launch.shell') }}</span>
        <!-- Au téléphone (#125, point 19) : deux par ligne, « Bash » ne tombe plus seul sur une 2e ligne. -->
        <div class="flex gap-0.5 p-[3px] rounded-[calc(var(--radius-sm)+3px)] bg-(--surface-2) self-start flex-wrap max-sm:grid max-sm:grid-cols-2 max-sm:self-stretch" role="radiogroup" data-test="shell-choice">
          <button
            v-for="s in SHELLS"
            :key="s"
            type="button"
            role="radio"
            :aria-checked="shell === s"
            class="flex items-center gap-1.5 h-11 min-[960px]:h-8 px-3.5 rounded-(--radius-sm) font-medium cursor-pointer max-sm:justify-center"
            :class="shell === s ? 'bg-(--surface) text-(--text) shadow-(--shadow-sm)' : 'bg-transparent text-(--text-2)'"
            :data-shell="s"
            @click="shell = s"
          >
            <RmmIcon name="terminal" :size="17" />{{ t(`executions.shell.${s}`) }}
          </button>
        </div>
      </div>
      <label class="flex flex-col gap-2">
        <span class="rmm-label">{{ t('executions.launch.script') }}</span>
        <textarea
          v-model="body"
          spellcheck="false"
          class="h-[170px] px-3 py-2.5 resize-y rounded-(--radius-sm) border border-(--border) bg-(--surface) outline-none font-mono text-ui leading-[1.55] focus:border-(--accent) focus:shadow-[0_0_0_3px_var(--accent-soft)]"
          :placeholder="t('executions.launch.scriptPlaceholder')"
          data-test="script-body"
        />
      </label>
      <div class="flex flex-col gap-2" data-test="inline-parameters">
        <div class="flex items-center gap-2">
          <span class="rmm-label flex-1">{{ t('scripts.parameters.title') }}</span>
          <button type="button" class="rmm-btn rmm-btn--ghost h-8!" :disabled="inlineRows.length >= MAX_PARAMETERS" data-test="add-inline-parameter" @click="addInlineRow">
            <RmmIcon name="add" :size="16" />{{ t('scripts.parameters.add') }}
          </button>
        </div>
        <div v-for="(row, i) in inlineRows" :key="i" class="flex flex-col gap-1">
          <div class="flex flex-wrap gap-2 items-center">
            <input v-model="row.name" class="rmm-input font-mono w-full! min-[960px]:w-[180px]! min-w-0" :placeholder="t('scripts.parameters.name')" :aria-label="t('scripts.parameters.name')" maxlength="64" data-test="inline-parameter-name">
            <input v-model="row.value" class="rmm-input flex-1 basis-32 min-w-0" :type="row.secret ? 'password' : 'text'" autocomplete="new-password" :placeholder="t('scripts.parameters.value')" :aria-label="t('scripts.parameters.value')" data-test="inline-parameter-value">
            <label class="flex items-center gap-1.5 text-ui whitespace-nowrap">
              <input v-model="row.secret" type="checkbox" data-test="inline-parameter-secret">{{ t('scripts.parameters.secret') }}
            </label>
            <button type="button" class="size-11 min-[960px]:size-8 grid place-items-center rounded-(--radius-sm) bg-transparent text-(--text-2) cursor-pointer hover:bg-(--surface-2)" :title="t('scripts.parameters.remove')" :aria-label="t('scripts.parameters.remove')" data-test="remove-inline-parameter" @click="inlineRows.splice(i, 1)">
              <RmmIcon name="close" :size="16" />
            </button>
          </div>
          <span v-if="row.name.trim() && inlineProblem(i)" class="text-small text-(--err)">{{ inlineProblem(i) }}</span>
          <span v-else-if="row.required && row.secret && !row.value" class="text-small text-(--warn)" data-test="secret-again">{{ t('executions.rerun.secretAgain') }}</span>
        </div>
      </div>
    </template>

    <template v-else>
      <label class="flex flex-col gap-2">
        <span class="rmm-label">{{ t('executions.launch.libraryScript') }}</span>
        <select v-model="scriptId" class="rmm-input cursor-pointer" data-test="library-select">
          <option :value="null" disabled>{{ t('executions.launch.chooseScript') }}</option>
          <option v-for="s in scripts" :key="s.id" :value="s.id">{{ s.name }}</option>
        </select>
      </label>
      <ErrorState v-if="libraryRead === 'error'" compact :title="t('executions.launch.libraryError')" data-test="library-error" @retry="loadScripts" />
      <div v-else-if="libraryRead === 'ready' && !scripts.length" class="text-ui text-(--text-2)">{{ t('executions.launch.libraryEmpty') }}</div>
      <div v-if="scriptNotFound && !libraryScript" class="text-ui text-(--warn)" role="alert" data-test="script-not-found">{{ t('executions.launch.scriptNotFound') }}</div>
      <div v-if="libraryScript" class="flex flex-col gap-2">
        <div class="flex items-center gap-2 text-ui text-(--text-2)">
          <span class="rmm-pill bg-(--surface-2) text-(--text)">{{ t(`executions.shell.${libraryScript.shell}`) }}</span>
          <span class="flex-1 truncate">{{ libraryScript.description }}</span>
          <button type="button" class="rmm-btn rmm-btn--ghost h-8!" data-test="edit-copy" @click="editCopy">
            <RmmIcon name="edit" :size="16" />{{ t('executions.launch.editCopy') }}
          </button>
        </div>
        <pre class="m-0 max-h-[170px] overflow-auto px-3 py-2.5 rounded-(--radius-sm) bg-(--surface-2) font-mono text-ui leading-[1.55] whitespace-pre-wrap">{{ libraryScript.body }}</pre>
      </div>
      <div v-if="librarySpecs.length" class="flex flex-col gap-2.5" data-test="library-parameters">
        <span class="rmm-label">{{ t('scripts.parameters.title') }}</span>
        <label v-for="p in librarySpecs" :key="p.name" class="flex flex-col gap-1" :data-parameter="p.name">
          <span class="flex items-center gap-2 text-ui">
            <span class="font-mono font-semibold">{{ p.name }}</span>
            <span v-if="p.secret" class="rmm-pill bg-(--warn-soft) text-(--warn)">{{ t('scripts.parameters.secret') }}</span>
            <span v-else-if="p.default == null" class="text-small text-(--text-2)">{{ t('scripts.parameters.required') }}</span>
            <span class="flex-1 truncate text-(--text-2)">{{ p.description }}</span>
          </span>
          <input
            v-model="values[p.name]"
            class="rmm-input"
            :type="p.secret ? 'password' : 'text'"
            autocomplete="new-password"
            :placeholder="p.default != null ? t('scripts.parameters.defaultValue', { value: p.default }) : ''"
            data-test="parameter-value"
          >
        </label>
        <span v-if="librarySpecs.some((p) => p.secret)" class="text-small text-(--text-2)">{{ t('scripts.parameters.secretHelp') }}</span>
      </div>
    </template>

    <div class="flex flex-col gap-2">
      <span class="rmm-label">{{ t('executions.launch.context') }}</span>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5" role="radiogroup" :aria-label="t('executions.launch.context')">
        <button
          v-for="c in CONTEXTS"
          :key="c"
          type="button"
          role="radio"
          :aria-checked="context === c"
          class="flex items-start gap-3 p-3 rounded-(--radius-sm) border text-left cursor-pointer"
          :class="context === c ? 'border-(--accent) bg-(--accent-soft)' : 'border-(--border) bg-(--surface) hover:bg-(--surface-2)'"
          :data-context="c"
          @click="context = c"
        >
          <RmmIcon :name="contextIcon[c]" :size="20" :class="context === c ? 'text-(--accent-strong)' : 'text-(--text-2)'" />
          <span class="flex flex-col gap-0.5">
            <span class="font-semibold text-ui">{{ t(`executions.context.${c}`) }}</span>
            <span class="text-small text-(--text-2)">{{ t(`executions.context.${c}Help`) }}</span>
          </span>
        </button>
      </div>
    </div>

    <label class="flex flex-col gap-2 max-w-[260px]">
      <span class="rmm-label">{{ t('executions.launch.timeout') }}</span>
      <input v-model.number="timeoutSecs" type="number" min="1" :max="MAX_TIMEOUT" step="1" class="rmm-input font-mono" data-test="timeout">
      <span class="text-small" :class="timeoutValid ? 'text-(--text-3)' : 'text-(--err)'">{{ t('executions.launch.timeoutHelp') }}</span>
    </label>

    <div class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) text-ui" :class="context ? 'bg-(--accent-soft)' : 'bg-(--surface-2)'" role="note" data-test="context-notice">
      <RmmIcon name="info" :size="18" :class="context ? 'text-(--accent-strong)' : 'text-(--text-2)'" />
      <span>{{ contextNotice }}</span>
    </div>

    <div v-if="offlineSelected.length" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" role="alert" data-test="offline-warning">
      <RmmIcon name="cloud-off" :size="18" class="text-(--warn)" />
      <span>{{ t('executions.launch.offlineWarning', { names: offlineSelected.map((m) => m.hostname).join(', '), count: offlineSelected.length }) }}</span>
    </div>

    <div v-if="closedWindow" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" role="alert" data-test="rerun-window-closed">
      <RmmIcon name="schedule" :size="18" class="text-(--warn)" />
      <span class="min-w-0 break-words">{{ t('executions.rerun.windowClosed', { name: closedWindow.name }) }}</span>
    </div>
    <div v-else-if="taskWindow === 'unread'" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--surface-2) text-ui" role="note" data-test="rerun-window-unread">
      <RmmIcon name="info" :size="18" class="text-(--text-2)" /><span>{{ t('executions.rerun.windowUnread') }}</span>
    </div>

    <div v-if="tooMany" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" role="alert" data-test="too-many">
      <RmmIcon name="warning" :size="18" class="text-(--warn)" />
      <span>{{ t('executions.launch.tooMany', { max: MAX_MACHINES, n: machineIds.length }) }}</span>
    </div>

    <FormError :message="error" />

    <div class="flex justify-end">
      <button type="submit" class="rmm-btn rmm-btn--primary" :disabled="!ready" data-test="run">
        <RmmIcon name="play-arrow" :size="18" />{{ primaryLabel }}
      </button>
    </div>
  </form>
</template>
