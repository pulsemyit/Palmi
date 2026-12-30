// Bibliothèque de scripts (#454) : recherche, nom libre d'une copie, lecture d'un fichier importé et
// fichier téléchargé. Tout se fait dans la console, avec les routes existantes.
//
// Forme d'un script importé : sans BOM, fins de ligne LF (celle de l'éditeur, et la seule qu'un
// script sh ou bash accepte). Au téléchargement, chaque interpréteur retrouve la convention que
// l'agent applique à l'exécution : `.ps1` en CRLF (avec BOM s'il n'est pas en ASCII, sans quoi
// PowerShell 5.1 le lit dans la page de code ANSI), `.cmd` en CRLF sans BOM, `.sh` en LF.

import type { Schemas } from '@rmm/api-client'

import { SHELLS, type Shell } from '~/utils/execution-state'
import type { useRmmClient } from '~/utils/rmm-client'

/** Taille maximale d'un script, en octets UTF-8 (borne du serveur, `MAX_SCRIPT_BYTES`). */
export const MAX_SCRIPT_BYTES = 256 * 1024
/**
 * Taille maximale d'un fichier lu : en UTF-16 avec des fins de ligne Windows, un octet UTF-8 en
 * occupe au plus quatre (BOM compris).
 */
export const MAX_FILE_BYTES = 4 * MAX_SCRIPT_BYTES + 3
/** Longueur maximale d'un nom de script, en caractères (borne du serveur). */
export const MAX_SCRIPT_NAME_CHARS = 200

export const IMPORT_EXTENSIONS = ['.ps1', '.cmd', '.bat', '.sh'] as const

/** Minuscules sans accents : la recherche ignore la casse et les accents. */
export function fold(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

export interface ScriptFilters {
  q: string
  shell: Shell | ''
}

type Query = Record<string, unknown>

/** Filtres lus dans l'adresse ; un interpréteur inconnu est ignoré. */
export function parseScriptQuery(query: Query): ScriptFilters {
  const one = (value: unknown) => (typeof value === 'string' ? value : '')
  return { q: one(query.q), shell: SHELLS.find((s) => s === one(query.shell)) ?? '' }
}

/** Adresse des filtres : les valeurs par défaut n'y figurent pas. */
export function toScriptQuery(filters: ScriptFilters): Record<string, string> {
  return { ...(filters.q ? { q: filters.q } : {}), ...(filters.shell ? { shell: filters.shell } : {}) }
}

/** Scripts dont le nom ou la description contient la recherche, pour l'interpréteur choisi. */
export function filterScripts<T extends { name: string; description: string; shell: Shell }>(scripts: readonly T[], filters: ScriptFilters): T[] {
  const needle = fold(filters.q.trim())
  return scripts.filter(
    (s) => (!filters.shell || s.shell === filters.shell) && (!needle || fold(s.name).includes(needle) || fold(s.description).includes(needle)),
  )
}

/**
 * Nom libre tiré de `base` : `base` + `suffix(n)` pour le premier `n` (à partir de 1) qu'aucun script
 * ne porte, casse ignorée, en raccourcissant `base` pour tenir dans la borne.
 */
export function freeName(base: string, taken: readonly string[], suffix: (n: number) => string): string {
  const used = new Set(taken.map((name) => name.toLowerCase()))
  for (let n = 1; ; n++) {
    const end = suffix(n)
    const head = [...base].slice(0, MAX_SCRIPT_NAME_CHARS - [...end].length).join('').trimEnd()
    const name = `${head}${end}`
    if (!used.has(name.toLowerCase())) return name
  }
}

export type ImportProblem = 'extension' | 'tooBig' | 'empty' | 'binary' | 'encoding'

export type ImportResult =
  | { ok: true; name: string; shell: Shell; body: string }
  | { ok: false; problem: ImportProblem }

/** Extension reconnue d'un nom de fichier (casse ignorée), ou `null`. */
export function importExtension(fileName: string): (typeof IMPORT_EXTENSIONS)[number] | null {
  const lower = fileName.toLowerCase()
  return IMPORT_EXTENSIONS.find((ext) => lower.endsWith(ext)) ?? null
}

// Caractères de contrôle qu'un script texte ne contient pas (tabulation, fins de ligne, saut de page
// et échappement des séquences ANSI restent admis).
const BINARY = /[\u0000-\u0008\u000B\u000E-\u001A\u001C-\u001F\u007F]/

/** Texte d'un fichier : UTF-8 (BOM admis) ou UTF-16 signalé par son BOM ; rien n'est deviné. */
function decodeText(bytes: Uint8Array): string | null {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8'
  try {
    // Le décodeur retire lui-même le BOM.
    return new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

function shellFor(extension: (typeof IMPORT_EXTENSIONS)[number], body: string): Shell {
  if (extension === '.ps1') return 'powershell'
  if (extension === '.sh') return /^#!.*\bbash\b/.test(body) ? 'bash' : 'sh'
  return 'cmd'
}

/** Lit un fichier importé, ou dit pourquoi il est refusé. */
export function decodeScriptFile(fileName: string, bytes: Uint8Array): ImportResult {
  const extension = importExtension(fileName)
  if (!extension) return { ok: false, problem: 'extension' }
  if (bytes.length > MAX_FILE_BYTES) return { ok: false, problem: 'tooBig' }
  const text = decodeText(bytes)
  // Un fichier sans BOM UTF-16 qui n'est pas de l'UTF-8 mais contient des octets nuls est binaire ;
  // un UTF-16 annoncé par son BOM et illisible est mal encodé.
  const utf16 = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)
  if (text === null) return { ok: false, problem: !utf16 && bytes.includes(0) ? 'binary' : 'encoding' }
  if (BINARY.test(text)) return { ok: false, problem: 'binary' }
  const body = text.replace(/\r\n/g, '\n')
  if (!body.trim()) return { ok: false, problem: 'empty' }
  if (new TextEncoder().encode(body).length > MAX_SCRIPT_BYTES) return { ok: false, problem: 'tooBig' }
  const stem = fileName.slice(0, -extension.length).replace(/\p{Cc}/gu, '').trim()
  const name = [...(stem || 'script')].slice(0, MAX_SCRIPT_NAME_CHARS).join('').trimEnd()
  return { ok: true, name, shell: shellFor(extension, body), body }
}

const EXTENSION: Record<Shell, string> = { powershell: 'ps1', cmd: 'cmd', sh: 'sh', bash: 'sh' }
// Noms de périphériques que Windows refuse comme noms de fichier, extension comprise.
const DEVICE_NAME = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i

/** Nom de fichier d'un script, sans caractère refusé par Windows, macOS ou Linux. */
export function scriptFileName(name: string, shell: Shell): string {
  const stem = [...name.replace(/[\p{Cc}\p{Cf}\\/:*?"<>|]/gu, '_')]
    .slice(0, 100)
    .join('')
    .replace(/^[.\s]+|[.\s]+$/g, '')
  const safe = !stem ? 'script' : DEVICE_NAME.test(stem) ? `_${stem}` : stem
  return `${safe}.${EXTENSION[shell]}`
}

/** Contenu du fichier téléchargé (les paramètres n'y sont pas : aucune valeur n'est exportée). */
export function scriptFileBytes(body: string, shell: Shell): Uint8Array<ArrayBuffer> {
  const lines = body.replace(/\r\n/g, '\n')
  const text = shell === 'powershell' || shell === 'cmd' ? lines.replace(/\n/g, '\r\n') : lines
  const bom = shell === 'powershell' && /[^\u0000-\u007F]/.test(text) ? '\uFEFF' : ''
  return new TextEncoder().encode(`${bom}${text}`)
}

/** Toute la bibliothèque, page par page ; `null` : lecture impossible, à ne pas confondre avec une bibliothèque vide. */
export async function readAllScripts(client: ReturnType<typeof useRmmClient>): Promise<Schemas['ScriptDto'][] | null> {
  const all: Schemas['ScriptDto'][] = []
  let offset: number | undefined
  try {
    for (;;) {
      const { data } = await client.GET('/scripts', { params: { query: { limit: 200, offset } } })
      if (!data) return null
      all.push(...data.items)
      if (data.next_offset === undefined || data.next_offset === null) return all
      offset = data.next_offset
    }
  } catch {
    return null
  }
}
