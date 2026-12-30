// Redémarrage d'un appareil depuis sa fiche (#459), par l'exécution de script existante : commandes fixes
// par système, sans paramètre ni message nouveau pour l'agent. Le message à l'utilisateur est une
// donnée : il n'entre dans le script que comme littéral échappé.
import type { Schemas } from '@rmm/api-client'

import { shQuote } from './install-command'

export type RebootOs = 'windows' | 'linux' | 'macos'
export const REBOOT_OS: readonly string[] = ['windows', 'linux', 'macos']
/** Jamais moins d'une minute : le résultat de l'exécution doit revenir avant l'arrêt. */
export const REBOOT_DELAYS = [1, 5, 15] as const
export type RebootDelay = (typeof REBOOT_DELAYS)[number]
export const REBOOT_MESSAGE_MAX = 200
export const REBOOT_TIMEOUT_SECS = 60

// Codes de retour propres aux scripts Unix.
const UNIX_ALREADY = 90
const UNIX_NOTHING = 91
const UNIX_NO_SYSTEMD = 92
// Codes de `shutdown.exe` : arrêt en cours (1115), aucun arrêt à annuler (1116), arrêt déjà prévu (1190).
const WIN_IN_PROGRESS = 1115
const WIN_NOTHING = 1116
const WIN_SCHEDULED = 1190

const MARKER = /^# rmm:(reboot-cancel|reboot delay=(1|5|15))\n/

/** Message tel qu'il sera affiché : fins de ligne unifiées, sans caractère de contrôle, borné. */
export function cleanMessage(message: string): string {
  // eslint-disable-next-line no-control-regex
  const text = message.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '').trim()
  return Array.from(text).slice(0, REBOOT_MESSAGE_MAX).join('')
}

/** Littéral PowerShell entre apostrophes : les apostrophes, typographiques comprises, se doublent. */
export function psQuote(value: string): string {
  return `'${value.replace(/['\u2018\u2019\u201A\u201B]/g, '$&$&')}'`
}

/** Argument d'une ligne de commande Windows, selon le découpage du CRT (`CommandLineToArgvW`). */
export function windowsArg(value: string): string {
  return `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

function powershell(marker: string, args: string): string {
  return [
    marker,
    // `powershell -File` peut rendre 0 après une erreur bloquante : on la transforme en échec.
    "$ErrorActionPreference = 'Stop'",
    'trap { [Console]::Error.WriteLine($_); exit 1 }',
    '$info = New-Object System.Diagnostics.ProcessStartInfo',
    "$info.FileName = Join-Path $env:SystemRoot 'System32\\shutdown.exe'",
    `$info.Arguments = ${psQuote(args)}`,
    '$info.UseShellExecute = $false',
    '$process = [System.Diagnostics.Process]::Start($info)',
    '$process.WaitForExit()',
    'exit $process.ExitCode',
    '',
  ].join('\n')
}

export interface RebootCommand {
  shell: Schemas['ShellDto']
  script: string
}

export function rebootCommand(os: RebootOs, delay: RebootDelay, message: string): RebootCommand {
  const marker = `# rmm:reboot delay=${delay}`
  const text = cleanMessage(message)
  if (os === 'windows') {
    const comment = text ? ` /c ${windowsArg(text)}` : ''
    return { shell: 'powershell', script: powershell(marker, `/r /t ${delay * 60}${comment}`) }
  }
  const quoted = text ? ` ${shQuote(text)}` : ''
  const lines =
    os === 'linux'
      ? [
          marker,
          `[ -d /run/systemd/system ] || { echo 'systemd absent' >&2; exit ${UNIX_NO_SYSTEMD}; }`,
          // `shutdown` de systemd remplace sans rien dire un arrêt déjà prévu : on regarde avant.
          `[ -e /run/systemd/shutdown/scheduled ] && exit ${UNIX_ALREADY}`,
          'PATH="$PATH:/usr/sbin:/sbin"',
          `exec shutdown -r -- +${delay}${quoted}`,
        ]
      : [
          marker,
          'PATH="$PATH:/usr/sbin:/sbin"',
          `pgrep -x shutdown >/dev/null 2>&1 && exit ${UNIX_ALREADY}`,
          // `shutdown` reste en tâche de fond : ses sorties ne doivent pas rester liées à l'agent, qui
          // ferme ses tubes à la fin du script.
          `exec shutdown -r +${delay}${quoted} </dev/null >/dev/null 2>&1`,
        ]
  return { shell: 'sh', script: `${lines.join('\n')}\n` }
}

export function cancelCommand(os: RebootOs): RebootCommand {
  const marker = '# rmm:reboot-cancel'
  if (os === 'windows') return { shell: 'powershell', script: powershell(marker, '/a') }
  const lines =
    os === 'linux'
      ? [marker, `[ -e /run/systemd/shutdown/scheduled ] || exit ${UNIX_NOTHING}`, 'PATH="$PATH:/usr/sbin:/sbin"', 'exec shutdown -c']
      : [marker, `pgrep -x shutdown >/dev/null 2>&1 || exit ${UNIX_NOTHING}`, 'exec pkill -x shutdown']
  return { shell: 'sh', script: `${lines.join('\n')}\n` }
}

export type RebootMarker = { kind: 'reboot'; delay: RebootDelay } | { kind: 'cancel' }

/** Reconnaît, dans l'historique des exécutions, les scripts posés par la console. */
export function rebootMarker(script: string): RebootMarker | null {
  const found = MARKER.exec(script.replaceAll('\r\n', '\n'))
  if (!found) return null
  return found[2] ? { kind: 'reboot', delay: Number(found[2]) as RebootDelay } : { kind: 'cancel' }
}

/**
 * `ok` : la commande a été acceptée par le système. Ce n'est pas la preuve d'un redémarrage.
 * `unknown` : exécution close sans code de retour (session de l'agent perdue, délai dépassé…) : la
 * commande a pu partir, on n'affirme ni qu'elle a réussi ni qu'elle a échoué.
 */
export type RebootAnswer = 'pending' | 'ok' | 'already' | 'nothing' | 'offline' | 'failed' | 'unknown'

export function rebootAnswer(kind: RebootMarker['kind'], os: RebootOs, result: Pick<Schemas['ExecutionResultDto'], 'status' | 'exit_code'> | undefined): RebootAnswer {
  if (!result || result.status === 'pending' || result.status === 'running' || result.status === 'queued') return 'pending'
  if (result.status === 'offline') return 'offline'
  if (result.status !== 'completed') return 'unknown'
  const code = result.exit_code
  if (code === 0) return 'ok'
  if (os === 'windows') {
    if (kind === 'reboot') return code === WIN_SCHEDULED || code === WIN_IN_PROGRESS ? 'already' : 'failed'
    return code === WIN_NOTHING || code === WIN_IN_PROGRESS ? 'nothing' : 'failed'
  }
  if (kind === 'reboot') return code === UNIX_ALREADY ? 'already' : 'failed'
  return code === UNIX_NOTHING ? 'nothing' : 'failed'
}

/** Avance sur l'échéance à partir de laquelle une déconnexion est tenue pour celle du redémarrage. */
const EARLY_MS = 30_000
/** Attente après l'échéance avant de dire qu'aucune déconnexion n'a été constatée. */
export const NOT_SEEN_MS = 3 * 60_000
/** Au-delà de l'échéance, la demande n'est plus suivie ni reprise. */
export const FOLLOW_MS = 30 * 60_000

export type RebootProgress = 'scheduled' | 'dropped' | 'down' | 'back' | 'notSeen'

/**
 * Suite d'un redémarrage accepté, d'après les seuls états de connexion constatés. `wentDown` : l'appareil
 * a été vu hors ligne à l'échéance ou après ; « revenu en ligne » ne se dit qu'ensuite.
 */
export function rebootProgress(seen: { online: boolean; wentDown: boolean; deadline: number; now: number }): { progress: RebootProgress; wentDown: boolean } {
  if (!seen.online) {
    const down = seen.wentDown || seen.now >= seen.deadline - EARLY_MS
    return { progress: down ? 'down' : 'dropped', wentDown: down }
  }
  if (seen.wentDown) return { progress: 'back', wentDown: true }
  return { progress: seen.now >= seen.deadline + NOT_SEEN_MS ? 'notSeen' : 'scheduled', wentDown: false }
}
