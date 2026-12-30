// Profil d'instance (ADR 0049, lot 1), côté console et CLI : essais P-a, P-c, 26-d et 27-a de la note 17.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CSPN_PROFILE } from '@rmm/shared/profile'

import { EXIT_FAILURE, EXIT_OK, EXIT_USAGE, runCli } from '../../server/lib/cli/main'
import { ConfigError, loadConfig } from '../../server/lib/config'
import { checkProfileVariables, loadProfile } from '../../server/lib/profile'

const WITNESS = 'valeur-temoin'
const base = { DATABASE_URL: 'postgres://x', BETTER_AUTH_URL: 'https://console.example.test', BETTER_AUTH_SECRET: 'x'.repeat(32) }

function refusal(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError)
    return (error as Error).message
  }
  throw new Error('démarrage accepté')
}

async function cli(argv: string[], env: Record<string, string>) {
  const err: string[] = []
  const code = await runCli(argv, { env, stdout: () => {}, stderr: (line) => err.push(line), readStdin: async () => null })
  return { code, err: err.join('\n') }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('RMM_PROFILE absente ou vide : produit inchangé (P-c)', () => {
  it.each([
    ['aucune variante', {}],
    ['MCP, Brevo et Stripe renseignés', { RMM_MCP_RESOURCE: 'https://console.example.test/mcp', BREVO_API_KEY: WITNESS, STRIPE_SECRET_KEY: WITNESS }],
  ])('%s', (_, variants) => {
    const absent = loadConfig({ ...base, ...variants })
    expect(absent.profile).toBeNull()
    expect(absent.mcpEnabled).toBe('RMM_MCP_RESOURCE' in variants)
    for (const RMM_PROFILE of ['', '  ']) expect(loadConfig({ ...base, ...variants, RMM_PROFILE })).toEqual(absent)
  })
})

describe('RMM_PROFILE posée', () => {
  it('valeur inconnue, casse comprise : refusée sans être citée (P-a)', () => {
    for (const RMM_PROFILE of ['CSPN', 'Cspn', 'aucun', 'true', WITNESS]) {
      const message = refusal(() => loadConfig({ ...base, RMM_PROFILE }))
      expect(message).toContain('RMM_PROFILE invalide')
      expect(message).not.toContain(WITNESS)
    }
  })

  it('cspn : refusé, profil incomplet, avec sa révision et son empreinte', () => {
    const message = refusal(() => loadConfig({ ...base, RMM_PROFILE: 'cspn', RMM_HOSTING_MODE: 'self-hosted' }))
    expect(message).toContain('profil incomplet')
    expect(message).toContain(`révision ${CSPN_PROFILE.definition.revision}, empreinte ${CSPN_PROFILE.digest}`)
  })

  it.each(CSPN_PROFILE.definition.forbiddenVariables.map((v) => [v.name, v.setting] as const))('%s : refusée, nommée, valeur tue (26-d, 27-a)', (name, setting) => {
    const message = refusal(() => loadConfig({ ...base, RMM_PROFILE: 'cspn', [name]: WITNESS }))
    expect(message).toContain(`variable ${name}`)
    if (setting) expect(message).toContain(setting)
    expect(message).not.toContain(WITNESS)
    expect(() => checkProfileVariables(CSPN_PROFILE, { [name]: ' ' })).not.toThrow()
  })

  it('mode hébergé refusé, inscription libre et défi ALTCHA admis', () => {
    expect(refusal(() => loadProfile({ RMM_PROFILE: 'cspn', RMM_HOSTING_MODE: 'hosted' }))).toContain('RMM_HOSTING_MODE')
    expect(() => checkProfileVariables(CSPN_PROFILE, { RMM_SIGNUP_MODE: 'invitation', ALTCHA_HMAC_KEY: WITNESS })).not.toThrow()
  })
})

describe('la console s’arrête au démarrage', () => {
  it('le greffon Nitro lit le profil', async () => {
    vi.stubGlobal('defineNitroPlugin', (plugin: unknown) => plugin)
    const plugin = (await import('../../server/plugins/00.profile')).default as unknown as () => void
    vi.stubEnv('RMM_PROFILE', '')
    expect(plugin).not.toThrow()
    vi.stubEnv('RMM_PROFILE', 'cspn')
    expect(plugin).toThrow(ConfigError)
    vi.stubEnv('RMM_PROFILE', WITNESS)
    expect(plugin).toThrow(ConfigError)
  })
})

describe('CLI d’administration', () => {
  it('refuse avant toute connexion, dans les mêmes cas', async () => {
    const cases: [Record<string, string>, string][] = [
      [{ RMM_PROFILE: WITNESS }, 'RMM_PROFILE invalide'],
      [{ RMM_PROFILE: 'cspn' }, 'profil incomplet'],
      [{ RMM_PROFILE: 'cspn', STRIPE_SECRET_KEY: WITNESS }, 'STRIPE_SECRET_KEY'],
      [{ RMM_PROFILE: 'cspn', RMM_HOSTING_MODE: 'hosted' }, 'RMM_HOSTING_MODE'],
    ]
    for (const [env, expected] of cases) {
      const run = await cli(['org', 'list'], env)
      expect(run.code).toBe(EXIT_FAILURE)
      expect(run.err).toContain(expected)
      expect(run.err).not.toContain(WITNESS)
    }
  })

  it('sans la variable, rien ne change ; l’aide reste lisible avec', async () => {
    const run = await cli(['org', 'list'], {})
    expect([run.code, run.err.includes('DATABASE_URL manquante')]).toEqual([EXIT_USAGE, true])
    expect((await cli(['--help'], { RMM_PROFILE: 'cspn' })).code).toBe(EXIT_OK)
  })
})
