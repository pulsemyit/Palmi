// Divergence de profil entre Caddy et la console (ADR 0049 § 3, essai P-b ; moitié rmm-server :
// crates/server-api/tests/profil_divergence.rs).
import { CSPN_PROFILE, type Profile } from '@rmm/shared/profile'
import type { H3Event } from 'h3'
import type { Pool } from 'pg'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createMemoryAuditSink } from '../../server/lib/audit'
import type { Auth } from '../../server/lib/auth'
import { createInstanceInfoHandler } from '../../server/lib/instance-info'
import { parseCidrList } from '../../server/lib/ip-filter'
import { createProxyProfileCheck, PROXY_PROFILE_HEADER } from '../../server/lib/proxy-profile'

const PROXY = '172.30.0.10'
const LABEL = `cspn/${CSPN_PROFILE.definition.revision}`

const event = (announced?: string, remoteAddress = PROXY) =>
  ({ node: { req: { headers: announced === undefined ? {} : { [PROXY_PROFILE_HEADER]: announced }, socket: { remoteAddress } } } }) as unknown as H3Event

function setup(profile: Profile | null) {
  const audit = createMemoryAuditSink()
  return { audit, check: createProxyProfileCheck({ profile, trustedProxies: parseCidrList(`${PROXY}/32`), audit: () => audit }) }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('profil de la console et de Caddy (P-b)', () => {
  it('sans profil des deux côtés : aucune trace', async () => {
    const { audit, check } = setup(null)
    await check(event())
    expect(audit.entries).toEqual([])
  })

  it('même profil et même révision : aucune trace', async () => {
    const { audit, check } = setup(CSPN_PROFILE)
    await check(event(LABEL))
    expect(audit.entries).toEqual([])
  })

  it.each([
    ['Caddy sans profil', CSPN_PROFILE, undefined, LABEL, 'aucun'],
    ['Caddy d’une autre révision', CSPN_PROFILE, 'cspn/999', LABEL, 'cspn/999'],
    ['console sans profil', null, LABEL, 'aucun', LABEL],
  ])('%s : une seule entrée au journal de l’instance', async (_, profile, announced, own, proxy) => {
    const { audit, check } = setup(profile)
    for (let i = 0; i < 3; i++) await check(event(announced))
    expect(audit.entries).toHaveLength(1)
    expect(audit.entries[0]).toMatchObject({ action: 'instance.profile.diverged', result: 'failure', organizationId: null, details: { component: 'console', profile: own, proxy } })
  })

  it('l’en-tête n’est lu que venant du proxy de confiance', async () => {
    const { audit, check } = setup(CSPN_PROFILE)
    await check(event('cspn/999', '203.0.113.7'))
    expect(audit.entries).toEqual([])
  })

  it('signalée de nouveau après un retour à la normale, ou si l’écriture a échoué', async () => {
    const { audit, check } = setup(CSPN_PROFILE)
    for (const announced of ['cspn/999', LABEL, 'cspn/999']) await check(event(announced))
    expect(audit.entries).toHaveLength(2)

    const record = vi.fn().mockRejectedValueOnce(new Error('base arrêtée')).mockResolvedValue(undefined)
    const failing = createProxyProfileCheck({ profile: CSPN_PROFILE, trustedProxies: parseCidrList(PROXY), audit: () => ({ record }) })
    for (let i = 0; i < 3; i++) await failing(event())
    expect(record).toHaveBeenCalledTimes(2)
  })
})

it('écran « Serveur » : comparaison faite pour l’administrateur de l’instance seulement', async () => {
  let session: unknown = null
  const checkProxyProfile = vi.fn(async () => {})
  const handler = createInstanceInfoHandler({
    auth: () => ({ api: { getSession: async () => session } }) as unknown as Auth,
    pool: () => ({ query: async () => ({ rows: [{}] }) }) as unknown as Pool,
    info: () => ({ version: 'test', production: true, smtpConfigured: false, billingConfigured: false, mcpEnabled: false }),
    tls: async () => ({ host: 'x', validTo: null, validFrom: null, issuer: null, trusted: null, error: 'not_https' as const }),
    checkProxyProfile,
  })
  await expect(handler(event())).rejects.toMatchObject({ statusCode: 401 })
  session = { user: { role: 'user' }, session: {} }
  await expect(handler(event())).rejects.toMatchObject({ statusCode: 403 })
  expect(checkProxyProfile).not.toHaveBeenCalled()
  session = { user: { role: 'admin' }, session: {} }
  await handler(event())
  expect(checkProxyProfile).toHaveBeenCalledOnce()
})
