// Branche de sécurité de la version candidate CSPN (issue #80) : job `version` de .seve/workflows/checks.yml.
// 1. Gardes de branche-securite.mjs, sur des dépôts Git témoins : ce qu'un tag a le droit de publier.
// 2. Contrôle STATIQUE des workflows : la garde précède tout secret et toute publication, et aucune autre branche
//    que main et la branche de sécurité n'est écoutée. Le chemin du tag ne tourne qu'à une release.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { checkImages, checkPublication, checkTag, copyBranch, run, SECURITY_BRANCH, securityTip } from './branche-securite.mjs'

const scratch = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rmm-branche-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Arbre réduit à la version du produit. */
function tree (dir, version) {
  mkdirSync(join(dir, 'apps/console'), { recursive: true })
  writeFileSync(join(dir, 'apps/console/package.json'), `${JSON.stringify({ version })}\n`)
  return dir
}

/** Dépôt témoin : `commit(version)` sur la branche courante, `git(…)`. main porte la candidate 0.18.0, étiquetée. */
function repository (t) {
  const dir = scratch(t)
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  let n = 0
  const commit = (version) => {
    tree(dir, version)
    writeFileSync(join(dir, 'n'), String(n++))
    git('add', '-A')
    git('commit', '-q', '-m', `${version} ${n}`)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  const candidate = commit('0.18.0')
  git('tag', 'v0.18.0')
  const url = pathToFileURL(dir).href
  const at = (guard) => (version, sha) => guard({ ref: `refs/tags/v${version}`, sha, root: tree(scratch(t), version), url })
  const publish = (version) => checkPublication({ ref: 'refs/heads/main', root: tree(scratch(t), version), url })
  return { dir, url, git, commit, check: at(checkTag), images: at(checkImages), publish, candidate }
}

/**
 * Fusionne `branch` dans main comme release.md § 6 bis : la fusion locale de `seve task merge`, l'arbre de main repris en
 * entier, puis le commit à deux parents que publie le land. Rend `{ conflict, sha }`.
 */
function mergeIntoMain (repo, branch, { keepMain = true } = {}) {
  repo.git('switch', '-q', 'main')
  let conflict = false
  try { repo.git('merge', '-q', '--no-commit', '--no-ff', branch) } catch { conflict = true }
  if (keepMain) repo.git('restore', '--source=HEAD', '--staged', '--worktree', '--', '.')
  const sha = repo.git('commit-tree', repo.git('write-tree'), '-p', 'main', '-p', branch, '-m', `fusionne ${branch}`)
  repo.git('merge', '--quit')
  repo.git('reset', '-q', '--hard', sha)
  return { conflict, sha }
}

/** Candidate gelée : branche ouverte, corrigée en 0.18.1 et fusionnée ; main est passée en 0.19.0, étiquetée ou non. */
function frozen (t, { branch = SECURITY_BRANCH, tagged = true, merged = true } = {}) {
  const repo = repository(t)
  repo.git('switch', '-q', '-c', branch)
  const fix = repo.commit('0.18.1')
  repo.git('switch', '-q', 'main')
  repo.commit('0.19.0')
  if (tagged) repo.git('tag', 'v0.19.0')
  if (merged) mergeIntoMain(repo, branch)
  return { ...repo, fix }
}

test('tag : un commit de main est admis, avec ou sans branche de sécurité', (t) => {
  const before = repository(t)
  assert.deepEqual(before.check('0.18.0', before.candidate), { version: '0.18.0', branch: 'main' })
  const after = frozen(t)
  // Le commit de la candidate est aussi le départ de la branche : c'est une version de main.
  assert.deepEqual(after.check('0.18.0', after.candidate), { version: '0.18.0', branch: 'main' })
})

test('tag : un commit de la branche de sécurité est admis sous la dernière version étiquetée de main', (t) => {
  const repo = frozen(t)
  assert.deepEqual(repo.check('0.18.1', repo.fix), { version: '0.18.1', branch: SECURITY_BRANCH })
})

test('tag : hors de main et de la branche de sécurité, refusé', (t) => {
  for (const branch of ['autre', `${SECURITY_BRANCH}-2`, `x/${SECURITY_BRANCH}`, 'securite']) {
    const repo = frozen(t, { branch })
    assert.throws(() => repo.check('0.18.1', repo.fix), /hors de main et de securite-cspn/, branch)
  }
  // La branche de sécurité existe, mais le commit est ailleurs.
  const repo = frozen(t)
  repo.git('switch', '-q', '-c', 'autre', repo.candidate)
  const other = repo.commit('0.18.2')
  assert.throws(() => repo.check('0.18.2', other), /hors de main et de securite-cspn/)
  assert.throws(() => repo.check('0.18.2', 'f'.repeat(40)), /hors de main et de securite-cspn/, 'commit inconnu')
})

test('tag : une version de la branche qui passerait pour la dernière est refusée', (t) => {
  // Montée sur main mais pas étiquetée : install.sh ne connaît que les étiquettes.
  const repo = frozen(t, { tagged: false })
  assert.throws(() => repo.check('0.18.1', repo.fix), /dernière version étiquetée de main \(v0\.18\.0\)/)
  // Une étiquette de la branche, ou une pré-version de main, ne compte pas.
  repo.git('tag', 'v0.18.9', repo.fix)
  repo.git('tag', 'v0.19.0-rc.1')
  assert.throws(() => repo.check('0.18.1', repo.fix), /\(v0\.18\.0\)/)
  repo.git('tag', '-a', 'v0.19.0', '-m', 'annotée')
  assert.equal(repo.check('0.18.1', repo.fix).branch, SECURITY_BRANCH)
})

test('tag : la branche fusionnée dans main garde sa règle', (t) => {
  // L'étiquette de la branche, atteignable depuis main par la fusion, n'est pas une version de main.
  const repo = frozen(t, { tagged: false })
  repo.git('tag', 'v0.18.1', repo.fix)
  assert.throws(() => repo.check('0.18.1', repo.fix), /dernière version étiquetée de main \(v0\.18\.0\)/)
  repo.git('tag', 'v0.19.0')
  assert.equal(repo.check('0.18.1', repo.fix).branch, SECURITY_BRANCH)
})

test('tag : posé avant la fusion dans main, refusé avec la marche à suivre', (t) => {
  const repo = frozen(t, { merged: false })
  assert.throws(() => repo.check('0.18.1', repo.fix), /pas encore fusionné dans main.*à la demande sur l'étiquette/)
  assert.throws(() => repo.images('0.18.1', repo.fix), /pas encore fusionné dans main/)
  mergeIntoMain(repo, SECURITY_BRANCH)
  assert.equal(repo.check('0.18.1', repo.fix).branch, SECURITY_BRANCH)
  // Un correctif de plus sur la branche : à fusionner à son tour.
  repo.git('switch', '-q', SECURITY_BRANCH)
  const next = repo.commit('0.18.2')
  assert.throws(() => repo.check('0.18.2', next), /pas encore fusionné dans main/)
  mergeIntoMain(repo, SECURITY_BRANCH)
  assert.equal(repo.check('0.18.2', next).branch, SECURITY_BRANCH)
  assert.equal(repo.check('0.18.1', repo.fix).branch, SECURITY_BRANCH, 'la version précédente reste admise')
})

test('images-securite.yml : une version de la branche seulement', (t) => {
  const repo = frozen(t)
  assert.deepEqual(repo.images('0.18.1', repo.fix), { version: '0.18.1', branch: SECURITY_BRANCH })
  assert.throws(() => repo.images('0.18.0', repo.candidate), /images sont publiées par main\.yml/)
  assert.throws(() => checkImages({ ref: 'refs/heads/main', sha: repo.fix, root: tree(scratch(t), '0.18.1'), url: repo.url }), /étiquette v<version> attendue/)
})

test('fusion : main garde son arbre et sa version, la branche devient son ancêtre', (t) => {
  const repo = frozen(t, { merged: false })
  repo.git('switch', '-q', SECURITY_BRANCH)
  writeFileSync(join(repo.dir, 'propre-a-la-branche'), 'x')
  const fix = repo.commit('0.18.2')
  const before = repo.git('rev-parse', 'main^{tree}')
  const { conflict, sha } = mergeIntoMain(repo, SECURITY_BRANCH)
  assert.equal(conflict, true, 'les deux versions ont bougé : git arrête la fusion')
  assert.equal(repo.git('rev-parse', `${sha}^{tree}`), before)
  assert.equal(existsSync(join(repo.dir, 'propre-a-la-branche')), false)
  repo.git('merge-base', '--is-ancestor', fix, 'main')
  assert.equal(repo.publish('0.19.0'), '0.19.0')
})

test('fusion : main restée à la mineure de la candidate prend le numéro de la branche sans conflit, main.yml le refuse', (t) => {
  const repo = repository(t)
  repo.git('switch', '-q', '-c', SECURITY_BRANCH)
  repo.commit('0.18.1')
  repo.git('switch', '-q', 'main')
  assert.equal(mergeIntoMain(repo, SECURITY_BRANCH, { keepMain: false }).conflict, false)
  const { version } = JSON.parse(readFileSync(join(repo.dir, 'apps/console/package.json'), 'utf8'))
  assert.equal(version, '0.18.1')
  assert.throws(() => repo.publish(version), /pas supérieure à celle de securite-cspn \(0\.18\.1\)/)
})

test('tag : étiquette, commit ou version incohérents, refusés', (t) => {
  const { url, candidate } = repository(t)
  const root = tree(scratch(t), '0.18.0')
  assert.throws(() => checkTag({ ref: 'refs/tags/v0.18.1', sha: candidate, root, url }), /posée sur un commit de version 0\.18\.0/)
  for (const ref of ['refs/heads/main', 'refs/tags/0.18.0', 'refs/tags/v0.18', undefined]) {
    assert.throws(() => checkTag({ ref, sha: candidate, root, url }), /étiquette v<version> attendue/, String(ref))
  }
  assert.throws(() => checkTag({ ref: 'refs/tags/v0.18.0', sha: candidate.slice(0, 12), root, url }), /40 caractères/)
})

test('dépôt injoignable : refus, jamais « branche absente »', (t) => {
  const url = pathToFileURL(join(scratch(t), 'absent')).href
  assert.throws(() => securityTip(url), /lecture de securite-cspn impossible/)
  assert.throws(() => copyBranch(join(scratch(t), 'copie'), url), /impossible/)
  assert.throws(() => checkTag({ ref: 'refs/tags/v0.18.0', sha: 'a'.repeat(40), root: tree(scratch(t), '0.18.0'), url }), /lecture de main impossible/)
})

test('main.yml : main seulement', (t) => {
  const { url } = repository(t)
  const root = tree(scratch(t), '0.18.0')
  assert.equal(checkPublication({ ref: 'refs/heads/main', root, url }), '0.18.0')
  for (const ref of [`refs/heads/${SECURITY_BRANCH}`, 'refs/tags/v0.18.1', 'refs/heads/main2', '', undefined]) {
    assert.throws(() => checkPublication({ ref, root, url }), /que depuis main/, String(ref))
  }
})

test('main.yml : main au-dessus de la version de la branche, sauf tant que la branche n\'a rien à elle', (t) => {
  const open = repository(t)
  open.git('branch', SECURITY_BRANCH)
  assert.equal(open.publish('0.18.0'), '0.18.0', 'branche ouverte sur la candidate, sans autre commit')
  const repo = frozen(t)
  assert.equal(repo.publish('0.19.0'), '0.19.0')
  for (const version of ['0.18.0', '0.18.1']) assert.throws(() => repo.publish(version), /pas supérieure/, version)
  const url = pathToFileURL(join(scratch(t), 'absent')).href
  assert.throws(() => checkPublication({ ref: 'refs/heads/main', root: tree(scratch(t), '0.19.0'), url }), /impossible/)
})

test('veille : copie de la branche quand elle existe, absence dite, sorties de l\'étape', (t) => {
  const dir = scratch(t)
  const output = join(dir, 'sorties')
  assert.equal(run(['copie', join(dir, 'a')], { url: repository(t).url, output }), 0)
  assert.equal(readFileSync(output, 'utf8'), 'presente=false\n')

  const repo = frozen(t)
  assert.equal(run(['copie', join(dir, 'b')], { url: repo.url, output }), 0)
  assert.equal(readFileSync(output, 'utf8'), 'presente=false\npresente=true\nversion=0.18.1\n')
  assert.equal(JSON.parse(readFileSync(join(dir, 'b/apps/console/package.json'), 'utf8')).version, '0.18.1')
})

test('ligne de commande : 1 pour un refus, 2 pour un mauvais usage, branche écrite pour les jobs suivants', (t) => {
  const repo = frozen(t)
  const output = join(scratch(t), 'sorties')
  const at = (version, ...argv) => run(argv, { root: tree(scratch(t), version), url: repo.url, output })
  assert.equal(at('0.19.0', 'publication', 'refs/heads/main'), 0)
  assert.equal(at('0.19.0', 'publication', `refs/heads/${SECURITY_BRANCH}`), 1)
  assert.equal(at('0.18.0', 'tag', 'refs/tags/v0.18.0', repo.candidate), 0)
  assert.equal(at('0.18.1', 'tag', 'refs/tags/v0.18.1', repo.fix), 0)
  assert.equal(at('0.18.1', 'images', 'refs/tags/v0.18.1', repo.fix), 0)
  // Refus : aucune sortie, donc aucun job de publication dans images-securite.yml.
  assert.equal(at('0.18.0', 'images', 'refs/tags/v0.18.0', repo.candidate), 1)
  assert.equal(at('0.18.1', 'tag', 'refs/tags/v0.18.2', repo.fix), 1)
  assert.equal(readFileSync(output, 'utf8'), 'branche=main\nbranche=securite-cspn\nbranche=securite-cspn\n')
  for (const argv of [[], ['tag'], ['tag', 'refs/tags/v1.2.3'], ['images', 'refs/tags/v1.2.3', ''], ['copie'], ['autre', 'x']]) {
    assert.equal(run(argv), 2, argv.join(' '))
  }
})

// --- Workflows ----------------------------------------------------------------------------------------------------

const DIR = '.seve/workflows'
const WORKFLOWS = Object.fromEntries(readdirSync(DIR).filter((f) => f.endsWith('.yml')).map((f) => [f, readFileSync(join(DIR, f), 'utf8')]))

const TAG_GUARD = `name: Garde de la branche (tag)
        if: \${{ startsWith(seve.ref, 'refs/tags/') }}
        cache: false
        env:
          REF: \${{ seve.ref }}
          SHA: \${{ seve.sha }}
        run: node tools/release/branche-securite.mjs tag "$REF" "$SHA"`
const MAIN_GUARD = `name: Garde de la branche (main seulement)
        cache: false
        env:
          REF: \${{ seve.ref }}
        run: node tools/release/branche-securite.mjs publication "$REF"`

const IMAGES_GUARD = `name: Garde de la branche (branche de sécurité seulement)
        cache: false
        env:
          REF: \${{ seve.ref }}
          SHA: \${{ seve.sha }}
        run: node tools/release/branche-securite.mjs images "$REF" "$SHA"`
const PUBLIC = 'rg.fr-par.scw.cloud/pulsemyit-public/'

/** Jobs d'un workflow : `{ name, steps }`, commentaires retirés (jobs à 2 espaces, étapes à 6). */
function jobs (text) {
  return text.slice(text.search(/^jobs:$/m)).split(/^ {2}(?=[A-Za-z0-9_-]+:\s*$)/m).slice(1).map((chunk) => ({
    name: chunk.slice(0, chunk.indexOf(':')),
    steps: chunk.split(/^ {6}- /m).slice(1).map((s) => s.split('\n').filter((l) => !/^\s*(#|$)/.test(l)).join('\n')),
  }))
}

/** Jobs qui publient (`uses`) sans cette garde en première étape, et nombre de jobs vus. */
export function unguarded (text, uses, guard) {
  const publishing = jobs(text).filter((j) => j.steps.some((s) => s.includes(`uses: ${uses}@`)))
  return { seen: publishing.length, errors: publishing.filter((j) => j.steps[0] !== guard).map((j) => j.name) }
}

test('tag : la garde de branche est la première étape de chaque job qui publie une release', () => {
  const seen = {}
  for (const [file, text] of Object.entries(WORKFLOWS)) {
    const r = unguarded(text, 'seve/release', TAG_GUARD)
    assert.deepEqual(r.errors, [], file)
    if (r.seen) seen[file] = r.seen
    else assert.ok(file === 'images-securite.yml' || !/^ {4}tags:/m.test(text), `${file} : écoute les tags sans release, à garder aussi`)
  }
  assert.deepEqual(seen, { 'agent-android.yml': 1, 'agent-linux.yml': 1, 'agent-macos.yml': 1, 'agent-windows.yml': 1, 'images.yml': 3, 'sbom.yml': 1 })
})

test('registres : seuls main.yml et images-securite.yml poussent une image, chacun derrière sa garde', () => {
  const guards = { 'main.yml': [MAIN_GUARD, 4], 'images-securite.yml': [IMAGES_GUARD, 3] }
  for (const [file, text] of Object.entries(WORKFLOWS)) {
    const [guard, count] = guards[file] ?? [undefined, 0]
    assert.deepEqual(unguarded(text, 'seve/docker-push', guard), { seen: count, errors: [] }, file)
  }
})

test('registre privé : nommé, avec sa clé, dans main.yml seulement', () => {
  const code = (text) => text.split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')
  for (const [file, text] of Object.entries(WORKFLOWS)) {
    assert.equal(/aidalinfo-prod|SCW_SCRT_TK_PROD/.test(code(text)), file === 'main.yml', file)
  }
})

test('images-securite.yml : mêmes étapes que main.yml, moins la publication privée', () => {
  const steps = (file, name) => jobs(WORKFLOWS[file]).find((j) => j.name === name).steps.slice(1)
  for (const name of ['rmm-server', 'rmm-console', 'rmm-caddy']) {
    const expected = steps('main.yml', name).filter((s) => !s.includes('uses: seve/docker-push@') || s.includes(`to: ${PUBLIC}`))
    assert.deepEqual(steps('images-securite.yml', name), expected, name)
  }
  assert.deepEqual(jobs(WORKFLOWS['images-securite.yml']).map((j) => j.name), ['origine', 'rmm-server', 'rmm-console', 'rmm-caddy'])
})

test('images-securite.yml : rien ne démarre hors d\'un tag de la branche de sécurité', () => {
  const text = WORKFLOWS['images-securite.yml']
  assert.match(text, /^on:\n {2}push:\n {4}tags: \['v\*'\]\n {2}workflow_dispatch:\n\n/m)
  const conditions = [...text.matchAll(/^ {4}if: (.*)$/mg)].map((m) => m[1])
  const branch = `needs.origine.outputs.branche == '${SECURITY_BRANCH}'`
  assert.deepEqual(conditions, [`\${{ ${branch} }}`, `\${{ !cancelled() && ${branch} }}`, `\${{ ${branch} }}`])
  assert.ok(text.includes('      branche: ${{ steps.garde.outputs.branche }}\n'))
  assert.ok(jobs(text)[0].steps[0].endsWith('run: node tools/release/branche-securite.mjs tag "$REF" "$SHA"'))
})

test('contrôle statique : garde absente, déplacée ou affaiblie, refusée', () => {
  const step = (s) => `      - ${s}\n`
  const wf = (...steps) => `name: x\njobs:\n  j:\n    steps:\n${steps.map(step).join('')}`
  const release = 'name: R\n        uses: seve/release@v1'
  const errors = (...steps) => unguarded(wf(...steps), 'seve/release', TAG_GUARD).errors.length
  assert.equal(errors(TAG_GUARD, release), 0)
  assert.equal(errors(release), 1)
  assert.equal(errors('name: S\n        run: true', TAG_GUARD, release), 1, 'une étape avant la garde')
  assert.equal(errors(`${TAG_GUARD} || true`, release), 1)
  assert.equal(errors(`${TAG_GUARD}\n        continue-on-error: true`, release), 1)
})

test('push : main partout, la branche de sécurité seulement là où rien ne se publie', () => {
  const heard = {}
  for (const [file, text] of Object.entries(WORKFLOWS)) {
    assert.ok(!/^ {4}branches(-ignore)?:\s*$/m.test(text), `${file} : liste de branches sur plusieurs lignes, non lue ici`)
    const found = [...text.matchAll(/^ {4}branches(?:-ignore)?: (.*)$/mg)].map((m) => m[0].trim())
    if (found.length) heard[file] = found
  }
  const both = [`branches: [main, ${SECURITY_BRANCH}]`]
  assert.deepEqual(heard, { 'agent-windows.yml': both, 'deploiement.yml': both, 'main.yml': ['branches: [main]'] })
})
