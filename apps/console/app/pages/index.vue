<script setup lang="ts">
// Accueil : la console ouvre sur « Appareils » (maquette §3.5). Une organisation créée par inscription libre
// passe par l'écran de démarrage, qui mène aux appareils dès qu'une machine est enrôlée (ADR 0035). Un membre sans
// organisation active (toutes résiliées, issue #431) aussi : cet écran en ouvre une si c'est possible, sinon le dit.
import { isSignupOrganization } from '#shared/signup'

import { authClient } from '~/utils/auth-client'

const { data: organization, error } = await authClient.organization.getFullOrganization()
let start = isSignupOrganization((organization as { metadata?: unknown } | null)?.metadata)
if (!organization) {
  // Compte de l'inscription libre dont l'organisation reste à créer (404 pour tout autre compte).
  start = await $fetch('/api/console/signup').then(() => true, () => false)
  // En erreur, la session garde une organisation active : l'écran de démarrage n'aurait rien à dire.
  if (!start && !error) start = ((await authClient.organization.list()).data ?? []).length > 0
}
await navigateTo(start ? '/demarrage' : '/devices', { replace: true })
</script>

<template>
  <div />
</template>
