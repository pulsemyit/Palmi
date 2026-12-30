<script setup lang="ts">
// Bibliothèque de scripts réutilisables (lot 2) : liste, ajout, modification, suppression (capacité
// `manage_scripts`) et lancement (capacité `run_commands`, l'écran de lancement reçoit le script).
// Boîtes au style de la maquette (RmmModal).
//
// #454 : recherche et filtre (gardés par la page dans son adresse), duplication et import
// (`manage_scripts`, rien n'est enregistré sans le bouton du formulaire), téléchargement
// (`run_commands`, la capacité qui permet de lire les scripts).
import type { Schemas } from '@rmm/api-client'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import ErrorState from '~/components/ErrorState.vue'
import FormError from '~/components/FormError.vue'
import RmmIcon from '~/components/RmmIcon.vue'
import RmmModal from '~/components/RmmModal.vue'
import RmmMoreMenu from '~/components/RmmMoreMenu.vue'
import { useCapabilities } from '~/composables/useCapabilities'
import { saveBlob } from '~/utils/event-log-query'
import { SHELLS, type Shell } from '~/utils/execution-state'
import type { MoreMenuItem } from '~/utils/more-menu'
import { errorCode, useRmmClient } from '~/utils/rmm-client'
import { IMPORT_EXTENSIONS, MAX_FILE_BYTES, type ScriptFilters, decodeScriptFile, filterScripts, freeName, importExtension, scriptFileBytes, scriptFileName } from '~/utils/script-library'
import { MAX_PARAMETERS, type ParameterSpec, declaredParameters, nameProblem, sameParameters } from '~/utils/script-parameters'

type Script = Schemas['ScriptDto']

// `newInHeader` : la page place « Nouveau script » dans son en-tête (bouton principal en haut à droite de
// chaque page, #125) et ouvre le formulaire par `openNew` ; la bibliothèque n'affiche alors pas le sien
// (ni son « Importer », que la page ouvre par `openImport`).
const props = defineProps<{ newInHeader?: boolean; q?: string; shell?: Shell | '' }>()
const emit = defineEmits<{ run: [script: Script]; filter: [filters: ScriptFilters] }>()
const { t, locale } = useI18n()
const client = useRmmClient()
const { has } = useCapabilities()

const scripts = ref<Script[]>([])
const loading = ref(true)
const failed = ref(false)
const notice = ref<string | null>(null)

async function load() {
  loading.value = true
  try {
    const all: Script[] = []
    let offset: number | undefined
    for (;;) {
      const { data, error } = await client.GET('/scripts', { params: { query: { limit: 200, offset } } })
      if (!data) {
        failed.value = !!error
        break
      }
      failed.value = false
      all.push(...data.items)
      if (data.next_offset === undefined || data.next_offset === null) break
      offset = data.next_offset
    }
    scripts.value = all.sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    // API injoignable : état d'erreur avec « Réessayer ».
    failed.value = true
  } finally {
    loading.value = false
  }
}
onMounted(load)

const canManage = computed(() => has('manage_scripts'))
const canRun = computed(() => has('run_commands'))
// Les actions d'une ligne sont dans son « ⋯ », à toutes les largeurs (#125, arbitrages de la
// designeuse) : Supprimer n'est jamais une icône seule ; il est en dernier, en rouge, et la confirmation
// nomme le script.
function rowMenu(s: Script): MoreMenuItem[] {
  const download: MoreMenuItem[] = canRun.value
    ? [{ label: t('scripts.download'), icon: 'i-material-symbols-download-rounded', test: 'more-download-script', onSelect: () => downloadScript(s) }]
    : []
  if (!canManage.value) {
    return [{ label: t('scripts.view'), icon: 'i-material-symbols-visibility-outline-rounded', test: 'view-script', onSelect: () => openEdit(s) }, ...download]
  }
  return [
    { label: t('scripts.edit'), icon: 'i-material-symbols-edit-outline-rounded', test: 'more-edit-script', onSelect: () => openEdit(s) },
    { label: t('scripts.duplicate'), icon: 'i-material-symbols-content-copy-outline-rounded', test: 'more-duplicate-script', onSelect: () => openDuplicate(s) },
    ...download,
    {
      label: t('scripts.delete'),
      icon: 'i-material-symbols-delete-outline-rounded',
      danger: true,
      test: 'more-delete-script',
      onSelect: () => {
        toDelete.value = s
        deleteError.value = null
      },
    },
  ]
}

// Recherche et filtre : la saisie filtre aussitôt ; la page les range dans son adresse et les rend en
// propriétés (retour arrière, lien partagé). La recherche n'y est envoyée qu'après une courte pause :
// chaque changement d'adresse est une navigation, avec sa vérification de session (#484).
const query = ref(props.q ?? '')
const shellFilter = ref<Shell | ''>(props.shell ?? '')
let searchTimer: ReturnType<typeof setTimeout> | undefined
// Filtres envoyés à la page et pas encore revenus par l'adresse.
let sent: ScriptFilters | undefined
function cancelSearch() {
  clearTimeout(searchTimer)
}
watch(
  () => [props.q ?? '', props.shell ?? ''] as const,
  ([q, shell]) => {
    const echo = sent?.q === q && sent.shell === shell
    sent = undefined
    // Notre propre envoi qui revient : le champ a pu avancer depuis, l'adresse ne le réécrit pas.
    if (echo) return
    query.value = q
    shellFilter.value = shell
  },
)
function filtersChanged() {
  cancelSearch()
  sent = { q: query.value, shell: shellFilter.value }
  emit('filter', sent)
}
function searchChanged() {
  cancelSearch()
  searchTimer = setTimeout(filtersChanged, 250)
}
onBeforeUnmount(cancelSearch)
function clearFilters() {
  query.value = ''
  shellFilter.value = ''
  filtersChanged()
}
const filtered = computed(() => query.value.trim() !== '' || shellFilter.value !== '')
const shown = computed(() => filterScripts(scripts.value, { q: query.value, shell: shellFilter.value }))

function downloadScript(script: Script) {
  saveBlob(new Blob([scriptFileBytes(script.body, script.shell)], { type: 'application/octet-stream' }), scriptFileName(script.name, script.shell))
}
const dateFmt = computed(() => new Intl.DateTimeFormat(locale.value === 'en' ? 'en-GB' : 'fr-FR', { dateStyle: 'medium' }))

// Boîte d'ajout et de modification.
const editorOpen = ref(false)
const editing = ref<Script | null>(null)
interface ParameterRow {
  name: string
  description: string
  default: string
  secret: boolean
}
const form = ref<{ name: string; description: string; shell: Shell; body: string; parameters: ParameterRow[] }>({
  name: '',
  description: '',
  shell: 'powershell',
  body: '',
  parameters: [],
})
const saving = ref(false)
const formError = ref<string | null>(null)
// Paramètres déclarés (#97) : variables d'environnement que le script lit.
const declared = computed(() =>
  declaredParameters(form.value.parameters.map((p) => ({ name: p.name, description: p.description, default: p.default, secret: p.secret }))),
)
const formValid = computed(() => form.value.name.trim().length > 0 && form.value.body.trim().length > 0 && declared.value !== null)

function rowProblem(index: number): string | null {
  const names = form.value.parameters.map((p) => p.name.trim())
  const problem = nameProblem(names[index] ?? '', names.filter((_, j) => j !== index))
  return problem ? t(`scripts.parameters.problems.${problem}`) : null
}
function addParameter() {
  if (form.value.parameters.length < MAX_PARAMETERS) form.value.parameters.push({ name: '', description: '', default: '', secret: false })
}
function rows(specs: ParameterSpec[]): ParameterRow[] {
  return specs.map((p) => ({ name: p.name, description: p.description ?? '', default: p.default ?? '', secret: p.secret ?? false }))
}

function openNew() {
  editing.value = null
  form.value = { name: '', description: '', shell: 'powershell', body: '', parameters: [] }
  formError.value = null
  editorOpen.value = true
}
function openEdit(script: Script) {
  editing.value = script
  form.value = { name: script.name, description: script.description, shell: script.shell, body: script.body, parameters: rows(script.parameters ?? []) }
  formError.value = null
  editorOpen.value = true
}

/** Copie à relire avant d'enregistrer : nom libre, paramètres compris (un secret n'a pas de valeur). */
function openDuplicate(script: Script) {
  openNew()
  form.value = {
    name: freeName(script.name, scripts.value.map((s) => s.name), (n) => ` ${n === 1 ? t('scripts.copySuffix') : t('scripts.copySuffixNumbered', { n })}`),
    description: script.description,
    shell: script.shell,
    body: script.body,
    parameters: rows(script.parameters ?? []).map((p) => (p.secret ? { ...p, default: '' } : p)),
  }
}

// Import : le fichier préremplit le formulaire ; seul son bouton enregistre, rien n'est lancé.
const fileInput = ref<HTMLInputElement | null>(null)
const importError = ref<string | null>(null)
function openImport() {
  fileInput.value?.click()
}
async function importFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  // Choisir de nouveau le même fichier (corrigé) doit redéclencher l'import.
  input.value = ''
  if (!file || !canManage.value) return
  importError.value = null
  notice.value = null
  let result: ReturnType<typeof decodeScriptFile>
  try {
    // Extension et taille d'abord : un fichier énorme n'est pas lu.
    if (!importExtension(file.name)) result = { ok: false, problem: 'extension' }
    else if (file.size > MAX_FILE_BYTES) result = { ok: false, problem: 'tooBig' }
    else result = decodeScriptFile(file.name, new Uint8Array(await file.arrayBuffer()))
  } catch {
    importError.value = t('scripts.import.errors.read', { file: file.name })
    return
  }
  if (!result.ok) {
    importError.value = t(`scripts.import.errors.${result.problem}`, { file: file.name })
    return
  }
  openNew()
  form.value = {
    name: freeName(result.name, scripts.value.map((s) => s.name), (n) => (n === 1 ? '' : ` (${n})`)),
    description: '',
    shell: result.shell,
    body: result.body,
    parameters: [],
  }
}

function saveErrorKey(code: string | undefined): string {
  if (code === 'conflict') return 'scripts.errors.conflict'
  if (code === 'invalid') return 'scripts.errors.invalid'
  if (code === 'forbidden') return 'scripts.errors.forbidden'
  return 'scripts.errors.generic'
}

async function save() {
  if (!formValid.value || saving.value) return
  saving.value = true
  formError.value = null
  const value = {
    name: form.value.name.trim(),
    description: form.value.description.trim(),
    shell: form.value.shell,
    body: form.value.body,
    parameters: declared.value ?? [],
  }
  try {
    if (editing.value) {
      const before = editing.value
      const patch: Schemas['ScriptPatchDto'] = {}
      if (value.name !== before.name) patch.name = value.name
      if (value.description !== before.description) patch.description = value.description
      if (value.shell !== before.shell) patch.shell = value.shell
      if (value.body !== before.body) patch.body = value.body
      if (!sameParameters(value.parameters, before.parameters ?? [])) patch.parameters = value.parameters
      const { data, error } = await client.PATCH('/scripts/{id}', { params: { path: { id: before.id } }, body: patch })
      if (!data) {
        formError.value = t(saveErrorKey(errorCode(error)))
        return
      }
      notice.value = t('scripts.updated', { name: data.name })
    } else {
      const { data, error } = await client.POST('/scripts', { body: value })
      if (!data) {
        formError.value = t(saveErrorKey(errorCode(error)))
        return
      }
      notice.value = t('scripts.created', { name: data.name })
    }
    editorOpen.value = false
    await load()
  } catch {
    formError.value = t('scripts.errors.generic')
  } finally {
    saving.value = false
  }
}

// Suppression.
const toDelete = ref<Script | null>(null)
const deleteOpen = computed({
  get: () => toDelete.value !== null,
  set: (v: boolean) => {
    if (!v) toDelete.value = null
  },
})
const deleteError = ref<string | null>(null)
async function confirmDelete() {
  const script = toDelete.value
  if (!script) return
  deleteError.value = null
  try {
    const { error, response } = await client.DELETE('/scripts/{id}', { params: { path: { id: script.id } } })
    if (!response.ok) {
      deleteError.value = t(saveErrorKey(errorCode(error)))
      return
    }
    toDelete.value = null
    notice.value = t('scripts.deleted', { name: script.name })
    await load()
  } catch {
    deleteError.value = t('scripts.errors.generic')
  }
}
// Colonne d'actions à largeur fixe (« Lancer » et « ⋯ ») : en `auto`, elle prenait sa largeur ligne par
// ligne et décalait les en-têtes (recette du 9/12, écart H). Sous 960 px, « ⋯ » passe à 44 px (#166 § 6) :
// la colonne s'élargit d'autant pour qu'il ne se tasse pas.
const cols = 'grid-cols-[minmax(260px,2fr)_120px_140px_136px] max-[959.98px]:grid-cols-[minmax(260px,2fr)_120px_140px_148px]'
defineExpose({ openNew, openImport, canManage, cancelSearch })
</script>

<template>
  <div class="flex flex-col gap-4">
    <div class="flex items-center gap-3 flex-wrap">
      <!-- Au téléphone (#125), la recherche prend toute la ligne. -->
      <label class="flex-1 min-w-[220px] max-sm:basis-full flex items-center gap-2 h-10 px-3 rounded-(--radius-sm) bg-(--surface) border border-(--border) text-(--text-3) focus-within:border-(--accent) focus-within:shadow-[0_0_0_3px_var(--accent-soft)]">
        <RmmIcon name="search" :size="18" />
        <input v-model="query" type="search" class="flex-1 min-w-0 border-none bg-transparent outline-none text-(--text) text-ui" :placeholder="t('scripts.search')" :aria-label="t('scripts.search')" data-test="script-search" @input="searchChanged">
      </label>
      <select v-model="shellFilter" class="rmm-input cursor-pointer w-auto! max-sm:flex-1" :aria-label="t('scripts.fields.shell')" data-test="script-shell-filter" @change="filtersChanged">
        <option value="">{{ t('scripts.allShells') }}</option>
        <option v-for="sh in SHELLS" :key="sh" :value="sh">{{ t(`executions.shell.${sh}`) }}</option>
      </select>
      <span class="text-ui text-(--text-2)" aria-live="polite" data-test="script-count">{{ filtered ? t('scripts.countFiltered', { shown: shown.length, count: scripts.length }) : t('scripts.count', { count: scripts.length }) }}</span>
      <button v-if="canManage && !props.newInHeader" type="button" class="rmm-btn" data-test="import-script" @click="openImport">
        <RmmIcon name="upload" :size="18" />{{ t('scripts.import.action') }}
      </button>
      <button v-if="canManage && !props.newInHeader" type="button" class="rmm-btn rmm-btn--primary" data-test="new-script" @click="openNew">
        <RmmIcon name="add" :size="18" />{{ t('scripts.new') }}
      </button>
      <input v-if="canManage" ref="fileInput" type="file" :accept="IMPORT_EXTENSIONS.join(',')" class="hidden" data-test="import-file" @change="importFile">
    </div>
    <FormError :message="importError" />
    <div v-if="notice" class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--ok-soft) text-ui" role="status">
      <RmmIcon name="check-circle" :size="18" class="text-(--ok)" /><span>{{ notice }}</span>
    </div>

    <div class="rmm-card overflow-x-auto">
      <div class="min-w-[760px] rmm-list">
        <div class="rmm-list__head grid gap-4 px-5 py-3 border-b border-(--border) text-small font-medium text-(--text-2)" :class="cols">
          <span>{{ t('scripts.columns.name') }}</span><span>{{ t('scripts.columns.shell') }}</span><span>{{ t('scripts.columns.updated') }}</span><span />
        </div>
        <ErrorState v-if="failed" :title="t('scripts.loadError')" @retry="load" />
        <div v-else-if="loading && !scripts.length" class="px-5 py-16 text-center text-(--text-2)">{{ t('common.loading') }}</div>
        <div v-else-if="!scripts.length" class="px-5 py-16 text-center text-(--text-2)">{{ t('scripts.empty') }}</div>
        <div v-else-if="!shown.length" class="px-5 py-16 flex flex-col items-center gap-3 text-(--text-2)" data-test="script-no-match">
          {{ t('scripts.noMatch') }}
          <button type="button" class="rmm-btn" data-test="clear-filters" @click="clearFilters">{{ t('scripts.clearFilters') }}</button>
        </div>
        <div v-for="s in shown" :key="s.id" class="rmm-list__row grid gap-4 items-center px-5 py-3.5 border-b border-(--border)" :class="cols" :data-script="s.id">
          <div class="min-w-0 flex flex-col">
            <span class="rmm-list__title font-semibold truncate">{{ s.name }}</span>
            <span class="text-ui text-(--text-2) truncate">{{ s.description }}</span>
          </div>
          <span class="rmm-list__desktop" :data-label="t('scripts.columns.shell')"><span class="rmm-pill bg-(--surface-2) text-(--text)">{{ t(`executions.shell.${s.shell}`) }}</span></span>
          <span class="rmm-list__desktop text-ui text-(--text-2)" :data-label="t('scripts.columns.updated')">{{ dateFmt.format(new Date(s.updated_at)) }}</span>
          <span class="rmm-list__meta sm:hidden" data-test="script-meta">{{ t(`executions.shell.${s.shell}`) }} · {{ dateFmt.format(new Date(s.updated_at)) }}</span>
          <div class="rmm-list__actions flex gap-1 justify-end">
            <button v-if="canRun" type="button" class="rmm-btn h-8!" data-test="run-script" @click="emit('run', s)">
              <RmmIcon name="play-arrow" :size="18" />{{ t('scripts.run') }}
            </button>
            <RmmMoreMenu :items="rowMenu(s)" :label="t('scripts.moreNamed', { name: s.name })" trigger-class="flex-none size-11 min-[960px]:size-8 grid place-items-center rounded-(--radius-sm) bg-transparent text-(--text-2) cursor-pointer hover:bg-(--surface-2)" />
          </div>
        </div>
      </div>
    </div>

    <RmmModal
      v-model:open="editorOpen"
      icon="code"
      width="580px"
      :title="editing ? (canManage ? t('scripts.editTitle') : t('scripts.viewTitle')) : t('scripts.newTitle')"
      :primary-label="editing ? t('common.save') : t('scripts.create')"
      :primary-disabled="!canManage || !formValid || saving"
      @primary="save"
    >
      <label class="flex flex-col gap-2">
        <span class="rmm-label">{{ t('scripts.fields.name') }}</span>
        <input v-model="form.name" class="rmm-input" :readonly="!canManage" maxlength="200" data-test="script-name">
      </label>
      <label class="flex flex-col gap-2">
        <span class="rmm-label">{{ t('scripts.fields.description') }}</span>
        <input v-model="form.description" class="rmm-input" :readonly="!canManage" :placeholder="t('scripts.fields.descriptionPlaceholder')" data-test="script-description">
      </label>
      <label class="flex flex-col gap-2">
        <span class="rmm-label">{{ t('scripts.fields.shell') }}</span>
        <select v-model="form.shell" class="rmm-input cursor-pointer" :disabled="!canManage" data-test="script-shell">
          <option v-for="sh in SHELLS" :key="sh" :value="sh">{{ t(`executions.shell.${sh}`) }}</option>
        </select>
      </label>
      <label class="flex flex-col gap-2">
        <span class="rmm-label">{{ t('scripts.fields.body') }}</span>
        <textarea
          v-model="form.body"
          spellcheck="false"
          :readonly="!canManage"
          class="h-[220px] px-3 py-2.5 resize-y rounded-(--radius-sm) border border-(--border) bg-(--surface) outline-none font-mono text-ui leading-[1.55] focus:border-(--accent) focus:shadow-[0_0_0_3px_var(--accent-soft)]"
          data-test="script-body"
        />
      </label>
      <div class="flex flex-col gap-2" data-test="script-parameters">
        <div class="flex items-center gap-2">
          <span class="rmm-label flex-1">{{ t('scripts.parameters.title') }}</span>
          <button v-if="canManage" type="button" class="rmm-btn rmm-btn--ghost h-8!" :disabled="form.parameters.length >= MAX_PARAMETERS" data-test="add-parameter" @click="addParameter">
            <RmmIcon name="add" :size="16" />{{ t('scripts.parameters.add') }}
          </button>
        </div>
        <span class="text-small text-(--text-2)">{{ t('scripts.parameters.help') }}</span>
        <div v-for="(p, i) in form.parameters" :key="i" class="flex flex-col gap-1.5 p-2.5 rounded-(--radius-sm) border border-(--border)" :data-parameter="i">
          <div class="flex gap-2 items-center">
            <input v-model="p.name" class="rmm-input font-mono flex-1 min-w-0" :readonly="!canManage" :placeholder="t('scripts.parameters.name')" :aria-label="t('scripts.parameters.name')" maxlength="64" data-test="parameter-name">
            <label class="flex items-center gap-1.5 text-ui whitespace-nowrap">
              <input v-model="p.secret" type="checkbox" :disabled="!canManage" data-test="parameter-secret" @change="p.secret && (p.default = '')">{{ t('scripts.parameters.secret') }}
            </label>
            <button v-if="canManage" type="button" class="size-11 min-[960px]:size-8 grid place-items-center rounded-(--radius-sm) bg-transparent text-(--text-2) cursor-pointer hover:bg-(--surface-2)" :title="t('scripts.parameters.remove')" :aria-label="t('scripts.parameters.remove')" data-test="remove-parameter" @click="form.parameters.splice(i, 1)">
              <RmmIcon name="close" :size="16" />
            </button>
          </div>
          <span v-if="p.name.trim() && rowProblem(i)" class="text-small text-(--err)" data-test="parameter-problem">{{ rowProblem(i) }}</span>
          <div class="flex gap-2">
            <input v-model="p.description" class="rmm-input flex-1 min-w-0" :readonly="!canManage" :placeholder="t('scripts.parameters.description')" :aria-label="t('scripts.parameters.description')" maxlength="500" data-test="parameter-description">
            <input v-model="p.default" class="rmm-input flex-1 min-w-0" :readonly="!canManage || p.secret" :disabled="p.secret" :placeholder="p.secret ? t('scripts.parameters.noSecretDefault') : t('scripts.parameters.default')" :aria-label="t('scripts.parameters.default')" data-test="parameter-default">
          </div>
        </div>
      </div>
      <FormError :message="formError" />
    </RmmModal>

    <RmmModal
      v-model:open="deleteOpen"
      icon="delete"
      danger
      width="460px"
      :title="t('scripts.deleteTitle')"
      :description="toDelete ? t('scripts.deleteText', { name: toDelete.name }) : ''"
      :primary-label="t('scripts.delete')"
      @primary="confirmDelete"
    >
      <FormError :message="deleteError" />
    </RmmModal>
  </div>
</template>
