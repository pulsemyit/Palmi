// Tâches planifiées (issue #98) : contrôle de forme de la récurrence avant envoi, choix proposés.
import { describe, expect, it } from 'vitest'

import { CATCHUP_CHOICES, CRON_PRESETS, MAX_TASK_NAME_LENGTH, copyName, cronLooksValid } from '../../app/utils/scheduled-tasks'

describe('cronLooksValid', () => {
  it('accepte cinq champs cron', () => {
    for (const expression of ['0 3 * * *', '*/15 8-18 * * mon-fri', ' 0 4 1,15 jan * ']) {
      expect(cronLooksValid(expression)).toBe(true)
    }
  })

  it('refuse un nombre de champs ou des caractères inattendus', () => {
    for (const expression of ['', '0 3 * *', '0 3 * * * *', '0 3 * * ; rm', '@daily']) {
      expect(cronLooksValid(expression)).toBe(false)
    }
  })

  it('propose des récurrences valides et des délais dans les bornes du serveur', () => {
    expect(CRON_PRESETS.every((p) => cronLooksValid(p.cron))).toBe(true)
    expect(CATCHUP_CHOICES.every((m) => m >= 0 && m <= 7 * 24 * 60)).toBe(true)
  })
})

describe('copyName (#460)', () => {
  const format = (name: string) => `${name} (copie)`

  it('ajoute la mention, et raccourcit un nom trop long pour le serveur', () => {
    expect(copyName('Nettoyage', format)).toBe('Nettoyage (copie)')
    const long = copyName('é'.repeat(MAX_TASK_NAME_LENGTH), format)
    expect([...long]).toHaveLength(MAX_TASK_NAME_LENGTH)
    expect(long.endsWith(' (copie)')).toBe(true)
  })
})
