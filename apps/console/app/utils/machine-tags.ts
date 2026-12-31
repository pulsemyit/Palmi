// Étiquettes et note d'un appareil (#458) : bornes et règles de saisie de l'API (`PUT /machines/{id}/note`,
// `POST /machine-tags`), appliquées avant l'envoi pour le dire sous le champ.

export const MAX_TAG_CHARS = 40
export const MAX_TAGS_PER_MACHINE = 20
export const MAX_NOTE_CHARS = 500

/** Longueur comme la compte l'API : en caractères, un emoji simple pour un. */
export function charCount(text: string): number {
  return [...text].length
}

/** Forme comparée : l'API ne distingue pas la casse. */
export function tagKey(tag: string): string {
  return tag.trim().replace(/\s+/g, ' ').toLowerCase()
}

/** Étiquettes d'une saisie : séparées par une virgule, un point-virgule ou un saut de ligne. */
export function splitTags(text: string): string[] {
  return text
    .split(/[,;\n]/)
    .map((tag) => tag.trim().replace(/\s+/g, ' '))
    .filter(Boolean)
}

/** Ajoute des étiquettes à une liste, sans doublon ; la graphie déjà présente l'emporte. */
export function mergeTags(list: readonly string[], added: readonly string[]): string[] {
  const merged = new Map(list.map((tag) => [tagKey(tag), tag]))
  for (const tag of added) if (!merged.has(tagKey(tag))) merged.set(tagKey(tag), tag)
  return [...merged.values()]
}
