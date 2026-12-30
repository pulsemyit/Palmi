// Redémarrage depuis la fiche (#459) : scripts produits pour chaque système, message rendu à
// l'identique par l'interpréteur, lecture des codes de retour, suivi fondé sur les seuls états
// constatés. Les scripts Unix tournent sous un vrai `sh` avec de faux `shutdown`, `pgrep` et `pkill`.
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { cancelCommand, cleanMessage, psQuote, REBOOT_DELAYS, rebootAnswer, rebootCommand, rebootMarker, rebootProgress, windowsArg } from '../../app/utils/reboot'

/** Tout ce qu'un interpréteur pourrait lire de travers. */
const HOSTILE = [
  'dit "oui" et \'non\'',
  '‘courbes’ ‚basses‛ “doubles”',
  '$HOME $(touch PIEGE) `touch PIEGE` $env:USERNAME',
  '100% %PATH% !V! ^ & | ; < > * ? # --',
  'é à ç Ω 漢 🙂',
  'barre \\ puis \\" et en fin \\',
].join('\n')

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rmm-reboot-'))
  mkdirSync(join(dir, 'bin'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Faux programme : note ses arguments, séparés par des octets nuls, puis sort avec `code`. */
function fake(name: string, code = 0): void {
  const path = join(dir, 'bin', name)
  writeFileSync(path, `#!/bin/sh\nprintf '%s\\0' "$@" > '${dir}/${name}.args'\nexit ${code}\n`)
  chmodSync(path, 0o755)
}
const argsOf = (name: string): string[] | null => {
  const path = join(dir, `${name}.args`)
  return existsSync(path) ? readFileSync(path, 'utf8').split('\0').slice(0, -1) : null
}

const SHELLS = [['sh'], ['bash', '--posix'], ['dash']].filter(([name]) => spawnSync(name!, ['-c', ':']).status === 0)

/** Lance le script sous `shell`, les chemins de systemd ramenés dans le dossier d'essai. */
function run(shell: string[], script: string): number | null {
  const file = join(dir, 'script.sh')
  writeFileSync(file, script.replaceAll('/run/systemd', `${dir}/systemd`))
  return spawnSync(shell[0]!, [...shell.slice(1), file], { cwd: dir, env: { PATH: `${dir}/bin:/usr/bin:/bin` } }).status
}

it('le message d’essai tient dans la borne : rien n’en est tronqué avant l’interpréteur', () => {
  expect(cleanMessage(HOSTILE)).toBe(HOSTILE)
})

it('au moins sh est là pour éprouver les scripts', () => {
  expect(SHELLS.map((s) => s[0])).toContain('sh')
})

describe.each(SHELLS)('scripts Unix sous %s', (...shell) => {
  beforeEach(() => {
    mkdirSync(join(dir, 'systemd', 'system'), { recursive: true })
    fake('shutdown')
    fake('pgrep', 1)
    fake('pkill')
  })

  it('Linux : commande fixe, délai en minutes, message remis tel quel, rien d’exécuté', () => {
    expect(run(shell, rebootCommand('linux', 5, HOSTILE).script)).toBe(0)
    expect(argsOf('shutdown')).toEqual(['-r', '--', '+5', HOSTILE])
    expect(existsSync(join(dir, 'PIEGE'))).toBe(false)
  })

  it('macOS : commande fixe, message remis tel quel, rien d’exécuté', () => {
    expect(run(shell, rebootCommand('macos', 15, HOSTILE).script)).toBe(0)
    expect(argsOf('shutdown')).toEqual(['-r', '+15', HOSTILE])
    expect(existsSync(join(dir, 'PIEGE'))).toBe(false)
  })

  it('sans message : aucun argument de plus', () => {
    run(shell, rebootCommand('linux', 1, '  \n ').script)
    expect(argsOf('shutdown')).toEqual(['-r', '--', '+1'])
  })

  it('Linux : un arrêt déjà prévu n’est pas remplacé, et sans systemd rien n’est lancé', () => {
    mkdirSync(join(dir, 'systemd', 'shutdown'))
    writeFileSync(join(dir, 'systemd', 'shutdown', 'scheduled'), 'MODE=poweroff\n')
    expect(run(shell, rebootCommand('linux', 5, '').script)).toBe(90)
    rmSync(join(dir, 'systemd'), { recursive: true })
    expect(run(shell, rebootCommand('linux', 5, '').script)).toBe(92)
    expect(argsOf('shutdown')).toBeNull()
  })

  it('Linux : annulation si un arrêt est prévu, sinon « rien à annuler »', () => {
    expect(run(shell, cancelCommand('linux').script)).toBe(91)
    expect(argsOf('shutdown')).toBeNull()
    mkdirSync(join(dir, 'systemd', 'shutdown'))
    writeFileSync(join(dir, 'systemd', 'shutdown', 'scheduled'), 'MODE=reboot\n')
    expect(run(shell, cancelCommand('linux').script)).toBe(0)
    expect(argsOf('shutdown')).toEqual(['-c'])
  })

  it('macOS : déjà prévu, puis annulation de ce qui tourne, sinon « rien à annuler »', () => {
    expect(run(shell, cancelCommand('macos').script)).toBe(91)
    expect(argsOf('pkill')).toBeNull()
    fake('pgrep', 0)
    expect(run(shell, rebootCommand('macos', 5, '').script)).toBe(90)
    expect(argsOf('shutdown')).toBeNull()
    expect(run(shell, cancelCommand('macos').script)).toBe(0)
    expect(argsOf('pkill')).toEqual(['-x', 'shutdown'])
  })
})

/** Lit le littéral PowerShell entre apostrophes qui commence à `from` (règle du langage). */
function readPsLiteral(source: string, from: number): string {
  const quote = /['\u2018\u2019\u201A\u201B]/
  expect(source[from]).toBe("'")
  let value = ''
  for (let i = from + 1; i < source.length; i++) {
    if (!quote.test(source[i]!)) value += source[i]
    else if (quote.test(source[i + 1] ?? '')) value += source[++i]
    else {
      expect(source[i + 1]).toBe('\n')
      return value
    }
  }
  throw new Error('littéral non fermé')
}

/** Découpe une ligne d'arguments comme le CRT de Microsoft (`CommandLineToArgvW`). */
function splitWindows(line: string): string[] {
  const args: string[] = []
  let current = ''
  let quoted = false
  let started = false
  for (let i = 0; i < line.length; i++) {
    let slashes = 0
    while (line[i] === '\\') { slashes++; i++ }
    if (line[i] === '"') {
      current += '\\'.repeat(slashes >> 1)
      if (slashes % 2) current += '"'
      else quoted = !quoted
      started = true
      continue
    }
    current += '\\'.repeat(slashes)
    if (slashes) started = true
    const char = line[i]
    if (char === undefined) break
    if (!quoted && (char === ' ' || char === '\t')) {
      if (started) args.push(current)
      current = ''
      started = false
    } else {
      current += char
      started = true
    }
  }
  if (started) args.push(current)
  return args
}

const shutdownArgs = (script: string) => splitWindows(readPsLiteral(script, script.indexOf('$info.Arguments = ') + '$info.Arguments = '.length))
const pwsh = spawnSync('pwsh', ['-NoProfile', '-Command', 'exit 0']).status === 0

describe('scripts Windows', () => {
  it('redémarrage en secondes, message en un seul argument, à l’identique après PowerShell puis le CRT', () => {
    for (const delay of REBOOT_DELAYS) {
      const { shell, script } = rebootCommand('windows', delay, HOSTILE)
      expect(shell).toBe('powershell')
      expect(shutdownArgs(script)).toEqual(['/r', '/t', String(delay * 60), '/c', HOSTILE])
    }
    expect(shutdownArgs(rebootCommand('windows', 1, '').script)).toEqual(['/r', '/t', '60'])
    expect(shutdownArgs(cancelCommand('windows').script)).toEqual(['/a'])
  })

  it('les deux échappements, cas limites', () => {
    expect(psQuote("a'b’c")).toBe("'a''b’’c'")
    for (const value of ['', '\\', 'a\\', '\\"', 'a b\\\\', '"']) {
      expect(splitWindows(windowsArg(value))).toEqual([value])
    }
  })

  // Vrai PowerShell, quand il est installé : le programme lancé est remplacé, le reste est le script
  // produit. Hors de Windows, .NET découpe la ligne d'arguments selon les mêmes règles que le CRT.
  it.skipIf(!pwsh)('pwsh remet le message tel quel au programme et rend son code', () => {
    fake('shutdown', 7)
    const { script } = rebootCommand('windows', 5, HOSTILE)
    const line = "$info.FileName = Join-Path $env:SystemRoot 'System32\\shutdown.exe'"
    expect(script).toContain(line)
    const file = join(dir, 'script.ps1')
    writeFileSync(file, `\uFEFF${script.replace(line, `$info.FileName = '${dir}/bin/shutdown'`)}`)
    let status = 0
    try {
      execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-File', file], { cwd: dir })
    } catch (error) {
      status = (error as { status: number }).status
    }
    expect(status).toBe(7)
    expect(argsOf('shutdown')).toEqual(['/r', '/t', '300', '/c', HOSTILE])
    expect(existsSync(join(dir, 'PIEGE'))).toBe(false)
  })
})

describe('message et historique', () => {
  // Le serveur n'accepte, « Scripts » coupé, que ces textes exacts (ADR 0026, #505).
  it('les scripts d’annulation sont ceux que le serveur reconnaît', () => {
    for (const [os, file] of [['windows', 'cancel-windows.ps1'], ['linux', 'cancel-linux.sh'], ['macos', 'cancel-macos.sh']] as const) {
      expect(cancelCommand(os).script).toBe(readFileSync(new URL(`../../../../crates/server-api/src/reboot/${file}`, import.meta.url), 'utf8'))
    }
  })

  it('fins de ligne unifiées, contrôles retirés, longueur bornée par caractère', () => {
    expect(cleanMessage(' a\r\nb\rc\u0000\u001b\td ')).toBe('a\nb\nc\td')
    expect(Array.from(cleanMessage('🙂'.repeat(500)))).toHaveLength(200)
  })

  it('reconnaît les scripts posés par la console, et eux seuls', () => {
    for (const os of ['windows', 'linux', 'macos'] as const) {
      expect(rebootMarker(rebootCommand(os, 15, 'x').script)).toEqual({ kind: 'reboot', delay: 15 })
      expect(rebootMarker(cancelCommand(os).script)).toEqual({ kind: 'cancel' })
    }
    for (const script of ['shutdown -r now', 'echo "# rmm:reboot delay=5"\n', '# rmm:reboot delay=0\n']) {
      expect(rebootMarker(script)).toBeNull()
    }
  })
})

describe('lecture du résultat', () => {
  const done = (exit_code: number) => ({ status: 'completed' as const, exit_code })
  it('codes de Windows', () => {
    expect(rebootAnswer('reboot', 'windows', done(0))).toBe('ok')
    expect(rebootAnswer('reboot', 'windows', done(1190))).toBe('already')
    expect(rebootAnswer('reboot', 'windows', done(1115))).toBe('already')
    expect(rebootAnswer('reboot', 'windows', done(5))).toBe('failed')
    expect(rebootAnswer('cancel', 'windows', done(1116))).toBe('nothing')
    expect(rebootAnswer('cancel', 'windows', done(1115))).toBe('nothing')
    expect(rebootAnswer('cancel', 'windows', done(5))).toBe('failed')
  })
  it('codes des scripts Unix', () => {
    expect(rebootAnswer('reboot', 'linux', done(90))).toBe('already')
    expect(rebootAnswer('reboot', 'linux', done(92))).toBe('failed')
    expect(rebootAnswer('cancel', 'macos', done(91))).toBe('nothing')
    expect(rebootAnswer('cancel', 'linux', done(1))).toBe('failed')
  })
  it('sans fin connue, rien n’est conclu', () => {
    expect(rebootAnswer('reboot', 'linux', undefined)).toBe('pending')
    expect(rebootAnswer('reboot', 'linux', { status: 'running', exit_code: null })).toBe('pending')
    expect(rebootAnswer('reboot', 'linux', { status: 'offline', exit_code: null })).toBe('offline')
    // Session de l'agent perdue : le serveur clôt en échec, sans code de retour.
    expect(rebootAnswer('reboot', 'linux', { status: 'failed', exit_code: null })).toBe('unknown')
    expect(rebootAnswer('cancel', 'windows', { status: 'timed_out', exit_code: null })).toBe('unknown')
  })
})

describe('suivi après un redémarrage accepté', () => {
  const deadline = 1_000_000
  it('« revenu en ligne » seulement après une déconnexion à l’échéance', () => {
    expect(rebootProgress({ online: true, wentDown: false, deadline, now: deadline })).toEqual({ progress: 'scheduled', wentDown: false })
    expect(rebootProgress({ online: false, wentDown: false, deadline, now: deadline })).toEqual({ progress: 'down', wentDown: true })
    expect(rebootProgress({ online: true, wentDown: true, deadline, now: deadline + 60_000 })).toEqual({ progress: 'back', wentDown: true })
  })
  it('une coupure avant l’échéance ne compte pas', () => {
    expect(rebootProgress({ online: false, wentDown: false, deadline, now: deadline - 120_000 })).toEqual({ progress: 'dropped', wentDown: false })
    expect(rebootProgress({ online: true, wentDown: false, deadline, now: deadline - 60_000 }).progress).toBe('scheduled')
  })
  it('sans déconnexion constatée, le dit après un délai', () => {
    expect(rebootProgress({ online: true, wentDown: false, deadline, now: deadline + 10 * 60_000 }).progress).toBe('notSeen')
  })
})
