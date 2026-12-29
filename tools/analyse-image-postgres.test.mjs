// Tests de tools/analyse-image-postgres.mjs (issue #74) : job `audit` de .seve/workflows/checks.yml. Rapports repris de
// ceux de seve/trivy@v1 (Trivy 0.75) du 29 décembre 2026, raccourcis.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { byDigest, postgresImage, readReport, run, summary } from './analyse-image-postgres.mjs'

const DIGEST = `sha256:${'a'.repeat(64)}`
const IMAGE = `postgres:17.12-trixie@${DIGEST}`

const report = (rows, ...details) => ['', 'Report Summary', '',
  '┌────────┬──────┬─────────────────┬─────────┐',
  '│ Target │ Type │ Vulnerabilities │ Secrets │',
  ...rows.flatMap((r) => ['├────────┼──────┼─────────────────┼─────────┤', `│ ${r.join(' │ ')} │`]),
  '└────────┴──────┴─────────────────┴─────────┘', 'Legend:', "- '-': Not scanned", '', ...details].join('\n')

const DEBIAN = ['/tmp/oci (debian 13.8)', 'debian']
const DEBIAN_DETAIL = `/tmp/oci (debian 13.8)
======================
Total: 3 (HIGH: 2, CRITICAL: 1)

┌──────────┬────────────────┬──────────┬──────────┬───────────┬───────────────┬────────────┐
│ Library  │ Vulnerability  │ Severity │  Status  │ Installed │ Fixed Version │   Title    │
├──────────┼────────────────┼──────────┼──────────┼───────────┼───────────────┼────────────┤
│ libssl3  │ CVE-2026-00001 │ HIGH     │ fixed    │ 3.5.9     │ 3.5.10        │ openssl: a │
│          │                │          │          │           │               │ suite      │
├──────────┤                │          │          │           │               │            │
│ openssl  │                │          │          │           │               │            │
├──────────┼────────────────┼──────────┼──────────┼───────────┼───────────────┼────────────┤
│ libxml2  │ CVE-2026-00002 │ CRITICAL │ affected │ 2.12.7    │               │ libxml2: b │
└──────────┴────────────────┴──────────┴──────────┴───────────┴───────────────┴────────────┘
`

/** Sortie et code de la commande `rapport` sur un texte. */
function rapport (t, text) {
  const file = join(mkdtempSync(join(tmpdir(), 'rapport-')), 'report.txt')
  writeFileSync(file, text)
  return commande(t, ['rapport', file])
}

function commande (t, argv, options) {
  const lines = []
  t.mock.method(console, 'log', (l) => lines.push(l))
  t.mock.method(console, 'error', (l) => lines.push(l))
  const code = run(argv, options)
  t.mock.restoreAll()
  return { code, text: lines.join('\n') }
}

test('failles trouvées : au rapport, sans échec', (t) => {
  const { code, text } = rapport(t, report([[...DEBIAN, '3', '-']], DEBIAN_DETAIL))
  assert.equal(code, 0)
  assert.match(text, /Paquets Debian 13\.8 : 1 CRITICAL \(0 avec correctif\), 2 HIGH \(2 avec correctif\)/)
  assert.match(text, /CRITICAL CVE-2026-00002 : libxml2 2\.12\.7 → pas de correctif \(affected\)/)
  assert.match(text, /15 jours/)
  assert.doesNotMatch(text, /Aucune faille|NON FAITE/)
})

test('cellules fusionnées par Trivy : valeur du dessus ; cellule vide bordée : vide', () => {
  const { targets: [{ rows }] } = readReport(report([[...DEBIAN, '3', '-']], DEBIAN_DETAIL))
  assert.deepEqual(rows.map((r) => [r.library, r.id, r.severity, r.fixed]), [
    ['libssl3', 'CVE-2026-00001', 'HIGH', '3.5.10'],
    ['openssl', 'CVE-2026-00001', 'HIGH', '3.5.10'],
    ['libxml2', 'CVE-2026-00002', 'CRITICAL', '']
  ])
})

test('« aucune faille » : seulement si les paquets Debian ont été comptés', (t) => {
  const { code, text } = rapport(t, report([[...DEBIAN, '0', '-']]))
  assert.equal(code, 0)
  assert.match(text, /Aucune faille HIGH ni CRITICAL connue/)
})

test('analyse non faite : échec qui le dit, jamais « aucune faille connue »', (t) => {
  const cases = {
    // Rendu réel sur une image sans paquets reconnus : Trivy sort en succès.
    'aucun paquet reconnu': report([['-', '-', '-', '-']]),
    'Debian non analysé': report([[...DEBIAN, '-', '-']]),
    'binaire seul': report([['usr/local/bin/gosu', 'gobinary', '0', '-']]),
    'rapport vide': '',
    'détail absent': report([[...DEBIAN, '3', '-']]),
    'détail incomplet': report([[...DEBIAN, '4', '-']], DEBIAN_DETAIL)
  }
  for (const [name, text] of Object.entries(cases)) {
    const r = rapport(t, text)
    assert.equal(r.code, 1, name)
    assert.match(r.text, /NON FAITE/, name)
    assert.doesNotMatch(r.text, /Aucune faille HIGH/, name)
  }
  // Étape Trivy en échec ou sautée : sa sortie `report` est vide ; ou fichier disparu.
  for (const file of ['', '/inexistant/report.txt']) {
    const r = commande(t, ['rapport', file])
    assert.equal(r.code, 1)
    assert.match(r.text, /NON FAITE/)
  }
})

test('secrets de l’image signalés', () => {
  const read = readReport(report([[...DEBIAN, '0', '-'], ['/etc/ssl/private/x.key', 'text', '-', '1']]))
  assert.match(summary(IMAGE, read), /1 secret/)
})

test('image lue dans le Compose : une seule, avec empreinte', () => {
  const line = (image) => `services:\n  db:\n    image: ${image}\n`
  assert.equal(postgresImage(line(IMAGE) + line(IMAGE)), IMAGE)
  assert.equal(byDigest(IMAGE), `postgres@${DIGEST}`)
  assert.equal(byDigest(`registre:5000/library/${IMAGE}`), `registre:5000/library/postgres@${DIGEST}`)
  assert.throws(() => postgresImage('    # image: postgres:17\n    image: caddy:2\n'), /trouvé 0/)
  assert.throws(() => postgresImage(line(IMAGE) + line(IMAGE.replace('17.12', '18.1'))), /trouvé 2/)
  assert.throws(() => postgresImage(line('postgres:17')), /sans empreinte/)
  assert.match(postgresImage(readFileSync('deploy/compose/docker-compose.yml', 'utf8')), /^postgres:/)
})

test('audit-quotidien.yml : résumé joué même après un échec, version de l’image jamais recopiée', () => {
  const text = readFileSync('.seve/workflows/audit-quotidien.yml', 'utf8')
  const job = /^ {2}image-postgres:\n(?: {4}.*\n|\n)+/m.exec(text)?.[0] ?? ''
  assert.match(job, /if: \$\{\{ !cancelled\(\) \}\}\n\s+cache: false\n\s+run: node tools\/analyse-image-postgres\.mjs rapport/)
  assert.match(job, /exit-code: '0'/)
  assert.equal(job.match(/^ {6}- /gm).length, job.match(/^ {8}cache: false$/gm).length)
  assert.doesNotMatch(text, /postgres:\d|sha256:/)
})
