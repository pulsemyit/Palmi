<script setup lang="ts">
// « Copier le résumé » de la fiche (#521) : `open()` relit le dernier inventaire (celui de l'onglet
// Général), montre le texte puis le copie. Le texte reste affiché : il se sélectionne à la main quand le
// navigateur refuse le presse-papiers.
import type { Schemas } from '@rmm/api-client'
import { computed, nextTick, ref } from 'vue'

import type { DeviceMachine } from '~/composables/useDeviceContext'
import { apiErrorKey } from '~/utils/api-errors'
import { deviceSummary } from '~/utils/device-summary'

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
const now = ref(new Date())
const area = ref<HTMLTextAreaElement | null>(null)
let request = 0

async function load() {
  const current = ++request
  state.value = 'pending'
  inventory.value = null
  try {
    const { data, error, response } = await api.GET('/machines/{id}/inventory', { params: { path: { id: props.machine.id } } })
    if (current !== request) return
    if (error || !data) {
      state.value = response?.status === 404 ? 'missing' : 'error'
      errorText.value = t(apiErrorKey(error))
      return
    }
    inventory.value = data
    state.value = 'success'
  } catch (e) {
    if (current !== request) return
    state.value = 'error'
    errorText.value = t(apiErrorKey(e))
  }
}

function open() {
  users.value = false
  addresses.value = false
  copyFailed.value = false
  now.value = new Date()
  modalOpen.value = true
  void load()
}
defineExpose({ open })

const hasUsers = computed(() => !!inventory.value?.logged_on_users.length)
const hasAddresses = computed(() => !!inventory.value?.network.some((n) => n.addresses.length || n.mac_address))

const text = computed(() =>
  deviceSummary(
    {
      machine: props.machine,
      inventory: inventory.value,
      url: new URL(router.resolve(`/devices/${props.machine.id}`).href, window.location.origin).href,
      users: users.value,
      addresses: addresses.value,
      now: now.value,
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
      <p v-if="state === 'missing'" class="m-0 text-ui text-(--text-2)" data-test="summary-no-inventory">{{ t('devices.general.noInventory') }}</p>
      <ErrorState v-else-if="state === 'error'" compact :title="t('devices.summary.inventoryError')" :detail="errorText" data-test="summary-inventory-error" @retry="load" />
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
        <textarea ref="area" readonly rows="10" class="rmm-input h-auto! py-2.5 font-mono text-ui resize-y" :value="text" data-test="summary-text" />
      </label>
    </template>
  </RmmModal>
</template>
