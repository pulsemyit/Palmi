// Deux onglets ouverts (recette P021, RL-10) : la langue et le thème sont gardés par le navigateur, donc un choix fait
// dans un onglet vaut pour l'autre. Le thème suit aussitôt (`storage` n'est envoyé qu'aux AUTRES onglets) ; la langue,
// quand on retrouve l'onglet : le cookie est relu à ce moment-là.
import { isThemePreference, THEME_STORAGE_KEY } from '~/utils/theme-preference'

export default defineNuxtPlugin((nuxtApp) => {
  const { setLocale } = useLanguage()

  window.addEventListener('storage', (event) => {
    if (event.key === THEME_STORAGE_KEY && isThemePreference(event.newValue)) nuxtApp.$colorMode.preference = event.newValue
  })

  function followLanguage() {
    if (document.visibilityState === 'hidden') return
    const kept = /(?:^|; )rmm_locale=(fr|en)(?:;|$)/.exec(document.cookie)?.[1] as LanguageCode | undefined
    if (kept && kept !== nuxtApp.$i18n.locale.value) void setLocale(kept)
  }
  document.addEventListener('visibilitychange', followLanguage)
  window.addEventListener('focus', followLanguage)
})
