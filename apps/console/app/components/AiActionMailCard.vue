<script setup lang="ts">
// Paramètres › Profil : courriel quand une demande d'agent IA attend la validation de la personne (issue #163).
// Désactivé par défaut, enregistré dès le geste. Sans serveur de courriel, le réglage dit pourquoi il est indisponible ;
// il reste alors possible de le désactiver.
interface Setting {
  enabled: boolean
  available: boolean
}

const PATH = '/api/console/ai-action-mail'

const { t } = useI18n()
const toast = useToast()

const setting = ref<Setting | null>(null)
const loadFailed = ref(false)
const saving = ref(false)
const failed = ref(false)

async function load() {
  loadFailed.value = false
  try {
    setting.value = await $fetch<Setting>(PATH)
  } catch {
    loadFailed.value = true
  }
}
onMounted(load)

async function change(enabled: boolean) {
  if (saving.value) return
  saving.value = true
  failed.value = false
  try {
    setting.value = await $fetch<Setting>(PATH, { method: 'PUT', body: { enabled } })
    toast.add({ title: t('settings.saved'), icon: 'i-material-symbols-check-circle-outline-rounded' })
  } catch {
    failed.value = true
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <SettingsCard :title="$t('settings.aiActionMail.title')" :description="$t('settings.aiActionMail.description')">
    <ErrorState v-if="loadFailed" compact :title="$t('settings.aiActionMail.loadError')" data-test="ai-action-mail-error" @retry="load" />
    <div v-else-if="!setting" class="py-6 text-center text-(--text-3)">{{ $t('common.loading') }}</div>
    <template v-else>
      <SettingsRow first icon="smart-toy" :label="$t('settings.aiActionMail.label')" :description="$t(setting.available ? 'settings.aiActionMail.hint' : 'settings.aiActionMail.unavailable')" data-test="ai-action-mail">
        <USwitch
          :model-value="setting.enabled"
          :disabled="saving || (!setting.available && !setting.enabled)"
          :aria-label="$t('settings.aiActionMail.label')"
          data-test="ai-action-mail-switch"
          @update:model-value="change"
        />
      </SettingsRow>
      <FormError :message="failed ? $t('settings.aiActionMail.saveError') : null" />
    </template>
  </SettingsCard>
</template>
