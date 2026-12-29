#!/usr/bin/env node
// Branche de sécurité de la version candidate CSPN (issue #80) : son nom, et ce qui a le droit d'être publié
// depuis elle. Procédure : docs/exploitation/release.md § 6 bis.
//
//   node tools/release/branche-securite.mjs tag <ref> <sha>       # garde d'un run de tag, avant tout secret
//   node tools/release/branche-securite.mjs images <ref> <sha>    # garde d'images-securite.yml : tag de la branche seulement
//   node tools/release/branche-securite.mjs publication <ref>     # garde de main.yml : main, à une version à elle
//   node tools/release/branche-securite.mjs copie <dossier>       # veille de nuit : copie de la branche si elle existe
//
// Ces gardes sont un SECOND contrôle. La frontière est tenue par Sève, qui ne remet les secrets de livraison qu'aux
// commits d'une branche de livraison (`seve repo delivery`), et par les règles de branche de GitHub : un commit déjà
// intégré à la branche peut modifier ce fichier. Elles refusent ce que Sève accepterait une fois la branche ouverte :
//   - un tag qui n'est ni sur main ni sur la branche de sécurité, ou qui ne porte pas la version de son commit ;
//   - un tag de la branche posé avant sa fusion dans main : Sève n'y remet aucun secret (choix de l'éditeur, c_ukc05r) ;
//   - un tag de la branche au-dessus de la dernière version étiquetée de main : install.sh, `latest` des canaux Sève
//     et le site prendraient cette version pour la dernière ;
//   - main.yml ailleurs que sur main : Flux déploie seul la plus haute version du registre privé ;
//   - main.yml à un numéro de la branche : une fusion mal résolue publierait le code de main sous ce numéro, au registre
//     public compris, où il est immuable.
//
// L'état des branches est lu sur GitHub, dépôt public, sans compte : le miroir du runner peut être en retard et ne
// contient que les branches suivies par Sève. GitHub injoignable : refus, jamais « branche absente ».
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { PublishError } from './errors.mjs'
import { compareSemver } from './version.mjs'

/** Seul nom accepté, à côté de main. Les workflows l'écrivent en toutes lettres : branche-securite.test.mjs les compare. */
export const SECURITY_BRANCH = 'securite-cspn'
export const REPOSITORY = 'https://github.com/pulsemyit/Palmi.git'

const MAIN = 'refs/heads/main'
const SECURITY = `refs/heads/${SECURITY_BRANCH}`
const TAG = /^refs\/tags\/v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/
const STABLE = /^v(\d+\.\d+\.\d+)$/
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/

function git (what, ...args) {
  const r = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  if (r.error) throw new PublishError(`${what} : ${r.error.message}`)
  if (r.status !== 0) throw new PublishError(`${what} : ${r.stderr.trim() || `git a rendu ${r.status}`}`)
  return r.stdout.trim()
}

const lines = (text) => (text === '' ? [] : text.split('\n'))

/** Commit de tête de la branche de sécurité, `null` si elle n'existe pas. Dépôt injoignable : erreur. */
export function securityTip (url = REPOSITORY) {
  const found = lines(git(`lecture de ${SECURITY_BRANCH} impossible`, 'ls-remote', url, SECURITY))
    .map((l) => l.split('\t')).find(([, ref]) => ref === SECURITY)
  return found ? found[0] : null
}

/** Version du produit dans un arbre de travail (source : apps/console/package.json, voir version.mjs). */
function productVersion (root) {
  const { version } = JSON.parse(readFileSync(join(root, 'apps/console/package.json'), 'utf8'))
  if (!VERSION.test(version ?? '')) throw new PublishError(`version du produit illisible : ${JSON.stringify(version)}`)
  return version
}

/**
 * Commits propres à chaque branche, étiquettes stables de main, et `reachable` : tout ce que main contient, fusions
 * comprises. Les commits propres suivent le premier parent seulement : main fusionne la branche de sécurité avant chaque
 * étiquette, et les commits et étiquettes de celle-ci ne deviennent pas pour autant ceux de main.
 */
function readBranches (url) {
  const dir = mkdtempSync(join(tmpdir(), 'rmm-branches-'))
  try {
    // Commits et étiquettes seulement (`tree:0`) : une seconde, sans aucun fichier du dépôt.
    git('lecture de main impossible', 'clone', '-q', '--bare', '--filter=tree:0', '--single-branch', '--branch', 'main', url, dir)
    const commits = (...args) => new Set(lines(git(`historique de ${args.at(-1)} illisible`, '-C', dir, 'rev-list', ...args)))
    const own = (ref) => commits('--first-parent', ref)
    const main = own(MAIN)
    let security = new Set()
    if (securityTip(url)) {
      git(`lecture de ${SECURITY_BRANCH} impossible`, '-C', dir, 'fetch', '-q', '--filter=tree:0', 'origin', `+${SECURITY}:${SECURITY}`)
      security = own(SECURITY)
    }
    const tags = lines(git('étiquettes illisibles', '-C', dir, 'for-each-ref', '--format=%(refname:strip=2) %(objectname) %(*objectname)', 'refs/tags'))
      .map((l) => l.split(' ')).filter(([name, object, peeled]) => STABLE.test(name) && main.has(peeled || object))
      .map(([name]) => STABLE.exec(name)[1])
    return { main, security, reachable: commits(MAIN), released: tags.sort(compareSemver) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Refuse un tag qui ne doit rien publier. Rend `{ version, branch }`. */
export function checkTag ({ ref, sha, root = '.', url = REPOSITORY }) {
  const version = TAG.exec(ref ?? '')?.[1]
  if (!version) throw new PublishError(`étiquette v<version> attendue, reçu ${JSON.stringify(ref)}`)
  if (!/^[0-9a-f]{40}$/.test(sha ?? '')) throw new PublishError(`commit complet de 40 caractères attendu, reçu ${JSON.stringify(sha)}`)
  const actual = productVersion(root)
  if (actual !== version) throw new PublishError(`étiquette v${version} posée sur un commit de version ${actual}`)

  const { main, security, reachable, released } = readBranches(url)
  if (main.has(sha)) return { version, branch: 'main' }
  if (!security.has(sha)) throw new PublishError(`commit ${sha} hors de main et de ${SECURITY_BRANCH} : rien ne se publie depuis une autre branche`)
  // La règle de Sève : un tag ne reçoit les secrets de livraison que si main contient son commit.
  if (!reachable.has(sha)) {
    throw new PublishError(`commit ${sha} de ${SECURITY_BRANCH} pas encore fusionné dans main : ce run n'a aucun secret, et le relancer n'en donnera pas. Fusionner la branche dans main, puis lancer les workflows à la demande sur l'étiquette`)
  }
  const last = released.at(-1)
  if (!last || compareSemver(version, last) >= 0) {
    throw new PublishError(`v${version} dépasserait la dernière version étiquetée de main (${last ? `v${last}` : 'aucune'}) et serait proposée comme la dernière : publier d'abord une version supérieure depuis main`)
  }
  return { version, branch: SECURITY_BRANCH }
}

/** Garde d'images-securite.yml : un tag admis ET de la branche. Les images de main sont publiées par main.yml. */
export function checkImages (options) {
  const checked = checkTag(options)
  if (checked.branch !== SECURITY_BRANCH) throw new PublishError(`v${checked.version} est une version de ${checked.branch} : ses images sont publiées par main.yml`)
  return checked
}

/**
 * Garde de main.yml : registre privé (déployé seul en production par Flux), site et images publiques de main. Dès que la
 * branche de sécurité a un commit à elle, main doit porter une version supérieure à la sienne.
 */
export function checkPublication ({ ref, root = '.', url = REPOSITORY }) {
  if (ref !== MAIN) throw new PublishError(`main.yml ne publie que depuis main, pas depuis ${JSON.stringify(ref)}`)
  const version = productVersion(root)
  const dir = mkdtempSync(join(tmpdir(), 'rmm-publication-'))
  try {
    const branch = copyBranch(join(dir, 'branche'), url)
    if (!branch || compareSemver(version, branch.version) > 0) return version
    // Branche ouverte sans rien de plus que la candidate : ce numéro est encore celui de main.
    if (readBranches(url).main.has(branch.sha)) return version
    throw new PublishError(`main porte la version ${version}, qui n'est pas supérieure à celle de ${SECURITY_BRANCH} (${branch.version}) : fusion mal résolue, ou main pas encore passée à la mineure suivante`)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** Copie la tête de la branche de sécurité dans `dir`. Rend `{ sha, version }`, ou `null` si elle n'existe pas. */
export function copyBranch (dir, url = REPOSITORY) {
  if (!securityTip(url)) return null
  git(`copie de ${SECURITY_BRANCH} impossible`, 'clone', '-q', '--depth', '1', '--single-branch', '--branch', SECURITY_BRANCH, url, dir)
  return { sha: git('tête illisible', '-C', dir, 'rev-parse', 'HEAD'), version: productVersion(dir) }
}

const USAGE = 'usage : branche-securite.mjs tag <ref> <sha> | images <ref> <sha> | publication <ref> | copie <dossier>'

/** Ligne de commande ; rend le code de sortie. */
export function run (argv, { root = '.', url = REPOSITORY, output = process.env.SEVE_OUTPUT } = {}) {
  const [command, ...args] = argv
  if (args.length !== { tag: 2, images: 2, publication: 1, copie: 1 }[command] || args.includes('')) {
    console.error(USAGE)
    return 2
  }
  try {
    if (command === 'tag' || command === 'images') {
      const { version, branch } = (command === 'tag' ? checkTag : checkImages)({ ref: args[0], sha: args[1], root, url })
      console.log(`v${version} : commit de ${branch}, publication admise`)
      if (output) appendFileSync(output, `branche=${branch}\n`)
    } else if (command === 'publication') {
      console.log(`publication depuis main, version ${checkPublication({ ref: args[0], root, url })}`)
    } else {
      const copy = copyBranch(args[0], url)
      console.log(copy ? `${SECURITY_BRANCH} : ${copy.sha}, version ${copy.version}` : `aucune branche ${SECURITY_BRANCH} : rien à surveiller`)
      if (output) appendFileSync(output, copy ? `presente=true\nversion=${copy.version}\n` : 'presente=false\n')
    }
    return 0
  } catch (error) {
    if (!(error instanceof PublishError)) throw error
    console.error(`branche de sécurité : ${error.message}`)
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = run(process.argv.slice(2))
