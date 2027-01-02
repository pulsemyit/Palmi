<script setup lang="ts">
// Filtre « sans ce logiciel » (#524), dans le panneau « Filtres » de l'écran « Appareils ». La saisie est une partie
// du nom ; elle part quand elle est validée (Entrée, sortie du champ), la requête lisant tous les inventaires.
const props = defineProps<{ modelValue: string }>()
const emit = defineEmits<{ 'update:modelValue': [name: string] }>()

const id = useId()
const text = ref(props.modelValue)
// Dernière valeur émise : son retour par l'adresse ne réécrit pas le champ, où la frappe a pu continuer
// (même règle que les recherches, #465).
let sent = props.modelValue
watch(() => props.modelValue, (name) => {
  if (name === sent) return
  sent = name
  if (name !== text.value.trim()) text.value = name
})

function commit() {
  const name = text.value.trim()
  if (name === sent) return
  sent = name
  emit('update:modelValue', name)
}
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <!-- Intitulé visible : rempli, le champ ne dirait plus que ce filtre exclut. -->
    <label :for="`${id}-input`" class="rmm-label">{{ $t('devices.filters.without') }}</label>
    <span class="flex items-center gap-2 w-full h-11 min-[960px]:h-[38px] px-3 rounded-(--radius-sm) bg-(--surface) border border-(--border) text-(--text-3)">
      <RmmIcon name="deployed-code" :size="18" />
      <input :id="`${id}-input`" v-model="text" autocomplete="off" maxlength="200" class="flex-1 min-w-0 border-none bg-transparent outline-none text-(--text) text-ui" :placeholder="$t('devices.filters.withoutPlaceholder')" :aria-describedby="id" data-test="filter-without" @change="commit" @keydown.enter="commit">
    </span>
    <p :id="id" class="m-0 text-small text-(--text-3)">{{ $t('devices.filters.withoutHint') }}</p>
  </div>
</template>
