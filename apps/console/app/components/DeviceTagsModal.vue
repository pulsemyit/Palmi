<script setup lang="ts">
// Étiqueter la sélection de la liste des appareils (#458) : ajouter et retirer, en une demande appliquée à tous
// les appareils ou à aucun.
import { apiErrorCode, apiErrorKey } from '~/utils/api-errors'
import { MAX_TAG_CHARS, MAX_TAGS_PER_MACHINE, charCount, mergeTags, splitTags, tagKey } from '~/utils/machine-tags'

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ ids: string[] }>()
const emit = defineEmits<{ done: [] }>()

const { t } = useI18n()
const api = useRmmClient()
const toast = useToast()

const add = ref<string[]>([])
const addDraft = ref('')
const remove = ref<string[]>([])
const removeDraft = ref('')
const pending = ref(false)
const error = ref<string | null>(null)
watch(open, (value) => {
  if (!value) return
  add.value = []
  addDraft.value = ''
  remove.value = []
  removeDraft.value = ''
  error.value = null
})

// Un texte saisi sans être validé compte aussi : il est à l'écran.
const adding = computed(() => mergeTags(add.value, splitTags(addDraft.value)))
const removing = computed(() => mergeTags(remove.value, splitTags(removeDraft.value)))
const problem = computed(() => {
  const keys = new Set(adding.value.map(tagKey))
  if (removing.value.some((tag) => keys.has(tagKey(tag)))) return t('devices.tags.both')
  if (Math.max(adding.value.length, removing.value.length) > MAX_TAGS_PER_MACHINE) return t('parc.errors.too_many_tags')
  return null
})
const ready = computed(() => !pending.value && !problem.value && adding.value.length + removing.value.length > 0 && [...adding.value, ...removing.value].every((tag) => charCount(tag) <= MAX_TAG_CHARS))

async function submit() {
  if (!ready.value) return
  pending.value = true
  error.value = null
  try {
    const { data, error: refused } = await api.POST('/machine-tags', { body: { machine_ids: props.ids, add: adding.value, remove: removing.value } })
    if (refused || !data) {
      error.value = apiErrorCode(refused) === 'not_found' ? t('devices.tags.missingDevice') : t(apiErrorKey(refused))
      return
    }
    toast.add({ title: data.changed ? t('devices.tags.done', { n: data.changed }, data.changed) : t('devices.tags.unchanged'), icon: 'i-material-symbols-check-circle-outline-rounded' })
    open.value = false
    emit('done')
  } catch (e) {
    error.value = t(apiErrorKey(e))
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <RmmModal v-model:open="open" icon="label" width="480px" :title="$t('devices.tags.bulkTitle')" :description="$t('devices.tags.bulkDescription', { n: ids.length }, ids.length)" :primary-label="$t('devices.tags.apply')" :primary-disabled="!ready" @primary="submit">
    <div class="flex flex-col gap-1.5">
      <span class="rmm-label" aria-hidden="true">{{ $t('devices.tags.toAdd') }}</span>
      <TagInput v-model="add" v-model:draft="addDraft" :label="$t('devices.tags.toAdd')" :disabled="pending" test="tags-add" />
    </div>
    <div class="flex flex-col gap-1.5">
      <span class="rmm-label" aria-hidden="true">{{ $t('devices.tags.toRemove') }}</span>
      <TagInput v-model="remove" v-model:draft="removeDraft" :label="$t('devices.tags.toRemove')" :disabled="pending" removing test="tags-remove" />
    </div>
    <FormError :message="problem ?? error" />
  </RmmModal>
</template>
