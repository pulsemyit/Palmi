// Tests de tools/release/macos-signature.mjs (job `version` de .seve/workflows/checks.yml) : la signature est
// lue dans le binaire universel, avec des certificats jetables (essai-macho.mjs).
//
//   node --test tools/release/macos-signature.test.mjs
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PublishError } from './errors.mjs'
import { disposableCertificate, universalBinary } from './essai-macho.mjs'
import { checkMacosBinary, loadMacosCertificate } from './macos-signature.mjs'

const signer = disposableCertificate()
const other = disposableCertificate()
const dir = mkdtempSync(join(tmpdir(), 'rmm-macos-signature-'))
after(() => rmSync(dir, { recursive: true, force: true }))

const check = (bytes, certificate = signer.certificate) => {
  const path = join(dir, 'rmm-agent')
  writeFileSync(path, bytes)
  checkMacosBinary(path, certificate)
}
const refused = (bytes, reason, certificate) => assert.throws(() => check(bytes, certificate), (error) => {
  assert.ok(error instanceof PublishError)
  assert.match(error.message, /agent macOS refusé/)
  assert.match(error.message, reason)
  return true
})
const signed = universalBinary({ signer })
const altered = (offset) => {
  const bytes = Buffer.from(signed)
  bytes[offset] ^= 1
  return bytes
}

test('binaire signé par le certificat attendu : accepté', () => check(signed))

test('binaire non signé, ou signé ad hoc par l’éditeur de liens : refusé', () => {
  refused(universalBinary({ signature: false }), /tranche x86_64 : non signée/)
  refused(universalBinary({}), /signature ad hoc/)
  refused(universalBinary({ signer, arm64: { signature: false } }), /tranche arm64 : non signée/)
})

test('autre certificat : refusé, même s’il prétend être le bon', () => {
  refused(universalBinary({ signer: other }), /autre certificat/)
  refused(universalBinary({ signer: other, requirementSha1: signer.certificate.sha1 }), /autre certificat/)
  refused(signed, /autre certificat/, loadMacosCertificate())
})

test('code ou signature altérés : refusés', () => {
  refused(altered(4096 + 2000), /tranche x86_64 : code altéré/)
  const size = signed.readUInt32BE(8 + 12)
  refused(altered(4096 + size + 4096 + 50), /tranche arm64 : code altéré/)
  // Répertoire de code (identifiant) modifié : la signature ne porte plus sur lui.
  refused(altered(signed.indexOf('fr.aidalinfo.rmm-agent')), /ne porte pas sur ce répertoire de code/)
})

test('signature illisible, tronquée, ou fichier qui n’est pas un binaire universel : refusés', () => {
  refused(altered(4096 + 4096 + 100), /signature illisible/)
  refused(signed.subarray(0, signed.length - 5000), /hors du fichier/)
  refused(Buffer.from('universel'), /pas un binaire universel/)
  refused(Buffer.alloc(0), /pas un binaire universel/)
  const cms = signed.indexOf(Buffer.from([0xfa, 0xde, 0x0b, 0x01]))
  // Type du CMS (OID, après l'en-tête DER de 4 octets), puis dernier octet de la valeur de signature.
  refused(altered(cms + 8 + 4 + 2), /signature CMS illisible/)
  refused(altered(cms + signed.readUInt32BE(cms + 4) - 1), /ou altérée/)
})

test('hardened runtime, identifiant, exigence désignée, second répertoire de code : exigences de verify.sh', () => {
  refused(universalBinary({ signer, runtime: false }), /hardened runtime absent/)
  refused(universalBinary({ signer, identifier: 'fr.exemple.autre-agent' }), /identifiant différent/)
  refused(universalBinary({ signer, requirementSha1: other.certificate.sha1 }), /exigence désignée/)
  refused(universalBinary({ signer, alternate: true }), /élément de signature inattendu/)
})

test('certificat versionné : celui de signing-cert.sha1', () => {
  assert.match(loadMacosCertificate().sha1, /^[0-9a-f]{40}$/)
  const pin = join(dir, 'autre.sha1')
  writeFileSync(pin, other.certificate.sha1)
  assert.throws(() => loadMacosCertificate({ sha1: pin }), /différent de signing-cert.sha1/)
})
