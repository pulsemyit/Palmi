// Courriel à la personne dont une demande d'agent IA attend la validation (ADR 0022, issue #163).
//
// La demande naît dans rmm-server, qui ne sait rien de tout ceci : la console relève les demandes en attente dans
// `rmm.ai_action_request` et envoie. Une panne du courrier ou de la console ne peut donc ni bloquer ni retarder une
// demande. Chaque passage :
// 1. groupes (organisation, personne, agent IA) qui ont une demande non signalée depuis au moins SETTLE_SECONDS : les
//    demandes rapprochées partent dans le même courriel ;
// 2. serveur de courriel vérifié avant toute réservation : en panne, rien n'est réservé et tout est repris plus tard ;
// 3. par groupe, tout est relu juste avant l'envoi : demandes toujours en attente, réglages de l'organisation, personne
//    toujours membre avec le droit de valider ;
// 4. demandes réservées sous le plafond (clé primaire de `aiActionNotice`), PUIS courriel. Un arrêt brutal entre les
//    deux perd le courriel, il ne le double jamais ; la demande reste visible dans la console. Un arrêt normal attend.
// Plusieurs répliques peuvent passer en même temps : la réservation les départage. Aucune connexion à la base n'est gardée
// pendant un envoi, ni pendant qu'une autre est demandée.
//
// Deux rôles PostgreSQL (ADR 0031) : `authPool` ne lit que `auth`, `dataPool` ne lit que `rmm`, sans jointure.
import { randomUUID } from 'node:crypto'

import type { Pool } from 'pg'

import { canDecideAiAction } from '../../../shared/access'
import { pendingAccountRequirements, type RequirementFields } from '../../../shared/account-requirements'
import type { AuditSink } from '../audit'
import { isBanned } from '../auth'
import type { ConsoleConfig } from '../config'
import { aiActionPendingMail, type AiActionMailItem, type MailLocale } from '../mail-templates'
import type { Mailer } from '../mailer'
import { presenceProbe } from '../rmm-schema'
import { within } from '../within'
import { AI_ACTION_NOTICE_TABLE } from './schema'

export const AI_ACTION_NOTIFIED_ACTION = 'ai_action.notified'

/** Intervalle entre deux passages (server/plugins/ai-action-mail.ts). Avec SETTLE_SECONDS, bien sous la minute. */
export const PASS_PERIOD_MS = 10_000
/** Attente après la première demande d'un groupe, pour y joindre les suivantes. */
export const SETTLE_SECONDS = 15
/** Courriels par personne sur une heure glissante, toutes organisations confondues. */
export const MAX_MAILS_PER_HOUR = 10
/** Courriels par passage : le reste part au suivant. */
const MAX_MAILS_PER_PASS = 50
const VERIFY_TIMEOUT_MS = 10_000
const SEND_TIMEOUT_MS = 20_000
/** Pause après une panne du serveur de courriel. */
const OUTAGE_PAUSE_MS = 30_000
/** Pause d'une personne dont l'adresse est refusée temporairement (réponse 4xx). */
const DEFERRED_PAUSE_MS = 60_000
/** Une demande vit 15 minutes (REQUEST_TTL, crates/server-core/src/repo/ai_actions.rs) : au-delà, inutile de l'exclure. */
const NOTIFIED_WINDOW = '20 minutes'

/** Verrou consultatif de la réservation. */
const NOTIFIER_LOCK_KEY = 0x726d_616d // « rmam »

export interface AiActionNotifierDeps {
  authPool: Pool
  dataPool: Pool
  mailer: Mailer
  audit: AuditSink
  /** URL publique de la console (`BETTER_AUTH_URL`). */
  baseUrl: string
  isClosed: (organizationId: string) => Promise<boolean>
  settleSeconds?: number
  sendTimeoutMs?: number
}

/** Un serveur de courriel, et pas de profil certifié (ADR 0049) : les agents IA et la route du réglage en sont exclus. */
export function aiActionMailRuns(config: Pick<ConsoleConfig, 'smtp' | 'profile'>): boolean {
  return config.smtp !== null && !config.profile
}

interface Group {
  organizationId: string
  userId: string
  clientId: string
}

/**
 * Demande en attente que l'organisation laisse encore valider, aux conditions de rmm-server (routes/ai_actions.rs) :
 * « Scripts » pour toute demande (capacité RunCommands), et « Prise en main » pour un dépannage visuel (RemoteControl).
 * Sans ligne dans `org_features`, tout est activé (ADR 0026).
 */
const OPEN_REQUESTS = `from rmm.ai_action_request r
  join rmm.org_ai_access a on a.org_id = r.organization_id
  left join rmm.org_features f on f.organization_id = r.organization_id
 where r.status = 'pending' and r.expires_at > now()
   and a.enabled and a.actions_enabled and coalesce(f.scripts, true)
   and (r.kind <> 'desktop_session' or (a.desktop_enabled and coalesce(f.remote_control, true)))`

export function createAiActionNotifier(deps: AiActionNotifierDeps) {
  const present = presenceProbe(deps.dataPool, 'rmm.ai_action_request')
  const settle = deps.settleSeconds ?? SETTLE_SECONDS
  const deferred = new Map<string, number>()
  let downUntil = 0
  let stopping = false
  let running: Promise<number> = Promise.resolve(0)

  async function notifiedIds(): Promise<string[]> {
    const res = await deps.authPool.query<{ id: string }>(`select "id" from "${AI_ACTION_NOTICE_TABLE}" where "createdAt" > now() - interval '${NOTIFIED_WINDOW}'`)
    return res.rows.map((r) => r.id)
  }

  async function readyGroups(subscribers: string[]): Promise<Group[]> {
    const res = await deps.dataPool.query<Group>(
      `select r.organization_id as "organizationId", r.requested_by as "userId", r.client_id as "clientId" ${OPEN_REQUESTS}
          and r.requested_by = any($1::text[]) and r.id::text <> all($2::text[])
        group by 1, 2, 3
       having min(r.created_at) <= now() - make_interval(secs => $3)
        order by min(r.created_at)`,
      [subscribers, await notifiedIds(), settle],
    )
    return res.rows
  }

  /** Adresse et langue, si la personne peut encore trancher dans cette organisation ; sinon `null`. */
  async function recipientOf({ organizationId, userId }: Group): Promise<{ email: string; locale: MailLocale } | null> {
    const res = await deps.authPool.query<{ email: string; locale: string | null; role: string; banned: boolean | null; banExpires: Date | null } & RequirementFields>(
      `select u."email", u."aiActionMail" as "locale", m."role", u."banned", u."banExpires",
              u."passwordChangeRequired", u."twoFactorRequired", u."twoFactorEnabled"
         from "member" m join "user" u on u."id" = m."userId"
        where m."organizationId" = $1 and m."userId" = $2 and m."disabledAt" is null and u."emailVerified" is true`,
      [organizationId, userId],
    )
    const person = res.rows[0]
    if (!person || (person.locale !== 'fr' && person.locale !== 'en')) return null
    if (!canDecideAiAction(person.role) || isBanned(person) || pendingAccountRequirements(person).length > 0) return null
    if (await deps.isClosed(organizationId)) return null
    return { email: person.email, locale: person.locale }
  }

  /**
   * Réserve les demandes, sous le plafond de la personne : rien au-delà, ni celles qu'un autre passage a déjà prises.
   * Courte transaction sur UNE connexion, rendue avant l'envoi ; le verrou rend le plafond exact entre les répliques.
   */
  async function claim(group: Group, mailId: string, ids: string[]): Promise<Set<string>> {
    const client = await deps.authPool.connect()
    let failure: Error | undefined
    try {
      await client.query('begin')
      await client.query('select pg_advisory_xact_lock($1)', [NOTIFIER_LOCK_KEY])
      // Arrêt demandé pendant les lectures ou l'attente du verrou : plus rien n'est réservé.
      if (stopping) {
        await client.query('rollback')
        return new Set()
      }
      const res = await client.query<{ id: string }>(
        `insert into "${AI_ACTION_NOTICE_TABLE}" ("id", "userId", "organizationId", "mailId", "createdAt")
         select x, $2, $3, $4, now() from unnest($1::text[]) x
          where (select count(distinct "mailId") from "${AI_ACTION_NOTICE_TABLE}" where "userId" = $2 and "createdAt" > now() - interval '1 hour') < $5
         on conflict ("id") do nothing returning "id"`,
        [ids, group.userId, group.organizationId, mailId, MAX_MAILS_PER_HOUR],
      )
      await client.query('commit')
      return new Set(res.rows.map((r) => r.id))
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error))
      throw error
    } finally {
      // En échec, la connexion est fermée : PostgreSQL annule la transaction.
      client.release(failure)
    }
  }

  async function trace(group: Group, mailId: string, items: AiActionMailItem[], error: string | null): Promise<void> {
    for (const { id } of items) {
      try {
        await deps.audit.record({
          occurredAt: new Date().toISOString(),
          action: AI_ACTION_NOTIFIED_ACTION,
          result: error ? 'failure' : 'success',
          actor: { userId: null, email: null, kind: 'system', system: 'ai-action-mail' },
          organizationId: group.organizationId,
          target: { type: 'ai_action_request', id },
          ip: null,
          details: { channel: 'email', recipient: group.userId, mailId, requests: String(items.length), ...(error ? { error } : {}) },
        })
      } catch (failure) {
        console.error('[audit] écriture impossible', AI_ACTION_NOTIFIED_ACTION, id, failure)
      }
    }
  }

  async function mailReachable(): Promise<boolean> {
    try {
      await within(VERIFY_TIMEOUT_MS, deps.mailer.verify?.() ?? Promise.resolve())
      return true
    } catch (error) {
      downUntil = Date.now() + OUTAGE_PAUSE_MS
      console.error('[actions IA] serveur de courriel injoignable : demandes signalées à son retour', error)
      return false
    }
  }

  /** Vrai si un courriel est parti. `reachable` : vérifie le serveur de courriel, une fois par passage. */
  async function notify(group: Group, reachable: () => Promise<boolean>): Promise<boolean> {
    if ((deferred.get(group.userId) ?? 0) > Date.now()) return false
    // Serveur vérifié d'abord : la vérification peut durer, et la personne être retirée pendant ce temps.
    if (!(await reachable())) return false
    const to = await recipientOf(group)
    if (!to || stopping) return false
    const open = await deps.dataPool.query<AiActionMailItem>(
      `select r.id, r.kind, cardinality(r.machine_ids) as "machines", r.expires_at as "expiresAt" ${OPEN_REQUESTS}
          and r.organization_id = $1 and r.requested_by = $2 and r.client_id = $3
        order by r.expires_at, r.id`,
      [group.organizationId, group.userId, group.clientId],
    )
    const client = await deps.authPool.query<{ name: string | null }>(`select "name" from "oauthClient" where "clientId" = $1`, [group.clientId])
    const mailId = randomUUID()
    const mine = await claim(group, mailId, open.rows.map((r) => r.id))
    const items = open.rows.filter((r) => mine.has(r.id))
    if (items.length === 0) return false
    try {
      await within(deps.sendTimeoutMs ?? SEND_TIMEOUT_MS, deps.mailer.send(aiActionPendingMail(to.locale, to.email, client.rows[0]?.name, items, { baseUrl: deps.baseUrl, organizationId: group.organizationId })))
    } catch (error) {
      console.error('[actions IA] courriel non envoyé', mailId, error)
      const code = (error as { responseCode?: unknown } | null)?.responseCode
      if (typeof code === 'number' && code >= 400 && code < 500) {
        // Refus temporaire et explicite : le message n'a pas été accepté, il peut repartir sans doublon.
        deferred.set(group.userId, Date.now() + DEFERRED_PAUSE_MS)
        await deps.authPool.query(`delete from "${AI_ACTION_NOTICE_TABLE}" where "mailId" = $1`, [mailId])
        return false
      }
      // Refus définitif, ou issue inconnue (coupure, délai) : ne pas renvoyer, le message est peut-être parti. Sans
      // réponse du serveur, le passage s'arrête : les autres demandes ne sont pas réservées pour rien.
      if (typeof code !== 'number') downUntil = Date.now() + OUTAGE_PAUSE_MS
      await trace(group, mailId, items, 'MAIL_NOT_SENT')
      return false
    }
    deferred.delete(group.userId)
    await trace(group, mailId, items, null)
    return true
  }

  async function run(): Promise<number> {
    if (stopping || Date.now() < downUntil || !(await present())) return 0
    const subscribers = (await deps.authPool.query<{ id: string }>(`select "id" from "user" where "aiActionMail" is not null`)).rows.map((r) => r.id)
    if (subscribers.length === 0) return 0
    let sent = 0
    let reachable: Promise<boolean> | undefined
    for (const group of await readyGroups(subscribers)) {
      if (stopping || sent >= MAX_MAILS_PER_PASS || Date.now() < downUntil) break
      try {
        if (await notify(group, () => (reachable ??= mailReachable()))) sent += 1
      } catch (error) {
        // Un groupe en échec ne prive pas les autres de leur courriel.
        console.error('[actions IA] demande non signalée', group.organizationId, error)
      }
    }
    return sent
  }

  /** Un passage ; rend le nombre de courriels partis. */
  function pass(): Promise<number> {
    running = run()
    return running
  }

  /** Arrêt de la console : plus aucune réservation, et fin du courriel en cours, trace comprise. */
  async function stop(): Promise<void> {
    stopping = true
    await running.catch((error: unknown) => console.error('[actions IA] passage en échec pendant l’arrêt', error))
  }

  return { pass, stop }
}
