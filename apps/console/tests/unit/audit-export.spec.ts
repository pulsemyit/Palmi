// La limite d'export annoncée à l'écran est celle que le serveur applique (#453).
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { AUDIT_EXPORT_MAX } from '../../app/utils/audit-export'

describe('export du journal d’audit', () => {
  it('annonce la limite du serveur', () => {
    const state = readFileSync(new URL('../../../../crates/server-api/src/state.rs', import.meta.url), 'utf8')
    const server = /audit_export_max_records: ([\d_]+),/.exec(state)?.[1]
    expect(Number(server?.replaceAll('_', ''))).toBe(AUDIT_EXPORT_MAX)
  })
})
