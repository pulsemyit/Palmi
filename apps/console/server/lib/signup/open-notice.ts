// Courriel à tous les administrateurs de l'instance quand l'un d'eux ouvre l'inscription libre (ADR 0046 § 5,
// décision c_ixzy96), celui qui ouvre compris : une ouverture faite depuis un compte volé se voit aussitôt.
//
// Part APRÈS l'ouverture, qu'il ne retient ni n'annule. Un envoi manqué est rendu à l'appelant, qui le garde pour l'écran
// (keepUnnotified), inscrit au journal de l'instance et dit au journal du serveur.
import type { Pool } from 'pg'

import { isInstanceAdmin } from '../../../shared/access'
import type { AuditSink } from '../audit'
import { isBanned } from '../auth'
import { signupOpenedMail, type MailLocale } from '../mail-templates'
import type { Mailer } from '../mailer'
import type { SignupSettingActor } from './state'

export const SIGNUP_NOTIFIED_ACTION = 'instance.signup.notified'

/** Attente au plus d'un envoi : la réponse au bouton en dépend. Au-delà, il est compté comme manqué. */
const SEND_TIMEOUT_MS = 15_000

export interface SignupNoticeDeps {
  pool: Pick<Pool, 'query'>
  audit: AuditSink
  mailer: () => Mailer
  baseUrl: string
  timeoutMs?: number
}

export interface SignupOpening {
  by: SignupSettingActor
  /** Nom et adresse de la personne qui ouvre. */
  name: string
  email: string
  /** Langue de sa console : celle des autres administrateurs n'est pas connue du serveur. */
  locale: MailLocale
}

interface Recipient {
  id: string
  email: string
  name: string
}

/** Administrateurs de l'instance dont le compte n'est pas bloqué. */
async function recipientsOf(pool: Pick<Pool, 'query'>): Promise<Recipient[]> {
  const res = await pool.query<Recipient & { role: string | null; banned: boolean | null; banExpires: Date | null }>(
    `select "id", "email", "name", "role", "banned", "banExpires" from "user" where "role" like '%admin%'`,
  )
  return res.rows.filter((user) => isInstanceAdmin(user) && !isBanned(user))
}

/** Adresses des comptes `ids` qui sont encore des administrateurs à prévenir. */
export async function administratorEmails(pool: Pick<Pool, 'query'>, ids: string[]): Promise<string[]> {
  if (!ids.length) return []
  return (await recipientsOf(pool)).filter((user) => ids.includes(user.id)).map((user) => user.email)
}

async function within(ms: number, sending: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`envoi non confirmé après ${ms} ms`)), ms)
  })
  try {
    await Promise.race([sending, late])
  } finally {
    clearTimeout(timer)
  }
}

/** Rend les comptes non prévenus, `null` si leur liste est illisible. Ne lève jamais : l'inscription est déjà ouverte. */
export async function notifySignupOpened(deps: SignupNoticeDeps, opening: SignupOpening): Promise<string[] | null> {
  let recipients: Recipient[] | null = null
  try {
    recipients = await recipientsOf(deps.pool)
  } catch (error) {
    console.error('[inscription] ouverte, mais liste des administrateurs illisible : aucun n’est prévenu', error)
  }
  const missed: Recipient[] = []
  await Promise.all(
    (recipients ?? []).map(async (to) => {
      try {
        await within(deps.timeoutMs ?? SEND_TIMEOUT_MS, deps.mailer().send(signupOpenedMail(opening.locale, to.email, to.name, opening.name, opening.email, `${deps.baseUrl}/server`)))
      } catch (error) {
        console.error('[inscription] ouverte, mais administrateur non prévenu', to.id, error)
        missed.push(to)
      }
    }),
  )
  const failed = !recipients || missed.length > 0
  try {
    await deps.audit.record({
      occurredAt: new Date().toISOString(),
      action: SIGNUP_NOTIFIED_ACTION,
      result: failed ? 'failure' : 'success',
      actor: opening.by.actor,
      organizationId: null,
      target: { type: 'instance', id: 'signup' },
      ip: opening.by.ip,
      details: {
        ...(recipients ? { recipients: String(recipients.length) } : {}),
        sent: String((recipients?.length ?? 0) - missed.length),
        ...(missed.length ? { unsent: missed.map((to) => to.id).join(', ') } : {}),
        ...(failed ? { error: 'SIGNUP_NOTICE_NOT_SENT' } : {}),
        ...opening.by.details,
      },
    })
  } catch (error) {
    console.error('[audit] écriture impossible', SIGNUP_NOTIFIED_ACTION, error)
  }
  return recipients && missed.map((to) => to.id)
}
