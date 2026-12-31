<script setup lang="ts">
// Onglet « Scripts » du détail d'un appareil : exécution d'un script sur cette machine, suivie en direct
// (`ExecutionPanel`, lot 3). L'historique complet reste sur /executions.
import { useDeviceContext } from '~/composables/useDeviceContext'
import { missingCapabilityKey } from '~/utils/missing-capability'

const { machine } = useDeviceContext()
const { can, canStop, status } = useRmmMe()
</script>

<template>
  <div v-if="status === 'pending' || status === 'idle'" class="rmm-card px-5 py-10 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
  <RightsUnreadable v-else-if="status === 'error'" />
  <div v-else-if="!can('run_commands')" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="scripts-forbidden">{{ $t(missingCapabilityKey('run_commands', canStop, 'devices.scripts.forbidden')) }}</div>
  <ExecutionPanel v-else-if="machine" :key="machine.id" :machine-id="machine.id" />
</template>
