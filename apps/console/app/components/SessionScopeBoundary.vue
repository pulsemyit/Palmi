<script setup lang="ts">
// Écran d'UNE personne dans UNE organisation (#290). La coque le remonte (clé = époque de la session) quand
// l'une ou l'autre change : les données sont relues et une saisie faite pour l'organisation quittée
// disparaît. Les appels de l'ancien écran, suites d'une écriture en plusieurs temps comprises, ne partent
// plus : son jeton n'est rendu que pour son époque.
import { apiBaseUrl } from '~/utils/rmm-client'
import { provideRmmApi } from '~/utils/rmm-providers'

const epoch = sessionScope.epoch
const signal = sessionScope.signal

provideRmmApi((key, value) => provide(key, value), {
  baseUrl: apiBaseUrl(String(useRuntimeConfig().public.rmmApiBase ?? ''), window.location.origin),
  getToken: () => rmmApiTokenAt(epoch),
  onUnauthorized: resetRmmApiToken,
  signal: () => signal,
})
</script>

<template>
  <slot />
</template>
