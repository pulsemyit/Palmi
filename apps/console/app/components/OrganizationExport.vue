<script setup lang="ts">
// « Exporter les données » (Paramètres › Organisation › Général, issue #552, ADR 0051) : le propriétaire confirme,
// prouve son identité si sa connexion date de plus de 15 minutes, puis reçoit une archive ZIP. Le serveur l'envoie
// pendant qu'il la prépare : la page reste ouverte jusqu'au bout, et la quitter arrête l'export.
import { apiErrorKey } from '~/utils/api-errors'
import { authClient } from '~/utils/auth-client'
import { authErrorKey, authExceptionKey } from '~/utils/auth-errors'
import { saveBlob } from '~/utils/event-log-query'
import { type ExportMember, isCompleteArchive, organizationExportErrorKey, organizationExportFileName, organizationExportRequest } from '~/utils/organization-export'

const { t } = useI18n()
const toast = useToast()
const api = useRmmClient()
const { activeOrganization, user } = useConsole()

const confirming = ref(false)
const error = ref<string | null>(null)
/** Export en cours : de quoi l'arrêter. */
const running = shallowRef<AbortController | null>(null)
onBeforeUnmount(() => running.value?.abort())

async function run() {
  const organization = activeOrganization.value.data
  if (!organization || running.value) return
  const controller = new AbortController()
  running.value = controller
  error.value = null
  try {
    const members = await $fetch<ExportMember[]>('/api/console/members', { signal: controller.signal })
    const { data, error: refusal } = await api.POST('/organization/export', {
      body: organizationExportRequest(organization, members),
      parseAs: 'blob',
      signal: controller.signal,
    })
    if (controller.signal.aborted) return
    if (!data) {
      if ((refusal as { code?: string } | undefined)?.code === 'reauth_required') askIdentity()
      else error.value = t(organizationExportErrorKey(refusal) ?? apiErrorKey(refusal))
      return
    }
    const archive = data as unknown as Blob
    if (!(await isCompleteArchive(archive))) {
      error.value = t('settings.organization.export.errors.interrupted')
      return
    }
    saveBlob(archive, organizationExportFileName(organization.slug, new Date()))
    toast.add({ title: t('settings.organization.export.done'), icon: 'i-material-symbols-check-circle-outline-rounded' })
  } catch {
    // Coupure pendant l'envoi : rien n'est enregistré. Arrêt demandé : rien à dire.
    if (!controller.signal.aborted) error.value = t('settings.organization.export.errors.interrupted')
  } finally {
    running.value = null
  }
}

async function confirmExport() {
  confirming.value = false
  await run()
}

// Preuve d'identité : code de l'application d'authentification, sinon nouvelle connexion.
const hasTwoFactor = computed(() => (user.value as { twoFactorEnabled?: boolean | null } | null)?.twoFactorEnabled === true)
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
  if (!hasTwoFactor.value) return await reconnect()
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
  // Le jeton gardé porte l'ancienne date de connexion.
  resetRmmApiToken()
  stepUpOpen.value = false
  await run()
}

async function reconnect() {
  try {
    await authClient.signOut()
  } catch (e) {
    stepUpError.value = t(authExceptionKey(e))
    return
  }
  resetRmmApiToken()
  await navigateTo({ path: '/login', query: { redirect: '/settings/organization' } })
}
</script>

<template>
  <SettingsRow first :label="$t('settings.organization.export.title')" :description="$t('settings.organization.export.description')" data-test="organization-export">
    <button v-if="running" type="button" class="rmm-btn h-9!" data-test="organization-export-stop" @click="running.abort()">{{ $t('settings.organization.export.stop') }}</button>
    <button v-else type="button" class="rmm-btn h-9!" data-test="organization-export-open" @click="confirming = true">{{ $t('settings.organization.export.action') }}</button>
    <p v-if="running" role="status" class="basis-full m-0 flex items-start gap-2.5 text-ui text-(--text-2)" data-test="organization-export-running">
      <UIcon name="i-material-symbols-progress-activity" class="size-[18px] shrink-0 animate-spin" /><span>{{ $t('settings.organization.export.running') }}</span>
    </p>
    <FormError v-if="error" class="basis-full" :message="error" />

    <RmmModal
      v-model:open="confirming"
      icon="download"
      width="500px"
      :title="$t('settings.organization.export.confirm.title')"
      :description="$t('settings.organization.export.confirm.description')"
      :primary-label="$t('settings.organization.export.action')"
      @primary="confirmExport"
    >
      <div class="flex gap-2.5 px-3.5 py-3 rounded-(--radius-sm) bg-(--warn-soft) text-ui" data-test="organization-export-confirm">
        <RmmIcon name="warning" :size="18" class="text-(--warn)" /><span>{{ $t('settings.organization.export.confirm.warning') }}</span>
      </div>
      <p class="m-0 text-ui text-(--text-2)">{{ $t('settings.organization.export.confirm.excluded') }}</p>
    </RmmModal>

    <RmmModal
      v-model:open="stepUpOpen"
      icon="phonelink-lock"
      width="460px"
      :title="$t('users.member.actions.stepUp.title')"
      :description="$t(hasTwoFactor ? 'users.member.actions.stepUp.description' : 'users.member.actions.reauth')"
      :primary-label="$t(hasTwoFactor ? 'users.member.actions.stepUp.confirm' : 'users.member.actions.reauthButton')"
      :primary-disabled="hasTwoFactor && (stepUpBusy || stepUpDigits.length !== 6)"
      @primary="confirmIdentity"
    >
      <label v-if="hasTwoFactor" class="flex flex-col gap-1.5">
        <span class="rmm-label">{{ $t('auth.twoFactor.codeLabel') }}</span>
        <OtpInput v-model="stepUpCode" autofocus :placeholder="$t('auth.twoFactor.codePlaceholder')" class="rmm-input font-mono" data-test="organization-export-code" />
      </label>
      <FormError :message="stepUpError" />
      <button v-if="hasTwoFactor" type="button" class="self-start bg-transparent border-0 p-0 text-ui text-(--accent-strong) cursor-pointer hover:underline" @click="reconnect">{{ $t('users.member.actions.stepUp.reconnect') }}</button>
    </RmmModal>
  </SettingsRow>
</template>
