// Tests de tools/cspn/dossier.mjs (job `dossier-cspn` de .seve/workflows/checks.yml) : vert sur l'arbre
// du dépôt, puis, sur une copie temporaire du dossier, rouge pour chaque écart qu'il doit voir, et
// `--write` qui le remet d'aplomb ; empreintes absentes avant le gel, exigées ensuite.
//
//   node --test tools/cspn/dossier.test.mjs
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkDossier, DOSSIER, MANIFEST, refreshManifest, relativeLinks } from './dossier.mjs'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const script = fileURLToPath(new URL('./dossier.mjs', import.meta.url))

/** Copie le dossier dans un dépôt temporaire, avec les fichiers que ses liens visent. */
function copy (t) {
  const root = mkdtempSync(join(tmpdir(), 'rmm-cspn-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'docs/certification'), { recursive: true })
  cpSync(join(repo, DOSSIER), join(root, DOSSIER), { recursive: true })
  // Cibles des liens : créées vides, seule leur existence compte.
  for (const name of ['README.md', 'SECURITY.md']) writeFileSync(join(root, name), '')
  return root
}

const edit = (root, rel, fn) => writeFileSync(join(root, rel), fn(readFileSync(join(root, rel), 'utf8')))
const manifest = (root) => JSON.parse(readFileSync(join(root, MANIFEST), 'utf8'))

test('le dossier du dépôt est cohérent', () => {
  assert.deepEqual(checkDossier(repo), [])
  const res = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' })
  assert.equal(res.status, 0, res.stderr)
  assert.match(res.stdout, /dossier CSPN : cohérent/)
})

test('relativeLinks ignore URL, ancres seules et courriels, et retire l\'ancre', () => {
  const md = '[a](https://x.fr) [b](#ici) [c](mailto:a@b.fr) [d](02-cible.md#s) [e](../../CDC.md "titre")'
  assert.deepEqual(relativeLinks(md), ['02-cible.md', '../../CDC.md'])
})

// Seuls écarts de la liste des documents : le code visé par les liens et les tests cités est hors de la copie, et
// la revue de gel a ses propres essais (couverture.test.mjs).
const listErrors = (root) => checkDossier(root).filter((e) => / : (empreinte ou taille |document du dossier absent du manifeste)|\.\w+ listé /.test(e))
const change = (root, fn) => edit(root, MANIFEST, (s) => { const m = JSON.parse(s); fn(m); return `${JSON.stringify(m, null, 2)}\n` })
const freeze = (root, date) => change(root, (m) => { m.candidate.freeze_date = date })
const first = `${DOSSIER}/00-synthese-audit.md`
const entry = (root) => manifest(root).documents.find((d) => d.path === first)

test('avant le gel : aucune empreinte, un document se modifie sans toucher au manifeste', (t) => {
  const root = copy(t)
  freeze(root, null)
  refreshManifest(root)
  assert.ok(manifest(root).documents.every((d) => !('sha256' in d) && !('bytes' in d) && d.status))
  const before = readFileSync(join(root, MANIFEST), 'utf8')
  appendFileSync(join(root, first), '\nAjout.\n')
  assert.deepEqual(listErrors(root), [])
  refreshManifest(root)
  assert.equal(readFileSync(join(root, MANIFEST), 'utf8'), before)
  // Une empreinte ramenée par une branche ancienne redonnerait des conflits : refusée, puis retirée.
  change(root, (m) => { m.documents[0].sha256 = '0'.repeat(64) })
  assert.deepEqual(listErrors(root), [`${first} : empreinte ou taille inscrite avant le gel (node tools/cspn/dossier.mjs --write)`])
  refreshManifest(root)
  assert.deepEqual(listErrors(root), [])
})

test('au gel : empreintes exigées, inscrites par --write, puis tout document modifié est refusé', (t) => {
  const root = copy(t)
  freeze(root, null)
  refreshManifest(root)
  const { status } = entry(root)
  const wrong = (path) => `${path} : empreinte ou taille différente du manifeste (node tools/cspn/dossier.mjs --write)`
  freeze(root, '2027-01-15')
  assert.deepEqual(listErrors(root), manifest(root).documents.map((d) => wrong(d.path)), 'date posée sans empreintes')
  refreshManifest(root)
  assert.deepEqual(listErrors(root), [])
  const bytes = readFileSync(join(root, first))
  assert.deepEqual(entry(root), { path: first, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, status })
  appendFileSync(join(root, first), '\nAjout.\n')
  assert.deepEqual(listErrors(root), [wrong(first)])
  refreshManifest(root)
  assert.deepEqual(listErrors(root), [])
  // Taille seule fausse, puis gel retiré : les empreintes partent avec lui.
  change(root, (m) => { m.documents[0].bytes++ })
  assert.deepEqual(listErrors(root), [wrong(first)])
  freeze(root, null)
  refreshManifest(root)
  assert.ok(manifest(root).documents.every((d) => !('sha256' in d) && !('bytes' in d)))
})

test('avant le gel, deux branches fusionnent sans conflit : documents différents, ou même document à deux endroits', (t) => {
  const root = copy(t)
  freeze(root, null)
  refreshManifest(root)
  const git = (...args) => {
    const r = spawnSync('git', ['-C', root, '-c', 'user.name=essai', '-c', 'user.email=essai@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
    assert.equal(r.status, 0, `git ${args[0]} : ${r.stdout}${r.stderr}`)
  }
  git('init', '-q', '-b', 'cible')
  git('add', '.')
  git('commit', '-qm', 'base')
  const branch = (name, work) => {
    git('checkout', '-q', '-b', name, 'cible')
    work()
    refreshManifest(root) // ce que fait chaque tâche avant d'intégrer
    git('commit', '-qam', name)
  }
  branch('a', () => {
    appendFileSync(join(root, DOSSIER, '04-mecanismes-cryptographiques.md'), '\nTâche A.\n')
    edit(root, first, (s) => `Tâche A.\n\n${s}`)
  })
  branch('b', () => {
    appendFileSync(join(root, DOSSIER, '05-menaces-et-risques.md'), '\nTâche B.\n')
    appendFileSync(join(root, first), '\nTâche B.\n')
  })
  git('merge', '-q', '--no-edit', 'a')
  const merged = readFileSync(join(root, first), 'utf8')
  assert.ok(merged.startsWith('Tâche A.') && merged.endsWith('Tâche B.\n'))
  assert.deepEqual(listErrors(root), [])
})

test('un document absent du manifeste est refusé, puis ajouté par --write', (t) => {
  const root = copy(t)
  writeFileSync(join(root, DOSSIER, '16-nouveau.md'), '# Nouveau\n')
  assert.ok(checkDossier(root).includes(`${DOSSIER}/16-nouveau.md : document du dossier absent du manifeste (node tools/cspn/dossier.mjs --write)`))
  refreshManifest(root)
  const added = manifest(root).documents.find((d) => d.path === `${DOSSIER}/16-nouveau.md`)
  assert.equal(added.status, 'draft_not_approved')
  assert.ok(!manifest(root).documents.some((d) => d.path === MANIFEST), 'le manifeste ne se liste pas')
})

test('un document listé mais supprimé est refusé', (t) => {
  const root = copy(t)
  rmSync(join(root, DOSSIER, '05-menaces-et-risques.md'))
  assert.ok(checkDossier(root).includes(`${MANIFEST} : ${DOSSIER}/05-menaces-et-risques.md listé mais absent du dépôt`))
})

test('un lien relatif cassé est refusé, un lien vers un document du dossier est accepté', (t) => {
  const root = copy(t)
  edit(root, `${DOSSIER}/README.md`, (s) => `${s}\n[ok](02-cible-de-securite.md#biens) [ko](99-inexistant.md)\n`)
  refreshManifest(root)
  const errors = checkDossier(root)
  assert.ok(errors.includes(`${DOSSIER}/README.md : lien 99-inexistant.md vers un chemin absent (${DOSSIER}/99-inexistant.md)`))
  assert.ok(!errors.some((e) => e.includes(' : lien 02-cible-de-securite.md')))
})

test('un fichier hors du dossier listé dans « documents » est refusé', (t) => {
  const root = copy(t)
  const m = manifest(root)
  m.documents.push({ path: 'README.md', status: 'draft_not_approved' })
  writeFileSync(join(root, MANIFEST), JSON.stringify(m, null, 2))
  assert.ok(checkDossier(root).includes(`${MANIFEST} : README.md listé dans « documents » mais hors de ${DOSSIER}`))
})

test('un lien qui sort du dépôt est refusé', (t) => {
  const root = copy(t)
  edit(root, `${DOSSIER}/README.md`, (s) => `${s}\n[dehors](../../../../etc/passwd)\n`)
  assert.ok(checkDossier(root).includes(`${DOSSIER}/README.md : lien ../../../../etc/passwd hors du dépôt`))
})

test('un cas d\'essai du plan absent du manifeste, ou l\'inverse, est refusé', (t) => {
  const root = copy(t)
  edit(root, `${DOSSIER}/08-plan-evaluation-et-recette.md`, (s) => s.replace('| TEST-46 |', '| TEST-47 |'))
  const errors = checkDossier(root)
  assert.ok(errors.includes('TEST-47 : dans le plan (08), absent du manifeste'))
  assert.ok(errors.includes('TEST-46 : dans le manifeste, absent du plan (08)'))
})

test('un cas d\'essai en double dans le manifeste est refusé', (t) => {
  const root = copy(t)
  const m = manifest(root)
  m.evaluation_tests.cases.push({ ...m.evaluation_tests.cases[0] })
  writeFileSync(join(root, MANIFEST), JSON.stringify(m, null, 2))
  assert.ok(checkDossier(root).includes(`${MANIFEST} : cas TEST-01 en double`))
})

test('un chantier du manifeste absent du registre est refusé', (t) => {
  const root = copy(t)
  const m = manifest(root)
  m.issues.new_children.push({ key: 'DOS-99', number: 999, priority: 'P2' })
  writeFileSync(join(root, MANIFEST), JSON.stringify(m, null, 2))
  assert.ok(checkDossier(root).includes(`${DOSSIER}/14-registre-issues.md : chantier #999 (DOS-99) du manifeste absent du registre`))
})

test('un manifeste illisible est refusé', (t) => {
  const root = copy(t)
  writeFileSync(join(root, MANIFEST), '{ pas du JSON')
  assert.match(checkDossier(root)[0], /13-manifeste-evaluation\.json : JSON illisible/)
})

test('un argument inconnu sort en code 2', () => {
  const res = spawnSync(process.execPath, [script, '--inconnu'], { encoding: 'utf8' })
  assert.equal(res.status, 2)
  assert.match(res.stderr, /usage/)
})
