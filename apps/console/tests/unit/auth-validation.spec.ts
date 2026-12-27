// Validation des écrans d'authentification (#125, arbitrage du 9 décembre 2026) : clés i18n des messages
// affichés sous les champs, et chaque écran en `novalidate` avec ses messages de champ.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { codeProblem, confirmProblem, emailProblem, personNameProblem, newPasswordProblem, passwordProblem } from '../../app/utils/auth-validation'
import en from '../../i18n/locales/en.json'
import fr from '../../i18n/locales/fr.json'
import { PERSON_NAME_MAX } from '../../shared/person-name'

describe('auth-validation', () => {
  it('adresse : vide, incomplète, valide', () => {
    expect(emailProblem('  ')).toBe('auth.validation.emailRequired')
    expect(emailProblem('prenom.nom')).toBe('auth.validation.emailInvalid')
    expect(emailProblem(' prenom.nom@entreprise.fr ')).toBeNull()
  })

  it('mot de passe, nom, nouveau mot de passe et confirmation', () => {
    expect(passwordProblem('')).toBe('auth.validation.passwordRequired')
    expect(passwordProblem('x')).toBeNull()
    expect(newPasswordProblem('')).toBe('auth.validation.passwordRequired')
    expect(newPasswordProblem('court')).toBe('auth.reset.tooShort')
    expect(newPasswordProblem('douze-caract')).toBeNull()
    expect(confirmProblem('douze-caract', '')).toBe('auth.validation.confirmRequired')
    expect(confirmProblem('douze-caract', 'autre')).toBe('auth.reset.mismatch')
    expect(confirmProblem('douze-caract', 'douze-caract')).toBeNull()
  })

  // Même règle que le serveur (shared/person-name.ts), éprouvée route par route dans person-name.spec.ts (intégration).
  it('nom : vide, trop long, caractère refusé, valide ; messages en français et en anglais', () => {
    for (const value of ['', '   ', '\u200B']) expect(personNameProblem(value), JSON.stringify(value)).toBe('errors.PERSON_NAME_REQUIRED')
    expect(personNameProblem('x'.repeat(PERSON_NAME_MAX + 1))).toBe('errors.PERSON_NAME_TOO_LONG')
    for (const value of ['Alix\nEssai', 'Alix\u0000', 'Alix \u202Eissa', '\u2067Alix']) expect(personNameProblem(value), JSON.stringify(value)).toBe('errors.PERSON_NAME_INVALID')
    for (const value of [` ${'x'.repeat(PERSON_NAME_MAX)} `, 'Zoé-Noëlle D’Œuvre', '👩‍💻 ليلى']) expect(personNameProblem(value), value).toBeNull()
    // La limite est écrite en clair dans les messages : elle suit la constante.
    for (const { errors } of [fr, en]) {
      expect(errors.PERSON_NAME_TOO_LONG).toContain(` ${PERSON_NAME_MAX} `)
      for (const key of ['PERSON_NAME_REQUIRED', 'PERSON_NAME_INVALID', 'PROFILE_IMAGE_REFUSED'] as const) expect(errors[key]).toBeTruthy()
    }
  })

  it('code de double authentification : 6 chiffres ; code de secours non vide', () => {
    expect(codeProblem('', false)).toBe('auth.validation.codeRequired')
    expect(codeProblem('12345', false)).toBe('auth.validation.codeFormat')
    expect(codeProblem('123 456', false)).toBeNull()
    expect(codeProblem('', true)).toBe('auth.validation.backupRequired')
    expect(codeProblem('abcd-efgh', true)).toBeNull()
  })

  it.each([
    ['login/index.vue', ['login-email-error', 'login-password-error']],
    ['forgot-password/index.vue', ['forgot-email-error']],
    ['reset-password.vue', ['reset-password-error', 'reset-confirm-error']],
    ['invitation/[id].vue', ['invitation-name-error', 'invitation-password-error', 'invitation-confirm-error']],
    ['login/two-factor.vue', ['two-factor-code-error']],
  ])('%s : sans bulle du navigateur, message sous chaque champ, focus sur le premier en erreur', (file, ids) => {
    const src = readFileSync(new URL(`../../app/pages/${file}`, import.meta.url), 'utf8')
    expect(src).toMatch(/<form[^>]*\snovalidate[\s>]/)
    expect(src).toContain('focusFirstInvalid(form.value)')
    for (const id of ids) {
      expect(src).toContain(`<FieldError id="${id}"`)
      expect(src).toContain(`'${id}'`)
    }
  })
})
