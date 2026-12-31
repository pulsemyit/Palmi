<script setup lang="ts">
// Filtre de la liste des appareils par étiquette (#458), dans le panneau « Filtres ». L'étiquette est cherchée en
// entier : le filtre part quand la saisie en est une connue, ou quand elle est validée (Entrée, sortie du champ).
import { tagKey } from '~/utils/machine-tags'

const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [tag: string] }>()

const id = useId()
const text = ref(props.modelValue)
const { suggestions, suggest, fetchNow } = useTagSuggestions()
// Dernière valeur émise : son retour par l'adresse ne réécrit pas le champ, où la frappe a pu continuer
// (même règle que les recherches, #465).
let sent = props.modelValue
watch(() => props.modelValue, (tag) => {
  if (tag === sent) return
  sent = tag
  if (tagKey(tag) !== tagKey(text.value)) text.value = tag
})

function commit() {
  const tag = text.value.trim()
  if (tag === sent) return
  sent = tag
  emit('update:modelValue', tag)
}
function onInput() {
  if (!text.value.trim() || suggestions.value.includes(text.value)) commit()
  suggest(text.value)
}
</script>

<template>
  <label class="flex items-center gap-2 w-full h-11 min-[960px]:h-[38px] px-3 rounded-(--radius-sm) bg-(--surface) border border-(--border) text-(--text-3)">
    <RmmIcon name="label" :size="18" />
    <input v-model="text" :list="id" autocomplete="off" class="flex-1 min-w-0 border-none bg-transparent outline-none text-(--text) text-ui" :placeholder="$t('devices.filters.tag')" :aria-label="$t('devices.filters.tag')" data-test="filter-tag" @focus="fetchNow(text)" @input="onInput" @change="commit" @keydown.enter="commit">
    <datalist :id="id"><option v-for="s in suggestions" :key="s" :value="s" /></datalist>
  </label>
</template>
