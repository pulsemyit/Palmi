<script setup lang="ts">
// Saisie d'étiquettes (#458) : celles déjà posées, chacune retirable, et un champ qui propose les étiquettes
// de l'organisation. Entrée, virgule, point-virgule ou « Ajouter » valident. `draft` : texte pas encore validé, que
// l'appelant peut prendre en compte à l'envoi. `removing` : la liste est celle des étiquettes à retirer, le bouton le dit.
import { MAX_TAG_CHARS, charCount, mergeTags, splitTags } from '~/utils/machine-tags'

const props = withDefaults(defineProps<{ modelValue: string[]; label: string; disabled?: boolean; removing?: boolean; test?: string }>(), { disabled: false, removing: false, test: 'tags' })
const emit = defineEmits<{ 'update:modelValue': [tags: string[]] }>()
const draft = defineModel<string>('draft', { default: '' })

const id = useId()
const input = ref<HTMLInputElement | null>(null)
const { suggestions, suggest, fetchNow } = useTagSuggestions()
const isTooLong = (text: string) => splitTags(text).some((tag) => charCount(tag) > MAX_TAG_CHARS)
const tooLong = computed(() => isTooLong(draft.value))

// Le texte est lu dans le champ : `draft`, tenu par l'appelant, n'est à jour qu'au rendu suivant.
const typed = () => input.value?.value ?? draft.value

function add() {
  const added = splitTags(typed())
  if (props.disabled || isTooLong(typed())) return
  draft.value = ''
  if (input.value) input.value.value = ''
  const next = mergeTags(props.modelValue, added)
  if (next.length !== props.modelValue.length) emit('update:modelValue', next)
}
function onInput() {
  if (/[,;]/.test(typed())) add()
  suggest(typed())
}
function onEnter(event: KeyboardEvent) {
  // Sans texte, Entrée garde son effet ordinaire (envoyer la boîte de dialogue). En composition (clavier
  // asiatique), elle valide un mot, pas l'étiquette.
  if (event.isComposing || !typed().trim()) return
  event.preventDefault()
  add()
}
function remove(tag: string) {
  emit('update:modelValue', props.modelValue.filter((t) => t !== tag))
  input.value?.focus()
}
</script>

<template>
  <div class="flex flex-col gap-2" :data-test="test">
    <ul v-if="modelValue.length" class="m-0 p-0 list-none flex flex-wrap gap-1.5" :aria-label="label">
      <li v-for="tag in modelValue" :key="tag" class="max-w-full inline-flex items-center pl-3 rounded-full bg-(--surface-2) text-ui">
        <span class="truncate min-w-0">{{ tag }}</span>
        <button
          type="button"
          class="size-11 min-[960px]:size-8 shrink-0 grid place-items-center rounded-full bg-transparent text-(--text-2) cursor-pointer hover:text-(--text) disabled:opacity-45 disabled:cursor-not-allowed"
          :aria-label="removing ? $t('devices.tags.keep', { tag }) : $t('devices.tags.remove', { tag })"
          :disabled="disabled"
          :data-remove-tag="tag"
          @click="remove(tag)"
        >
          <RmmIcon name="close" :size="16" />
        </button>
      </li>
    </ul>
    <div class="flex gap-2">
      <input
        :id="id"
        ref="input"
        v-model="draft"
        class="rmm-input flex-1 min-w-0 max-[959.98px]:h-11!"
        :list="`${id}-list`"
        autocomplete="off"
        :aria-label="label"
        :placeholder="removing ? $t('devices.tags.removePlaceholder') : $t('devices.tags.placeholder')"
        :aria-invalid="tooLong || undefined"
        :aria-describedby="tooLong ? `${id}-error` : undefined"
        :data-test="`${test}-input`"
        @focus="fetchNow(draft)"
        @input="onInput"
        @keydown.enter="onEnter"
      >
      <datalist :id="`${id}-list`"><option v-for="s in suggestions" :key="s" :value="s" /></datalist>
      <button type="button" class="rmm-btn h-10!" :disabled="disabled || !draft.trim() || tooLong" :data-test="`${test}-add`" @click="add">{{ removing ? $t('common.remove') : $t('devices.tags.add') }}</button>
    </div>
    <FieldError :id="`${id}-error`" :message="tooLong ? $t('devices.tags.tooLong', { max: MAX_TAG_CHARS }) : null" />
  </div>
</template>
