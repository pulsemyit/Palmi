// Réglage de thème gardé par le navigateur (stockage local, @nuxtjs/color-mode ; nuxt.config.ts).

export const THEME_STORAGE_KEY = 'rmm-color-mode'
export const THEME_PREFERENCES = ['system', 'light', 'dark'] as const
export type ThemePreference = (typeof THEME_PREFERENCES)[number]

export function isThemePreference(value: unknown): value is ThemePreference {
  return (THEME_PREFERENCES as readonly unknown[]).includes(value)
}

/**
 * Script de tête, exécuté AVANT celui de @nuxtjs/color-mode, qui pose la valeur gardée telle quelle en classe de la
 * page : inconnue, elle donne une page claire même si le système est sombre ; avec une espace, `classList.add` lève
 * une exception et la console ne s'affiche pas. Une valeur inconnue est donc retirée, et la page suit le système.
 * Stockage refusé par le navigateur : rien à retirer, @nuxtjs/color-mode suit déjà le système.
 */
export const THEME_GUARD_SCRIPT = `(function () {
  var key = ${JSON.stringify(THEME_STORAGE_KEY)}
  try {
    var kept = localStorage.getItem(key)
    if (kept !== null && ${JSON.stringify(THEME_PREFERENCES)}.indexOf(kept) < 0) localStorage.removeItem(key)
  } catch (e) { return }
})()`
