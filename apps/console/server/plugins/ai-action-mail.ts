// Courriels des demandes d'agent IA en attente (issue #163, server/lib/ai-action-mail/notifier.ts). Un passage commence
// quand le précédent est fini. Sans serveur de courriel, ou dans le profil certifié : aucune tâche. L'arrêt de la
// console (crochet `close`, attendu par Nitro) laisse finir le courriel en cours.
import { aiActionMailRuns, createAiActionNotifier, PASS_PERIOD_MS } from '../lib/ai-action-mail/notifier'
import { serverAudit, serverClosedOrganizations, serverConfig, serverDataPool, serverMailer, serverPool } from '../utils/auth'

export default defineNitroPlugin((nitroApp) => {
  if (import.meta.prerender) return
  let notifier: ReturnType<typeof createAiActionNotifier> | undefined
  const run = async () => {
    try {
      const config = serverConfig()
      if (!aiActionMailRuns(config)) return
      notifier ??= createAiActionNotifier({
        authPool: serverPool(),
        dataPool: serverDataPool(),
        mailer: serverMailer(),
        audit: serverAudit(),
        baseUrl: config.baseUrl,
        isClosed: (id) => serverClosedOrganizations().isClosed(id),
      })
      await notifier.pass()
    } catch (error) {
      console.error('[actions IA] passage des courriels en échec : repris au suivant', error)
    }
    setTimeout(() => void run(), PASS_PERIOD_MS).unref()
  }
  setTimeout(() => void run(), PASS_PERIOD_MS).unref()
  nitroApp.hooks.hook('close', async () => {
    await notifier?.stop()
  })
})
