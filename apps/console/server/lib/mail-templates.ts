// Courriels de la console, en français et en anglais ; la mise en page vient des gabarits Maizzle
// (apps/console/emails, compilés dans server/lib/email/compiled.generated.ts). La langue suit celle de
// la console (cookie `rmm_locale`), puis l'en-tête Accept-Language, puis le français.

import en from '../../i18n/locales/en.json'
import fr from '../../i18n/locales/fr.json'
import { brandMarkUrl } from './email/brand-mark'
import { fillEmail } from './email/templates'
import type { MailMessage } from './mailer'

export type MailLocale = 'fr' | 'en'

export const LOCALE_COOKIE = 'rmm_locale'

export function localeFromHeaders(headers: Headers | undefined | null): MailLocale {
  if (!headers) return 'fr'
  const cookie = headers.get('cookie') ?? ''
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE}=([a-z]{2})`))
  if (match?.[1] === 'en' || match?.[1] === 'fr') return match[1]
  const accept = headers.get('accept-language')?.toLowerCase() ?? ''
  const first = accept.split(',')[0]?.trim() ?? ''
  return first.startsWith('en') ? 'en' : 'fr'
}

// Les textes sont ceux de la console (i18n/locales/<langue>.json, bloc `emails`, et `roles`) : mêmes
// fichiers, mêmes paramètres `{x}`, sans charger vue-i18n côté serveur.

type Messages = typeof fr

const MESSAGES: Record<MailLocale, Messages> = { fr, en }

/** Paramètres `{x}` d'un message et littéraux vue-i18n `{'@'}`. */
function fmt(message: string, params: Record<string, string> = {}): string {
  return message.replace(/\{'([^']*)'\}|\{(\w+)\}/g, (_, literal: string | undefined, key: string | undefined) => literal ?? params[key ?? ''] ?? '')
}

/**
 * Jetons communs à tous les courriels (marque, pied de page, lien en clair). Le lien est construit sur
 * l'URL de base de l'installation (`BETTER_AUTH_URL`, auth.ts) : son origine sert aussi au signe.
 */
function commonVars(locale: MailLocale, url: string): Record<string, string> {
  const m = MESSAGES[locale]
  const origin = new URL(url).origin
  return {
    lang: locale,
    appName: m.app.name,
    brandMarkUrl: brandMarkUrl(origin),
    fallback: m.emails.fallback,
    footer: fmt(m.emails.footer, { app: m.app.name }),
    consoleUrl: origin,
    consoleHost: new URL(origin).host,
    actionUrl: url,
  }
}

function text(lines: string[], action: { label: string; url: string }, after: string[]): string {
  return [...lines, '', `${action.label} : ${action.url}`, '', ...after].join('\n')
}

export function resetPasswordMail(locale: MailLocale, to: string, name: string, url: string): MailMessage {
  const e = MESSAGES[locale].emails
  const r = e.reset
  const greeting = fmt(e.greeting, { name })
  return {
    to,
    subject: r.subject,
    text: text([greeting, r.intro], { label: r.action, url }, [r.validity, r.ignore]),
    html: fillEmail('reset-password', { ...commonVars(locale, url), ...r, greeting }),
  }
}

export function verifyEmailMail(locale: MailLocale, to: string, name: string, url: string): MailMessage {
  const e = MESSAGES[locale].emails
  const v = e.verify
  const greeting = fmt(e.greeting, { name })
  return {
    to,
    subject: v.subject,
    text: text([greeting, v.intro], { label: v.action, url }, [v.ignore]),
    html: fillEmail('verify-email', { ...commonVars(locale, url), ...v, greeting }),
  }
}

/** Inscription libre : lien pour choisir son mot de passe. Rien de saisi par la personne qui l'a demandé n'y figure. */
export function signupMail(locale: MailLocale, to: string, url: string): MailMessage {
  return addressMail(locale, to, url, MESSAGES[locale].emails.signup)
}

/** Inscription libre demandée pour une adresse qui a déjà un compte. `url` : la page de connexion. */
export function signupExistingMail(locale: MailLocale, to: string, url: string): MailMessage {
  return addressMail(locale, to, url, MESSAGES[locale].emails.signupExisting)
}

/**
 * Inscription libre ouverte (ADR 0046) : prévient un administrateur de l'instance, celui qui ouvre compris.
 * `url` : l'écran « Serveur », où elle se ferme.
 */
export function signupOpenedMail(locale: MailLocale, to: string, name: string, actorName: string, actorEmail: string, url: string): MailMessage {
  const e = MESSAGES[locale].emails
  const m = e.signupOpened
  const params = { actor: `${actorName} (${actorEmail})`, host: new URL(url).host }
  const greeting = fmt(e.greeting, { name })
  const intro = fmt(m.intro, params)
  return {
    to,
    subject: fmt(m.subject, params),
    text: text([greeting, intro, m.next], { label: m.action, url }, [m.unexpected]),
    html: fillEmail('account-notice', { ...commonVars(locale, url), ...m, greeting, intro }),
  }
}

/** Courriel à une adresse dont le nom n'est pas connu, sur le gabarit de la vérification d'adresse. */
function addressMail(locale: MailLocale, to: string, url: string, m: Messages['emails']['signup']): MailMessage {
  const greeting = MESSAGES[locale].emails.hello
  return {
    to,
    subject: m.subject,
    text: text([greeting, m.intro], { label: m.action, url }, [m.ignore]),
    html: fillEmail('verify-email', { ...commonVars(locale, url), ...m, greeting }),
  }
}

export function invitationMail(locale: MailLocale, to: string, inviter: string, organization: string, role: string, url: string): MailMessage {
  const m = MESSAGES[locale]
  const i = m.emails.invite
  const roleLabel = (m.roles as Record<string, string>)[role] ?? role
  const intro = fmt(i.intro, { inviter })
  return {
    to,
    subject: fmt(i.subject, { organization }),
    text: text([intro, `${i.organization} : ${organization} (${roleLabel})`], { label: i.action, url }, [i.validity]),
    html: fillEmail('invitation', {
      ...commonVars(locale, url),
      preheader: i.preheader,
      eyebrow: i.eyebrow,
      title: fmt(i.title, { organization }),
      intro,
      organizationLabel: i.organization,
      organization,
      role: roleLabel,
      action: i.action,
      validity: i.validity,
    }),
  }
}

/** Action d'un administrateur de l'organisation sur le compte (issue #315, server/lib/member-admin.ts). */
export type AccountNoticeKind = 'disabled' | 'enabled' | 'twoFactorRequired' | 'twoFactorReset' | 'passwordChangeRequired'

/**
 * Prévient la personne visée d'une action d'administration sur son compte. `url` : la page de connexion,
 * construite sur l'URL de base de l'installation (`BETTER_AUTH_URL`), jamais en dur.
 */
export function accountNoticeMail(locale: MailLocale, kind: AccountNoticeKind, to: string, name: string, organization: string, actor: string, url: string): MailMessage {
  const e = MESSAGES[locale].emails
  const a = e.account
  const notice = a[kind]
  const greeting = fmt(e.greeting, { name })
  const by = fmt(a.by, { actor, organization })
  const intro = fmt(notice.intro, { by, organization })
  const unexpected = fmt(a.unexpected, { organization })
  return {
    to,
    subject: fmt(notice.subject, { organization }),
    text: text([greeting, intro, notice.next], { label: a.action, url }, [unexpected]),
    html: fillEmail('account-notice', {
      ...commonVars(locale, url),
      preheader: notice.preheader,
      eyebrow: notice.eyebrow,
      title: notice.title,
      greeting,
      intro,
      next: notice.next,
      action: a.action,
      unexpected,
    }),
  }
}

/** Demande signalée par courriel : rien d'autre de la demande n'est lu ni transmis (issue #163). */
export interface AiActionMailItem {
  id: string
  kind: 'execution' | 'desktop_session'
  machines: number
  expiresAt: Date
}

const AGENT_NAME_MAX = 60

/**
 * Nom d'un agent IA pour un courriel : saisie libre de l'application à son inscription, donc une donnée. Lettres,
 * chiffres et ponctuation courante seulement (ni guillemet, ni saut de ligne, ni caractère invisible), 60 caractères au
 * plus, et aucun point devant une lettre : un logiciel de messagerie ferait d'« exemple.com » un lien.
 */
export function agentMailName(raw: string | null | undefined): string {
  const clean = (raw ?? '')
    .normalize('NFKC')
    .replace(/[^\p{L}\p{M}\p{N} ().'’&+_-]/gu, ' ')
    .replace(/\.(?=\p{L})/gu, ' ')
    .replace(/ +/g, ' ')
    .trim()
  const chars = [...clean]
  return chars.length > AGENT_NAME_MAX ? `${chars.slice(0, AGENT_NAME_MAX - 1).join('').trimEnd()}…` : clean
}

/**
 * Une ou plusieurs demandes d'un même agent IA attendent la validation de la personne (issue #163). Seulement le nom de
 * l'agent, le type, le nombre d'appareils et l'échéance ; le lien ouvre la première demande à expirer et ne valide rien.
 * `items` : au moins une demande, la première à expirer en tête.
 */
export function aiActionPendingMail(locale: MailLocale, to: string, agentName: string | null | undefined, items: readonly AiActionMailItem[], link: { baseUrl: string; organizationId: string }, now = Date.now()): MailMessage {
  const e = MESSAGES[locale].emails
  const m = e.aiAction
  const first = items[0]
  if (!first) throw new Error('courriel sans demande')
  const several = items.length > 1
  const url = `${link.baseUrl}/ai-actions/${encodeURIComponent(first.id)}?org=${encodeURIComponent(link.organizationId)}`
  const requests = items.map((item) => fmt(m.kind[item.kind], { count: String(item.machines) })).join(' ; ')
  const params = {
    agent: agentMailName(agentName) || m.unnamed,
    count: String(items.length),
    requests,
    time: first.expiresAt.toISOString().slice(11, 16),
    minutes: String(Math.max(1, Math.floor((first.expiresAt.getTime() - now) / 60_000))),
  }
  const intro = fmt(several ? m.introSeveral : m.intro, params)
  const next = fmt(several ? m.nextSeveral : m.next, params)
  const subject = fmt(several ? m.subjectSeveral : m.subject, params)
  return {
    to,
    subject,
    text: text([e.hello, intro, next], { label: m.action, url }, [m.note]),
    html: fillEmail('account-notice', { ...commonVars(locale, url), preheader: m.preheader, eyebrow: m.eyebrow, title: subject, greeting: e.hello, intro, next, action: m.action, unexpected: m.note }),
  }
}
