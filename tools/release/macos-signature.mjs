// Vérification de la signature du binaire universel macOS avant sa publication (issue #75, ADR 0017),
// appelée par publish-agents.mjs. La preuve est lue dans le BINAIRE, pas dans son manifeste : un agent non
// signé, signé par un autre certificat, altéré ou illisible n'est jamais publié. Sans outil d'Apple ni
// `rcodesign`, absents du poste de l'administrateur : Node seul.
//
// Pour CHAQUE tranche (x86_64 et arm64), même exigence que build/agent-macos/verify.sh à la construction :
//   1. empreinte SHA-256 de chaque page du code égale à celle du répertoire de code (CodeDirectory) ;
//   2. répertoire de code signé (CMS, RSA) par la clé du certificat interne versionné ;
//   3. identifiant de l'agent, hardened runtime (ADR 0033), exigence désignée qui nomme ce certificat
//      (autorisations TCC gardées après une mise à jour).
// Ne vérifie ni la confiance de Gatekeeper, ni une notarisation (l'agent n'en a pas), et ne remplace pas
// `codesign --verify` sur un Mac. Toute structure inattendue est un refus.
// Format : en-têtes publics d'Apple `mach-o/fat.h`, `mach-o/loader.h`, `kern/cs_blobs.h` ; CMS : RFC 5652.
import { X509Certificate, createHash, verify as verifySignature } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { PublishError } from './errors.mjs'

const CERTIFICATE = new URL('../../build/agent-macos/signing-cert.crt', import.meta.url)
const CERTIFICATE_SHA1 = new URL('../../build/agent-macos/signing-cert.sha1', import.meta.url)
const IDENTIFIER = 'fr.aidalinfo.rmm-agent'

const CPUS = new Map([[0x01000007, 'x86_64'], [0x0100000c, 'arm64']])
const LC_CODE_SIGNATURE = 0x1d
const SLOT = { directory: 0, requirements: 2, alternate: 0x1000, cms: 0x10000 }
const FLAG = { adhoc: 0x2, runtime: 0x10000 }
const OID = { signedData: '2a864886f70d010702', messageDigest: '2a864886f70d010904', sha256: '608648016503040201' }

const sha256 = (bytes) => createHash('sha256').update(bytes).digest()

class Refusal extends Error {}
const need = (condition, reason) => {
  if (!condition) throw new Refusal(reason)
}

/** `length` octets à `offset`, ou refus : `subarray` tronquerait en silence. */
function part (bytes, offset, length, what) {
  need(offset >= 0 && length >= 0 && offset + length <= bytes.length, `${what} hors du fichier`)
  return bytes.subarray(offset, offset + length)
}

/** Certificat interne versionné ; refuse un certificat qui n'est pas celui de `signing-cert.sha1`. */
export function loadMacosCertificate ({ certificate = CERTIFICATE, sha1 = CERTIFICATE_SHA1 } = {}) {
  const x509 = new X509Certificate(readFileSync(certificate))
  const actual = x509.fingerprint.replaceAll(':', '').toLowerCase()
  const expected = readFileSync(sha1, 'utf8').trim().toLowerCase()
  if (actual !== expected) throw new PublishError(`certificat macOS versionné (${actual}) différent de signing-cert.sha1 (${expected})`)
  return { sha1: actual, publicKey: x509.publicKey }
}

/** Éléments DER contenus dans `bytes` : `{ tag, body, raw }`. Longueurs définies seulement. */
function der (bytes) {
  const elements = []
  for (let at = 0; at < bytes.length;) {
    let length = bytes.readUInt8(at + 1)
    let header = 2
    if (length & 0x80) {
      const size = length & 0x7f
      need(size >= 1 && size <= 4, 'signature CMS illisible')
      length = bytes.readUIntBE(at + 2, size)
      header += size
    }
    const raw = part(bytes, at, header + length, 'élément CMS')
    elements.push({ tag: raw[0], body: raw.subarray(header), raw })
    at += raw.length
  }
  return elements
}

/** Vérifie que `cms` signe `content` (détaché) avec `publicKey`, RSA et SHA-256. */
function checkCms (cms, content, publicKey) {
  const [contentInfo] = der(cms)
  const [type, wrapped] = der(contentInfo.body)
  need(type.body.toString('hex') === OID.signedData && wrapped?.tag === 0xa0, 'signature CMS illisible')
  const signers = der(der(der(wrapped.body)[0].body).at(-1).body)
  need(signers.length === 1, `un seul signataire attendu, ${signers.length} trouvé(s)`)
  const [, , digest, attributes, , signature] = der(signers[0].body)
  need(der(digest.body)[0].body.toString('hex') === OID.sha256, 'signature CMS sans SHA-256')
  need(attributes.tag === 0xa0 && signature?.tag === 0x04, 'signature CMS illisible')
  const digests = der(attributes.body).map((a) => der(a.body)).filter(([oid]) => oid.body.toString('hex') === OID.messageDigest)
  need(digests.length === 1, 'signature CMS sans empreinte unique')
  need(der(digests[0][1].body)[0].body.equals(sha256(content)), 'la signature ne porte pas sur ce répertoire de code')
  // RFC 5652 § 5.4 : les attributs sont signés sous l'étiquette SET, pas sous [0].
  const signed = Buffer.concat([Buffer.from([0x31]), attributes.raw.subarray(1)])
  need(verifySignature('sha256', signed, publicKey, signature.body), 'signature par un autre certificat que le certificat interne, ou altérée')
}

/** Emplacement de la signature d'une tranche : `LC_CODE_SIGNATURE`, unique et en fin de tranche. */
function findSignature (slice, cpu) {
  need(slice.readUInt32LE(0) === 0xfeedfacf && slice.readUInt32LE(4) === cpu, 'en-tête Mach-O inattendu')
  const found = []
  let at = 32
  for (let left = slice.readUInt32LE(16); left > 0; left--) {
    const size = slice.readUInt32LE(at + 4)
    need(size >= 8, 'commandes Mach-O illisibles')
    if (slice.readUInt32LE(at) === LC_CODE_SIGNATURE) found.push({ offset: slice.readUInt32LE(at + 8), size: slice.readUInt32LE(at + 12) })
    at += size
  }
  need(found.length > 0, 'non signée')
  need(found.length === 1 && found[0].offset + found[0].size === slice.length, 'emplacement de la signature inattendu')
  return found[0].offset
}

function checkSlice (slice, cpu, { sha1, publicKey }) {
  const codeEnd = findSignature(slice, cpu)
  const superBlob = slice.subarray(codeEnd)
  need(superBlob.readUInt32BE(0) === 0xfade0cc0, 'signature illisible')
  const blobs = new Map()
  const count = superBlob.readUInt32BE(8)
  need(count <= 32, 'signature illisible')
  for (let i = 0; i < count; i++) {
    const slot = superBlob.readUInt32BE(12 + 8 * i)
    const offset = superBlob.readUInt32BE(16 + 8 * i)
    need(!blobs.has(slot), 'signature illisible (élément en double)')
    blobs.set(slot, part(superBlob, offset, superBlob.readUInt32BE(offset + 4), 'élément de signature'))
  }

  const directory = blobs.get(SLOT.directory)
  need(directory?.readUInt32BE(0) === 0xfade0c02, 'répertoire de code absent')
  const flags = directory.readUInt32BE(12)
  const cms = blobs.get(SLOT.cms)
  need(!(flags & FLAG.adhoc) && cms?.length > 8, 'signature ad hoc, sans certificat')
  need(cms.readUInt32BE(0) === 0xfade0b01, 'signature CMS illisible')
  checkCms(cms.subarray(8), directory, publicKey)

  need(flags & FLAG.runtime, 'hardened runtime absent')
  const identifierAt = directory.readUInt32BE(20)
  need(part(directory, identifierAt, IDENTIFIER.length + 1, 'identifiant').equals(Buffer.from(`${IDENTIFIER}\0`)), `identifiant différent de ${IDENTIFIER}`)

  // Un seul répertoire de code, en SHA-256 : un second, choisi par le système, échapperait à ce contrôle.
  need(directory[36] === 32 && directory[37] === 2, 'répertoire de code sans SHA-256')
  const hashesAt = directory.readUInt32BE(16)
  const specials = directory.readUInt32BE(24)
  const hash = (index) => part(directory, hashesAt + 32 * index, 32, 'empreinte')
  for (const [slot, blob] of blobs) {
    if (slot === SLOT.directory || slot === SLOT.cms) continue
    need(slot < SLOT.alternate && slot <= specials, `élément de signature inattendu (${slot})`)
    need(hash(-slot).equals(sha256(blob)), `élément de signature altéré (${slot})`)
  }
  const requirements = blobs.get(SLOT.requirements)
  need(requirements?.includes(IDENTIFIER) && requirements.includes(Buffer.from(sha1, 'hex')), 'exigence désignée sans le certificat interne')

  const pageSize = 2 ** directory[39]
  need(pageSize >= 4096 && directory.readUInt32BE(32) === codeEnd, 'le code n’est pas entièrement couvert par la signature')
  need(directory.readUInt32BE(8) < 0x20100 || directory.readUInt32BE(44) === 0, 'répertoire de code inattendu')
  const pages = Math.ceil(codeEnd / pageSize)
  need(directory.readUInt32BE(28) === pages, 'le code n’est pas entièrement couvert par la signature')
  for (let page = 0; page < pages; page++) {
    const code = slice.subarray(page * pageSize, Math.min((page + 1) * pageSize, codeEnd))
    need(hash(page).equals(sha256(code)), 'code altéré après la signature')
  }
}

/** Refuse (`PublishError`) un binaire universel dont chaque tranche n'est pas signée par `certificate`. */
export function checkMacosBinary (path, certificate = loadMacosCertificate()) {
  const bytes = readFileSync(path)
  let where = ''
  try {
    need(bytes.length >= 48 && bytes.readUInt32BE(0) === 0xcafebabe && bytes.readUInt32BE(4) === 2, 'pas un binaire universel à deux architectures')
    const seen = new Set()
    for (const at of [8, 28]) {
      const cpu = bytes.readUInt32BE(at)
      need(CPUS.has(cpu) && !seen.has(cpu), 'architectures x86_64 et arm64 attendues')
      seen.add(cpu)
      where = `tranche ${CPUS.get(cpu)} : `
      checkSlice(part(bytes, bytes.readUInt32BE(at + 8), bytes.readUInt32BE(at + 12), 'tranche'), cpu, certificate)
      where = ''
    }
  } catch (error) {
    // Lecture hors limites ou structure absente : la signature n'est pas vérifiable, donc refusée.
    const reason = error instanceof Refusal ? error.message : `signature illisible (${error.message})`
    throw new PublishError(`${path} : agent macOS refusé, signature par le certificat interne non vérifiée (ADR 0017) : ${where}${reason}. Prendre l'artefact d'un run qui a reçu les secrets RMM_MACOS_SIGNING_*`)
  }
}
