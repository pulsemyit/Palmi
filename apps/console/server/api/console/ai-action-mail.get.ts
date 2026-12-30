// Courriel des demandes d'agent IA en attente : réglage de la personne connectée. Voir server/lib/ai-action-mail/setting.ts.
import { createAiActionMailSettingHandler } from '../../lib/ai-action-mail/setting'
import { serverAuth, serverConfig, serverPool } from '../../utils/auth'

export default createAiActionMailSettingHandler({ auth: serverAuth, pool: serverPool, baseUrl: () => serverConfig().baseUrl, smtpConfigured: () => serverConfig().smtp !== null })
