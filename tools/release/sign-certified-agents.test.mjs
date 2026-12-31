// Tests de tools/release/sign-certified-agents.mjs (ADR 0049 § 7 ; job `version` de .seve/workflows/checks.yml).
// Toutes les clés sont jetables, créées à la volée dans un dossier temporaire.
//
//   node --test tools/release/sign-certified-agents.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ROOT, loadUpdateKeys } from './sign-update.mjs'
import { MAX_LIST_BYTES, certifiedKeygen, loadCertifiedKeys, openKey, parseCertifiedKeys, signList, verifyList } from './sign-certified-agents.mjs'

const SCRIPT = join(ROOT, 'tools/release/sign-certified-agents.mjs')
const FIXTURES = join(ROOT, 'crates/server-core/tests/fixtures/certified-agents')
const PASSPHRASE = 'phrase jetable des tests'
const entry = { certificate: 'ESSAI-JETABLE', server_version: '1.0.0', version: '1.0.1', os: 'windows', arch: 'x86_64', sha256: 'ab'.repeat(32), state: 'valid' }
const draft = { number: 3, revoked_keys: [], entries: [entry] }

function scratch (t) {
  const dir = mkdtempSync(join(tmpdir(), 'rmm-certified-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function throwaway (t) {
  const dir = scratch(t)
  const make = (name) => {
    const out = join(dir, `${name}.key`)
    const line = certifiedKeygen({ out, name, passphrase: PASSPHRASE })
    return { out, line, privateKey: openKey({ keyFile: out, passphrase: PASSPHRASE }) }
  }
  const [courante, secours] = [make('courante'), make('secours')]
  return { dir, courante, secours, keys: parseCertifiedKeys(`${courante.line}\n${secours.line}\n`) }
}

test('la clé privée est chiffrée, jamais écrasée, et ne s’ouvre qu’avec sa phrase', (t) => {
  const { courante, secours, dir } = throwaway(t)
  const text = readFileSync(courante.out, 'utf8')
  const der = courante.privateKey.export({ format: 'der', type: 'pkcs8' })
  assert.ok(!Buffer.from(JSON.parse(text).data, 'base64').includes(der.subarray(-32)))
  assert.equal(statSync(courante.out).mode & 0o777, 0o600)
  assert.notEqual(courante.line, secours.line)
  assert.throws(() => openKey({ keyFile: courante.out, passphrase: 'une autre phrase secrète' }), /phrase secrète fausse/)
  assert.throws(() => certifiedKeygen({ out: courante.out, name: 'courante', passphrase: PASSPHRASE }), /existe déjà/)
  assert.throws(() => certifiedKeygen({ out: join(dir, 'x'), name: 'courante', passphrase: 'courte' }), /trop courte/)
  assert.throws(() => certifiedKeygen({ out: join(dir, 'x'), name: 'autre', passphrase: PASSPHRASE }), /--name/)
  assert.ok(!existsSync(join(dir, 'x')))
  // La ligne publique affichée par le fichier est authentifiée.
  const swapped = join(dir, 'echange.key')
  writeFileSync(swapped, JSON.stringify({ ...JSON.parse(text), public: secours.line }), { mode: 0o600 })
  assert.throws(() => openKey({ keyFile: swapped, passphrase: PASSPHRASE }), /altéré/)
  chmodSync(courante.out, 0o644)
  assert.throws(() => openKey({ keyFile: courante.out, passphrase: PASSPHRASE }), /chmod 600/)
})

test('chaque clé signe, et la moindre altération est refusée', (t) => {
  const { courante, secours, keys } = throwaway(t)
  for (const [name, { privateKey }] of Object.entries({ courante, secours })) {
    const list = signList({ draft, privateKey, keys })
    const document = verifyList(list, keys)
    assert.equal(document.key, name)
    assert.deepEqual(document.entries, [entry])
    const file = JSON.parse(list)
    const altered = { ...file, document: file.document.replace('1.0.1', '1.0.2') }
    assert.throws(() => verifyList(JSON.stringify(altered), keys), /signature non valable/)
  }
  assert.throws(() => signList({ draft, privateKey: throwaway(t).courante.privateKey, keys }), /aucun serveur/)
})

test('seule la clé de secours révoque, et jamais elle-même', (t) => {
  const { courante, secours, keys } = throwaway(t)
  const revoke = (line) => ({ ...draft, revoked_keys: [line.split(' ')[1]] })
  assert.ok(signList({ draft: revoke(courante.line), privateKey: secours.privateKey, keys }))
  assert.throws(() => signList({ draft: revoke(secours.line), privateKey: courante.privateKey, keys }), /seule la clé de secours/)
  assert.throws(() => signList({ draft: revoke(secours.line), privateKey: secours.privateKey, keys }), /elle-même/)
})

test('un projet mal formé n’est pas signé', (t) => {
  const { courante, keys } = throwaway(t)
  const wrong = (change) => ({ ...draft, entries: [{ ...entry, ...change }] })
  for (const bad of [
    { ...draft, number: 0 }, { ...draft, number: 1.5 }, { ...draft, autre: 1 }, { number: 1 }, { ...draft, revoked_keys: ['ab'] },
    { ...draft, entries: [entry, entry] }, wrong({ sha256: 'AB'.repeat(32) }), wrong({ state: 'autre' }), wrong({ os: 'beos' }), wrong({ arch: 'mips' }),
    wrong({ version: ' 1' }), wrong({ server_version: '' }), wrong({ certificate: ' ' }), wrong({ certificate: 'A\nB' }), wrong({ autre: 1 }),
  ]) {
    assert.throws(() => signList({ draft: bad, privateKey: courante.privateKey, keys }), { name: 'Error' }, JSON.stringify(bad))
  }
  const many = Array.from({ length: 2000 }, (_, i) => ({ ...entry, version: `1.0.${i}` }))
  assert.ok(JSON.stringify(many).length > MAX_LIST_BYTES)
  assert.throws(() => signList({ draft: { ...draft, entries: many }, privateKey: courante.privateKey, keys }), /volumineuse/)
})

// Même fichier vérifié par crates/server-core/src/certified_agents/tests.rs : les deux formats ne divergent pas.
test('la liste de référence partagée avec rmm-server est valable', () => {
  const keys = parseCertifiedKeys(readFileSync(join(FIXTURES, 'keys.txt'), 'utf8'))
  const document = verifyList(readFileSync(join(FIXTURES, 'list.json'), 'utf8'), keys)
  assert.equal(document.key, 'secours')
  assert.equal(document.number, 7)
  assert.deepEqual(document.revoked_keys, [keys.find((k) => k.name === 'courante').hex])
})

test('clés du dépôt : aucune ou les deux, propres à cet usage, jamais celles des essais', () => {
  const mine = loadCertifiedKeys().map((k) => k.hex)
  const others = [...loadUpdateKeys(), ...parseCertifiedKeys(readFileSync(join(FIXTURES, 'keys.txt'), 'utf8'))].map((k) => k.hex)
  assert.deepEqual(mine.filter((hex) => others.includes(hex)), [])
  const hex = 'ab'.repeat(32)
  assert.throws(() => parseCertifiedKeys(`courante ${hex}\n`), /deux clés/)
})

test('en ligne de commande : phrase secrète par l’entrée standard, rien de privé affiché', (t) => {
  const out = join(scratch(t), 'courante.key')
  const run = (args, input = '') => spawnSync(process.execPath, [SCRIPT, ...args], { input, encoding: 'utf8' })
  const made = run(['keygen', '--name', 'courante', '--out', out], `${PASSPHRASE}\n`)
  assert.equal(made.status, 0, made.stderr)
  assert.match(made.stdout, /\ncourante [0-9a-f]{64}\n/)
  assert.ok(!made.stdout.includes(PASSPHRASE))
  assert.ok(!/seve secrets/.test(made.stdout), 'cette clé ne va jamais en CI')
  assert.ok(openKey({ keyFile: out, passphrase: PASSPHRASE }))
  const refused = run(['keygen', '--passphrase', PASSPHRASE])
  assert.equal(refused.status, 1)
  assert.ok(!refused.stderr.includes(PASSPHRASE))
})
