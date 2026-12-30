import type { ProfileMark } from './profile-mark'

/**
 * Attente des requêtes pendant le contrôle de la marque d'activation. La promesse ne se résout que si
 * l'instance est préparée : après un refus elle reste en suspens, car Nitro sert la requête quand un
 * crochet échoue. `refuse` arrête le processus.
 */
export function holdUntilPrepared(check: () => Promise<ProfileMark>, refuse: (error: unknown) => void): Promise<void> {
  return new Promise((resolve) => {
    check().then((mark) => {
      console.info(JSON.stringify({ profile: { name: mark.profile, revision: mark.revision, digest: mark.digest, preparedAt: mark.preparedAt } }))
      resolve()
    }, refuse)
  })
}
