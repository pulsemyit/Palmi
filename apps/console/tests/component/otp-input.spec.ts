// Code à six chiffres (#527) : « 123 456 » collé ne doit pas être coupé à cinq chiffres. happy-dom ne tronque
// pas une valeur posée selon `maxlength` : on vérifie la valeur nettoyée et l'absence de l'attribut.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import TwoFactorPage from '~/pages/login/two-factor.vue'

import { mount, resetApp } from './helpers'

vi.mock('~/utils/auth-client', () => ({
  authClient: { twoFactor: {}, getSession: async () => ({ data: null, error: null }) },
  isOAuthSignatureError: () => false,
  oauthRedirectUrl: () => null,
  oauthRequestExpired: () => false,
}))

beforeEach(resetApp)
afterEach(resetApp)

async function codeField() {
  const w = await mount(TwoFactorPage, { route: '/login/two-factor' })
  return w.get<HTMLInputElement>('[data-test="two-factor-code"]')
}

describe('champ du code à six chiffres', () => {
  it('retire les espaces d’un code collé, sans longueur maximale qui le couperait avant', async () => {
    const field = await codeField()
    expect(field.attributes('maxlength')).toBeUndefined()
    await field.setValue('123 456')
    expect(field.element.value).toBe('123456')
  })

  it('ne garde que six chiffres, même quand la valeur retenue ne change pas', async () => {
    const field = await codeField()
    await field.setValue('123456')
    await field.setValue('1234567')
    expect(field.element.value).toBe('123456')
    await field.setValue('123456a')
    expect(field.element.value).toBe('123456')
  })

  // Frappe réelle : le navigateur a déjà inséré le caractère et placé le curseur après lui.
  function edit(input: HTMLInputElement, value: string, caret: number, init: InputEventInit, composing = false) {
    input.value = value
    input.setSelectionRange(caret, caret)
    const event = new InputEvent('input', init)
    Object.defineProperty(event, 'isComposing', { value: composing })
    input.dispatchEvent(event)
  }

  it('une frappe au milieu d’un code complet est ignorée, le curseur reste à sa place', async () => {
    const field = await codeField()
    await field.setValue('123456')
    edit(field.element, '1237456', 4, { inputType: 'insertText', data: '7' })
    expect(field.element.value).toBe('123456')
    expect(field.element.selectionStart).toBe(3)
    edit(field.element, '12a3456', 3, { inputType: 'insertText', data: 'a' })
    expect(field.element.value).toBe('123456')
    expect(field.element.selectionStart).toBe(2)
  })

  it('collage et remplissage automatique passent toujours', async () => {
    const field = await codeField()
    edit(field.element, '123 456', 7, { inputType: 'insertFromPaste' })
    expect(field.element.value).toBe('123456')
    await field.setValue('')
    edit(field.element, '654 321', 7, { inputType: 'insertReplacementText' })
    expect(field.element.value).toBe('654321')
  })

  it('ne réécrit pas le champ pendant une composition, puis le nettoie à sa fin', async () => {
    const field = await codeField()
    edit(field.element, '12 ', 3, { inputType: 'insertCompositionText', data: '12 ' }, true)
    expect(field.element.value).toBe('12 ')
    field.element.dispatchEvent(new CompositionEvent('compositionend', { data: '12 ' }))
    expect(field.element.value).toBe('12')
  })

  it('tous les écrans qui demandent ce code emploient ce champ', () => {
    const root = join(process.cwd(), 'app')
    const users = readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.vue'))
      .map((file) => ({ file, source: readFileSync(join(root, file), 'utf8') }))
      .filter(({ source }) => source.includes('auth.twoFactor.codePlaceholder'))
    expect(users).toHaveLength(6)
    for (const { file, source } of users) {
      expect(source, file).toMatch(/<OtpInput\s[^>]*auth\.twoFactor\.codePlaceholder/)
    }
  })
})
