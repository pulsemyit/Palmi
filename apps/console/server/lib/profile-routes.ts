// Routes fermées par le profil d'instance certifié (ADR 0049, lot 4, issue #65) : 404 avant tout traitement,
// d'après la définition du profil. Sans profil, rien n'est examiné : produit inchangé.
//
// Refus par défaut sous `/api` et `/.well-known` : seule une route déclarée incluse passe. Ailleurs (pages et
// fichiers de l'interface), seule une route déclarée exclue est fermée. Monté après le filtre d'IP : une adresse
// non admise reçoit 403, sauf sur un chemin qui en est exempté.
import type { Profile } from '@rmm/shared/profile'
import { createError, defineEventHandler } from 'h3'

import { normalizeRequestPath } from './ip-filter'

const AUTH_ROOT = '/api/auth'

/** Chemin de la définition (`:param`, `/**`) en expression ancrée. */
function pathPattern(path: string, flags = ''): RegExp {
  const source = path
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\/\\\*\\\*$/, '(?:/.*)?')
    .replace(/:\w+/g, '[^/]+')
  return new RegExp(`^${source}$`, flags)
}

function parseRoute(route: string): { method: string; path: string } {
  const [method = '', path = ''] = route.split(' ')
  return { method, path }
}

/** Le profil ferme-t-il cette requête ? `path` : `event.path`, requête comprise. */
export function createProfileRouteCheck({ definition }: Profile): (method: string, path: string) => boolean {
  const { nitro, betterAuth } = definition.console
  const included = nitro.included.map(parseRoute).map(({ method, path }) => ({ method, pattern: pathPattern(path) }))
  // Le routeur des pages ne distingue pas la casse.
  const excluded = nitro.excluded.map((route) => pathPattern(parseRoute(route).path, 'i'))
  const authPaths = betterAuth.included.map((path) => pathPattern(path))

  const closed = (method: string, path: string): boolean => {
    if (excluded.some((pattern) => pattern.test(path))) return true
    if (!/^\/(?:api|\.well-known)(?:\/|$)/i.test(path)) return false
    if (path === AUTH_ROOT || path.startsWith(`${AUTH_ROOT}/`)) return !authPaths.some((pattern) => pattern.test(path))
    return !included.some((route) => (route.method === 'ANY' || route.method === method) && route.pattern.test(path))
  }

  return (method, rawPath) => {
    const normalized = normalizeRequestPath(rawPath)
    if (normalized === null) return true
    // HEAD est servi par la route GET. Chemin reçu et chemin normalisé : aucun des deux ne doit être fermé.
    const verb = method.toUpperCase() === 'HEAD' ? 'GET' : method.toUpperCase()
    const received = (rawPath.split('?')[0] ?? '').replace(/(?<=.)\/+$/, '')
    return closed(verb, normalized) || closed(verb, received)
  }
}

export function createProfileRouteGuard(profile: Profile | null) {
  const isClosed = profile ? createProfileRouteCheck(profile) : null
  return defineEventHandler((event) => {
    if (isClosed?.(event.method, event.path)) throw createError({ statusCode: 404, statusMessage: 'Not Found' })
  })
}
