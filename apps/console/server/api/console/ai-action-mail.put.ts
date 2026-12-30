// Courriel des demandes d'agent IA en attente : réglage de la personne connectée. Voir server/lib/ai-action-mail/setting.ts.
import { createAiActionMailSettingChangeHandler } from '../../lib/ai-action-mail/setting'
import { serverAuth, serverConfig, serverPool } from '../../utils/auth'

export default createAiActionMailSettingChangeHandler({ auth: serverAuth, pool: serverPool, baseUrl: () => serverConfig().baseUrl, smtpConfigured: () => serverConfig().smtp !== null })
