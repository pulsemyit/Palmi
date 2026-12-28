// Inscription libre d'une instance auto-hébergée (ADR 0046) : l'administrateur de l'instance l'ouvre ou la ferme.
// Chaque ouverture prévient par courriel tous les administrateurs de l'instance. 404 en mode hébergé.
import { createSignupSettingChangeHandler } from '../../../lib/signup/instance-setting'
import { serverAudit, serverAuth, serverConfig, serverMailer, serverPool } from '../../../utils/auth'

export default createSignupSettingChangeHandler({ auth: serverAuth, pool: serverPool, audit: serverAudit, mailer: serverMailer, baseUrl: () => serverConfig().baseUrl, settings: () => serverConfig().openSignup })
