#!/usr/bin/env node
// Branche de sécurité de la version candidate CSPN (issue #80) : son nom, et ce qui a le droit d'être publié
// depuis elle. Procédure : docs/exploitation/release.md § 6 bis.
//
//   node tools/release/branche-securite.mjs tag <ref> <sha>       # garde d'un run de tag, avant tout secret
//   node tools/release/branche-securite.mjs publication <ref>     # garde de main.yml : main, et rien d'autre
//   node tools/release/branche-securite.mjs copie <dossier>       # veille de nuit : copie de la branche si elle existe
//
// Ces gardes sont un SECOND contrôle. La frontière est tenue par Sève, qui ne remet les secrets de livraison qu'aux
// commits d'une branche de livraison (`seve repo delivery`), et par les règles de branche de GitHub : un commit déjà
// intégré à la branche peut modifier ce fichier. Elles refusent ce que Sève accepterait une fois la branche ouverte :
//   - un tag qui n'est ni sur main ni sur la branche de sécurité, ou qui ne porte pas la version de son commit ;
//   - un tag de la branche au-dessus de la dernière version étiquetée de main : install.sh, `latest` des canaux Sève
//     et le site prendraient cette version pour la dernière ;
//   - main.yml ailleurs que sur main : Flux déploie seul la plus haute version du registre privé.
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
 * Commits propres à chaque branche et étiquettes stables de main. Premier parent seulement : si main fusionnait un jour
 * la branche de sécurité, les commits et les étiquettes de celle-ci ne deviendraient pas pour autant ceux de main.
 */
function readBranches (url) {
  const dir = mkdtempSync(join(tmpdir(), 'rmm-branches-'))
  try {
    // Commits et étiquettes seulement (`tree:0`) : une seconde, sans aucun fichier du dépôt.
    git('lecture de main impossible', 'clone', '-q', '--bare', '--filter=tree:0', '--single-branch', '--branch', 'main', url, dir)
    const own = (ref) => new Set(lines(git(`historique de ${ref} illisible`, '-C', dir, 'rev-list', '--first-parent', ref)))
    const main = own(MAIN)
    let security = new Set()
    if (securityTip(url)) {
      git(`lecture de ${SECURITY_BRANCH} impossible`, '-C', dir, 'fetch', '-q', '--filter=tree:0', 'origin', `+${SECURITY}:${SECURITY}`)
      security = own(SECURITY)
    }
    const tags = lines(git('étiquettes illisibles', '-C', dir, 'for-each-ref', '--format=%(refname:strip=2) %(objectname) %(*objectname)', 'refs/tags'))
      .map((l) => l.split(' ')).filter(([name, object, peeled]) => STABLE.test(name) && main.has(peeled || object))
      .map(([name]) => STABLE.exec(name)[1])
    return { main, security, released: tags.sort(compareSemver) }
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

  const { main, security, released } = readBranches(url)
  if (main.has(sha)) return { version, branch: 'main' }
  if (!security.has(sha)) throw new PublishError(`commit ${sha} hors de main et de ${SECURITY_BRANCH} : rien ne se publie depuis une autre branche`)
  const last = released.at(-1)
  if (!last || compareSemver(version, last) >= 0) {
    throw new PublishError(`v${version} dépasserait la dernière version étiquetée de main (${last ? `v${last}` : 'aucune'}) et serait proposée comme la dernière : publier d'abord une version supérieure depuis main`)
  }
  return { version, branch: SECURITY_BRANCH }
}

/** Garde de main.yml : registre privé (déployé seul en production par Flux), site et images publiques de main. */
export function checkPublication (ref) {
  if (ref !== MAIN) throw new PublishError(`main.yml ne publie que depuis main, pas depuis ${JSON.stringify(ref)}`)
}

/** Copie la tête de la branche de sécurité dans `dir`. Rend `{ sha, version }`, ou `null` si elle n'existe pas. */
export function copyBranch (dir, url = REPOSITORY) {
  if (!securityTip(url)) return null
  git(`copie de ${SECURITY_BRANCH} impossible`, 'clone', '-q', '--depth', '1', '--single-branch', '--branch', SECURITY_BRANCH, url, dir)
  return { sha: git('tête illisible', '-C', dir, 'rev-parse', 'HEAD'), version: productVersion(dir) }
}

const USAGE = 'usage : branche-securite.mjs tag <ref> <sha> | publication <ref> | copie <dossier>'

/** Ligne de commande ; rend le code de sortie. */
export function run (argv, { url = REPOSITORY, output = process.env.SEVE_OUTPUT } = {}) {
  const [command, ...args] = argv
  if (args.length !== { tag: 2, publication: 1, copie: 1 }[command] || args.includes('')) {
    console.error(USAGE)
    return 2
  }
  try {
    if (command === 'tag') {
      const { version, branch } = checkTag({ ref: args[0], sha: args[1], url })
      console.log(`v${version} : commit de ${branch}, publication admise`)
    } else if (command === 'publication') {
      checkPublication(args[0])
      console.log('publication depuis main')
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
