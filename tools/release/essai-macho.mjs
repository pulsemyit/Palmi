// Faux binaire universel macOS signé, pour les tests de la publication (macos-signature.test.mjs,
// publish-agents.test.mjs) : certificats jetables et signature CMS par openssl. Aucun code exécutable.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadMacosCertificate } from './macos-signature.mjs'

const sha256 = (bytes) => createHash('sha256').update(bytes).digest()
const be = (...values) => Buffer.concat(values.map((v) => { const b = Buffer.alloc(4); b.writeUInt32BE(v); return b }))
const le = (...values) => Buffer.concat(values.map((v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b }))
const blob = (magic, ...body) => {
  const content = Buffer.concat(body)
  return Buffer.concat([be(magic, content.length + 8), content])
}

const inTemp = (fn) => {
  const dir = mkdtempSync(join(tmpdir(), 'rmm-macho-'))
  try { return fn(dir) } finally { rmSync(dir, { recursive: true, force: true }) }
}

/** Certificat jetable : `{ key, cert, certificate }` (PEM, puis le format de `loadMacosCertificate`). */
export const disposableCertificate = () => inTemp((dir) => {
  const [key, cert, pin] = ['key.pem', 'cert.pem', 'cert.sha1'].map((n) => join(dir, n))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=essai signature', '-days', '2', '-keyout', key, '-out', cert], { stdio: 'ignore' })
  const fingerprint = execFileSync('openssl', ['x509', '-in', cert, '-noout', '-fingerprint', '-sha1'], { encoding: 'utf8' })
  writeFileSync(pin, fingerprint.replace(/.*=/, '').replaceAll(':', ''))
  return { key: readFileSync(key), cert: readFileSync(cert), certificate: loadMacosCertificate({ certificate: cert, sha1: pin }) }
})

const cmsSign = (signer, content) => inTemp((dir) => {
  const [key, cert, data] = ['key.pem', 'cert.pem', 'data'].map((n) => join(dir, n))
  writeFileSync(key, signer.key)
  writeFileSync(cert, signer.cert)
  writeFileSync(data, content)
  return execFileSync('openssl', ['cms', '-sign', '-binary', '-md', 'sha256', '-signer', cert, '-inkey', key, '-in', data, '-outform', 'DER'], { stdio: ['ignore', 'pipe', 'ignore'] })
})

/** Tranche Mach-O ; sans `signer` : ad hoc ; `signature: false` : aucune signature. */
function slice (cpu, { signer, signature = true, runtime = true, identifier = 'fr.aidalinfo.rmm-agent', requirementSha1, alternate = false }) {
  const codeEnd = 4096 + 100
  const code = Buffer.alloc(codeEnd, cpu & 0xff)
  const layout = (size) => Buffer.concat([
    le(0xfeedfacf, cpu, 0, 2, signature ? 1 : 0, signature ? 16 : 0, 0, 0),
    signature ? le(0x1d, 16, codeEnd, size) : Buffer.alloc(0),
  ])
  if (!signature) {
    layout(0).copy(code)
    return code
  }
  const requirements = blob(0xfade0c01, Buffer.from(identifier), Buffer.from(requirementSha1 ?? signer?.certificate.sha1 ?? '', 'hex'))
  const build = (size) => {
    layout(size).copy(code)
    const name = Buffer.from(`${identifier}\0`)
    const hashes = [sha256(requirements), Buffer.alloc(32), sha256(code.subarray(0, 4096)), sha256(code.subarray(4096))]
    const hashesAt = 48 + name.length + 64
    const directory = blob(0xfade0c02,
      be(0x20100, (signer ? 0 : 0x2) | (runtime ? 0x10000 : 0), hashesAt, 48, 2, 2, codeEnd), Buffer.from([32, 2, 0, 12]), be(0, 0), name, ...hashes)
    const parts = [[0, directory], [2, requirements], ...(alternate ? [[0x1000, directory]] : []), [0x10000, blob(0xfade0b01, signer ? cmsSign(signer, directory) : Buffer.alloc(0))]]
    let offset = 12 + 8 * parts.length
    const index = parts.map(([slot, content]) => {
      const entry = be(slot, offset)
      offset += content.length
      return entry
    })
    return blob(0xfade0cc0, be(parts.length), ...index, ...parts.map(([, content]) => content))
  }
  // Taille réservée d'avance, comme les vrais outils : elle entre dans l'en-tête, donc dans la première page.
  const reserved = 8192
  const built = build(reserved)
  return Buffer.concat([code, built, Buffer.alloc(reserved - built.length)])
}

/** Binaire universel ; `options` pour les deux tranches, `arm64` pour changer la seconde seulement. */
export function universalBinary ({ arm64, ...options }) {
  const slices = [[0x01000007, slice(0x01000007, options)], [0x0100000c, slice(0x0100000c, { ...options, ...arm64 })]]
  let offset = 4096
  const entries = slices.map(([cpu, content]) => {
    const entry = be(cpu, 0, offset, content.length, 12)
    offset += content.length
    return entry
  })
  const header = Buffer.alloc(4096)
  Buffer.concat([be(0xcafebabe, 2), ...entries]).copy(header)
  return Buffer.concat([header, ...slices.map(([, content]) => content)])
}
