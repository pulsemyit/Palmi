// Noms des machines d'une exécution : les résultats ne portent que `machine_id`, le nom d'hôte est lu
// une fois par machine (`GET /machines/{id}`) et gardé pour l'écran.
import type { Schemas } from '@rmm/api-client'
import { ref } from 'vue'

import { errorCode, useRmmClient } from '~/utils/rmm-client'

export type Machine = Schemas['MachineDto']

export function useMachines() {
  const client = useRmmClient()
  const machines = ref<Record<string, Machine>>({})
  const missing = ref<string[]>([])
  /** Parmi `missing`, les appareils qui ne sont plus dans le parc : ce n'est pas une erreur de lecture. */
  const gone = ref<string[]>([])

  async function resolve(ids: string[]): Promise<void> {
    const wanted = [...new Set(ids)].filter((id) => !machines.value[id])
    await Promise.all(
      wanted.map(async (id) => {
        try {
          const { data, error } = await client.GET('/machines/{id}', { params: { path: { id } } })
          if (data) {
            machines.value = { ...machines.value, [id]: data }
            missing.value = missing.value.filter((m) => m !== id)
            return
          }
          if (errorCode(error) === 'not_found' && !gone.value.includes(id)) gone.value = [...gone.value, id]
          if (!missing.value.includes(id)) missing.value = [...missing.value, id]
        } catch {
          // API injoignable : la machine reste affichée par son identifiant court.
          if (!missing.value.includes(id)) missing.value = [...missing.value, id]
        }
      }),
    )
  }

  function remember(list: Machine[]) {
    const next = { ...machines.value }
    for (const m of list) next[m.id] = m
    machines.value = next
  }

  function nameOf(id: string): string {
    return machines.value[id]?.hostname ?? id.slice(0, 8)
  }

  return { machines, missing, gone, resolve, remember, nameOf }
}
