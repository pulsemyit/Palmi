<script setup lang="ts">
// Écran de démarrage de l'inscription libre (ADR 0035, lot L3) : la personne crée son organisation, puis
// « Ajoutez votre premier appareil ». Il réutilise la fenêtre d'enrôlement existante et se ferme dès que la
// première machine est enrôlée. Toute autre organisation (invitation, opérateur, auto-hébergement) va droit aux
// appareils.
import { isSignupOrganization, type SignupInfo } from '#shared/signup'

import { apiErrorKey } from '~/utils/api-errors'
import { authClient } from '~/utils/auth-client'
import { authErrorKey } from '~/utils/auth-errors'
import { explainsItself, internalPath } from '~/utils/return-path'
import { signupApiError } from '~/utils/signup-api'

const POLL_MS = 5000

const { t } = useI18n()
const api = useRmmClient()
// Retour demandé à la connexion (#440), suivi une fois une organisation ouverte. L'accueil et cette page
// elle-même n'en sont pas un.
const requested = internalPath(useRoute().query.redirect)
const back = explainsItself(requested) ? null : requested
const { organizations, activeOrganization, activeOrganizationId, switchOrganization, signOut } = useConsole()
const { can, status: meStatus } = useRmmMe()

useBreadcrumbs(['start.crumb'])
useHead({ title: () => t('start.crumb') })

/**
 * Aucune organisation active. Un membre n'est pas dans ce cas si l'une des siennes s'ouvre : la première qui
 * n'est ni résiliée ni refusée est activée, et la page continue avec elle. Sans appartenance, le serveur dit si la
 * personne peut créer son organisation ; à défaut, elle attend une invitation.
 */
const activationFailure = ref<string | null>(null)
/** Refus propres à une organisation : la suivante peut s'ouvrir, et l'écran en donne la raison. */
const UNAVAILABLE = ['errors.ORGANIZATION_CLOSED', 'errors.MEMBERSHIP_DISABLED']
let activating = false
const unknownFailure = computed(() => activationFailure.value === 'org.switchError')
const unavailable = computed(() => activationFailure.value === 'start.noOrganization.closed')
const memberships = computed(() => (organizations.value.data ?? []).map(({ id }) => ({ id })))
const noOrganization = computed(() => !activeOrganizationId.value && !organizations.value.isPending && (memberships.value.length === 0 || activationFailure.value !== null))
watch([activeOrganizationId, memberships], async ([active, list]) => {
  if (active || list.length === 0 || activating || activationFailure.value) return
  activating = true
  let unexpected: string | null = null
  try {
    for (const { id } of list) {
      const refusal = await switchOrganization(id)
      if (!refusal) return
      if (UNAVAILABLE.includes(refusal)) continue
      unexpected ??= refusal
      // Changement peut-être fait sans que la coque l'ait vu : il n'est pas remplacé par la suivante.
      const { data } = await authClient.getSession({ query: { disableCookieCache: true } })
      if ((data?.session as { activeOrganizationId?: string | null } | undefined)?.activeOrganizationId) break
    }
    activationFailure.value = unexpected ?? 'start.noOrganization.closed'
  } catch (e) {
    activationFailure.value = unexpected ?? 'org.switchError'
    console.error('[démarrage] organisation non activée', e)
  } finally {
    activating = false
  }
}, { immediate: true })
/** « Réessayer » : la page est relue, adresse comprise. */
function retry() {
  reloadNuxtApp({ force: true })
}
/** Documents à accepter si la personne peut créer son organisation, `null` sinon ; `undefined` : pas encore lu. */
const creation = ref<SignupInfo | null | undefined>(undefined)
const creationError = ref<string | null>(null)
watch(noOrganization, async (none) => {
  if (!none || creation.value !== undefined) return
  if (memberships.value.length > 0) {
    creation.value = null
    return
  }
  try {
    creation.value = await $fetch<SignupInfo>('/api/console/signup')
  } catch (e) {
    // 404 : inscription fermée, ou compte qui n'en est pas issu.
    const { code, status } = signupApiError(e)
    if (status !== 404) creationError.value = t(authErrorKey({ code, status }))
    creation.value = null
  }
}, { immediate: true })

async function created(organizationId: string) {
  await switchOrganization(organizationId)
  // Rechargée : la session et la liste des organisations sont relues avec la nouvelle.
  reloadNuxtApp({ path: '/demarrage', force: true })
}

const organization = computed(() => activeOrganization.value.data as { id: string; metadata?: unknown } | null)
const waiting = ref(false)
const error = ref<string | null>(null)
const addOpen = ref(false)

let timer: ReturnType<typeof setTimeout> | undefined
let stopped = false

async function look() {
  clearTimeout(timer)
  try {
    const { data, error: err } = await api.GET('/machines', { params: { query: { limit: 1, offset: 0 } } })
    if (stopped) return
    if (data && data.total > 0) {
      await navigateTo('/devices', { replace: true })
      return
    }
    error.value = err ? t(apiErrorKey(err)) : null
  } catch (e) {
    if (stopped) return
    error.value = t(apiErrorKey(e))
  }
  waiting.value = true
  timer = setTimeout(() => void look(), POLL_MS)
}

watch(organization, (org) => {
  if (!org || waiting.value) return
  if (back) void navigateTo(back, { replace: true })
  else if (isSignupOrganization(org.metadata)) void look()
  else void navigateTo('/devices', { replace: true })
}, { immediate: true })
onBeforeUnmount(() => {
  stopped = true
  clearTimeout(timer)
})
</script>

<template>
  <div v-if="noOrganization && creation === undefined" />
  <div v-else-if="noOrganization && creation" class="max-w-[560px] flex flex-col gap-6" data-test="start-create-organization">
    <div class="flex flex-col gap-1.5">
      <h1 class="rmm-h1">{{ $t('signup.organization.title') }}</h1>
      <p class="m-0 text-(--text-2)">{{ $t('signup.organization.subtitle') }}</p>
    </div>
    <div class="rmm-card px-6 py-6"><SignupOrganizationForm :info="creation" @created="created" /></div>
  </div>
  <div v-else-if="noOrganization" class="rmm-card px-6 py-12 flex flex-col items-center gap-4 text-center" data-test="start-no-organization">
    <h1 class="rmm-h1">{{ $t('start.noOrganization.title') }}</h1>
    <!-- Motif inconnu : un nouvel essai peut ouvrir l'organisation (#440, #442). -->
    <ErrorState v-if="unknownFailure" compact primary class="pb-0!" :title="$t('start.noOrganization.failed')" data-test="start-retry" @retry="retry" />
    <!-- Refus connus : à chacun son interlocuteur. -->
    <template v-else-if="unavailable">
      <p class="m-0 max-w-[520px] text-(--text-2)">{{ $t('start.noOrganization.closed') }}</p>
      <ul class="m-0 pl-5 list-disc max-w-[520px] flex flex-col gap-1 text-left text-(--text-2)" data-test="start-unavailable-cases">
        <li v-for="key in ['disabled', 'ended', 'invited']" :key="key">{{ $t(`start.noOrganization.cases.${key}`) }}</li>
      </ul>
    </template>
    <p v-else class="m-0 max-w-[520px] text-(--text-2)">{{ $t(activationFailure ?? 'start.noOrganization.text') }}</p>
    <FormError :message="creationError" />
    <button type="button" class="rmm-btn" :class="unknownFailure ? 'rmm-btn--ghost -mt-2' : { 'rmm-btn--primary': !unavailable }" data-test="start-sign-in-again" @click="signOut">{{ $t('start.noOrganization.action') }}</button>
  </div>
  <div v-else-if="waiting" class="flex flex-col gap-6" data-test="start">
    <div class="flex flex-col gap-1.5">
      <h1 class="rmm-h1">{{ $t('start.title') }}</h1>
      <p class="m-0 text-(--text-2)">{{ $t('start.subtitle') }}</p>
    </div>
    <FormError :message="error" />
    <div class="rmm-card px-6 py-6 flex flex-col gap-5">
      <ol class="m-0 pl-5 list-decimal flex flex-col gap-2">
        <li>{{ $t('start.steps.token') }}</li>
        <li>{{ $t('start.steps.install') }}</li>
        <li>{{ $t('start.steps.done') }}</li>
      </ol>
      <div class="flex flex-wrap items-center gap-3">
        <button v-if="can('manage_enrollment')" type="button" class="rmm-btn rmm-btn--primary" data-test="start-add" @click="addOpen = true"><RmmIcon name="add" :size="18" />{{ $t('enrollment.addDevice') }}</button>
        <span v-else-if="meStatus === 'success'" class="text-(--text-2)">{{ $t('start.askAdmin') }}</span>
        <NuxtLink to="/help">{{ $t('start.help') }}</NuxtLink>
      </div>
      <p role="status" class="m-0 text-small text-(--text-3)">{{ $t('start.waiting') }}</p>
    </div>
    <EnrollmentCreateModal v-if="can('manage_enrollment')" v-model:open="addOpen" />
  </div>
</template>
