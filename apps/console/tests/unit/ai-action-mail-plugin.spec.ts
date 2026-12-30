// Greffon des courriels des demandes d'agent IA (#520) : le passage cesse dès le signal d'arrêt. Le crochet
// `close` de Nitro n'est appelé qu'après la fermeture des connexions HTTP : trop tard pour le signal.
import { afterEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ pass: vi.fn(async () => 0), stop: vi.fn(async () => {}) }))
vi.mock('../../server/lib/ai-action-mail/notifier', () => ({
  PASS_PERIOD_MS: 10_000,
  aiActionMailRuns: () => true,
  createAiActionNotifier: () => ({ pass: h.pass, stop: h.stop }),
}))
vi.mock('../../server/utils/auth', () => ({
  serverAudit: () => ({}),
  serverClosedOrganizations: () => ({}),
  serverConfig: () => ({ baseUrl: 'https://console.example.test' }),
  serverDataPool: () => ({}),
  serverMailer: () => ({}),
  serverPool: () => ({}),
}))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('signal d’arrêt', () => {
  it.each(['SIGTERM', 'SIGINT'])('%s : le passage est arrêté sans attendre le crochet de fermeture', async (signal) => {
    vi.resetModules()
    vi.useFakeTimers()
    h.pass.mockClear()
    h.stop.mockClear()
    const listeners = new Map<string, () => void>()
    // Écouteurs interceptés : aucun signal réel n'est envoyé au lanceur des essais.
    vi.spyOn(process, 'once').mockImplementation((event, listener) => {
      listeners.set(String(event), listener as () => void)
      return process
    })
    vi.stubGlobal('defineNitroPlugin', (plugin: unknown) => plugin)
    const plugin = (await import('../../server/plugins/ai-action-mail')).default as unknown as (app: unknown) => void
    plugin({ hooks: { hook: () => {} } })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(h.pass).toHaveBeenCalledTimes(1)

    listeners.get(signal)?.()
    expect(h.stop).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(h.pass).toHaveBeenCalledTimes(1)
  })
})
