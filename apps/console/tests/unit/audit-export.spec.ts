// Les limites d'export de la console sont celles que le serveur applique (#453).
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { AUDIT_EXPORT_MAX, AUDIT_LABEL_LIMITS, auditExportErrorKey, auditExportLabels, type AuditExportWords } from '../../app/utils/audit-export'
import en from '../../i18n/locales/en.json'
import fr from '../../i18n/locales/fr.json'

const source = (path: string) => readFileSync(new URL(`../../../../crates/server-api/src/${path}`, import.meta.url), 'utf8')
const constant = (text: string, name: string) => Number(new RegExp(`${name}: ([\\d_]+),`).exec(text)?.[1]?.replaceAll('_', ''))

/** Lecture des traductions d'une langue, comme `useI18n`. */
function wordsOf(messages: unknown): AuditExportWords {
  const get = (key: string) => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages)
  return { t: (key) => String(get(key)), te: (key) => typeof get(key) === 'string', tm: get }
}

const length = (text: string) => [...text].length

describe('export du journal d’audit', () => {
  it('annonce la limite du serveur', () => {
    expect(constant(source('state.rs'), 'audit_export_max_records')).toBe(AUDIT_EXPORT_MAX)
  })

  it('borne les libellés comme le serveur', () => {
    const limits = /const LABEL_LIMITS: LabelLimits = LabelLimits \{[^}]*\}/.exec(source('routes/audit.rs'))?.[0] ?? ''
    expect(AUDIT_LABEL_LIMITS).toEqual({ entries: constant(limits, 'entries'), keyChars: constant(limits, 'key_chars'), labelChars: constant(limits, 'label_chars') })
  })

  it.each([['fr', fr], ['en', en]])('les mots de l’écran tiennent dans les bornes (%s)', (_, messages) => {
    const { columns, ...dictionaries } = auditExportLabels(wordsOf(messages), { u1: 'Claire Morel' })
    expect(columns).toHaveLength(11)
    expect(Object.keys(dictionaries.actions ?? {}).length).toBeGreaterThan(100)
    const entries = Object.values(dictionaries).flatMap((words) => Object.entries(words ?? {}))
    expect(Math.max(...entries.map(([key]) => length(key)))).toBeLessThanOrEqual(AUDIT_LABEL_LIMITS.keyChars)
    expect(Math.max(...[...columns!, ...entries.map(([, label]) => label)].map(length))).toBeLessThanOrEqual(AUDIT_LABEL_LIMITS.labelChars)
  })

  it('abrège un nom trop long sans couper un caractère', () => {
    const { actors } = auditExportLabels(wordsOf(fr), { court: '😀'.repeat(256), long: '😀'.repeat(257), ['x'.repeat(129)]: 'Camille' })
    expect(actors).toEqual({ court: '😀'.repeat(256), long: `${'😀'.repeat(255)}…` })
  })

  it('omet les membres en trop et reste sous la taille de corps que l’API accepte', () => {
    const members = (name: string) => Object.fromEntries(Array.from({ length: AUDIT_LABEL_LIMITS.entries + 1 }, (_, n) => [`membre-${n}`, name]))
    expect(Object.keys(auditExportLabels(wordsOf(fr), members('Claire Morel')).actors!)).toHaveLength(AUDIT_LABEL_LIMITS.entries)
    const body = JSON.stringify(auditExportLabels(wordsOf(fr), members('é'.repeat(256))))
    expect(new TextEncoder().encode(body).length).toBeLessThan(2 * 1024 * 1024)
  })

  it('a un message propre à l’export pour chaque refus de borne', () => {
    for (const messages of [fr, en]) {
      for (const code of ['invalid', 'export_too_large']) expect(wordsOf(messages).te(auditExportErrorKey({ code })!)).toBe(true)
    }
  })
})
