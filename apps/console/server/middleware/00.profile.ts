// Routes exclues du profil d'instance certifié (ADR 0049) : 404 avant tout traitement. Après le filtre d'IP
// (00.ip-filter.ts), avant les gardes de session. Voir server/lib/profile-routes.ts.
import { loadProfile } from '../lib/profile'
import { createProfileRouteGuard } from '../lib/profile-routes'

export default createProfileRouteGuard(loadProfile())
