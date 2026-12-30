// Courriel d'une demande d'agent IA en attente (ADR 0022, issue #163) : données dans le schéma `auth`, créées par la
// migration de Better Auth. Additive : une colonne facultative de `user` et une table. Une version antérieure de la
// console ignore la première, et sa purge vide la seconde avec le compte ou l'organisation (colonnes `userId` et
// `organizationId`).
//
// `user.aiActionMail` : langue des courriels (`fr` ou `en`), vide = désactivé, valeur par défaut. La langue est celle de
// la console au moment de l'activation : une tâche de fond n'a ni cookie ni en-tête pour la connaître. Ni lisible ni
// modifiable par l'API de Better Auth ; la route de la personne est setting.ts.
//
// `aiActionNotice` : une ligne par demande signalée, dont l'identifiant EST celui de la demande. Sa clé primaire
// garantit un seul courriel par demande, même entre deux répliques ou après un redémarrage. Sort `expired` (24 heures).
import type { BetterAuthPlugin } from 'better-auth'

export const AI_ACTION_NOTICE_TABLE = 'aiActionNotice'

export function aiActionMailSchemaPlugin(): BetterAuthPlugin {
  return {
    id: 'rmm-ai-action-mail-schema',
    schema: {
      user: { fields: { aiActionMail: { type: 'string', required: false, input: false, returned: false } } },
      [AI_ACTION_NOTICE_TABLE]: {
        fields: {
          userId: { type: 'string', required: true },
          organizationId: { type: 'string', required: true },
          /** Courriel qui signale la demande : plusieurs demandes rapprochées partagent le même. */
          mailId: { type: 'string', required: true },
          createdAt: { type: 'date', required: true },
        },
      },
    },
  }
}
