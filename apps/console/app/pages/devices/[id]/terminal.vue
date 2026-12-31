<script setup lang="ts">
// Onglet « Terminal » du détail d'un appareil (lot 2 critère 2) : `TerminalView` sur la machine du
// détail. Sans la capacité « ouvrir un terminal », l'onglet est masqué et cette page le dit (le serveur
// refuse de toute façon). `?session=<id>` : lien d'invitation, rejoint une session ouverte par un autre
// technicien (l'identifiant seul, jamais un jeton).
import { useDeviceContext } from '~/composables/useDeviceContext'
import { apiBaseUrl } from '~/utils/rmm-client'
import { sessionIdFromQuery } from '~/utils/terminal-session'
import { missingCapabilityKey } from '~/utils/missing-capability'

const { machine } = useDeviceContext()
const getToken = useRmmToken()
const { can, canStop, status } = useRmmMe()
const route = useRoute()

const apiBase = apiBaseUrl(String(useRuntimeConfig().public.rmmApiBase ?? ''), window.location.origin)
const joinSessionId = computed(() => sessionIdFromQuery(route.query.session))
</script>

<template>
  <div v-if="status === 'pending' || status === 'idle'" class="rmm-card px-5 py-10 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
  <RightsUnreadable v-else-if="status === 'error'" />
  <div v-else-if="!can('open_terminal')" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="terminal-forbidden">{{ $t(missingCapabilityKey('open_terminal', canStop, 'terminal.forbidden')) }}</div>
  <TerminalView v-else-if="machine" :key="`${machine.id}:${joinSessionId ?? ''}`" :machine="machine" :api-base="apiBase" :get-token="getToken" :join-session-id="joinSessionId" />
</template>
