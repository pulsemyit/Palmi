// Bibliothèque de scripts (#454) : recherche, nom libre, lecture d'un fichier importé et fichier
// téléchargé. L'aller-retour est éprouvé octet par octet.
import { describe, expect, it } from 'vitest'

import { MAX_FILE_BYTES, MAX_SCRIPT_BYTES, decodeScriptFile, filterScripts, freeName, parseScriptQuery, scriptFileBytes, scriptFileName, toScriptQuery } from '../../app/utils/script-library'

const utf8 = (text: string) => new TextEncoder().encode(text)
function utf16(text: string, bigEndian: boolean): Uint8Array {
  const out = new Uint8Array(2 + text.length * 2)
  const view = new DataView(out.buffer)
  view.setUint16(0, 0xfeff, !bigEndian)
  for (let i = 0; i < text.length; i++) view.setUint16(2 + i * 2, text.charCodeAt(i), !bigEndian)
  return out
}
function decoded(name: string, bytes: Uint8Array) {
  const result = decodeScriptFile(name, bytes)
  if (!result.ok) throw new Error(result.problem)
  return result
}
const problem = (name: string, bytes: Uint8Array) => {
  const result = decodeScriptFile(name, bytes)
  return result.ok ? null : result.problem
}

describe('recherche', () => {
  const scripts = [
    { name: 'Étendre le disque', description: '', shell: 'powershell' as const },
    { name: 'Nettoyage', description: 'Vide le cache des MàJ', shell: 'bash' as const },
  ]
  const names = (q: string, shell: 'bash' | '' = '') => filterScripts(scripts, { q, shell }).map((s) => s.name)

  it('nom ou description, sans casse ni accents, et par interpréteur', () => {
    expect(names('etendre')).toEqual(['Étendre le disque'])
    expect(names('MAJ')).toEqual(['Nettoyage'])
    expect(names('', 'bash')).toEqual(['Nettoyage'])
    expect(names('disque', 'bash')).toEqual([])
    expect(names('  ')).toHaveLength(2)
  })

  it('lit et écrit les filtres de l’adresse, interpréteur inconnu ignoré', () => {
    expect(parseScriptQuery({ q: 'disque', shell: 'cmd' })).toEqual({ q: 'disque', shell: 'cmd' })
    expect(parseScriptQuery({ q: ['a', 'b'], shell: 'zsh' })).toEqual({ q: '', shell: '' })
    expect(toScriptQuery({ q: '', shell: '' })).toEqual({})
    expect(toScriptQuery({ q: 'a b', shell: 'sh' })).toEqual({ q: 'a b', shell: 'sh' })
  })
})

describe('nom libre', () => {
  const suffix = (n: number) => (n === 1 ? ' (copie)' : ` (copie ${n})`)

  it('évite les noms pris, casse ignorée', () => {
    expect(freeName('Disque', ['Disque'], suffix)).toBe('Disque (copie)')
    expect(freeName('Disque', ['disque (COPIE)', 'Disque (copie 2)'], suffix)).toBe('Disque (copie 3)')
  })

  it('tient dans la borne de 200 caractères sans couper un caractère', () => {
    const name = freeName('🧹'.repeat(200), [], suffix)
    expect([...name]).toHaveLength(200)
    expect(name.endsWith('🧹 (copie)')).toBe(true)
  })
})

describe('import', () => {
  it('interpréteur selon l’extension et le shebang, nom tiré du fichier', () => {
    expect(decoded('Disque.PS1', utf8('gci'))).toMatchObject({ name: 'Disque', shell: 'powershell' })
    expect(decoded('a.cmd', utf8('dir')).shell).toBe('cmd')
    expect(decoded('a.bat', utf8('dir')).shell).toBe('cmd')
    expect(decoded('a.sh', utf8('#!/bin/sh\nls')).shell).toBe('sh')
    expect(decoded('a.sh', utf8('#!/usr/bin/env bash\nls')).shell).toBe('bash')
    expect(decoded('.sh', utf8('ls')).name).toBe('script')
  })

  it('UTF-8 avec BOM, fins de ligne Windows et UTF-16 lus', () => {
    const body = 'Write-Host "déjà 🧹"\n$x = 1\n'
    const windows = body.replace(/\n/g, '\r\n')
    expect(decoded('a.ps1', utf8(`\uFEFF${windows}`)).body).toBe(body)
    expect(decoded('a.ps1', utf16(windows, false)).body).toBe(body)
    expect(decoded('a.ps1', utf16(windows, true)).body).toBe(body)
  })

  it('refuse extension, binaire, encodage inconnu et vide', () => {
    expect(problem('a.exe', utf8('x'))).toBe('extension')
    expect(problem('a.ps1', new Uint8Array([0x4d, 0x5a, 0, 1]))).toBe('binary')
    expect(problem('a.ps1', new Uint8Array([0x4d, 0x5a, 0x90, 0]))).toBe('binary')
    // UTF-16 sans BOM : refusé, jamais lu de travers.
    expect(problem('a.ps1', utf16('dir', false).slice(2))).toBe('binary')
    // « é » en Windows-1252.
    expect(problem('a.bat', new Uint8Array([0x65, 0x63, 0x68, 0x6f, 0x20, 0xe9]))).toBe('encoding')
    // UTF-16 tronqué au milieu d'un caractère.
    expect(problem('a.ps1', utf16('dir', false).slice(0, 5))).toBe('encoding')
    expect(problem('a.sh', utf8(''))).toBe('empty')
    expect(problem('a.sh', utf8('\uFEFF \r\n\t\r\n'))).toBe('empty')
  })

  it('borne le script à 256 Kio d’UTF-8, quel que soit l’encodage du fichier', () => {
    expect(problem('a.sh', utf8('x'.repeat(MAX_SCRIPT_BYTES)))).toBeNull()
    expect(problem('a.sh', utf8('x'.repeat(MAX_SCRIPT_BYTES + 1)))).toBe('tooBig')
    // Deux fois plus d'octets en UTF-16, mais un script à la borne.
    expect(problem('a.ps1', utf16('x'.repeat(MAX_SCRIPT_BYTES), false))).toBeNull()
    // Moins de caractères que la borne, mais plus d'octets une fois en UTF-8.
    expect(problem('a.ps1', utf16('é'.repeat(MAX_SCRIPT_BYTES / 2 + 1), false))).toBe('tooBig')
    expect(problem('a.sh', new Uint8Array(MAX_FILE_BYTES + 1))).toBe('tooBig')
  })
})

describe('téléchargement', () => {
  const body = '# déjà 🧹\n$a = 1\n\nfin'

  it.each([
    ['powershell', 'a.ps1'],
    ['cmd', 'a.cmd'],
    ['sh', 'a.sh'],
    ['bash', 'a.sh'],
  ] as const)('%s : importer le fichier téléchargé rend le même script', (shell, file) => {
    for (const source of [body, 'echo a\necho b\n', `\n${body}\n\n`]) {
      expect(decoded(file, scriptFileBytes(source, shell)).body).toBe(source)
    }
  })

  it.each([
    ['a.ps1', '\uFEFF# é\r\nb\r\n'],
    ['a.ps1', 'a\r\nb\r\n'],
    ['a.bat', 'echo é\r\n'],
    ['a.sh', 'echo é\n'],
  ])('%s : importer puis télécharger rend le même fichier', (file, text) => {
    const { body: imported, shell } = decoded(file, utf8(text))
    expect(scriptFileBytes(imported, shell)).toEqual(utf8(text))
  })

  it('BOM pour PowerShell non ASCII seulement, jamais pour cmd ni sh ; CRLF sous Windows', () => {
    expect([...scriptFileBytes('é', 'powershell').slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    expect(scriptFileBytes('a\nb', 'powershell')).toEqual(utf8('a\r\nb'))
    expect(scriptFileBytes('é\r\nb', 'cmd')).toEqual(utf8('é\r\nb'))
    expect(scriptFileBytes('é\r\nb', 'bash')).toEqual(utf8('é\nb'))
  })

  it('nom de fichier sans caractère ni nom réservé', () => {
    expect(scriptFileName('Purge / C:\\temp ?', 'cmd')).toBe('Purge _ C__temp _.cmd')
    expect(scriptFileName('CON', 'powershell')).toBe('_CON.ps1')
    expect(scriptFileName(' .. ', 'bash')).toBe('script.sh')
    expect(scriptFileName('Réseau', 'sh')).toBe('Réseau.sh')
  })
})
