<script setup lang="ts">
// Redémarrage de l'appareil affiché (#459) : confirmation (`open()`), suivi et annulation. Passe par
// l'exécution de script existante (`utils/reboot.ts`) : droit « lancer des scripts », historique, audit.
// Rien ne dit « redémarré » : « revenu en ligne » seulement après une déconnexion constatée.
import type { Schemas } from '@rmm/api-client'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { useDeviceContext } from '~/composables/useDeviceContext'
import { apiErrorKey } from '~/utils/api-errors'
import { formatDateTime } from '~/utils/parc-format'
import {
  cancelCommand,
  FOLLOW_MS,
  NOT_SEEN_MS,
  REBOOT_DELAYS,
  REBOOT_MESSAGE_MAX,
  REBOOT_OS,
  REBOOT_TIMEOUT_SECS,
  rebootAnswer,
  rebootCommand,
  rebootMarker,
  rebootProgress,
  type RebootCommand,
  type RebootDelay,
  type RebootOs,
  type RebootProgress,
} from '~/utils/reboot'

const props = withDefaults(defineProps<{ pollMs?: number }>(), { pollMs: 5000 })

type Phase =
  | 'idle' | 'waiting' | 'noAnswer' | 'already' | 'offline' | 'failed' | RebootProgress
  | 'cancelling' | 'cancelled' | 'tooLate' | 'cancelOffline' | 'cancelUnknown' | 'cancelFailed'

const { t, locale } = useI18n()
const api = useRmmClient()
const { can, canStop } = useRmmMe()
const { machine, reload } = useDeviceContext()

const os = computed<RebootOs | null>(() => {
  const family = machine.value?.os_family ?? ''
  return REBOOT_OS.includes(family) ? (family as RebootOs) : null
})
const online = ref(machine.value?.status === 'online')
watch(() => machine.value?.status, (status) => (online.value = status === 'online'))

const phase = ref<Phase>('idle')
const executionId = ref<string | null>(null)
const deadline = ref(0)
const exitCode = ref<number | null>(null)
let wentDown = false
/** Redémarrage que l'appareil a accepté, ou peut-être accepté, et qui n'est ni annulé ni constaté. */
interface Planned { id: string; deadline: number }
const planned = ref<Planned | null>(null)
/** Celui que suivait la fiche avant la demande en cours : repris si l'appareil répond « déjà prévu ». */
let previous: Planned | null = null
/** Le suivi affiché a été repris après une seconde demande refusée « déjà prévu ». */
const resumed = ref(false)
const now = ref(Date.now())

// --- Confirmation
const modalOpen = ref(false)
const delay = ref<RebootDelay>(5)
const message = ref('')
const sending = ref(false)
const sendError = ref<string | null>(null)

function open() {
  delay.value = 5
  message.value = ''
  sendError.value = null
  modalOpen.value = true
}

const users = computed(() => machine.value?.logged_on_users ?? [])

async function post(command: RebootCommand) {
  const id = machine.value!.id
  return api.POST('/executions', {
    body: { machine_ids: [id], context: 'system', shell: command.shell, script: command.script, timeout_secs: REBOOT_TIMEOUT_SECS },
  })
}

async function confirm() {
  if (!os.value || !machine.value || sending.value) return
  sending.value = true
  sendError.value = null
  try {
    const minutes = delay.value
    const { data, error } = await post(rebootCommand(os.value, minutes, message.value))
    if (error || !data) {
      sendError.value = t(apiErrorKey(error))
      return
    }
    modalOpen.value = false
    const sent = data.dispatched.includes(machine.value.id)
    executionId.value = data.execution.id
    deadline.value = Date.now() + minutes * 60_000
    wentDown = false
    exitCode.value = null
    resumed.value = false
    if (sent) {
      previous = planned.value
      planned.value = { id: data.execution.id, deadline: deadline.value }
    }
    phase.value = sent ? 'waiting' : 'offline'
    schedule(Math.min(1000, props.pollMs))
  } catch (e) {
    sendError.value = t(apiErrorKey(e))
  } finally {
    sending.value = false
  }
}

const cancelError = ref<string | null>(null)
async function cancel() {
  if (!os.value || !machine.value || sending.value) return
  sending.value = true
  cancelError.value = null
  try {
    const { data, error } = await post(cancelCommand(os.value))
    if (error || !data) {
      cancelError.value = t(apiErrorKey(error))
      return
    }
    executionId.value = data.execution.id
    resumed.value = false
    phase.value = data.dispatched.includes(machine.value.id) ? 'cancelling' : 'cancelOffline'
    schedule(Math.min(1000, props.pollMs))
  } catch (e) {
    cancelError.value = t(apiErrorKey(e))
  } finally {
    sending.value = false
  }
}

// --- Suivi
let timer: ReturnType<typeof setTimeout> | undefined
let alive = true

async function resultOf(id: string): Promise<Schemas['ExecutionResultDto'] | undefined> {
  const { data } = await api.GET('/executions/{id}/results', { params: { path: { id }, query: { limit: 1 } } })
  return data?.items[0]
}

/** Relit l'état de connexion ; la fiche n'est rechargée que s'il change. */
async function refreshStatus() {
  const id = machine.value?.id
  if (!id) return
  const { data } = await api.GET('/machines/{id}', { params: { path: { id } } })
  if (!data) return
  const next = data.status === 'online'
  if (next === online.value) return
  online.value = next
  await reload()
}

const FOLLOWED: readonly Phase[] = ['waiting', 'noAnswer', 'scheduled', 'dropped', 'down', 'notSeen', 'cancelling', 'cancelUnknown', 'cancelOffline']

async function tick() {
  // Une annulation ou une nouvelle demande peut aboutir pendant les lectures : ce qu'elles rendent
  // vaut alors pour l'ancienne exécution. Ce tour est abandonné ; la nouvelle a programmé le sien.
  const id = executionId.value
  if (!os.value || !id) return
  try {
    await refreshStatus()
    if (executionId.value !== id) return
    now.value = Date.now()
    if (phase.value === 'waiting' || phase.value === 'noAnswer') {
      const result = await resultOf(id)
      if (executionId.value !== id) return
      const answer = rebootAnswer('reboot', os.value, result)
      exitCode.value = result?.exit_code ?? null
      if (answer === 'already' && previous && now.value < previous.deadline + NOT_SEEN_MS) {
        // Celui qui est déjà prévu est celui que la fiche suivait : son exécution est relue aussitôt.
        planned.value = previous
        previous = null
        executionId.value = planned.value.id
        deadline.value = planned.value.deadline
        resumed.value = true
        phase.value = 'waiting'
        return await tick()
      }
      if (answer === 'already') planned.value = null
      else if (answer === 'failed' || answer === 'offline') planned.value = previous
      if (answer === 'ok') phase.value = 'scheduled'
      else if (answer === 'pending') phase.value = online.value ? 'waiting' : 'noAnswer'
      else if (answer === 'unknown') phase.value = 'noAnswer'
      else phase.value = answer === 'already' || answer === 'offline' ? answer : 'failed'
    } else if (phase.value === 'cancelling' || phase.value === 'cancelUnknown') {
      const result = await resultOf(id)
      if (executionId.value !== id) return
      const answer = rebootAnswer('cancel', os.value, result)
      exitCode.value = result?.exit_code ?? null
      if (answer === 'ok' || answer === 'nothing') planned.value = null
      if (answer === 'ok') phase.value = 'cancelled'
      else if (answer === 'nothing') phase.value = 'tooLate'
      else if (answer === 'pending') phase.value = online.value ? 'cancelling' : 'cancelUnknown'
      else if (answer === 'unknown') phase.value = 'cancelUnknown'
      else phase.value = answer === 'offline' ? 'cancelOffline' : 'cancelFailed'
    }
    if (phase.value === 'scheduled' || phase.value === 'dropped' || phase.value === 'down' || phase.value === 'notSeen') {
      const next = rebootProgress({ online: online.value, wentDown, deadline: deadline.value, now: now.value })
      wentDown = next.wentDown
      phase.value = next.progress
      if (next.progress === 'back') planned.value = null
    }
  } catch {
    // Coupure passagère entre la console et le serveur : le tour suivant relit tout.
  }
  if (FOLLOWED.includes(phase.value) && Date.now() < deadline.value + FOLLOW_MS) schedule(props.pollMs)
}

function schedule(ms: number) {
  clearTimeout(timer)
  if (alive) timer = setTimeout(() => void tick(), ms)
}

// Demande encore en cours, faite avant d'ouvrir la fiche (rechargement, autre personne) : reprise depuis
// l'historique. Cinq exécutions de redémarrage au plus sont relues.
async function restore() {
  const m = machine.value
  if (!m || !os.value || !canStop('run_commands')) return
  try {
    const { data } = await api.GET('/executions', { params: { query: { machine_id: m.id, limit: 20 } } })
    const found = (data?.items ?? []).flatMap((execution) => {
      const marker = rebootMarker(execution.script)
      return marker ? [{ execution, marker }] : []
    })
    for (const { execution, marker } of found.slice(0, 5)) {
      if (executionId.value) return
      const due = Date.parse(execution.created_at) + (marker.kind === 'reboot' ? marker.delay * 60_000 : 0)
      if (Date.now() > due + FOLLOW_MS) return
      const answer = rebootAnswer(marker.kind, os.value, await resultOf(execution.id))
      if (executionId.value) return
      if (marker.kind === 'cancel') {
        if (answer === 'ok') return
        continue
      }
      if (answer !== 'ok' && answer !== 'pending') continue
      // Échéance passée et appareil en ligne : plus rien à constater, la fiche n'affirme rien.
      if (Date.now() > due && online.value) return
      executionId.value = execution.id
      deadline.value = due
      planned.value = { id: execution.id, deadline: due }
      phase.value = answer === 'ok' ? 'scheduled' : 'waiting'
      await tick()
      return
    }
  } catch {
    // Historique illisible : la fiche reste sans suivi, la demande de redémarrage reste possible.
  }
}

onMounted(() => void restore())
onBeforeUnmount(() => {
  alive = false
  clearTimeout(timer)
})

// --- Affichage
// Sans certitude que rien n'est programmé, l'annulation reste proposée : au pire « rien à annuler ».
const CANCELLABLE: readonly Phase[] = ['already', 'noAnswer', 'cancelFailed', 'cancelUnknown', 'cancelOffline']
// « Scripts » coupé, le rôle suffit, mais seulement pour un redémarrage que la console a prévu (ADR 0026).
const mayCancel = computed(() => can('run_commands') || (canStop('run_commands') && !!planned.value && now.value < planned.value.deadline))
const cancellable = computed(
  () => mayCancel.value && online.value && (CANCELLABLE.includes(phase.value) || (phase.value === 'scheduled' && now.value < deadline.value)),
)
const WARN: readonly Phase[] = ['noAnswer', 'already', 'offline', 'dropped', 'notSeen', 'tooLate', 'cancelOffline', 'cancelUnknown']
const ERROR: readonly Phase[] = ['failed', 'cancelFailed']
const tone = computed(() => (ERROR.includes(phase.value) ? 'bg-(--err-soft)' : WARN.includes(phase.value) ? 'bg-(--warn-soft)' : 'bg-(--accent-soft)'))
const text = computed(() => {
  const state = t(`devices.reboot.state.${phase.value}`, {
    time: formatDateTime(new Date(deadline.value).toISOString(), locale.value),
    code: exitCode.value ?? '—',
  })
  return resumed.value && phase.value === 'scheduled' ? `${t('devices.reboot.state.already')} ${state}` : state
})

defineExpose({ open })
</script>

<template>
  <div v-if="phase !== 'idle'" role="status" aria-live="polite" class="flex items-start gap-x-2.5 gap-y-2 flex-wrap px-3.5 py-3 rounded-(--radius-sm) text-ui" :class="tone" data-test="reboot-banner" :data-phase="phase">
    <RmmIcon name="restart-alt" :size="18" class="shrink-0" />
    <span class="flex-1 min-w-[220px]">
      {{ text }}
      <NuxtLink v-if="executionId" :to="`/executions/${executionId}`" class="whitespace-nowrap" data-test="reboot-execution">{{ $t('devices.reboot.details') }}</NuxtLink>
    </span>
    <button v-if="cancellable" type="button" class="rmm-btn h-8!" :disabled="sending" data-test="reboot-cancel" @click="cancel">{{ $t('devices.reboot.cancel') }}</button>
    <FormError :message="cancelError" />
  </div>

  <RmmModal
    v-model:open="modalOpen"
    icon="restart-alt"
    danger
    width="520px"
    :title="$t('devices.reboot.title', { name: machine?.hostname ?? '' })"
    :description="$t('devices.reboot.description')"
    :primary-label="$t('devices.reboot.confirm')"
    :primary-disabled="sending || !online"
    @primary="confirm"
  >
    <div class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) text-ui" :class="users.length ? 'bg-(--warn-soft)' : 'bg-(--surface-2)'" data-test="reboot-session">
      <RmmIcon :name="users.length ? 'warning' : 'info'" :size="18" class="shrink-0" />
      <span v-if="!machine?.inventory_at">{{ $t('devices.reboot.session.unknown') }}</span>
      <span v-else-if="users.length">{{ $t('devices.reboot.session.open', { users: users.join(', '), date: formatDateTime(machine.inventory_at, locale) }) }}</span>
      <span v-else>{{ $t('devices.reboot.session.none', { date: formatDateTime(machine.inventory_at, locale) }) }}</span>
    </div>
    <label class="flex flex-col gap-1.5">
      <span class="rmm-label">{{ $t('devices.reboot.delay') }}</span>
      <select v-model.number="delay" class="rmm-input cursor-pointer" data-test="reboot-delay">
        <option v-for="d in REBOOT_DELAYS" :key="d" :value="d">{{ $t('devices.reboot.minutes', { n: d }, d) }}</option>
      </select>
    </label>
    <label class="flex flex-col gap-1.5">
      <span class="rmm-label">{{ $t('devices.reboot.message') }}</span>
      <textarea v-model="message" class="rmm-input h-auto! py-2" rows="3" :maxlength="REBOOT_MESSAGE_MAX" aria-describedby="reboot-message-hint" data-test="reboot-message" />
      <span id="reboot-message-hint" class="text-small text-(--text-3)" data-test="reboot-message-hint">{{ $t(os === 'windows' ? 'devices.reboot.messageHintWindows' : 'devices.reboot.messageHintTerminal') }}</span>
    </label>
    <FormError :message="sendError" />
  </RmmModal>
</template>
