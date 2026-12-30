// Adresse d'une invitation et mémoire du compteur d'envois (issue #501).
import { describe, expect, it } from 'vitest'

import { INVITATION_EMAIL_MAX, isInvitationEmail } from '../../server/lib/invitation-email'
import { createMailer } from '../../server/lib/mailer'
import { createRateLimiter } from '../../server/lib/rate-limit'

describe('adresse d’une invitation', () => {
  it.each(['ada@exemple.fr', "o'neil.ada+rmm@mail.exemple.fr", 'A_b-@x-1.example'])('acceptée : %s', (email) => {
    expect(isInvitationEmail(email)).toBe(true)
  })
  it.each(['', '@exemple.fr', 'ada', 'ada@exemple', '.ada@exemple.fr', 'a..b@exemple.fr', "ada'@exemple.fr", 'ada@-x.fr', 'a@b@exemple.fr', ' ada@exemple.fr', 'ada@exemple.fr\n', 'adá@exemple.fr'])('refusée : %j', (email) => {
    expect(isInvitationEmail(email)).toBe(false)
  })
  it('254 caractères au plus', () => {
    const of = (length: number) => `${'a'.repeat(length - '@exemple.fr'.length)}@exemple.fr`
    expect(isInvitationEmail(of(INVITATION_EMAIL_MAX))).toBe(true)
    expect(isInvitationEmail(of(INVITATION_EMAIL_MAX + 1))).toBe(false)
  })
})

describe('compteur', () => {
  it('une clé périmée quitte la mémoire au premier appel de la fenêtre suivante, les autres restent', () => {
    const limiter = createRateLimiter(2, 1000)
    limiter.hit('a', 0)
    limiter.hit('b', 900)
    expect(limiter.size()).toBe(2)
    limiter.hit('c', 1000)
    expect(limiter.size()).toBe(2)
    // « b » compte toujours : son second passage est le dernier permis.
    expect([limiter.hit('b', 1100), limiter.hit('b', 1200)]).toEqual([null, 1])
    limiter.hit('d', 5000)
    expect(limiter.size()).toBe(1)
  })
})

it('production sans SMTP : l’expéditeur dit qu’aucun courriel ne part', () => {
  expect(createMailer({ from: 'rmm@exemple.fr', smtp: null, production: true }).delivers).toBe(false)
  expect(createMailer({ from: 'rmm@exemple.fr', smtp: null, production: false }).delivers).toBeUndefined()
})
