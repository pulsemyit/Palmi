<script setup lang="ts">
// Inscription libre d'une instance auto-hébergée (ADR 0046), écran « Serveur » : l'administrateur de l'instance voit
// ce qui manque au serveur, relit ce qu'il va proposer et à qui, puis ouvre ; il ferme en un geste. Mode hébergé :
// la route répond 404 et la carte n'existe pas. Le serveur contrôle tout de nouveau
// (server/lib/signup/instance-setting.ts).
import type { InstanceSignupStatus } from '#shared/signup'

import { authClient } from '~/utils/auth-client'
import { authErrorKey, authExceptionKey } from '~/utils/auth-errors'
import { formatDateTime } from '~/utils/parc-format'
import { toneClass } from '~/utils/server-status'
import { isNetworkFailure, signupApiError } from '~/utils/signup-api'

const PATH = '/api/console/instance/signup'
const TONES = { closed: 'neutral', open: 'ok', suspended: 'warning' } as const

const { t, locale } = useI18n()
const toast = useToast()

const status = ref<InstanceSignupStatus | null>(null)
const loadFailed = ref(false)
const pending = ref(false)
const error = ref<string | null>(null)
const confirming = ref(false)

/** Courriel d'ouverture qui n'a pas atteint tous les administrateurs : le serveur le garde, un rechargement ne l'efface pas. */
const unnotified = computed(() => status.value?.unnotified?.length !== 0)
const ready = computed(() => !!status.value?.offer && status.value.twoFactorEnabled && !status.value.twoFactorReadyAt)

async function load() {
  loadFailed.value = false
  try {
    status.value = await $fetch<InstanceSignupStatus>(PATH)
  } catch (e) {
    loadFailed.value = signupApiError(e).status !== 404
  }
}
onMounted(load)

async function change(open: boolean) {
  if (pending.value) return
  pending.value = true
  error.value = null
  try {
    status.value = await $fetch<InstanceSignupStatus>(PATH, { method: 'POST', body: { open } })
    toast.add({ title: t(open ? 'server.signup.opened' : 'server.signup.closed'), icon: 'i-material-symbols-check-circle-outline-rounded' })
  } catch (e) {
    const refusal = signupApiError(e)
    if (refusal.code === 'REAUTH_REQUIRED') {
      askIdentity()
    } else if (isNetworkFailure(e)) {
      // Pas de relecture : elle échouerait aussi et remplacerait la carte.
      error.value = t('errors.NETWORK')
    } else {
      error.value = t(authErrorKey(refusal))
      // Réglage, second facteur ou état changé entre-temps : la carte montre ce que le serveur voit.
      await load()
    }
  } finally {
    pending.value = false
  }
}

async function confirmOpening() {
  confirming.value = false
  await change(true)
}

// Preuve d'identité : code de l'application d'authentification, toujours actif ici puisque l'ouverture l'exige.
const stepUpOpen = ref(false)
const stepUpCode = ref('')
const stepUpError = ref<string | null>(null)
const stepUpBusy = ref(false)
const stepUpDigits = computed(() => stepUpCode.value.replace(/\D/g, ''))

function askIdentity() {
  stepUpCode.value = ''
  stepUpError.value = null
  stepUpOpen.value = true
}

async function confirmIdentity() {
  if (stepUpDigits.value.length !== 6 || stepUpBusy.value) return
  stepUpBusy.value = true
  stepUpError.value = null
  try {
    const { error: refusal } = await authClient.twoFactor.verifyTotp({ code: stepUpDigits.value })
    if (refusal) {
      // Session fermée après trop de codes faux, ou expirée : seule la reconnexion reste.
      if (refusal.code !== 'INVALID_CODE' && refusal.status !== 429) return await reconnect()
      stepUpError.value = t(authErrorKey(refusal))
      stepUpCode.value = ''
      return
    }
  } catch (e) {
    stepUpError.value = t(authExceptionKey(e))
    return
  } finally {
    stepUpBusy.value = false
  }
  stepUpOpen.value = false
  await change(true)
}

async function reconnect() {
  try {
    await authClient.signOut()
  } catch (e) {
    stepUpError.value = t(authExceptionKey(e))
    return
  }
  resetRmmApiToken()
  await navigateTo({ path: '/login', query: { redirect: '/server' } })
}
</script>

<template>
  <ErrorState v-if="loadFailed" card compact :title="$t('server.signup.loadError')" @retry="load" />
  <section v-else-if="status" class="rmm-card flex flex-col gap-4 p-6" data-test="instance-signup">
    <div class="flex items-start justify-between gap-4 flex-wrap">
      <div class="flex-[1_1_360px] min-w-0 flex flex-col gap-1">
        <h2 class="rmm-h2">{{ $t('server.signup.title') }}</h2>
        <p class="m-0 text-ui text-(--text-2)">{{ $t('server.signup.description') }}</p>
      </div>
      <span class="rmm-pill whitespace-nowrap" :class="toneClass(TONES[status.state])" data-test="signup-state" :data-state="status.state"><span class="size-1.5 rounded-full bg-current" />{{ $t(`server.signup.state.${status.state}`) }}</span>
    </div>

    <p v-if="status.state === 'suspended'" class="m-0 text-ui">{{ $t('server.signup.suspended') }}</p>
    <div v-if="status.problems.length" class="flex flex-col gap-2 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui">
      <span class="flex items-start gap-2.5"><RmmIcon name="warning" :size="18" class="text-(--warn)" />{{ $t('server.signup.problems') }}</span>
      <ul class="m-0 pl-[46px] flex flex-col gap-1">
        <li v-for="p in status.problems" :key="p.variable" data-test="signup-problem"><code class="font-mono text-small break-all">{{ p.variable }}</code> <span class="text-(--text-2)">{{ $t(`server.signup.problem.${p.problem}`) }}</span></li>
      </ul>
    </div>
    <InstanceSignupOffer v-if="status.offer" :offer="status.offer" />

    <div v-if="status.state === 'closed' && !status.twoFactorEnabled" class="flex items-start gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" data-test="signup-two-factor">
      <RmmIcon name="lock" :size="18" class="text-(--warn)" />
      <span>{{ $t('server.signup.twoFactor') }} <NuxtLink to="/settings/security">{{ $t('server.signup.twoFactorLink') }}</NuxtLink></span>
    </div>
    <div v-else-if="status.state === 'closed' && status.twoFactorReadyAt" class="flex items-start gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" data-test="signup-two-factor-recent">
      <RmmIcon name="lock" :size="18" class="text-(--warn)" />
      <span>{{ $t('server.signup.twoFactorRecent', { date: formatDateTime(status.twoFactorReadyAt, locale) }) }}</span>
    </div>
    <div v-if="unnotified" role="alert" class="flex items-start gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" data-test="signup-unnotified">
      <RmmIcon name="warning" :size="18" class="text-(--warn)" />
      <div class="flex flex-col gap-1">
        <span>{{ $t(status.unnotified ? 'server.signup.unnotified.some' : 'server.signup.unnotified.unknown') }}</span>
        <ul v-if="status.unnotified" class="m-0 pl-5"><li v-for="address in status.unnotified" :key="address" class="break-all">{{ address }}</li></ul>
      </div>
    </div>
    <FormError :message="error" />
    <div class="flex items-center gap-3 flex-wrap">
      <button v-if="status.state === 'closed'" type="button" class="rmm-btn rmm-btn--primary" :disabled="pending || !ready" data-test="signup-open" @click="confirming = true"><RmmIcon name="group-add" :size="18" />{{ $t('server.signup.open') }}</button>
      <button v-else type="button" class="rmm-btn" :disabled="pending" data-test="signup-close" @click="change(false)"><RmmIcon name="block" :size="18" />{{ $t('server.signup.close') }}</button>
      <span v-if="status.changedAt" class="text-small text-(--text-3)">{{ $t('server.signup.changedAt', { date: formatDateTime(status.changedAt, locale) }) }}</span>
    </div>

    <RmmModal
      v-model:open="confirming"
      icon="group-add"
      :title="$t('server.signup.confirm.title')"
      :description="$t('server.signup.confirm.description')"
      :primary-label="$t('server.signup.confirm.submit')"
      :primary-disabled="!ready"
      :foot-note="$t('server.signup.confirm.note')"
      @primary="confirmOpening"
    >
      <InstanceSignupOffer v-if="status.offer" :offer="status.offer" data-test="signup-confirm" />
    </RmmModal>

    <RmmModal
      v-model:open="stepUpOpen"
      icon="phonelink-lock"
      width="460px"
      :title="$t('users.member.actions.stepUp.title')"
      :description="$t('users.member.actions.stepUp.description')"
      :primary-label="$t('users.member.actions.stepUp.confirm')"
      :primary-disabled="stepUpBusy || stepUpDigits.length !== 6"
      @primary="confirmIdentity"
    >
      <label class="flex flex-col gap-1.5">
        <span class="rmm-label">{{ $t('auth.twoFactor.codeLabel') }}</span>
        <input v-model="stepUpCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" autofocus :placeholder="$t('auth.twoFactor.codePlaceholder')" class="rmm-input font-mono" data-test="signup-step-up-code">
      </label>
      <FormError :message="stepUpError" />
      <button type="button" class="self-start bg-transparent border-0 p-0 text-ui text-(--accent-strong) cursor-pointer hover:underline" @click="reconnect">{{ $t('users.member.actions.stepUp.reconnect') }}</button>
    </RmmModal>
  </section>
</template>
