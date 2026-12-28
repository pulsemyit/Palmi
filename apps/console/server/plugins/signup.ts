// Tâches de fond de l'inscription libre, au démarrage (après deux minutes, le temps que rmm-server ait migré).
//
// Mode hébergé (ADR 0035 § 5, server/lib/signup/service.ts) : entretien, puis toutes les heures. Chaque étape est
// idempotente ; un échec est journalisé et repris au passage suivant. Coupé avec les purges
// (`RMM_CONSOLE_RETENTION=off`, tests) et en mode test de la conservation, qui n'écrit rien.
//
// Auto-hébergement (ADR 0046 § 7) : aucun entretien. Si l'inscription est ouverte et que les réglages du serveur ont
// changé depuis le dernier relevé, le changement va une fois au journal de l'instance.
import { loadHostingMode } from '../lib/config'
import { loadRetentionConfig } from '../lib/conservation'
import { loadSignupMode } from '../lib/signup/config'
import { runSignupMaintenance } from '../lib/signup/service'
import { traceSignupSettings } from '../lib/signup/state'
import { serverAudit, serverConfig, serverDataPool, serverPool } from '../utils/auth'

const FIRST_RUN_MS = 2 * 60_000
const PERIOD_MS = 60 * 60 * 1000

/** Relève les réglages une fois ; en échec (base ou journal indisponible), de nouveau une heure plus tard. */
function scheduleTrace(delay: number): void {
  setTimeout(async () => {
    try {
      const { openSignup } = serverConfig()
      if (openSignup) await traceSignupSettings({ pool: serverPool(), audit: serverAudit(), settings: openSignup })
    } catch (error) {
      console.error('[inscription] relevé des réglages en échec : repris dans une heure', error)
      scheduleTrace(PERIOD_MS)
    }
  }, delay).unref()
}

export default defineNitroPlugin(() => {
  if (import.meta.prerender) return
  if (loadHostingMode() !== 'hosted' && loadSignupMode() === 'invitation') {
    scheduleTrace(FIRST_RUN_MS)
    return
  }
  // Lue dès le démarrage : une inscription libre mal configurée arrête la console, pas la première requête.
  serverConfig()
  if (process.env.RMM_CONSOLE_RETENTION?.trim() === 'off' || loadRetentionConfig().dryRun) return
  const pass = async () => {
    try {
      const report = await runSignupMaintenance({ pool: serverPool(), dataPool: serverDataPool(), audit: serverAudit() })
      if (Object.values(report).some((n) => n > 0)) console.info(JSON.stringify({ signup: report }))
    } catch (error) {
      console.error('[inscription] entretien en échec : repris dans une heure', error)
    }
  }
  setTimeout(() => {
    void pass()
    setInterval(() => void pass(), PERIOD_MS).unref()
  }, FIRST_RUN_MS).unref()
})
