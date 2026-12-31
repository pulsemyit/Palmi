<script setup lang="ts">
// Carte « Étiquettes et note » de la fiche d'un appareil (#458). Lue par qui voit le parc, modifiée par qui le
// gère. Une étiquette part aussitôt ajoutée ou retirée. La note s'enregistre à la demande : si quelqu'un l'a changée
// entre-temps, rien n'est écrasé, la version actuelle s'affiche à côté du texte en cours.
import { useDeviceContext, type DeviceMachine } from '~/composables/useDeviceContext'
import { apiErrorCode, apiErrorKey } from '~/utils/api-errors'
import { MAX_NOTE_CHARS, charCount, splitTags, tagKey } from '~/utils/machine-tags'
import { formatDateTime } from '~/utils/parc-format'

const { t, locale } = useI18n()
const api = useRmmClient()
const { can } = useRmmMe()
const { machine, reload, latestRead } = useDeviceContext()

const editable = computed(() => can('manage_machines'))
const tags = computed(() => machine.value?.tags ?? [])
const note = computed(() => machine.value?.note ?? null)

/** Ce qui vient d'être enregistré, à l'écran sans attendre la relecture : elle peut échouer. */
function show(id: string, saved: Partial<Pick<DeviceMachine, 'tags' | 'note'>>) {
  if (machine.value?.id === id) machine.value = { ...machine.value, ...saved }
}

// Étiquettes.
/** Texte du champ : rendu à la personne si l'envoi échoue. */
const tagDraft = ref('')
const tagsPending = ref(false)
const tagsError = ref<string | null>(null)
async function saveTags(next: string[]) {
  const m = machine.value
  if (!m || tagsPending.value) return
  const before = new Set(tags.value.map(tagKey))
  const after = new Set(next.map(tagKey))
  const add = next.filter((tag) => !before.has(tagKey(tag)))
  const refused = (error: unknown) => {
    if (machine.value?.id !== m.id) return
    tagsError.value = t(apiErrorKey(error))
    // Devant ce qui a pu être saisi depuis.
    if (add.length) tagDraft.value = [...add, ...splitTags(tagDraft.value)].join(', ')
  }
  tagsPending.value = true
  tagsError.value = null
  try {
    const { error } = await api.POST('/machine-tags', {
      body: { machine_ids: [m.id], add, remove: tags.value.filter((tag) => !after.has(tagKey(tag))) },
    })
    if (error) return refused(error)
    show(m.id, { tags: next })
    await reload()
  } catch (e) {
    refused(e)
  } finally {
    tagsPending.value = false
  }
}

// Note.
const editing = ref(false)
const draft = ref('')
/** Révision que la personne a sous les yeux : celle qu'elle accepte de remplacer. */
const base = ref<string | null>(null)
const conflict = ref(false)
const notePending = ref(false)
const noteError = ref<string | null>(null)
const field = ref<HTMLTextAreaElement | null>(null)
const editButton = ref<HTMLButtonElement | null>(null)
const length = computed(() => charCount(draft.value.trim()))
const tooLong = computed(() => length.value > MAX_NOTE_CHARS)

async function edit() {
  draft.value = note.value?.text ?? ''
  base.value = note.value?.revision ?? null
  conflict.value = false
  noteError.value = null
  editing.value = true
  await nextTick()
  field.value?.focus()
}
async function close() {
  editing.value = false
  await nextTick()
  editButton.value?.focus()
}
async function saveNote() {
  const m = machine.value
  if (!m || notePending.value || tooLong.value) return
  notePending.value = true
  noteError.value = null
  try {
    const { data, error } = await api.PUT('/machines/{id}/note', { params: { path: { id: m.id } }, body: { text: draft.value, base_revision: base.value } })
    if (!error) {
      show(m.id, { note: data?.note ?? null })
      if (machine.value?.id === m.id) await close()
      await reload()
      return
    }
    if (apiErrorCode(error) === 'note_changed') {
      // Une relecture dépassée n'est pas un échec : la plus récente décide.
      const current = (await reload()) || ((await latestRead?.()) ?? false)
      if (machine.value?.id !== m.id) return
      // Sans la version actuelle à l'écran, rien à remplacer : la révision citée reste la même, un nouvel envoi
      // est donc refusé et relit la note.
      if (!current) {
        noteError.value = t('devices.note.changedUnread')
        return
      }
      base.value = note.value?.revision ?? null
      conflict.value = true
    }
    noteError.value = t(apiErrorKey(error))
  } catch (e) {
    noteError.value = t(apiErrorKey(e))
  } finally {
    notePending.value = false
  }
}
// Une autre fiche : rien de la précédente ne reste en cours de saisie.
watch(() => machine.value?.id, () => {
  editing.value = false
  tagsError.value = null
  tagDraft.value = ''
})

// Nom de l'auteur : liste des membres servie par la console ; à défaut, l'identifiant.
const members = ref<Record<string, string>>({})
let membersAsked = false
watch(() => note.value?.updated_by, async (author) => {
  if (!author || membersAsked) return
  membersAsked = true
  try {
    const list = await $fetch<{ userId: string; name: string; email: string }[]>('/api/console/members')
    members.value = Object.fromEntries(list.map((m) => [m.userId, m.name || m.email]))
  } catch {
    members.value = {}
  }
}, { immediate: true })
const byline = computed(() => (note.value ? t('devices.note.by', { name: members.value[note.value.updated_by] ?? note.value.updated_by, date: formatDateTime(note.value.updated_at, locale.value) }) : ''))
</script>

<template>
  <section class="rmm-card p-6 flex flex-col gap-5" data-test="annotations">
    <div class="flex flex-col gap-3">
      <h2 class="rmm-h2">{{ $t('devices.tags.label') }}</h2>
      <TagInput v-if="editable" :model-value="tags" v-model:draft="tagDraft" :label="$t('devices.tags.label')" :disabled="tagsPending" @update:model-value="saveTags" />
      <TagList v-else-if="tags.length" :tags="tags" :max="tags.length" />
      <div v-else class="text-(--text-2)">{{ $t('devices.tags.none') }}</div>
      <FormError :message="tagsError" />
    </div>
    <div class="flex flex-col gap-3 pt-5 border-t border-(--border)">
      <div class="flex items-center justify-between gap-3">
        <h2 class="rmm-h2">{{ $t('devices.note.title') }}</h2>
        <button v-if="editable && !editing" ref="editButton" type="button" class="rmm-btn h-8!" data-test="note-edit" @click="edit">{{ note ? $t('devices.note.edit') : $t('devices.note.add') }}</button>
      </div>
      <template v-if="!editing || conflict">
        <p v-if="note" class="m-0 whitespace-pre-wrap break-words" data-test="note-text">{{ note.text }}</p>
        <p v-else class="m-0 text-(--text-2)">{{ $t('devices.note.none') }}</p>
        <p v-if="note" class="m-0 text-small text-(--text-3)" data-test="note-byline">{{ byline }}</p>
      </template>
      <form v-if="editing" class="flex flex-col gap-2" @submit.prevent="saveNote">
        <FormError :message="noteError" />
        <textarea ref="field" v-model="draft" rows="4" class="rmm-input h-auto! py-2" :aria-label="$t('devices.note.title')" :aria-invalid="tooLong || undefined" aria-describedby="device-note-hint" data-test="note-field" />
        <span id="device-note-hint" class="text-small" :class="tooLong ? 'text-(--err)' : 'text-(--text-3)'" data-test="note-hint">{{ $t('devices.note.hint', { n: length, max: MAX_NOTE_CHARS }) }}</span>
        <div class="flex justify-end gap-2">
          <button type="button" class="rmm-btn" data-test="note-cancel" @click="close">{{ $t('common.cancel') }}</button>
          <button type="submit" class="rmm-btn rmm-btn--primary" :disabled="notePending || tooLong" data-test="note-save">{{ conflict ? $t('devices.note.replace') : $t('common.save') }}</button>
        </div>
      </form>
    </div>
  </section>
</template>
