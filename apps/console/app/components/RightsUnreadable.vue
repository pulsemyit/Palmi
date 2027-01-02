<script setup lang="ts">
// Droits non lus (`GET /me` en échec) : aucun droit n'est accordé. Relus sur « Réessayer », et à la navigation
// suivante (`layouts/default.vue`).
const { failure, reload } = useRmmMe()
</script>

<template>
  <RightsNotice :failure="failure" @retry="reload" />
</template>
