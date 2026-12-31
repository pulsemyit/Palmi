// Refus pendant une session de dépannage visuel d'un agent IA (#520) : le message commun aux écrans dit
// où la fermer (dans l'organisation où elle a été ouverte), puis de recommencer.
import { describe, expect, it } from 'vitest'

import { apiErrorKey } from '../../app/utils/api-errors'
import en from '../../i18n/locales/en.json'
import fr from '../../i18n/locales/fr.json'

describe('session de dépannage ouverte', () => {
  it.each([['fr', fr, 'recommencez', 'dans l’organisation où'], ['en', en, 'try again', 'in the organization where']] as const)('%s : nomme l’organisation, la page, le bouton et la suite', (_locale, messages, again, where) => {
    const message = apiErrorKey({ code: 'ai_session_open' }).split('.').reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], messages) as string
    expect(message).toContain(messages.nav.aiActions)
    expect(message).toContain(messages.aiActions.stop)
    expect(message).toContain(again)
    expect(message).toContain(where)
  })
})
