<script setup lang="ts">
// Onglet « Événements » du détail d'un appareil : journaux d'événements Windows de la machine (lot 3,
// `EventLogViewer`). Proposé pour les machines Windows avec la capacité « lire les journaux ».
import { useDeviceContext } from '~/composables/useDeviceContext'
import { missingCapabilityKey } from '~/utils/missing-capability'

const { machine } = useDeviceContext()
const { can, canStop, status } = useRmmMe()
</script>

<template>
  <div v-if="status === 'pending' || status === 'idle'" class="rmm-card px-5 py-10 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
  <RightsUnreadable v-else-if="status === 'error'" />
  <div v-else-if="!can('read_event_logs')" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="events-forbidden">{{ $t(missingCapabilityKey('read_event_logs', canStop, 'devices.eventLogs.forbidden')) }}</div>
  <div v-else-if="machine && machine.os_family !== 'windows'" class="rmm-card px-5 py-16 text-center text-(--text-2)" data-test="events-windows-only">{{ $t('devices.eventLogs.windowsOnly') }}</div>
  <EventLogViewer v-else-if="machine" :key="machine.id" :machine-id="machine.id" :machine-name="machine.hostname" />
</template>
