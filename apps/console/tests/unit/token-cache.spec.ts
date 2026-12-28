// useRmmApi (CDC C.4) : le jeton de /api/auth/token est réutilisé jusqu'à peu avant son expiration.
import { describe, expect, it, vi } from 'vitest'

import { createTokenCache, DEFAULT_TOKEN_MARGIN_MS, jwtExpiry, jwtIdentity, jwtLifetime, TokenIdentityError, type TokenIdentity } from '../../app/utils/token-cache'

const U1_A: TokenIdentity = { userId: 'u1', organizationId: 'A' }

/** Jeton de (u1, A), sauf revendications contraires. */
function jwt(payload: Record<string, unknown>): string {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${enc({ alg: 'EdDSA' })}.${enc({ sub: 'u1', org_id: 'A', ...payload })}.signature`
}

describe('jwtExpiry', () => {
  it('lit exp', () => expect(jwtExpiry(jwt({ exp: 1_800_000_000 }))).toBe(1_800_000_000))
  it('null si illisible', () => {
    expect(jwtExpiry('opaque')).toBeNull()
    expect(jwtExpiry('a.!!!.c')).toBeNull()
  })
})

describe('jwtLifetime', () => {
  it('exp - iat', () => expect(jwtLifetime(jwt({ iat: 1_800_000_000, exp: 1_800_000_300 }))).toBe(300))
  it('null sans iat, ou durée nulle', () => {
    expect(jwtLifetime(jwt({ exp: 1_800_000_000 }))).toBeNull()
    expect(jwtLifetime(jwt({ iat: 1_800_000_000, exp: 1_800_000_000 }))).toBeNull()
  })
})

describe('jwtIdentity', () => {
  it('personne et organisation du jeton ; sans organisation : null', () => {
    expect(jwtIdentity(jwt({}))).toEqual(U1_A)
    expect(jwtIdentity(jwt({ org_id: null }))).toEqual({ userId: 'u1', organizationId: null })
  })
  it('null si illisible ou sans personne', () => {
    expect(jwtIdentity('opaque')).toBeNull()
    expect(jwtIdentity(jwt({ sub: undefined }))).toBeNull()
  })
})

describe('createTokenCache', () => {
  // Jeton de 5 min (ADR 0002) ; le vérificateur Rust tolère 10 s après `exp`.
  const TTL = 300

  it('jeton de 5 min : réutilisé jusqu’à 30 s avant expiration, jamais présenté expiré', async () => {
    let now = 1_000_000_000_000
    const fetchToken = vi.fn(async () => {
      const iat = Math.floor(now / 1000)
      return jwt({ iat, exp: iat + TTL })
    })
    const cache = createTokenCache(fetchToken, { now: () => now })
    expect(DEFAULT_TOKEN_MARGIN_MS).toBe(30_000)
    const issuedAt = now
    const a = await cache.get(U1_A)
    now = issuedAt + (TTL * 1000 - DEFAULT_TOKEN_MARGIN_MS) - 1
    expect(await cache.get(U1_A)).toBe(a)
    expect(fetchToken).toHaveBeenCalledTimes(1)
    now = issuedAt + (TTL * 1000 - DEFAULT_TOKEN_MARGIN_MS)
    const b = await cache.get(U1_A)
    expect(b).not.toBe(a)
    expect(fetchToken).toHaveBeenCalledTimes(2)
    // Le jeton présenté a toujours au moins la marge devant lui : jamais expiré côté API.
    expect((jwtExpiry(a) as number) * 1000 - (issuedAt + TTL * 1000 - DEFAULT_TOKEN_MARGIN_MS - 1)).toBeGreaterThan(0)
  })

  it('horloge du poste en retard de 2 min : l’expiration est comptée depuis la réception (exp - iat)', async () => {
    const serverNow = 1_000_000_000_000
    let now = serverNow - 120_000
    const fetchToken = vi.fn(async () => jwt({ iat: serverNow / 1000, exp: serverNow / 1000 + TTL }))
    const cache = createTokenCache(fetchToken, { now: () => now })
    const received = now
    await cache.get(U1_A)
    // 4 min 30 s après réception (horloge locale) : renouvelé, alors que `exp` lu localement paraîtrait loin.
    now = received + 270_000
    await cache.get(U1_A)
    expect(fetchToken).toHaveBeenCalledTimes(2)
  })

  it('marge plus grande que la durée de vie : bornée à la moitié, le jeton reste réutilisé', async () => {
    let now = 1_000_000_000_000
    const fetchToken = vi.fn(async () => jwt({ iat: Math.floor(now / 1000), exp: Math.floor(now / 1000) + 40 }))
    const cache = createTokenCache(fetchToken, { now: () => now, marginMs: 60_000 })
    await cache.get(U1_A)
    now += 19_000
    await cache.get(U1_A)
    expect(fetchToken).toHaveBeenCalledTimes(1)
    now += 1_000
    await cache.get(U1_A)
    expect(fetchToken).toHaveBeenCalledTimes(2)
  })

  it('invalidate pendant une demande en vol : le jeton de l’ancienne organisation n’est pas gardé', async () => {
    let n = 0
    let release: (() => void) | null = null
    const fetchToken = vi.fn(async () => {
      const id = ++n
      if (id === 1) await new Promise<void>((r) => (release = r))
      return jwt({ iat: 1, exp: 9_999_999_999, n: id })
    })
    const cache = createTokenCache(fetchToken)
    const first = cache.get(U1_A)
    cache.invalidate()
    ;(release as unknown as () => void)()
    await first
    await cache.get(U1_A)
    expect(fetchToken).toHaveBeenCalledTimes(2)
  })

  it('réutilise le jeton tant qu\'il est valide, puis en redemande un', async () => {
    let now = 1_000_000_000_000
    let n = 0
    const fetchToken = vi.fn(async () => jwt({ exp: Math.floor(now / 1000) + 900, n: ++n }))
    const cache = createTokenCache(fetchToken, { now: () => now, marginMs: 30_000 })
    const a = await cache.get(U1_A)
    expect(await cache.get(U1_A)).toBe(a)
    expect(fetchToken).toHaveBeenCalledTimes(1)
    now += 880_000 // à 20 s de l'expiration : dans la marge
    const b = await cache.get(U1_A)
    expect(b).not.toBe(a)
    expect(fetchToken).toHaveBeenCalledTimes(2)
  })

  it('une seule demande en vol', async () => {
    const fetchToken = vi.fn(async () => jwt({ exp: 9_999_999_999 }))
    const cache = createTokenCache(fetchToken)
    await Promise.all([cache.get(U1_A), cache.get(U1_A), cache.get(U1_A)])
    expect(fetchToken).toHaveBeenCalledTimes(1)
  })

  it('invalidate force une nouvelle demande (changement d\'organisation, 401)', async () => {
    const fetchToken = vi.fn(async () => jwt({ exp: 9_999_999_999 }))
    const cache = createTokenCache(fetchToken)
    await cache.get(U1_A)
    cache.invalidate()
    await cache.get(U1_A)
    expect(fetchToken).toHaveBeenCalledTimes(2)
  })

  it("une erreur n'est pas mise en cache", async () => {
    const fetchToken = vi.fn().mockRejectedValueOnce(new Error('401')).mockResolvedValueOnce(jwt({ exp: 9_999_999_999 }))
    const cache = createTokenCache(fetchToken)
    await expect(cache.get(U1_A)).rejects.toThrow('401')
    await expect(cache.get(U1_A)).resolves.toContain('.')
  })

  describe('jeton lié à la personne et à l’organisation (#290)', () => {
    const EXP = 9_999_999_999

    it('un jeton gardé pour (u1, A) n’est rendu ni à (u1, B) ni à (u2, A)', async () => {
      const issued = [jwt({ exp: EXP }), jwt({ exp: EXP, org_id: 'B' }), jwt({ exp: EXP, sub: 'u2' })]
      const fetchToken = vi.fn(async () => issued.shift()!)
      const cache = createTokenCache(fetchToken)
      expect(jwtIdentity(await cache.get(U1_A))).toEqual(U1_A)
      expect(jwtIdentity(await cache.get({ userId: 'u1', organizationId: 'B' }))).toEqual({ userId: 'u1', organizationId: 'B' })
      expect(jwtIdentity(await cache.get({ userId: 'u2', organizationId: 'A' }))).toEqual({ userId: 'u2', organizationId: 'A' })
      expect(fetchToken).toHaveBeenCalledTimes(3)
    })

    it('jeton reçu pour une autre organisation ou une autre personne : refusé, et jamais gardé', async () => {
      const issued = [jwt({ exp: EXP, org_id: 'B' }), jwt({ exp: EXP, sub: 'u2' }), jwt({ exp: EXP })]
      const cache = createTokenCache(async () => issued.shift()!)
      await expect(cache.get(U1_A)).rejects.toBeInstanceOf(TokenIdentityError)
      await expect(cache.get(U1_A)).rejects.toBeInstanceOf(TokenIdentityError)
      expect(jwtIdentity(await cache.get(U1_A))).toEqual(U1_A)
    })

    it('jeton sans organisation : refusé, sauf demande expresse, et seulement pour la même personne', async () => {
      const cache = createTokenCache(async () => jwt({ exp: EXP, org_id: null }))
      await expect(cache.get(U1_A)).rejects.toBeInstanceOf(TokenIdentityError)
      await expect(cache.get({ userId: 'u2', organizationId: 'A' }, { withoutOrganization: true })).rejects.toBeInstanceOf(TokenIdentityError)
      await expect(cache.get(U1_A, { withoutOrganization: true })).resolves.toContain('.')
    })

    it('personne sans organisation active : son jeton est gardé comme un autre', async () => {
      const fetchToken = vi.fn(async () => jwt({ exp: EXP, org_id: null }))
      const cache = createTokenCache(fetchToken)
      const none = { userId: 'u1', organizationId: null }
      expect(await cache.get(none)).toBe(await cache.get(none))
      expect(fetchToken).toHaveBeenCalledTimes(1)
    })

    it('demande en vol au moment de `invalidate` : pas partagée avec l’appel suivant', async () => {
      const releases: ((token: string) => void)[] = []
      const cache = createTokenCache(() => new Promise<string>((resolve) => releases.push(resolve)))
      const before = cache.get(U1_A)
      cache.invalidate()
      const after = cache.get(U1_A)
      expect(releases).toHaveLength(2)
      releases[1]!(jwt({ exp: EXP, n: 2 }))
      const kept = await after
      releases[0]!(jwt({ exp: EXP, n: 1 }))
      await before
      expect(await cache.get(U1_A)).toBe(kept)
    })
  })
})
