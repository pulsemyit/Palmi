// Définition du profil d'instance (ADR 0049 § 1), refus par défaut : chaque route Nitro et chaque exemption
// de liste d'IP de la console et de Caddy y est classée. Une route ou une exemption ajoutée sans décision fait échouer ce test.
import { readdirSync, readFileSync } from 'node:fs'
import { relative } from 'node:path'
import { fileURLToPath } from 'node:url'

import { CSPN_PROFILE } from '@rmm/shared/profile'
import { describe, expect, it } from 'vitest'

import { DOWNLOAD_PAGE_IP_EXEMPT_PATHS, DOWNLOAD_PAGE_IP_EXEMPT_PATTERNS, DOWNLOAD_PAGE_IP_EXEMPT_PREFIXES, LEAD_IP_EXEMPT_PATHS } from '../../server/lib/download-page-exemptions'
import { BRAND_MARK_PATH, EMAIL_LOGO_PATH } from '../../server/lib/email/brand-mark'
import { MCP_IP_EXEMPT_PATHS, MCP_IP_EXEMPT_PREFIXES } from '../../server/lib/mcp-oauth'

const { console: routes, ipExemptions } = CSPN_PROFILE.definition
const file = (path: string) => fileURLToPath(new URL(path, import.meta.url))
const SERVER_DIR = file('../../server')

/** `api/console/mcp-clients/[clientId].delete.ts` → `DELETE /api/console/mcp-clients/:clientId`. */
function routeOf(path: string): string {
  const [, route = '', method = 'any'] = /^(.*?)(?:\.(get|post|put|patch|delete))?\.ts$/.exec(`/${path.replace(/^routes\//, '')}`) ?? []
  return `${method.toUpperCase()} ${route.replace(/\/index$/, '').replace(/\[\.\.\.\w+\]/g, '**').replace(/\[(\w+)\]/g, ':$1')}`
}

/**
 * Routes servies sans fichier sous `server/` : les icônes de l'interface (@nuxt/icon) et la page publique de
 * téléchargement Android, seule page fermée par le serveur (DEV-04) ; les autres écrans relèvent du lot 6.
 */
const ROUTES_WITHOUT_FILE = ['GET /api/_nuxt_icon/:collection', 'GET /d/:slug']

function nitroRoutes(): string[] {
  return ['api', 'routes'].flatMap((dir) =>
    readdirSync(`${SERVER_DIR}/${dir}`, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => routeOf(relative(SERVER_DIR, `${entry.parentPath}/${entry.name}`))),
  )
}

describe('définition du profil cspn', () => {
  it('chaque route Nitro est déclarée incluse ou exclue, une seule fois', () => {
    expect([...routes.nitro.included, ...routes.nitro.excluded].sort()).toEqual([...nitroRoutes(), ...ROUTES_WITHOUT_FILE].sort())
  })

  it('les routes exclues sont fermées juste après le filtre d’IP, avant toute autre garde', () => {
    expect(readdirSync(`${SERVER_DIR}/middleware`).sort().slice(0, 2)).toEqual(['00.ip-filter.ts', '00.profile.ts'])
  })

  it('chaque exemption de liste d’IP de la console est classée', () => {
    const slug = 'a'.repeat(32)
    const token = `rmm_apk_${'a'.repeat(43)}`
    const patterns = ipExemptions.removed.filter((path) => path.includes('{'))
    for (const path of patterns) {
      const sample = path.replace('{slug}', slug).replace('{token}', token)
      expect(DOWNLOAD_PAGE_IP_EXEMPT_PATTERNS.some((re) => re.test(sample)), path).toBe(true)
    }
    expect(patterns).toHaveLength(4)
    const exact = [
      '/mcp',
      ...MCP_IP_EXEMPT_PATHS,
      ...MCP_IP_EXEMPT_PREFIXES.map((prefix) => `${prefix}*`),
      '/api/auth/stripe/webhook',
      ...LEAD_IP_EXEMPT_PATHS,
      ...DOWNLOAD_PAGE_IP_EXEMPT_PREFIXES.map((prefix) => `${prefix}/*`),
      ...DOWNLOAD_PAGE_IP_EXEMPT_PATHS,
    ]
    expect(ipExemptions.removed.filter((path) => !path.includes('{')).sort()).toEqual(exact.sort())
    // Images des courriels : chargées par le webmail du destinataire, sans lien avec une variante exclue.
    expect([...ipExemptions.kept].sort()).toEqual([BRAND_MARK_PATH, EMAIL_LOGO_PATH].sort())
  })

  it('Caddy dans le profil : mêmes exemptions et même révision que la définition (27-j)', () => {
    const text = readFileSync(file('../../../../deploy/compose/caddy/profils/cspn.caddy'), 'utf8')
    const lines = text.split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
    expect(lines).toEqual([
      `request_header X-Rmm-Profile cspn/${CSPN_PROFILE.definition.revision}`,
      '@denied {',
      'not remote_ip {$RMM_PROXY_ALLOWED_IPS}',
      `not path ${ipExemptions.kept.join(' ')}`,
      '}',
      // Retirée au dernier lot, avec `complete: false`.
      ...(CSPN_PROFILE.definition.complete ? [] : ['profil_cspn_incomplet']),
    ])
    // Chemins exacts : la console les compare tels quels.
    expect(ipExemptions.kept.filter((path) => /[*{]/.test(path))).toEqual([])
  })

  it('chaque chemin exempté par Caddy sans profil est classé', () => {
    const text = readFileSync(file('../../../../deploy/compose/caddy/profils/aucun.caddy'), 'utf8')
    const compose = readFileSync(file('../../../../deploy/compose/docker-compose.yml'), 'utf8')
    const paths = [...text.matchAll(/^\s*not path (.+)$/gm)].flatMap(([, list = '']) => list.split(' '))
    const mcp = /RMM_MCP_PUBLIC_PATHS: \$\{RMM_MCP_RESOURCE:\+([^}]+)\}/.exec(compose)?.[1]?.split(' ') ?? []
    expect(mcp.length).toBeGreaterThan(0)
    // Chemin factice qui garde le filtre non vide, et variable développée ci-dessus.
    const real = paths.filter((path) => path !== '/.rmm-mcp-coupe' && !path.startsWith('{$'))
    const known = [...ipExemptions.removed, ...ipExemptions.kept]
    expect([...real, ...mcp].filter((path) => !known.includes(path))).toEqual([])
  })
})
