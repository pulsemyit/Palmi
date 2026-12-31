/** Retour d'une page de détail vers sa liste : avec ses filtres et sa page si on en vient. */
export function backToList(previous: unknown, list: string): string {
  return typeof previous === 'string' && (previous === list || previous.startsWith(`${list}?`)) ? previous : list
}
