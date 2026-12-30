// Profil d'instance (`RMM_PROFILE`, ADR 0049) lu dès le démarrage : une valeur inconnue, une variable d'une
// variante exclue ou un profil incomplet arrête la console, pas la première requête.
import { loadProfile } from '../lib/profile'

export default defineNitroPlugin(() => {
  if (import.meta.prerender) return
  loadProfile()
})
