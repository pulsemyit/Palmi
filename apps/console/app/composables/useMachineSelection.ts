// Appareils choisis d'un formulaire d'envoi (déploiement, campagne, lancement d'un script), reçus par leurs
// identifiants. Comme pour les tâches planifiées (#464), un appareil que la console n'a pas pu lire reste
// visé tant que la personne ne le retire pas : un choix ne se perd pas en silence (#489).
import { computed, ref, watch } from 'vue'

import { type Machine, useMachines } from '~/composables/useMachines'

export function useMachineSelection() {
  const { machines: known, gone, resolve } = useMachines()
  const selected = ref<Machine[]>([])
  /** Demandés et pas encore lus. */
  const waiting = ref<string[]>([])
  const goneCount = ref(0)
  const readOnce = ref(false)
  let seq = 0

  async function read(): Promise<void> {
    const mine = ++seq
    await resolve(waiting.value)
    if (mine !== seq) return
    // Un appareil choisi pendant la lecture reste choisi.
    const found = waiting.value.map((id) => known.value[id]).filter((m): m is Machine => !!m && !selected.value.some((s) => s.id === m.id))
    selected.value = [...found, ...selected.value]
    goneCount.value += waiting.value.filter((id) => gone.value.includes(id)).length
    waiting.value = waiting.value.filter((id) => !known.value[id] && !gone.value.includes(id))
    readOnce.value = true
  }

  async function load(ids: string[]): Promise<void> {
    if (!ids.length) return
    selected.value = []
    waiting.value = [...ids]
    goneCount.value = 0
    readOnce.value = false
    await read()
  }

  /** Première lecture en cours : rien de ces appareils n'est encore affiché, l'envoi attend. */
  const loading = computed(() => !readOnce.value && waiting.value.length > 0)
  // Coché puis décoché dans la liste : l'appareil n'est plus demandé. `sync` : avant tout autre changement
  // de `waiting`, sans quoi un rechargement (`load`) serait défait après coup.
  watch(
    selected,
    (now, before) => {
      const unchecked = new Set(before.filter((b) => !now.some((n) => n.id === b.id)).map((m) => m.id))
      if (unchecked.size) waiting.value = waiting.value.filter((id) => !unchecked.has(id))
    },
    { flush: 'sync' },
  )

  const unread = computed(() => (readOnce.value ? waiting.value.filter((id) => !selected.value.some((s) => s.id === id)) : []))
  const machineIds = computed(() => [...new Set([...waiting.value, ...selected.value.map((m) => m.id)])])
  function forget(id: string) {
    waiting.value = waiting.value.filter((w) => w !== id)
  }

  return { selected, unread, goneCount, loading, machineIds, load, retry: read, forget }
}
