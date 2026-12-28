// Inscription libre d'une instance auto-hébergée (ADR 0046) : état et réglages manquants, écran « Serveur ».
// Administrateur de l'instance seulement ; 404 en mode hébergé.
import { createSignupSettingHandler } from '../../../lib/signup/instance-setting'
import { serverAudit, serverAuth, serverConfig, serverPool } from '../../../utils/auth'

export default createSignupSettingHandler({ auth: serverAuth, pool: serverPool, audit: serverAudit, baseUrl: () => serverConfig().baseUrl, settings: () => serverConfig().openSignup })
