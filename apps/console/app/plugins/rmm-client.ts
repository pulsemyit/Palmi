// Fournit les accès à l'API Rust à toute l'application (utils/rmm-providers.ts). La coque s'en sert
// telle quelle ; chaque écran reçoit les siens de `SessionScopeBoundary.vue`. Un seul cache de jeton
// (couture Better Auth ↔ services Rust, CDC §4.6.2).
import { getRmmApiToken, resetRmmApiToken, sessionScope } from '~/composables/useRmmApi'
import { apiBaseUrl } from '~/utils/rmm-client'
import { provideRmmApi } from '~/utils/rmm-providers'

export default defineNuxtPlugin((nuxtApp) => {
  provideRmmApi((key, value) => nuxtApp.vueApp.provide(key, value), {
    baseUrl: apiBaseUrl(String(useRuntimeConfig().public.rmmApiBase ?? ''), window.location.origin),
    getToken: getRmmApiToken,
    onUnauthorized: resetRmmApiToken,
    signal: () => sessionScope.signal,
  })
})
