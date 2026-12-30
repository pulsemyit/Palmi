// Profil d'instance (`RMM_PROFILE`, ADR 0049) lu dès le démarrage : une valeur inconnue, une variable d'une
// variante exclue ou un profil incomplet arrête la console, pas la première requête.
//
// Dans le profil, la marque d'activation est vérifiée en base : toute requête attend le résultat, et la
// console s'arrête si l'instance n'est pas préparée. Sans profil, aucune lecture ni attente.
import { loadProfile } from '../lib/profile'
import { holdUntilPrepared } from '../lib/profile-gate'
import { checkPreparedInstance } from '../lib/profile-mark'
import { serverDataPool, serverPool } from '../utils/auth'

export default defineNitroPlugin((nitroApp) => {
  if (import.meta.prerender) return
  const profile = loadProfile()
  if (!profile) return
  const gate = holdUntilPrepared(
    () => checkPreparedInstance(profile, { pool: serverPool(), dataPool: serverDataPool() }),
    (error) => {
      console.error('[profil] démarrage refusé', error)
      process.exit(1)
    },
  )
  nitroApp.hooks.hook('request', () => gate)
})
