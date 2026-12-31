<script setup lang="ts">
// Segments de la maquette (fond --surface-2, segment actif sur --surface avec ombre légère). En sombre,
// --surface est plus foncé que le fond des segments et l'ombre est nulle : le segment actif prend
// --border-strong et un liseré, pour que le choix se voie.
const model = defineModel<string>({ required: true })
defineProps<{ options: { value: string; label: string; icon?: string }[] }>()
// Chaque clic, même sur le segment actif, où `v-model` n'émet rien : utile quand la valeur montrée n'est pas encore
// un choix (thème qui suit le système, page Profil).
const emit = defineEmits<{ pick: [value: string] }>()
</script>

<template>
  <div class="flex gap-0.5 p-[3px] rounded-[calc(var(--radius-sm)+3px)] bg-(--surface-2)" role="radiogroup">
    <button
      v-for="o in options"
      :key="o.value"
      type="button"
      role="radio"
      :aria-checked="model === o.value"
      class="flex items-center gap-1.5 h-11 min-[960px]:h-8 px-3.5 rounded-(--radius-sm) font-medium cursor-pointer"
      :class="model === o.value ? 'bg-(--surface) text-(--text) shadow-(--shadow-sm) dark:bg-(--border-strong) dark:shadow-[inset_0_0_0_1px_var(--control-off)]' : 'bg-transparent text-(--text-2)'"
      @click="model = o.value; emit('pick', o.value)"
    >
      <RmmIcon v-if="o.icon" :name="o.icon" :size="17" />{{ o.label }}
    </button>
  </div>
</template>
