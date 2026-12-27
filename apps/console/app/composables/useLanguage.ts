// Choix de la langue, commun à l'en-tête, à la page Profil et à la page publique de téléchargement (recette P021).
//
// `setLocale` de @nuxtjs/i18n change la langue même quand son fichier n'a pas pu être chargé : la page n'affiche plus
// que des clés (« settings.title ») et l'anglais est gardé. Et sur un réseau lent, c'est le dernier fichier ARRIVÉ qui
// gagne, pas le dernier choix. Ici, la langue et son cookie ne changent qu'une fois les textes présents, d'un seul
// tenant, et seulement si aucun autre choix n'a été fait entre-temps.
export type LanguageCode = 'fr' | 'en'

const TOAST_ID = 'language'

/** Choix dont les textes arrivent. Un nouveau choix le remplace, d'où qu'il vienne. */
const choice = shallowRef<{ code: LanguageCode } | null>(null)

export function useLanguage() {
  const { $i18n: i18n } = useNuxtApp()
  const toast = useToast()

  const hasTexts = (code: LanguageCode) => Object.keys(i18n.getLocaleMessage(code)).length > 0

  async function setLocale(code: LanguageCode): Promise<void> {
    const mine = { code }
    choice.value = mine
    // Ne rejette jamais : @nuxtjs/i18n journalise l'échec. Seule la présence des textes dit s'il a réussi.
    if (!hasTexts(code)) await i18n.loadLocaleMessages(code)
    if (choice.value !== mine) return
    choice.value = null
    if (hasTexts(code)) {
      i18n.setLocaleCookie(code)
      i18n.locale.value = code
      if (toast.toasts.value.some((x) => x.id === TOAST_ID)) toast.remove(TOAST_ID)
      return
    }
    toast.add({
      id: TOAST_ID,
      title: i18n.t('languages.unchanged'),
      description: i18n.t('languages.loadFailed', { language: i18n.t(`languages.${code}`) }),
      color: 'error',
      duration: 8000,
    })
  }

  /**
   * Pour une liste : le choix en cours, puis la langue affichée. Après un échec, la liste revient ainsi sur la langue
   * gardée, et choisir de nouveau l'autre est bien un changement.
   */
  const language = computed<LanguageCode>({
    get: () => choice.value?.code ?? i18n.locale.value,
    set: (code) => void setLocale(code),
  })

  return { language, setLocale }
}
