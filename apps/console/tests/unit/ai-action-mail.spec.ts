// Courriel d'une demande d'agent IA (issue #163) : nom de l'agent borné, textes, et rôles qui peuvent valider.
import { readFileSync } from 'node:fs'

import { CSPN_PROFILE } from '@rmm/shared/profile'
import { describe, expect, it, vi } from 'vitest'

import { AI_ACTION_NOTIFIED_ACTION, aiActionMailRuns, PASS_PERIOD_MS, SETTLE_SECONDS } from '../../server/lib/ai-action-mail/notifier'
import { agentMailName, aiActionPendingMail, type AiActionMailItem } from '../../server/lib/mail-templates'
import { createMailer } from '../../server/lib/mailer'
import { canDecideAiAction, ORG_ROLES } from '../../shared/access'

const NOW = Date.parse('2026-12-29T14:00:00Z')
const LINK = { baseUrl: 'https://console.example.test', organizationId: 'org&1' }
const item = (n: number, over: Partial<AiActionMailItem> = {}): AiActionMailItem => ({ id: `id-${n}`, kind: 'execution', machines: n, expiresAt: new Date(NOW + 14.5 * 60_000), ...over })

describe('nom de l’agent IA', () => {
  it.each([
    ['Claude', 'Claude'],
    ['Agent d’Éloïse (v4.1)', 'Agent d’Éloïse (v4.1)'],
    ['<img src=x> "a"\r\nBcc: x@y.test', 'img src x a Bcc x y test'],
    ['Voir https://piege.example/a', 'Voir https piege example a'],
    ['a\u202Eb\u200Bc [[title]] {agent}', 'a b c title agent'],
    ['', ''],
  ])('%j', (raw, expected) => expect(agentMailName(raw)).toBe(expected))

  it('60 caractères au plus', () => {
    expect([...agentMailName('é'.repeat(500))]).toHaveLength(60)
    expect(agentMailName(null)).toBe('')
  })
})

describe('courriel', () => {
  it.each(['fr', 'en'] as const)('%s : une et plusieurs demandes, sans jeton restant, lien vers la première', (locale) => {
    for (const items of [[item(1)], [item(1), item(2, { kind: 'desktop_session' })]]) {
      const mail = aiActionPendingMail(locale, 'a@b.test', 'Claude', items, LINK, NOW)
      expect(mail.text + mail.html + mail.subject).not.toMatch(/\[\[\w+\]\]|\{\w+\}|undefined/)
      expect(mail.text).toContain('https://console.example.test/ai-actions/id-1?org=org%261')
      expect(mail.html).toContain('href="https://console.example.test/ai-actions/id-1?org=org%261"')
      expect(mail.text).toContain('14:14 UTC')
      expect(mail.text).toContain('14 min')
    }
  })

  it('agent sans nom lisible', () => {
    expect(aiActionPendingMail('fr', 'a@b.test', '<<>>', [item(1)], LINK, NOW).text).toContain('« sans nom »')
  })
})

it('envoi bien sous la minute : attente du groupe et intervalle des passages', () => {
  expect(SETTLE_SECONDS * 1000 + PASS_PERIOD_MS).toBeLessThanOrEqual(30_000)
})

it('aucun envoi sans serveur de courriel, ni dans le profil certifié, où les deux routes du réglage sont exclues', () => {
  const smtp = { host: 'h', port: 25, secure: false }
  expect([aiActionMailRuns({ smtp, profile: null }), aiActionMailRuns({ smtp: null, profile: null }), aiActionMailRuns({ smtp, profile: CSPN_PROFILE })]).toEqual([true, false, false])
  expect(CSPN_PROFILE.definition.console.nitro.excluded).toEqual(expect.arrayContaining(['GET /api/console/ai-action-mail', 'PUT /api/console/ai-action-mail']))
})

it('l’arrêt de la console attend la fin du passage (crochet `close` de Nitro)', async () => {
  const stop = vi.fn(async () => {})
  vi.useFakeTimers()
  vi.stubGlobal('defineNitroPlugin', (plugin: unknown) => plugin)
  vi.doMock('../../server/utils/auth', () => ({
    serverConfig: () => ({ smtp: { host: 'h', port: 25, secure: false }, profile: null, baseUrl: 'https://console.example.test' }),
    serverPool: () => ({}),
    serverDataPool: () => ({}),
    serverMailer: () => ({}),
    serverAudit: () => ({}),
    serverClosedOrganizations: () => ({}),
  }))
  vi.doMock('../../server/lib/ai-action-mail/notifier', () => ({ PASS_PERIOD_MS: 10, aiActionMailRuns: () => true, createAiActionNotifier: () => ({ pass: async () => 0, stop }) }))
  try {
    const hooks: Record<string, () => Promise<void>> = {}
    const plugin = (await import('../../server/plugins/ai-action-mail')).default as unknown as (app: unknown) => void
    plugin({ hooks: { hook: (name: string, run: () => Promise<void>) => (hooks[name] = run) } })
    await vi.advanceTimersByTimeAsync(15)
    await hooks.close?.()
    expect(stop).toHaveBeenCalledOnce()
  } finally {
    vi.doUnmock('../../server/utils/auth')
    vi.doUnmock('../../server/lib/ai-action-mail/notifier')
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

it('rôles prévenus : ceux que rmm-server laisse valider (crates/server-core/src/authz.rs)', () => {
  const source = readFileSync(new URL('../../../../crates/server-core/src/authz.rs', import.meta.url), 'utf8')
  for (const capability of ['RunCommands', 'RemoteControl']) {
    const row = source.match(new RegExp(`\\(Capability::${capability}, \\[([ON, ]+)\\]\\)`))?.[1]?.split(',').map((v) => v.trim() === 'O')
    expect(row, capability).toEqual(ORG_ROLES.map((role) => canDecideAiAction(role)))
  }
  expect([canDecideAiAction('viewer,technician'), canDecideAiAction('inconnu'), canDecideAiAction(null)]).toEqual([true, false, false])
})

it('l’action d’audit a son libellé', () => {
  for (const code of ['fr', 'en']) {
    const { audit } = JSON.parse(readFileSync(new URL(`../../i18n/locales/${code}.json`, import.meta.url), 'utf8')) as { audit: { actions: Record<string, Record<string, string>> } }
    const [family, verb] = AI_ACTION_NOTIFIED_ACTION.split('.') as [string, string]
    expect(audit.actions[family]?.[verb]).toBeTruthy()
  }
})

it('vérification du serveur SMTP : celle du transport ; absente hors SMTP', async () => {
  const smtp = { host: 'h', port: 25, secure: false }
  const down = createMailer({ from: 'x', smtp, production: true, createTransport: () => ({ sendMail: async () => ({}), verify: async () => Promise.reject(new Error('refusé')) }) })
  await expect(down.verify?.()).rejects.toThrow('refusé')
  expect(createMailer({ from: 'x', smtp: null, production: true }).verify).toBeUndefined()
})
