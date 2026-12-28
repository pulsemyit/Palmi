// Inscription libre en auto-hébergement (ADR 0046), sans base : réglages du serveur exigés avant d'ouvrir, sans
// jamais arrêter la console ni citer une valeur ; mode hébergé inchangé ; origine des organisations.
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createMemoryAuditSink, type AuditSink } from '../../server/lib/audit'
import { loadConfig } from '../../server/lib/config'
import { signupOpenedMail } from '../../server/lib/mail-templates'
import { createMemoryMailer, type Mailer } from '../../server/lib/mailer'
import { loadOpenSignup, loadSignupConfig } from '../../server/lib/signup/config'
import { publicMailWhile } from '../../server/lib/signup/mail-limit'
import { notifySignupOpened, SIGNUP_NOTIFIED_ACTION } from '../../server/lib/signup/open-notice'
import { checkedUserWrite } from '../../server/lib/user-write'
import { isSelfServiceOrganization, isSignupOrganization } from '../../shared/signup'

const DOCUMENTS = {
  cgu: { url: 'https://exploitant.example.test/conditions', version: '2026-12' },
  privacy: { url: 'https://exploitant.example.test/donnees', version: 'v3' },
}
const SETTINGS: Record<string, string | undefined> = {
  ALTCHA_HMAC_KEY: 'k'.repeat(32),
  RMM_TRUSTED_PROXIES: '172.30.0.10/32',
  RMM_CONSOLE_ALLOWED_CIDRS: '192.168.10.0/24 2001:db8:1::/48',
  RMM_SIGNUP_MAX_PER_IP_PER_DAY: '3',
  RMM_SIGNUP_MAX_PER_DAY: '20',
  RMM_SIGNUP_MAX_ORGS: '7',
  RMM_SIGNUP_DOCUMENTS: JSON.stringify(DOCUMENTS),
}
const PRODUCTION = { production: true, smtp: true }
afterEach(() => vi.restoreAllMocks())
const problemsOf = (over: Record<string, string | undefined>, context = PRODUCTION) => loadOpenSignup({ ...SETTINGS, ...over }, context).problems

describe('réglages exigés pour ouvrir', () => {
  it('complets : plafonds, textes et réseaux viennent du fichier de réglages', () => {
    const { problems, config, networks } = loadOpenSignup({ ...SETTINGS, RMM_SIGNUP_BLOCKED_DOMAINS: 'jetable.example' }, PRODUCTION)
    expect(problems).toEqual([])
    expect(networks).toEqual(['192.168.10.0/24', '2001:db8:1::/48'])
    expect(config).toEqual({
      altchaKey: SETTINGS.ALTCHA_HMAC_KEY,
      legalVersions: { cgu: '2026-12', privacy: 'v3' },
      legalUrls: { cgu: DOCUMENTS.cgu.url, privacy: DOCUMENTS.privacy.url },
      maxPerIpPerDay: 3,
      maxPerDay: 20,
      maxOrgs: 7,
      blockedDomains: ['jetable.example'],
    })
  })
  it('absents : tous nommés d’un coup, rien ne s’ouvre', () => {
    const { problems, config } = loadOpenSignup({}, { production: true, smtp: false })
    expect(config).toBeNull()
    expect(problems.map((p) => `${p.variable} ${p.problem}`)).toEqual([
      'SMTP_HOST missing',
      'SMTP_PORT missing',
      'ALTCHA_HMAC_KEY missing',
      'RMM_TRUSTED_PROXIES missing',
      'RMM_CONSOLE_ALLOWED_CIDRS missing',
      'RMM_SIGNUP_MAX_PER_IP_PER_DAY missing',
      'RMM_SIGNUP_MAX_PER_DAY missing',
      'RMM_SIGNUP_MAX_ORGS missing',
      'RMM_SIGNUP_DOCUMENTS missing',
    ])
  })
  it('chacun suffit à empêcher l’ouverture', () => {
    for (const variable of Object.keys(SETTINGS)) {
      for (const value of [undefined, '', '  ']) {
        expect(problemsOf({ [variable]: value }), variable).toEqual([{ variable, problem: 'missing' }])
        expect(loadOpenSignup({ ...SETTINGS, [variable]: value }, PRODUCTION).config, variable).toBeNull()
      }
    }
    expect(problemsOf({ SMTP_HOST: 'smtp.example.test' }, { production: true, smtp: false })).toEqual([{ variable: 'SMTP_PORT', problem: 'missing' }])
  })
  it('refusés : la variable est nommée, jamais sa valeur', () => {
    const refused: [string, string][] = [
      ['ALTCHA_HMAC_KEY', 'cle-trop-courte'],
      ['RMM_TRUSTED_PROXIES', 'valeur-refusee'],
      ['RMM_CONSOLE_ALLOWED_CIDRS', 'valeur-refusee'],
      ['RMM_CONSOLE_ALLOWED_CIDRS', ' , '],
      ...['0', '-1', '1.5', 'dix'].flatMap((value) => ['RMM_SIGNUP_MAX_PER_IP_PER_DAY', 'RMM_SIGNUP_MAX_PER_DAY', 'RMM_SIGNUP_MAX_ORGS'].map((name): [string, string] => [name, value])),
      ['RMM_SIGNUP_BLOCKED_DOMAINS', 'valeur-refusee sans domaine'],
    ]
    for (const [variable, value] of refused) {
      const settings = loadOpenSignup({ ...SETTINGS, [variable]: value }, PRODUCTION)
      expect(settings.problems, `${variable}=${value}`).toEqual([{ variable, problem: 'invalid' }])
      expect(settings.config).toBeNull()
      expect(JSON.stringify(settings.problems)).not.toContain(`"${value}"`)
    }
  })
  it('hors production, ni serveur de courriel ni proxy ne sont exigés', () => {
    expect(problemsOf({ RMM_TRUSTED_PROXIES: undefined }, { production: false, smtp: false })).toEqual([])
  })
})

describe('réseaux autorisés', () => {
  it('une plage trop large ne restreint rien : /8 au moins en IPv4, /16 en IPv6', () => {
    for (const value of ['0.0.0.0/0', '10.0.0.0/7', '::/0', 'fc00::/15', '::ffff:0.0.0.0/96', '192.168.10.0/24, 0.0.0.0/0']) {
      expect(problemsOf({ RMM_CONSOLE_ALLOWED_CIDRS: value }), value).toEqual([{ variable: 'RMM_CONSOLE_ALLOWED_CIDRS', problem: 'too_wide' }])
    }
    for (const value of ['10.0.0.0/8', 'fd00::/16', '203.0.113.7']) expect(problemsOf({ RMM_CONSOLE_ALLOWED_CIDRS: value }), value).toEqual([])
  })
})

describe('textes de l’exploitant', () => {
  const refused = (documents: unknown) => problemsOf({ RMM_SIGNUP_DOCUMENTS: typeof documents === 'string' ? documents : JSON.stringify(documents) })
  it('contrat de sous-traitance facultatif', () => {
    const dpa = { url: 'https://exploitant.example.test/sous-traitance', version: '1.0' }
    const { config } = loadOpenSignup({ ...SETTINGS, RMM_SIGNUP_DOCUMENTS: JSON.stringify({ ...DOCUMENTS, dpa }) }, PRODUCTION)
    expect(config?.legalVersions).toEqual({ cgu: '2026-12', privacy: 'v3', dpa: '1.0' })
    expect(config?.legalUrls.dpa).toBe(dpa.url)
  })
  it('conditions d’utilisation et confidentialité obligatoires, conditions de vente refusées', () => {
    const invalid = [{ variable: 'RMM_SIGNUP_DOCUMENTS', problem: 'invalid' }]
    for (const documents of ['{', '[]', 'null', '"x"', { cgu: DOCUMENTS.cgu }, { privacy: DOCUMENTS.privacy }, { ...DOCUMENTS, cgv: DOCUMENTS.cgu }, { ...DOCUMENTS, autre: DOCUMENTS.cgu }]) {
      expect(refused(documents), JSON.stringify(documents)).toEqual(invalid)
    }
  })
  it('adresse HTTPS sans identifiants et version exigées', () => {
    const invalid = [{ variable: 'RMM_SIGNUP_DOCUMENTS', problem: 'invalid' }]
    for (const url of [undefined, '', 'conditions', 'http://exploitant.example.test/', 'javascript:alert(1)', 'https://u:p@exploitant.example.test/']) {
      expect(refused({ ...DOCUMENTS, cgu: { ...DOCUMENTS.cgu, url } }), String(url)).toEqual(invalid)
    }
    for (const version of [undefined, '', 3, 'a b', 'x'.repeat(65)]) expect(refused({ ...DOCUMENTS, privacy: { ...DOCUMENTS.privacy, version } }), String(version)).toEqual(invalid)
    expect(refused({ ...DOCUMENTS, cgu: 'https://exploitant.example.test/' })).toEqual(invalid)
    expect(refused({ ...DOCUMENTS, cgu: { ...DOCUMENTS.cgu, titre: 'CGU' } })).toEqual(invalid)
  })
})

describe('selon le mode d’exploitation', () => {
  const base = { DATABASE_URL: 'postgres://x', BETTER_AUTH_URL: 'https://console.example.test/', BETTER_AUTH_SECRET: 'x'.repeat(32) }
  const hosted = {
    RMM_SIGNUP_MODE: 'self-service',
    ALTCHA_HMAC_KEY: 'k'.repeat(32),
    NUXT_PUBLIC_LEGAL_BASE_URL: 'https://pages.example.test',
    RMM_LEGAL_VERSIONS: JSON.stringify({ cgu: '1', cgv: '1', privacy: '1', dpa: '1' }),
    RMM_SIGNUP_MAX_PER_IP_PER_DAY: '3',
    RMM_SIGNUP_MAX_PER_DAY: '50',
    RMM_SIGNUP_MAX_TRIAL_ORGS: '100',
  }
  const context = { hosted: true, production: true, smtp: true }

  it('auto-hébergé : un réglage manquant ou refusé n’arrête pas la console', () => {
    expect(loadConfig(base).openSignup).toMatchObject({ config: null })
    const broken = loadConfig({ ...base, ...SETTINGS, RMM_SIGNUP_MAX_ORGS: 'dix' })
    expect(broken.signup).toBeNull()
    expect(broken.openSignup?.problems).toEqual([{ variable: 'RMM_SIGNUP_MAX_ORGS', problem: 'invalid' }])
    expect(loadConfig({ ...base, ...SETTINGS }).openSignup?.config).toMatchObject({ maxOrgs: 7 })
  })
  it('auto-hébergé : la variable du mode hébergé arrête toujours la console, et dit où ouvrir', () => {
    expect(() => loadConfig({ ...base, ...SETTINGS, RMM_SIGNUP_MODE: 'self-service' })).toThrow(/RMM_HOSTING_MODE[\s\S]*Serveur/)
  })
  it('hébergé : pas de bouton, et les réglages de l’auto-hébergement y sont refusés une fois l’inscription ouverte', () => {
    // Le mode hébergé exige une facturation : valeurs factices.
    const billing = { STRIPE_SECRET_KEY: 'rk_test_factice', STRIPE_WEBHOOK_SECRET: 'factice-secret', RMM_BILLING_PLANS: JSON.stringify([{ name: 'standard', label: 'Standard', priceId: 'prix-standard', seatPriceId: 'prix-siege', trialDays: 14 }]) }
    expect(loadConfig({ ...base, ...SETTINGS, ...billing, RMM_HOSTING_MODE: 'hosted' }).openSignup).toBeNull()
    expect(loadSignupConfig(hosted, context)).toMatchObject({ maxTrialOrgs: 100 })
    expect(loadSignupConfig({ ...hosted, RMM_SIGNUP_MAX_ORGS: '', RMM_SIGNUP_DOCUMENTS: ' ' }, context)).toMatchObject({ maxTrialOrgs: 100 })
    for (const variable of ['RMM_SIGNUP_MAX_ORGS', 'RMM_SIGNUP_DOCUMENTS']) {
      expect(() => loadSignupConfig({ ...hosted, [variable]: SETTINGS[variable] }, context), variable).toThrow(variable)
      expect(loadSignupConfig({ [variable]: SETTINGS[variable] }, context), variable).toBeNull()
    }
  })
})

describe('plafond des courriels', () => {
  it('ne s’applique que tant que l’inscription est ouverte', async () => {
    const gate = vi.fn(async () => false)
    let open = false
    const guarded = publicMailWhile(async () => open, gate)
    expect(await guarded('a@b.example', 'reset')).toBe(true)
    expect(gate).not.toHaveBeenCalled()
    open = true
    expect(await guarded('a@b.example', 'reset')).toBe(false)
    expect(gate).toHaveBeenCalledWith('a@b.example', 'reset')
  })
})

describe('origine d’une organisation', () => {
  it('les deux inscriptions sont reconnues, sans se confondre', () => {
    const open = { rmm: { kind: 'client', origin: 'open_signup' } }
    const hosted = { rmm: { kind: 'client', origin: 'self_service' } }
    expect([isSignupOrganization(open), isSignupOrganization(JSON.stringify(open)), isSignupOrganization(hosted)]).toEqual([true, true, true])
    // L'entretien du mode hébergé ne pose un essai que sur les siennes.
    expect(isSelfServiceOrganization(open)).toBe(false)
    for (const value of [null, '{', {}, { rmm: { kind: 'client' } }, { rmm: { origin: 'autre' } }, { origin: 'open_signup' }]) expect(isSignupOrganization(value)).toBe(false)
  })
})

describe('courriel aux administrateurs de l’instance, à l’ouverture', () => {
  const BASE = 'https://console.example.test'
  const by = { actor: { userId: 'u1', email: 'ana@b.example' }, ip: '192.168.10.4' }
  const admin = (id: string, over: Record<string, unknown> = {}) => ({ id, email: `${id}@b.example`, name: id.toUpperCase(), role: 'admin', banned: false, banExpires: null, ...over })
  const notify = (rows: unknown[] | Error, over: { mailer?: Mailer; audit?: AuditSink; timeoutMs?: number } = {}) => {
    const mailer = createMemoryMailer()
    const audit = createMemoryAuditSink()
    const pool = { query: async () => (rows instanceof Error ? Promise.reject(rows) : { rows }) }
    const run = notifySignupOpened({ pool: pool as never, mailer: () => over.mailer ?? mailer, audit: over.audit ?? audit, baseUrl: BASE, timeoutMs: over.timeoutMs }, { by, name: 'Ana', email: 'ana@b.example', locale: 'fr' })
    return run.then((unnotified) => ({ unnotified, to: mailer.sent.map((m) => m.to), entries: audit.entries }))
  }
  const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {})

  it('en français et en anglais : qui a ouvert, où fermer, saisies échappées', () => {
    const [fr, en] = (['fr', 'en'] as const).map((locale) => signupOpenedMail(locale, 'bo@b.example', 'Bo <b>', 'Ana <i>', 'ana@b.example', `${BASE}/server`)) as [ReturnType<typeof signupOpenedMail>, ReturnType<typeof signupOpenedMail>]
    for (const mail of [fr, en]) {
      expect(mail.to).toBe('bo@b.example')
      expect(mail.subject).toContain('console.example.test')
      for (const shown of ['Bo <b>', 'Ana <i> (ana@b.example)', `${BASE}/server`]) expect(mail.text).toContain(shown)
      expect(mail.html).toContain(`href="${BASE}/server"`)
      expect(mail.html).toContain('Ana &lt;i&gt; (ana@b.example)')
      expect(mail.text + mail.html).not.toMatch(/\[\[\w+\]\]|\{\w+\}/)
    }
    expect(fr.subject).not.toBe(en.subject)
    expect([fr.html.includes('lang="fr"'), en.html.includes('lang="en"')]).toEqual([true, true])
  })
  it('un courriel par administrateur, sauf compte bloqué ; une entrée au journal', async () => {
    const { unnotified, to, entries } = await notify([admin('u1'), admin('u2', { role: 'user, admin' }), admin('u3', { banned: true }), admin('u4', { banned: true, banExpires: new Date(Date.now() - 1000) }), admin('u5', { role: 'administrateur' })])
    expect(unnotified).toEqual([])
    expect(to.sort()).toEqual(['u1@b.example', 'u2@b.example', 'u4@b.example'])
    expect(entries).toEqual([expect.objectContaining({ action: SIGNUP_NOTIFIED_ACTION, result: 'success', actor: by.actor, ip: by.ip, organizationId: null, details: { recipients: '3', sent: '3' } })])
  })
  it('un envoi échoue : les autres partent, l’échec est rendu, au journal de l’instance et au journal du serveur', async () => {
    const log = quiet()
    const reached: string[] = []
    const mailer: Mailer = { send: async ({ to }) => (to === 'u2@b.example' ? Promise.reject(new Error('refus du serveur')) : void reached.push(to)) }
    const { unnotified, entries } = await notify([admin('u1'), admin('u2'), admin('u3')], { mailer })
    expect(reached).toEqual(['u1@b.example', 'u3@b.example'])
    expect(unnotified).toEqual(['u2'])
    // Au journal, le compte et non son adresse.
    expect(entries.map((e) => [e.result, e.details])).toEqual([['failure', { recipients: '3', sent: '2', unsent: 'u2', error: 'SIGNUP_NOTICE_NOT_SENT' }]])
    expect(log).toHaveBeenCalled()
  })
  it('serveur de courriel muet : l’attente est bornée, l’envoi compté comme non confirmé', async () => {
    quiet()
    const { unnotified } = await notify([admin('u1')], { mailer: { send: () => new Promise(() => {}) }, timeoutMs: 5 })
    expect(unnotified).toEqual(['u1'])
  })
  it('liste des administrateurs illisible : le dit, sans lever', async () => {
    quiet()
    const { unnotified, entries } = await notify(new Error('panne simulée'))
    expect(unnotified).toBeNull()
    expect(entries.map((e) => [e.result, e.details])).toEqual([['failure', { sent: '0', error: 'SIGNUP_NOTICE_NOT_SENT' }]])
  })
  it('journal en panne : les courriels partent, et le journal du serveur le dit', async () => {
    const log = quiet()
    const { unnotified, to } = await notify([admin('u1')], { audit: { record: async () => Promise.reject(new Error('journal en panne')) } })
    expect([unnotified, to]).toEqual([[], ['u1@b.example']])
    expect(log.mock.calls.some((c) => c.includes(SIGNUP_NOTIFIED_ACTION))).toBe(true)
  })
})

describe('date d’activation du second facteur', () => {
  it('posée par le serveur à chaque activation, effacée au retrait', () => {
    const before = Date.now()
    const { twoFactorSince } = checkedUserWrite<{ twoFactorEnabled: boolean; twoFactorSince?: Date | null }>({ twoFactorEnabled: true })
    expect(twoFactorSince!.getTime()).toBeGreaterThanOrEqual(before)
    expect(twoFactorSince!.getTime()).toBeLessThanOrEqual(Date.now())
    expect(checkedUserWrite({ twoFactorEnabled: false })).toEqual({ twoFactorEnabled: false, twoFactorSince: null })
  })
  it('jamais reçue d’une requête, ni touchée par une autre écriture du compte', () => {
    for (const twoFactorSince of [new Date(0), '2020-01-01', null]) {
      expect(() => checkedUserWrite({ name: 'Ana', twoFactorSince })).toThrow()
      expect(() => checkedUserWrite({ twoFactorEnabled: true, twoFactorSince })).toThrow()
    }
    expect(checkedUserWrite({ name: 'Ana' })).toEqual({ name: 'Ana' })
    expect(checkedUserWrite({ role: 'admin' } as { name?: string })).toEqual({ role: 'admin' })
  })
})
