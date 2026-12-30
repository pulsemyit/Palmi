// Nom de l'auteur d'une exécution : l'identifiant Better Auth, lu dans les membres de l'organisation ;
// « Vous » pour soi, « Tâche planifiée » pour le planificateur.
import { SCHEDULER_AUTHOR } from '~/utils/scheduled-tasks'

export async function useExecutionAuthor(): Promise<(id: string) => string> {
  const { t } = useI18n()
  const { user } = useConsole()
  const { data: members } = await useFetch<{ userId: string; name: string }[]>('/api/console/members', { key: 'console-members' })
  return (id: string) => {
    if (id === user.value?.id) return t('executions.history.you')
    if (id === SCHEDULER_AUTHOR) return t('scheduledTasks.author')
    return members.value?.find((m) => m.userId === id)?.name ?? id
  }
}
