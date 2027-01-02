<script setup lang="ts">
// « Copier le résumé » de la fiche (#521) : `open()` relit la fiche et le dernier inventaire (celui de
// l'onglet Général), montre le texte puis le copie. La fiche affichée peut dater de plusieurs heures :
// l'état et le nom viennent de cette lecture. Le texte reste affiché : il se sélectionne à la main quand le
// navigateur refuse le presse-papiers.
import type { Schemas } from '@rmm/api-client'
import { computed, nextTick, ref, watch } from 'vue'

import type { DeviceMachine } from '~/composables/useDeviceContext'
import { apiErrorKey } from '~/utils/api-errors'
import { deviceSummary, summaryInterfaces } from '~/utils/device-summary'

const props = defineProps<{ machine: DeviceMachine }>()

const { t, locale } = useI18n()
const api = useRmmClient()
const router = useRouter()
const toast = useToast()

const modalOpen = ref(false)
const inventory = ref<Schemas['InventoryDto'] | null>(null)
const state = ref<'pending' | 'success' | 'missing' | 'error'>('pending')
const errorText = ref<string | null>(null)
const users = ref(false)
const addresses = ref(false)
const copyFailed = ref(false)
/** Fiche relue à l'ouverture, et l'instant de cette lecture ; `null` si elle a échoué. */
const fresh = ref<{ machine: DeviceMachine; at: Date } | null>(null)
const area = ref<HTMLTextAreaElement | null>(null)
let request = 0

async function readMachine(id: string) {
  try {
    const { data, error } = await api.GET('/machines/{id}', { params: { path: { id } } })
    return error || !data ? null : { machine: data, at: new Date() }
  } catch {
    return null
  }
}

async function readInventory(id: string) {
  try {
    const { data, error, response } = await api.GET('/machines/{id}/inventory', { params: { path: { id } } })
    if (error || !data) return { state: response?.status === 404 ? ('missing' as const) : ('error' as const), data: null, message: t(apiErrorKey(error)) }
    return { state: 'success' as const, data, message: null }
  } catch (e) {
    return { state: 'error' as const, data: null, message: t(apiErrorKey(e)) }
  }
}

async function load() {
  const current = ++request
  const id = props.machine.id
  state.value = 'pending'
  inventory.value = null
  fresh.value = null
  copyFailed.value = false
  const [machine, read] = await Promise.all([readMachine(id), readInventory(id)])
  if (current !== request) return
  fresh.value = machine
  inventory.value = read.data
  errorText.value = read.message
  state.value = read.state
}

function open() {
  users.value = false
  addresses.value = false
  modalOpen.value = true
  void load()
}
defineExpose({ open })

const hasUsers = computed(() => !!inventory.value?.logged_on_users.length)
const hasAddresses = computed(() => summaryInterfaces(inventory.value).length > 0)
// Un autre appareil : rien de ce qui a été lu, ou est en cours de lecture, ne le concerne.
watch(() => props.machine.id, () => {
  request++
  modalOpen.value = false
  state.value = 'pending'
  inventory.value = null
  fresh.value = null
})

const text = computed(() =>
  deviceSummary(
    {
      machine: fresh.value?.machine ?? props.machine,
      inventory: inventory.value,
      url: new URL(router.resolve(`/devices/${props.machine.id}`).href, window.location.origin).href,
      users: users.value,
      addresses: addresses.value,
      readAt: fresh.value?.at ?? null,
    },
    (key, params) => t(key, params ?? {}),
    locale.value,
  ),
)

async function copy() {
  if (state.value === 'pending') return
  copyFailed.value = false
  try {
    await navigator.clipboard.writeText(text.value)
    toast.add({ title: t('devices.summary.copied'), icon: 'i-material-symbols-check-circle-outline-rounded' })
    modalOpen.value = false
  } catch {
    copyFailed.value = true
    await nextTick()
    area.value?.focus()
    area.value?.select()
  }
}
</script>

<template>
  <RmmModal
    v-model:open="modalOpen"
    icon="content-paste"
    width="560px"
    :title="t('devices.summary.action')"
    :description="t('devices.summary.description')"
    :primary-label="t('devices.summary.copy')"
    :primary-disabled="state === 'pending'"
    @primary="copy"
  >
    <div v-if="state === 'pending'" role="status" class="flex flex-col gap-3" data-test="summary-pending">
      <span class="text-ui text-(--text-2)">{{ t('devices.summary.loading') }}</span>
      <div class="h-3 w-full rounded bg-(--surface-2)" /><div class="h-3 w-2/3 rounded bg-(--surface-2)" />
    </div>
    <template v-else>
      <!-- Les deux lectures en échec : un seul bloc, un seul « Réessayer », qui relit les deux. -->
      <ErrorState v-if="!fresh && state === 'error'" compact :title="t('devices.summary.bothError')" :detail="errorText" data-test="summary-both-error" @retry="load" />
      <ErrorState v-else-if="!fresh" compact :title="t('devices.summary.machineError')" data-test="summary-machine-error" @retry="load" />
      <p v-if="state === 'missing'" class="m-0 text-ui text-(--text-2)" data-test="summary-no-inventory">{{ t('devices.general.noInventory') }}</p>
      <ErrorState v-else-if="state === 'error' && fresh" compact :title="t('devices.summary.inventoryError')" :detail="errorText" data-test="summary-inventory-error" @retry="load" />
      <div v-if="hasUsers || hasAddresses" class="flex flex-col gap-1">
        <label v-if="hasUsers" class="flex items-center gap-3 min-h-11 cursor-pointer">
          <RmmCheckbox :checked="users" :label="t('devices.summary.includeUsers')" data-test="summary-users" @toggle="users = !users" />
          <span>{{ t('devices.summary.includeUsers') }}</span>
        </label>
        <label v-if="hasAddresses" class="flex items-center gap-3 min-h-11 cursor-pointer">
          <RmmCheckbox :checked="addresses" :label="t('devices.summary.includeAddresses')" data-test="summary-addresses" @toggle="addresses = !addresses" />
          <span>{{ t('devices.summary.includeAddresses') }}</span>
        </label>
      </div>
      <FormError :message="copyFailed ? t('devices.summary.copyFailed') : null" />
      <label class="flex flex-col gap-1.5">
        <span class="rmm-label">{{ t('devices.summary.text') }}</span>
        <textarea ref="area" readonly rows="10" class="rmm-input h-auto! py-2.5! font-mono text-ui resize-y" :value="text" data-test="summary-text" />
      </label>
    </template>
  </RmmModal>
</template>
