<script setup lang="ts">
// Acceptation d'une invitation à une organisation (absente de la maquette : écart E5).
// - Destinataire sans compte : il choisit son nom et son mot de passe, puis rejoint l'organisation.
// - Destinataire avec un compte : il se connecte (ou l'est déjà) et rejoint l'organisation.
import { authClient } from '~/utils/auth-client'
import { authErrorKey, authExceptionKey } from '~/utils/auth-errors'
import { confirmProblem, focusFirstInvalid, personNameProblem, newPasswordProblem } from '~/utils/auth-validation'

definePageMeta({ layout: 'auth' })

interface InvitationInfo {
  email: string
  organizationId: string
  organizationName: string
  inviterName: string
  role: string
  accountExists: boolean
}

const { t } = useI18n()
const route = useRoute()
const id = computed(() => String(route.params.id ?? ''))
// Clé du lien du courriel : seule preuve de sa réception, exigée par le serveur (issue #8).
const key = computed(() => (typeof route.query.k === 'string' ? route.query.k : ''))
const { data: invitation, status, error: loadError, refresh } = await useFetch<InvitationInfo>(() => `/api/console/invitations/${encodeURIComponent(id.value)}`, { query: { k: key } })
// « Introuvable » seulement si le serveur le dit ; toute autre erreur est une panne, à réessayer (issue #501).
const notFound = computed(() => (loadError.value?.data as { data?: { code?: string } } | undefined)?.data?.code === 'INVITATION_NOT_FOUND')
const session = authClient.useSession()

const name = ref('')
const password = ref('')
const confirm = ref('')
const pending = ref(false)
const error = ref<string | null>(null)

useHead({ title: () => t('invitation.title') })

const signedInAs = computed(() => session.value.data?.user.email ?? null)
const sameAccount = computed(() => !!invitation.value && signedInAs.value?.toLowerCase() === invitation.value.email.toLowerCase())

async function accept() {
  const { error: err } = await authClient.organization.acceptInvitation({ invitationId: id.value })
  if (err) {
    const failure = err.code === 'INVITATION_NOT_FOUND' ? await joinedAlready() : err
    if (failure) {
      error.value = t(authErrorKey(failure))
      return
    }
  }
  resetRmmApiToken()
  await navigateTo('/users')
}

/**
 * L'invitation n'est plus en attente : si la personne est déjà membre, une acceptation a réussi et sa réponse s'est
 * perdue. L'organisation est alors ouverte, et `null` rendu ; sinon, l'erreur à dire.
 */
async function joinedAlready(): Promise<{ code?: string; status?: number } | null> {
  const organizationId = invitation.value?.organizationId
  const { data, error: listError } = await authClient.organization.list()
  if (listError) return listError
  if (!organizationId || !data?.some((o) => o.id === organizationId)) return { code: 'INVITATION_NOT_FOUND' }
  return (await authClient.organization.setActive({ organizationId })).error
}

async function join() {
  error.value = null
  pending.value = true
  try {
    await accept()
  } catch (e) {
    // Réseau coupé : l'appel rejette au lieu de rendre `{ error }` (issue #502).
    error.value = t(authExceptionKey(e))
  } finally {
    pending.value = false
  }
}

// Erreurs de champ dans la charte, sous chaque champ, sans bulle du navigateur (#125).
const form = ref<HTMLFormElement | null>(null)
const nameError = ref<string | null>(null)
const passwordError = ref<string | null>(null)
const confirmError = ref<string | null>(null)
const msg = (key: string | null) => (key ? t(key) : null)
watch(name, () => { if (nameError.value) nameError.value = msg(personNameProblem(name.value)) })
watch(password, () => { if (passwordError.value) passwordError.value = msg(newPasswordProblem(password.value)) })
watch([password, confirm], () => { if (confirmError.value) confirmError.value = msg(confirmProblem(password.value, confirm.value)) })

// Étapes déjà faites : après une coupure, un nouvel essai reprend à la suivante au lieu de recréer le compte.
// Le compte créé garde le nom et le mot de passe du premier envoi : ces champs ne se changent plus ici.
const accountCreated = ref(false)
let signedIn = false
// Le compte existe avec un autre mot de passe (créé par un essai dont la réponse s'est perdue) : l'invitation relue le
// dit, et la page propose alors de se connecter.
const ACCOUNT_EXISTS = ['USER_ALREADY_EXISTS', 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL', 'INVALID_EMAIL_OR_PASSWORD']
async function refused(err: { code?: string; status?: number }) {
  error.value = t(authErrorKey(err))
  if (err.code && ACCOUNT_EXISTS.includes(err.code)) await refresh()
}
async function createAccount() {
  if (!invitation.value) return
  error.value = null
  nameError.value = msg(personNameProblem(name.value))
  passwordError.value = msg(newPasswordProblem(password.value))
  confirmError.value = msg(confirmProblem(password.value, confirm.value))
  if (nameError.value || passwordError.value || confirmError.value) {
    await focusFirstInvalid(form.value)
    return
  }
  pending.value = true
  try {
    const email = invitation.value.email
    // L'identifiant de l'invitation et la clé du lien (reçu par courriel) sont exigés par le serveur pour
    // créer le compte ; champs hors du type du client Better Auth (le corps de /sign-up/email accepte des
    // champs en plus).
    const body = { email, name: name.value.trim(), password: password.value, invitationId: id.value, invitationKey: key.value }
    if (!accountCreated.value) {
      const signUp = await authClient.signUp.email(body)
      if (signUp.error) {
        await refused(signUp.error)
        return
      }
      accountCreated.value = true
      signedIn = !!signUp.data?.token
    }
    if (!signedIn) {
      const signIn = await authClient.signIn.email({ email, password: password.value })
      if (signIn.error) {
        await refused(signIn.error)
        return
      }
      signedIn = true
    }
    await accept()
  } catch (e) {
    error.value = t(authExceptionKey(e))
  } finally {
    pending.value = false
  }
}
</script>

<template>
  <div v-if="status === 'pending'" class="text-(--text-2)">{{ $t('common.loading') }}</div>
  <ErrorState v-else-if="!invitation && !notFound" compact primary :title="$t('invitation.loadError')" :detail="$t('invitation.loadErrorDetail')" data-test="invitation-load-error" @retry="refresh()" />
  <template v-else-if="!invitation">
    <span class="size-[52px] rounded-(--radius) bg-(--err-soft) text-(--err) grid place-items-center"><RmmIcon name="error" :size="28" /></span>
    <AuthHeading :title="$t('invitation.invalidTitle')" :subtitle="$t('invitation.invalidSubtitle')" />
    <NuxtLink to="/login" class="rmm-btn rmm-btn--lg no-underline hover:no-underline">{{ $t('auth.sent.back') }}</NuxtLink>
  </template>
  <template v-else>
    <AuthHeading
      :title="$t('invitation.title')"
      :subtitle="$t('invitation.subtitle', { inviter: invitation.inviterName, organization: invitation.organizationName, role: $t(`roles.${invitation.role}`) })"
    />
    <template v-if="sameAccount">
      <FormError :message="error" />
      <button class="rmm-btn rmm-btn--primary rmm-btn--lg" :disabled="pending" @click="join">{{ $t('invitation.join') }}</button>
    </template>
    <template v-else-if="signedInAs">
      <FormError :message="$t('invitation.otherAccount', { email: signedInAs })" />
    </template>
    <template v-else-if="invitation.accountExists">
      <p class="m-0 text-(--text-2)">{{ $t('invitation.existingAccount', { email: invitation.email }) }}</p>
      <NuxtLink :to="{ path: '/login', query: { redirect: route.fullPath } }" class="rmm-btn rmm-btn--primary rmm-btn--lg no-underline hover:no-underline">{{ $t('invitation.signIn') }}</NuxtLink>
    </template>
    <form v-else ref="form" class="flex flex-col gap-4" novalidate data-test="invitation-form" @submit.prevent="createAccount">
      <label class="flex flex-col gap-1.5">
        <span class="rmm-label">{{ $t('auth.fields.email') }}</span>
        <input :value="invitation.email" type="email" disabled class="rmm-input rmm-input--lg opacity-70">
      </label>
      <label class="flex flex-col gap-1.5">
        <span class="rmm-label">{{ $t('auth.fields.name') }}</span>
        <input
          v-model="name"
          required
          :disabled="accountCreated"
          autocomplete="name"
          :placeholder="$t('auth.fields.namePlaceholder')"
          class="rmm-input rmm-input--lg disabled:opacity-70"
          :aria-invalid="nameError ? 'true' : undefined"
          :aria-describedby="nameError ? 'invitation-name-error' : undefined"
          data-test="invitation-name"
        >
        <FieldError id="invitation-name-error" :message="nameError" />
      </label>
      <label class="flex flex-col gap-1.5">
        <span class="rmm-label">{{ $t('auth.fields.password') }}</span>
        <input
          v-model="password"
          type="password"
          required
          :disabled="accountCreated"
          autocomplete="new-password"
          class="rmm-input rmm-input--lg disabled:opacity-70"
          :aria-invalid="passwordError ? 'true' : undefined"
          :aria-describedby="passwordError ? 'invitation-password-error' : 'invitation-password-hint'"
          data-test="invitation-password"
        >
        <FieldError id="invitation-password-error" :message="passwordError" />
        <span v-if="!passwordError" id="invitation-password-hint" class="text-small text-(--text-3)">{{ $t('auth.fields.passwordHint') }}</span>
      </label>
      <label class="flex flex-col gap-1.5">
        <span class="rmm-label">{{ $t('auth.fields.confirmPassword') }}</span>
        <input
          v-model="confirm"
          type="password"
          required
          :disabled="accountCreated"
          autocomplete="new-password"
          class="rmm-input rmm-input--lg disabled:opacity-70"
          :aria-invalid="confirmError ? 'true' : undefined"
          :aria-describedby="confirmError ? 'invitation-confirm-error' : undefined"
          data-test="invitation-confirm"
        >
        <FieldError id="invitation-confirm-error" :message="confirmError" />
      </label>
      <p v-if="accountCreated" role="status" class="m-0 text-ui text-(--text-2)" data-test="invitation-account-created">{{ $t('invitation.accountCreated') }}</p>
      <FormError :message="error" />
      <button type="submit" class="rmm-btn rmm-btn--primary rmm-btn--lg mt-1" :disabled="pending">{{ $t(accountCreated ? 'invitation.join' : 'invitation.createAndJoin') }}</button>
    </form>
  </template>
</template>
