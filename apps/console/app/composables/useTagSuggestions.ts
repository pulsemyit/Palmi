// Étiquettes déjà utilisées dans l'organisation (#458), proposées à la saisie : demandées à l'API au fil de
// la frappe (`GET /machine-tags?q=`), en page bornée. Un échec ne gêne pas la saisie : rien n'est proposé.
const SUGGESTION_LIMIT = 50

export function useTagSuggestions() {
  const api = useRmmClient()
  const suggestions = ref<string[]>([])
  let seq = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  async function fetchNow(text: string) {
    clearTimeout(timer)
    const mine = ++seq
    const q = text.trim()
    try {
      const { data } = await api.GET('/machine-tags', { params: { query: { ...(q ? { q } : {}), limit: SUGGESTION_LIMIT } } })
      if (mine === seq) suggestions.value = data?.items.map((tag) => tag.name) ?? []
    } catch {
      if (mine === seq) suggestions.value = []
    }
  }
  function suggest(text: string) {
    clearTimeout(timer)
    timer = setTimeout(() => void fetchNow(text), 200)
  }
  onBeforeUnmount(() => clearTimeout(timer))

  return { suggestions, suggest, fetchNow }
}
