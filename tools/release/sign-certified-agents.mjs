#!/usr/bin/env node
// Liste signée des versions d'agent certifiées (docs/adr/0049-profil-d-instance-certifie.md § 7, choix C1).
// rmm-server la vérifie avec les clés publiques de son image (crates/server-core/src/certified_agents.rs) ;
// l'administrateur de l'instance l'importe par la console. Procédure : docs/exploitation/versions-certifiees.md.
//
//   node tools/release/sign-certified-agents.mjs keygen --name courante|secours --out <fichier neuf>
//       crée une clé, écrit la clé PRIVÉE CHIFFRÉE dans le fichier (0600) et affiche la ligne publique à
//       coller dans crates/server-core/certified-agents-keys.txt ;
//   node tools/release/sign-certified-agents.mjs sign --key-file <fichier> --draft <projet.json> --out <liste.json>
//       signe le projet `{ number, revoked_keys, entries }` : la date d'émission et le nom de la clé sont
//       ajoutés par l'outil ;
//   node tools/release/sign-certified-agents.mjs verify --list <liste.json>
//       vérifie une liste avec les clés publiques du dépôt et en affiche le contenu, pour la relecture.
//
// La phrase secrète est demandée au terminal, ou lue sur l'entrée standard ; JAMAIS en argument (S11). Ces clés
// ne vont jamais en CI et ne signent rien d'autre.
import { createCipheriv, createDecipheriv, createPrivateKey, randomBytes, scryptSync, sign as edSign, verify as edVerify } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { pathToFileURL } from 'node:url'

import { PublishError } from './errors.mjs'
import { ROOT, keygen, parseUpdateKeys, publicHex } from './sign-update.mjs'

export const CERTIFIED_KEYS_FILE = 'crates/server-core/certified-agents-keys.txt'
export const KEY_NAMES = ['courante', 'secours']
/** Même borne que l'import (choix C2). */
export const MAX_LIST_BYTES = 256 * 1024
export const MIN_PASSPHRASE = 16
const DOMAIN = 'palmi-certified-agents-v1'
const KEY_FORMAT = 'palmi-certified-agents-key-v1'
// 128 Mio par essai de phrase secrète.
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/
const HEX32 = /^[0-9a-f]{64}$/

/** Clés publiques des listes : `courante` et `secours`, ou aucune. */
export function parseCertifiedKeys (text) {
  const keys = parseUpdateKeys(text, CERTIFIED_KEYS_FILE)
  if (keys.length && KEY_NAMES.some((name) => !keys.some((k) => k.name === name))) throw new PublishError(`${CERTIFIED_KEYS_FILE} : les deux clés « courante » et « secours » sont attendues`)
  if (keys.length > KEY_NAMES.length) throw new PublishError(`${CERTIFIED_KEYS_FILE} : deux clés au plus`)
  return keys
}

export const loadCertifiedKeys = (root = ROOT) => parseCertifiedKeys(readFileSync(join(root, CERTIFIED_KEYS_FILE), 'utf8'))

/** Clé privée chiffrée : scrypt puis AES-256-GCM ; la ligne publique est authentifiée avec elle. */
function encryptKey (der, line, passphrase) {
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32, SCRYPT), iv)
  cipher.setAAD(Buffer.from(`${KEY_FORMAT}\n${line}`))
  const data = Buffer.concat([cipher.update(der), cipher.final()])
  const fields = { salt, iv, tag: cipher.getAuthTag(), data }
  return JSON.stringify({ format: KEY_FORMAT, public: line, ...Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.toString('base64')])) }, null, 2)
}

/** Crée une clé dans un fichier chiffré ; rend la ligne publique seulement. */
export function certifiedKeygen ({ out, name, passphrase }) {
  if (!KEY_NAMES.includes(name)) throw new PublishError('--name : « courante » ou « secours »')
  if ([...passphrase].length < MIN_PASSPHRASE) throw new PublishError(`phrase secrète trop courte : ${MIN_PASSPHRASE} caractères au moins`)
  return keygen({ out, name, encode: (der, line) => encryptKey(der, line, passphrase) })
}

/** Ouvre un fichier de `keygen`. Un message d'erreur ne cite jamais ce qui a été lu. */
export function openKey ({ keyFile, passphrase }) {
  if (process.platform !== 'win32' && statSync(keyFile).mode & 0o077) throw new PublishError(`${keyFile} : lisible par d'autres comptes, faire chmod 600`)
  let file
  try {
    file = JSON.parse(readFileSync(keyFile, 'utf8'))
  } catch {
    file = null
  }
  if (file?.format !== KEY_FORMAT) throw new PublishError(`${keyFile} : fichier créé par « sign-certified-agents.mjs keygen » attendu`)
  try {
    const [salt, iv, tag, data] = ['salt', 'iv', 'tag', 'data'].map((name) => Buffer.from(file[name], 'base64'))
    const decipher = createDecipheriv('aes-256-gcm', scryptSync(passphrase, salt, 32, SCRYPT), iv, { authTagLength: 16 })
    decipher.setAAD(Buffer.from(`${KEY_FORMAT}\n${file.public}`))
    decipher.setAuthTag(tag)
    return createPrivateKey({ key: Buffer.concat([decipher.update(data), decipher.final()]), format: 'der', type: 'pkcs8' })
  } catch {
    throw new PublishError(`${keyFile} : phrase secrète fausse ou fichier altéré`)
  }
}

function onlyFields (what, value, fields) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new PublishError(`${what} : objet attendu`)
  const unknown = Object.keys(value).filter((k) => !fields.includes(k))
  const missing = fields.filter((k) => !(k in value))
  if (unknown.length || missing.length) throw new PublishError(`${what} : champs attendus ${fields.join(', ')}`)
}

/** Mêmes règles que rmm-server : une liste signée ici ne doit pas être refusée là-bas. */
export function checkDocument (document, signer, keys) {
  onlyFields('document', document, ['number', 'issued_at', 'key', 'revoked_keys', 'entries'])
  if (!Number.isSafeInteger(document.number) || document.number < 1) throw new PublishError('number : entier positif attendu')
  if (typeof document.issued_at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(document.issued_at) || Number.isNaN(Date.parse(document.issued_at))) throw new PublishError('issued_at : date UTC attendue')
  if (document.key !== signer) throw new PublishError(`key : la liste est signée par « ${signer} »`)
  if (!Array.isArray(document.revoked_keys) || !Array.isArray(document.entries)) throw new PublishError('revoked_keys et entries : listes attendues')
  const revoked = document.revoked_keys
  if (revoked.some((k) => !HEX32.test(k)) || new Set(revoked).size !== revoked.length) throw new PublishError('revoked_keys : clés publiques distinctes attendues (64 chiffres hexadécimaux)')
  if (revoked.length && signer !== 'secours') throw new PublishError('seule la clé de secours peut révoquer une clé')
  if (revoked.includes(keys.find((k) => k.name === signer)?.hex)) throw new PublishError('une clé ne se révoque pas elle-même')
  const seen = new Set()
  for (const [index, entry] of document.entries.entries()) {
    const what = `entrée ${index + 1}`
    onlyFields(what, entry, ['certificate', 'server_version', 'version', 'os', 'arch', 'sha256', 'state'])
    const { certificate } = entry
    // eslint-disable-next-line no-control-regex
    if (typeof certificate !== 'string' || !certificate || certificate !== certificate.trim() || [...certificate].length > 100 || /[\u0000-\u001f\u007f-\u009f]/.test(certificate)) throw new PublishError(`${what} : référence de certificat invalide`)
    for (const name of ['server_version', 'version']) if (typeof entry[name] !== 'string' || !VERSION.test(entry[name])) throw new PublishError(`${what} : ${name} invalide`)
    if (!['windows', 'linux', 'macos', 'android'].includes(entry.os) || !['x86_64', 'aarch64'].includes(entry.arch)) throw new PublishError(`${what} : os ou arch inconnu`)
    if (typeof entry.sha256 !== 'string' || !HEX32.test(entry.sha256)) throw new PublishError(`${what} : sha256 invalide (64 chiffres hexadécimaux minuscules)`)
    if (!['valid', 'withdrawn'].includes(entry.state)) throw new PublishError(`${what} : state vaut « valid » ou « withdrawn »`)
    const id = JSON.stringify([certificate, entry.server_version, entry.version, entry.os, entry.arch])
    if (seen.has(id)) throw new PublishError(`${what} : en double`)
    seen.add(id)
  }
}

const message = (document) => Buffer.from(`${DOMAIN}\n${document}`)

/** Signe un projet de liste ; rend le contenu du fichier à importer. */
export function signList ({ draft, privateKey, keys, issuedAt = new Date() }) {
  const mine = publicHex(privateKey)
  const signer = keys.find((k) => k.hex === mine)?.name
  if (!signer) throw new PublishError(`la clé de signature n'est pas dans ${CERTIFIED_KEYS_FILE} : aucun serveur n'accepterait cette liste`)
  onlyFields('projet', draft, ['number', 'revoked_keys', 'entries'])
  const content = { number: draft.number, issued_at: issuedAt.toISOString().replace(/\.\d+Z$/, 'Z'), key: signer, revoked_keys: draft.revoked_keys, entries: draft.entries }
  checkDocument(content, signer, keys)
  const document = JSON.stringify(content, null, 2)
  const list = `${JSON.stringify({ document, signature: `v1:${edSign(null, message(document), privateKey).toString('hex')}` }, null, 2)}\n`
  if (Buffer.byteLength(list) > MAX_LIST_BYTES) throw new PublishError(`liste trop volumineuse : ${MAX_LIST_BYTES} octets au plus`)
  return list
}

/** Vérifie une liste ; rend son document. Le contenu n'est lu qu'une fois la signature reconnue. */
export function verifyList (text, keys) {
  if (!keys.length) throw new PublishError(`${CERTIFIED_KEYS_FILE} ne contient aucune clé`)
  if (Buffer.byteLength(text) > MAX_LIST_BYTES) throw new PublishError('liste trop volumineuse')
  let file
  try {
    file = JSON.parse(text)
  } catch {
    throw new PublishError('liste illisible')
  }
  onlyFields('liste', file, ['document', 'signature'])
  const hex = /^v1:([0-9a-f]{128})$/.exec(file.signature)?.[1]
  const signer = hex && typeof file.document === 'string' && keys.find((k) => edVerify(null, message(file.document), k.key, Buffer.from(hex, 'hex')))
  if (!signer) throw new PublishError(`signature non valable pour les clés de ${CERTIFIED_KEYS_FILE}`)
  const document = JSON.parse(file.document)
  checkDocument(document, signer.name, keys)
  return document
}

/** Phrase secrète : au terminal sans écho, sinon première ligne de l'entrée standard. */
async function readPassphrase (prompt) {
  const { stdin, stderr } = process
  if (!stdin.isTTY) return readFileSync(0, 'utf8').split(/\r?\n/)[0]
  stderr.write(prompt)
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() })
  const terminal = createInterface({ input: stdin, output: silent, terminal: true })
  try {
    return await new Promise((resolve, reject) => {
      terminal.once('SIGINT', () => reject(new PublishError('abandon')))
      terminal.question('', resolve)
    })
  } finally {
    terminal.close()
    stderr.write('\n')
  }
}

const COMMANDS = { keygen: ['name', 'out'], sign: ['key-file', 'draft', 'out'], verify: ['list'] }

function parseArgs ([command, ...rest]) {
  const names = COMMANDS[command]
  if (!names) throw new PublishError('commande attendue : keygen, sign ou verify')
  const options = {}
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i].replace(/^--/, '')
    if (!rest[i].startsWith('--') || !names.includes(name)) throw new PublishError(`option inconnue pour ${command} : elle n'est pas affichée (une phrase secrète ne se passe jamais en argument)`)
    if (!rest[i + 1]) throw new PublishError(`--${name} : valeur manquante`)
    options[name] = rest[i + 1]
  }
  for (const name of names) if (!options[name]) throw new PublishError(`--${name} requis`)
  return { command, options }
}

/** Écrit un fichier neuf : une liste déjà signée n'est jamais écrasée. */
function writeNew (path, content) {
  try {
    writeFileSync(path, content, { flag: 'wx' })
  } catch (error) {
    throw new PublishError(error.code === 'EEXIST' ? `${path} existe déjà : rien n'est écrasé` : `${path} : écriture impossible (${error.code})`)
  }
}

function read (path) {
  try {
    return readFileSync(path, 'utf8')
  } catch (error) {
    throw new PublishError(`${path} : lecture impossible (${error.code})`)
  }
}

async function main () {
  try {
    const { command, options } = parseArgs(process.argv.slice(2))
    if (command === 'keygen') {
      const passphrase = await readPassphrase(`Phrase secrète (${MIN_PASSPHRASE} caractères au moins) : `)
      if (process.stdin.isTTY && await readPassphrase('Encore une fois : ') !== passphrase) throw new PublishError('les deux saisies diffèrent')
      const line = certifiedKeygen({ out: options.out, name: options.name, passphrase })
      console.log(`clé privée chiffrée écrite : ${options.out} (0600). La garder hors ligne, jamais dans le dépôt ni en CI.`)
      console.log(`ligne publique à coller dans ${CERTIFIED_KEYS_FILE} :\n${line}`)
    } else if (command === 'sign') {
      let draft
      try {
        draft = JSON.parse(read(options.draft))
      } catch (error) {
        throw error instanceof PublishError ? error : new PublishError(`${options.draft} : JSON invalide`)
      }
      const keys = loadCertifiedKeys()
      const privateKey = openKey({ keyFile: options['key-file'], passphrase: await readPassphrase('Phrase secrète : ') })
      writeNew(options.out, signList({ draft, privateKey, keys }))
      console.log(`liste signée écrite : ${options.out}. La faire relire avec « verify » avant de la diffuser.`)
    } else {
      console.log(JSON.stringify(verifyList(read(options.list), loadCertifiedKeys()), null, 2))
    }
  } catch (error) {
    console.error(error instanceof PublishError ? error.message : error)
    process.exitCode = 1
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
