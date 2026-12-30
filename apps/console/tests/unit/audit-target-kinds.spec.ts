// Libellés et filtre des types de cible du journal d'audit (issue #462) : tout type écrit par les crates
// serveur ou par le serveur de la console est traduit en français et en anglais, et se filtre.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { AUDIT_TARGET_KINDS } from '../../app/utils/audit-query'

const CRATES = fileURLToPath(new URL('../../../../crates', import.meta.url))
const CONSOLE_SERVER = fileURLToPath(new URL('../../server', import.meta.url))

function serverSources(): string[] {
  return readdirSync(CRATES)
    .filter((crate) => crate === 'server' || crate.startsWith('server-'))
    .flatMap((crate) => {
      const src = join(CRATES, crate, 'src')
      return readdirSync(src, { recursive: true, encoding: 'utf8' })
        .filter((name) => name.endsWith('.rs') && !/(^|[/_])tests(\.rs$|\/)/.test(name))
        .map((name) => join(src, name))
    })
}

/** Modules `#[cfg(test)]` de fin de fichier exclus. */
const rustCode = (file: string) => readFileSync(file, 'utf8').split(/^#\[cfg\(test\)\]\r?\nmod \w+ \{/m)[0]!

/**
 * Types de cible écrits au journal (issue #462) : `.target("x", …)` dans les crates serveur ; `targetType`,
 * `targetKind` (commandes d'administration) et `{ type: 'x', id }` dans le serveur de la console.
 */
function emittedTargetKinds(): string[] {
  const found = new Set<string>()
  for (const file of serverSources()) {
    for (const match of rustCode(file).matchAll(/\.target\(\s*"([a-z_-]+)"/g)) found.add(match[1]!)
  }
  for (const name of readdirSync(CONSOLE_SERVER, { recursive: true, encoding: 'utf8' }).filter((n) => n.endsWith('.ts'))) {
    const code = readFileSync(join(CONSOLE_SERVER, name), 'utf8')
    for (const match of code.matchAll(/(?:target(?:Type|Kind):|\{\s*type:(?=\s*'[a-z_-]+',\s*id\b))\s*'([a-z_-]+)'/g)) found.add(match[1]!)
  }
  return [...found].sort()
}

type Tree = { [key: string]: string | Tree }
const load = (code: string): Tree => JSON.parse(readFileSync(new URL(`../../i18n/locales/${code}.json`, import.meta.url), 'utf8')) as Tree
function labelOf(tree: Tree, kind: string): unknown {
  return ((tree.audit as Tree).targetKind as Tree)[kind]
}

describe('libellés des types de cible d’audit', () => {
  const kinds = emittedTargetKinds()

  it('relève les types des crates et de la console', () => {
    expect(kinds).toEqual(expect.arrayContaining(['machine', 'deployment', 'retention', 'member', 'invitation', 'oauth_client', 'organization', 'stripe-event', 'instance']))
  })

  // Un premier argument calculé échapperait au relevé ci-dessus.
  it('les crates serveur écrivent le type de cible en toutes lettres', () => {
    expect(serverSources().filter((file) => /\.target\(\s*[^"\s)]/.test(rustCode(file)))).toEqual([])
  })

  it.each(['fr', 'en'])('%s : chaque type de cible a son libellé', (code) => {
    const tree = load(code)
    expect(kinds.filter((k) => typeof labelOf(tree, k) !== 'string')).toEqual([])
  })

  it('chaque type de cible se filtre', () => {
    expect(kinds.filter((k) => !(AUDIT_TARGET_KINDS as readonly string[]).includes(k))).toEqual([])
  })
})
