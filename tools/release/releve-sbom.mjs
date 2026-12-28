#!/usr/bin/env node
// Relevé des composants (SBOM CycloneDX 1.6) d'une version PUBLIÉE : ADR 0048, issue #74. Appelé par
// .seve/workflows/sbom.yml au tag `v*`, sans jamais retenir la publication elle-même.
//
// Les artefacts décrits sont ceux que l'on distribue, relus là où chacun les prend : images du registre
// public, agents des pages publiques Sève. Rien n'est construit ici pour être décrit. Le code Rust et le module
// navigateur ne disent pas tout ce qu'ils contiennent : le graphe Cargo du commit publié et une reconstruction
// de la console avec cartes de source complètent l'observation, qui sert ensuite de contre-épreuve.
//
//   node tools/release/releve-sbom.mjs attendre    --version <x.y.z> [--delai <minutes>]
//   node tools/release/releve-sbom.mjs telecharger --version <x.y.z> --pieces <dossier>
//   node tools/release/releve-sbom.mjs produire    --version <x.y.z> --commit <sha> --sources <dossier> --pieces <dossier> --sortie <dossier>
//   node tools/release/releve-sbom.mjs verifier    <sortie> --version <x.y.z> --commit <sha>
//
// `produire` n'écrit RIEN s'il manque un artefact, un type de composant ou une explication : la liste des
// manques sort sur la sortie d'erreur, code 1. Un relevé incomplet n'existe donc pas, il se voit au run rouge.
// Une vulnérabilité connue n'est ni cherchée ni signalée ici : ce contrôle appartient à seve/trivy.
// Sortie identique à l'octet d'une exécution à l'autre : les dates viennent des artefacts, pas de l'horloge.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { gunzipSync, inflateRawSync } from 'node:zlib'
import { INVENTORY, compare, formatTable, observe, parseTable, sbom } from '../cspn/inventaire.mjs'
import { PublishError } from './errors.mjs'
import { inspectOci } from './paquet-livraison.mjs'
import { loadPublicConfig, stagePublicRelease } from './public-releases.mjs'
import { RELEVE_INDEX, RELEVE_SCHEMA, checkReleve } from './verifier-sbom.mjs'
import { COMMIT, sha256Of, walk } from './verifier-dist.mjs'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
export const REGISTRY = 'rg.fr-par.scw.cloud/pulsemyit-public'
const PROJECT_SOURCE = 'https://github.com/pulsemyit/Palmi'
const UNKNOWN_LICENSE = 'non relevée'
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/

/** Artefacts d'une version. `base` : Dockerfile, puis étapes où chercher l'image de base (la première épinglée ; celle
 *  de Caddy s'appelait `runtime` jusqu'à la 0.17.26). `attendus` : types de composants sans lesquels le relevé est incomplet. */
export const ARTEFACTS = [
  { id: 'rmm-server-linux-amd64', image: 'rmm-server', systeme: 'linux/amd64', paquet: 'rmm-server', cibles: ['x86_64-unknown-linux-gnu'], base: ['build/server/Dockerfile', 'runtime'], attendus: ['cargo', 'std-rust', 'deb', 'natif'] },
  { id: 'rmm-console-linux-amd64', image: 'rmm-console', systeme: 'linux/amd64', base: ['build/console/Dockerfile', 'runtime'], attendus: ['npm', 'deb', 'natif', 'donnees'] },
  { id: 'rmm-caddy-linux-amd64', image: 'rmm-caddy', systeme: 'linux/amd64', base: ['deploy/compose/caddy/Dockerfile', 'base', 'runtime'], attendus: ['go', 'apk', 'natif'] },
  { id: 'agent-windows-x86_64', canal: 'agent-windows-x86_64', systeme: 'windows/x86_64', paquet: 'rmm-agent-windows-host', cibles: ['x86_64-pc-windows-msvc'] },
  { id: 'agent-windows-aarch64', canal: 'agent-windows-aarch64', systeme: 'windows/aarch64', paquet: 'rmm-agent-windows-host', cibles: ['aarch64-pc-windows-msvc'] },
  { id: 'agent-linux-x86_64', canal: 'agent-linux-bin-x86_64', paquets: 'agent-linux', systeme: 'linux/x86_64', paquet: 'rmm-agent', cibles: ['x86_64-unknown-linux-gnu'] },
  { id: 'agent-linux-aarch64', canal: 'agent-linux-bin-aarch64', paquets: 'agent-linux', systeme: 'linux/aarch64', paquet: 'rmm-agent', cibles: ['aarch64-unknown-linux-gnu'] },
  { id: 'agent-macos', canal: 'agent-macos', systeme: 'macos/universel', paquet: 'rmm-agent', cibles: ['x86_64-apple-darwin', 'aarch64-apple-darwin'] },
  { id: 'agent-android', canal: 'agent-android', systeme: 'android/arm64-v8a et x86_64', paquet: 'rmm-agent-android', cibles: ['aarch64-linux-android', 'x86_64-linux-android'] },
]
const RUST_EXPECTED = ['cargo', 'std-rust', 'natif']

/** Ce que le relevé ne dit pas, écrit dans l'index pour qu'un lecteur ne le découvre pas seul. */
const LIMITS = [
  'Paquets système et outils des images de construction : non relevés (échantillon : document 19 du dossier CSPN, version 0.17.20).',
  'Dépendances npm de construction et de test de la console : non relevées ; elles sont dans pnpm-lock.yaml.',
  'Dépendances de test Rust : non relevées ; elles sont dans Cargo.lock.',
  'PostgreSQL : image tierce, non construite par le projet ; absente de ce relevé.',
  'Archives d\'images de images.yml et images arm64 : absentes de ce relevé.',
  'preuve « resolu » : composant du graphe Cargo du commit publié, sans trace lisible dans le binaire.',
  'preuve « compile » : composant vu dans la reconstruction de la console au même commit, pas dans l\'image.',
]

const execFileAsync = promisify(execFile)
async function run (command, args, options = {}) {
  try {
    const { stdout } = await execFileAsync(command, args, { encoding: 'utf8', maxBuffer: 2 ** 30, ...options })
    return stdout
  } catch (error) {
    const reason = String(error.stderr || error.message).trim().split('\n').slice(-3).join(' | ')
    throw new PublishError(`${command} ${args[0]} : ${reason}`)
  }
}

const text = (path) => readFileSync(path, 'utf8')
const json = (path) => JSON.parse(text(path))
const encode = encodeURIComponent
const isoSeconds = (date) => new Date(date).toISOString().replace(/\.\d+Z$/, 'Z')
const row = (type, nom, version, fields) => ({ portee: 'execution', type, nom, version, licence: UNKNOWN_LICENSE, source: '', empreinte: '', preuve: 'constate', note: '', ...fields })
const key = (r) => `${r.type} ${r.nom} ${r.version}`
const notes = (...parts) => parts.filter(Boolean).join(' ; ')

// --- Sources du commit publié -----------------------------------------------------------------------

/** Licences déjà relevées au document 19. Même version : reprise. Autre version : reprise, et la note le dit. */
export function licenceReference (root = REPO) {
  const exact = new Map()
  const byName = new Map()
  for (const a of json(join(root, INVENTORY, 'artefacts.json')).artefacts) {
    for (const r of parseTable(text(join(root, INVENTORY, a.inventaire))).rows) {
      if (r.licence === UNKNOWN_LICENSE) continue
      exact.set(key(r), r.licence)
      byName.set(`${r.type} ${r.nom}`, r)
    }
  }
  return (type, nom, version) => {
    if (exact.has(`${type} ${nom} ${version}`)) return { licence: exact.get(`${type} ${nom} ${version}`), note: '' }
    const other = byName.get(`${type} ${nom}`)
    return other ? { licence: other.licence, note: `licence relevée sur la version ${other.version}` } : { licence: UNKNOWN_LICENSE, note: '' }
  }
}

/** Empreintes et origines de Cargo.lock : « nom version » → { source, checksum }. */
export function cargoLock (content) {
  const locked = new Map()
  for (const block of content.split('[[package]]').slice(1)) {
    const field = (name) => new RegExp(`^${name} = "([^"]+)"$`, 'm').exec(block)?.[1]
    locked.set(`${field('name')} ${field('version')}`, { source: field('source') ?? null, checksum: field('checksum') ?? null })
  }
  return locked
}

/** Empreintes de pnpm-lock.yaml : « nom version » → sha512 hexadécimal. */
export function pnpmLock (content) {
  const locked = new Map()
  const packages = content.slice(content.indexOf('\npackages:\n'), content.indexOf('\nsnapshots:\n'))
  for (const [, name, version, integrity] of packages.matchAll(/^ {2}'?((?:@[^/'\s]+\/)?[^@'\s]+)@([^'\s:]+)'?:\n {4}resolution: \{integrity: sha512-([A-Za-z0-9+/=]+)/gm)) {
    locked.set(`${name} ${version}`, Buffer.from(integrity, 'base64').toString('hex'))
  }
  return locked
}

/** Image de base, épinglée par empreinte : première de ces étapes du Dockerfile qui en a une. */
export function baseImage (dockerfile, ...stages) {
  const pinned = new Map()
  for (const [, image, tag, digest, name] of dockerfile.matchAll(/^FROM (?:--platform=\S+ )?([^\s@]+):([^\s@:]+)@sha256:([0-9a-f]{64}) AS (\S+)$/gm)) {
    pinned.set(name, { image, tag, digest })
  }
  return stages.map((s) => pinned.get(s)).find(Boolean) ?? null
}

/** Valeur d'un ARG ou d'une variable ENV de Dockerfile. */
export const dockerVariable = (dockerfile, name) => new RegExp(`^(?:ARG |ENV | +)${name}=([^\\s\\\\]+)`, 'm').exec(dockerfile)?.[1] ?? null

// --- Rust -------------------------------------------------------------------------------------------

/** Lignes de `cargo tree --prefix none --format '{p}|{f}|{l}'`. */
export function parseTree (output) {
  const packages = new Map()
  for (const line of output.split('\n').filter(Boolean)) {
    const m = /^(\S+) v(\S+?)((?: \([^)]*\))*)\|([^|]*)\|(.*)$/.exec(line)
    if (!m) throw new PublishError(`cargo tree : ligne inattendue « ${line} »`)
    packages.set(`${m[1]} ${m[2]}`, { nom: m[1], version: m[2], local: /\((?:\/|[A-Za-z]:\\)/.test(m[3]), procMacro: m[3].includes('(proc-macro)'), features: m[4].split(',').filter(Boolean), licence: m[5] || UNKNOWN_LICENSE })
  }
  return packages
}

const tree = async (ctx, args, edges, options = {}) => parseTree(await ctx.run('cargo', ['tree', '--locked', '--prefix', 'none', '--no-dedupe', '--format', '{p}|{f}|{l}', '-e', edges, ...args], { cwd: ctx.sources, ...options }))

/** Crates dont la construction peut compiler du code natif, d'après `cargo metadata`. */
export function nativeCrates (metadata) {
  const compilers = ['cc', 'cmake', 'nasm-rs', 'autotools', 'meson-next', 'zig-build']
  return new Set(metadata.packages.filter((p) => p.links || p.dependencies.some((d) => d.kind === 'build' && compilers.includes(d.name))).map((p) => `${p.name} ${p.version}`))
}

/** Lignes natives des crates embarqués ; un crate à code natif sans entrée valable est un manque. */
function nativeRows (ctx, execution, gaps) {
  const rows = []
  for (const [id, p] of execution) {
    if (!ctx.native.has(id)) continue
    const known = ctx.declared.crates.find((c) => c.crate === p.nom)
    if (!known) gaps.push(`${id} : crate à code natif, absent de releve-sbom.json`)
    else if (known.sauf_fonctionnalite) {
      if (p.features.includes(known.sauf_fonctionnalite)) gaps.push(`${id} : fonctionnalité ${known.sauf_fonctionnalite} active, code natif à décrire dans releve-sbom.json`)
    } else if (known.crate_version && known.crate_version !== p.version) gaps.push(`${id} : releve-sbom.json décrit le code natif de la version ${known.crate_version}`)
    else rows.push(row('natif', known.nom, known.version ?? p.version, { licence: known.licence ?? p.licence, source: known.source, preuve: 'lu', note: known.note ?? '' }))
  }
  return rows
}

async function rustRows (ctx, artefact, gaps) {
  const rows = new Map()
  const only = new Map() // composant → cibles où il est embarqué
  for (const target of artefact.cibles) {
    const args = ['-p', artefact.paquet, '--target', target]
    const execution = await tree(ctx, args, 'normal,no-proc-macro')
    for (const [id, p] of execution) {
      const locked = ctx.cargoLock.get(id)
      if (!p.local && !locked?.checksum) gaps.push(`${id} : sans empreinte dans Cargo.lock`)
      const r = row('cargo', p.nom, p.version, p.local
        ? { licence: p.licence, source: PROJECT_SOURCE, preuve: 'resolu', note: 'code du projet' }
        : { licence: p.licence, source: `pkg:cargo/${p.nom}@${encode(p.version)}`, empreinte: locked?.checksum ? `sha256:${locked.checksum}` : '', preuve: 'resolu', note: p.features.length ? `fonctionnalités : ${p.features.join(',')}` : '' })
      rows.set(key(r), r)
      only.set(key(r), [...(only.get(key(r)) ?? []), target])
    }
    for (const r of nativeRows(ctx, execution, gaps)) rows.set(key(r), r)
    for (const p of (await standardLibrary(ctx, target)).values()) {
      if (p.local && p.nom !== 'compiler_builtins') continue // core, alloc, std… : une seule ligne « bibliothèque standard »
      const r = row('std-rust', p.nom, p.version, { licence: p.licence, source: `pkg:cargo/${p.nom}@${encode(p.version)}`, preuve: 'resolu', note: 'livré précompilé avec la bibliothèque standard Rust' })
      rows.set(key(r), r)
    }
    for (const [id, p] of await tree(ctx, args, 'normal,build')) {
      const r = row('cargo', p.nom, p.version, { portee: 'construction', licence: p.licence, source: p.local ? PROJECT_SOURCE : `pkg:cargo/${p.nom}@${encode(p.version)}`, empreinte: ctx.cargoLock.get(id)?.checksum ? `sha256:${ctx.cargoLock.get(id).checksum}` : '', preuve: 'resolu', note: p.procMacro ? 'macro procédurale, exécutée par le compilateur' : 'script ou outil de construction' })
      if (!rows.has(`construction ${key(r)}`)) rows.set(`construction ${key(r)}`, r)
    }
  }
  for (const [id, targets] of only) {
    if (targets.length < artefact.cibles.length) rows.get(id).note = notes(rows.get(id).note, `seulement ${targets.join(', ')}`)
  }
  // Un crate embarqué ne figure qu'une fois, même s'il sert aussi à construire.
  for (const [id, r] of rows) if (r.portee === 'construction' && rows.has(key(r))) rows.delete(id)
  const { release, commit } = ctx.rustc
  rows.set('std', row('natif', 'bibliothèque standard Rust', release, { licence: 'MIT OR Apache-2.0', source: `https://github.com/rust-lang/rust/tree/${commit}/library`, note: 'commit de rustc lu dans le binaire' }))
  return [...rows.values()]
}

/** Crates liés dans la bibliothèque standard distribuée, résolus sur ses propres sources (rust-src). */
async function standardLibrary (ctx, target) {
  const manifest = join(ctx.rustc.sysroot, 'lib/rustlib/src/rust/library/std/Cargo.toml')
  if (!existsSync(manifest)) throw new PublishError('sources de la bibliothèque standard absentes : composant rust-src de la toolchain')
  return tree(ctx, ['--manifest-path', manifest, '-p', 'std', '--features', 'backtrace,panic-unwind', '--target', target], 'normal,no-proc-macro', { env: { ...process.env, RUSTC_BOOTSTRAP: '1' } })
}

/** Le binaire publié doit porter le commit du compilateur interrogé : sinon le graphe n'est pas le sien. */
function checkCompiler (ctx, content, name, gaps) {
  const commits = new Set([...content.matchAll(/\/rustc\/([0-9a-f]{40})/g)].map((m) => m[1]))
  if (commits.size !== 1 || !commits.has(ctx.rustc.commit)) gaps.push(`${name} : compilé par rustc ${[...commits].join(', ') || 'inconnu'}, relevé fait avec ${ctx.rustc.commit}`)
}

function linkedRows (ctx, artefact, binaries, gaps) {
  return ctx.declared.liees.filter((l) => l.artefacts.includes(artefact.id)).flatMap((l) => {
    const version = dockerVariable(text(join(ctx.sources, l.dockerfile)), l.variable)
    if (!version) gaps.push(`${l.nom} : ${l.variable} absent de ${l.dockerfile}`)
    const found = !l.marque || binaries.every((b) => b.includes(l.marque))
    if (!found) gaps.push(`${l.nom} : plus de trace dans le binaire, releve-sbom.json à revoir`)
    return version && found ? [row('natif', l.nom, version, { source: l.source, preuve: l.marque ? 'constate' : 'lu', note: notes(l.note, `version lue dans ${l.dockerfile} (${l.variable})`) })] : []
  })
}

// --- Images -----------------------------------------------------------------------------------------

/** Extrait l'image linux/amd64 d'une archive OCI ; rend son empreinte, son commit et sa date. */
export async function extractImage (archive, root, exec = run) {
  const { digest, platforms } = inspectOci(archive) // vérifie chaque blob contre son empreinte
  const image = platforms.find((p) => p.platform === 'linux/amd64')
  if (!image) throw new PublishError(`${basename(archive)} : pas d'image linux/amd64`)
  const layout = mkdtempSync(join(tmpdir(), 'releve-oci-'))
  try {
    await exec('tar', ['-xf', archive, '-C', layout])
    const blob = (d) => join(layout, 'blobs/sha256', d.slice('sha256:'.length))
    const manifest = json(blob(image.digest))
    mkdirSync(root, { recursive: true })
    for (const layer of manifest.layers) {
      const names = await exec('tar', ['-tf', blob(layer.digest)])
      if (/(^|\/)\.wh\./m.test(names)) throw new PublishError(`${basename(archive)} : une couche efface des fichiers d'une autre, relevé impossible en l'état`)
      await exec('tar', ['--no-same-owner', '-xf', blob(layer.digest), '-C', root])
      await exec('chmod', ['-R', 'u+rwX', root])
    }
    return { digest, sha256: image.digest.slice('sha256:'.length), revision: image.revision, date: isoSeconds(json(blob(manifest.config.digest)).created) }
  } finally {
    rmSync(layout, { recursive: true, force: true })
  }
}

const stanzas = (content) => content.split(/\n\n+/).map((s) => (name) => new RegExp(`^${name}: ?(.+)$`, 'm').exec(s)?.[1])

/** Paquets système : base dpkg de distroless, base apk d'Alpine. */
export function systemRows (root, licences) {
  const rows = []
  const add = (type, nom, version, source, licence) => {
    const known = licence ? { licence, note: '' } : licences(type, nom, version)
    rows.push(row(type, nom, version, { source, ...known }))
  }
  const dpkg = join(root, 'var/lib/dpkg/status.d')
  if (existsSync(dpkg)) {
    const release = /^VERSION_ID="?(\d+)/m.exec(text(join(root, 'etc/os-release')))?.[1]
    for (const file of readdirSync(dpkg).filter((f) => !f.endsWith('.md5sums'))) {
      for (const field of stanzas(text(join(dpkg, file)))) {
        if (field('Package')) add('deb', field('Package'), field('Version'), `pkg:deb/debian/${encode(field('Package'))}@${encode(field('Version'))}?arch=${field('Architecture')}&distro=debian-${release}`)
      }
    }
  }
  const apk = join(root, 'lib/apk/db/installed')
  if (existsSync(apk)) for (const field of stanzas(text(apk))) if (field('P')) add('apk', field('P'), field('V'), `pkg:apk/alpine/${encode(field('P'))}@${encode(field('V'))}?arch=${field('A')}`, field('L'))
  return rows
}

function goRows (ctx, root, seen, gaps) {
  const sums = new Map(text(join(ctx.sources, 'deploy/compose/caddy/build/go.sum')).split('\n').filter(Boolean).map((l) => l.split(' ')).map(([name, version, sum]) => [`${name} ${version}`, sum]))
  const rows = [...seen].filter((c) => c.startsWith('go ')).map((c) => c.split(' ')).map(([, nom, version]) => {
    const sum = sums.get(`${nom} ${version}`)
    if (!sum) gaps.push(`go ${nom} ${version} : absent de go.sum`)
    const known = ctx.licences('go', nom, version)
    return row('go', nom, version, { ...known, source: `pkg:golang/${nom}@${version}`, note: notes(`go.sum ${sum}`, known.note) })
  })
  const toolchain = /\xff Go buildinf:[\s\S]{2,64}?go(\d+\.\d+(?:\.\d+)?)/.exec(readFileSync(join(root, 'usr/bin/caddy')).toString('latin1'))?.[1]
  if (!toolchain) gaps.push('caddy : version de Go illisible dans le binaire')
  else rows.push(row('natif', 'bibliothèque standard et environnement Go', toolchain, { licence: 'BSD-3-Clause', source: 'https://go.dev/dl/', note: 'version lue dans le binaire' }))
  return rows
}

// --- Console ----------------------------------------------------------------------------------------

const PNPM_SOURCE = /node_modules\/\.pnpm\/([^/\n]+)\/node_modules\/((?:@[^/\n]+\/)?[^/\n]+)/g
const NODE_NAMES = { ares: 'c-ares', uv: 'libuv' }
// Interfaces et tables de données d'ICU : pas des composants distincts.
const NODE_IGNORED = ['node', 'modules', 'napi', 'unicode', 'cldr', 'tz']

/**
 * Fichiers `_nuxt` de l'image contre ceux de la reconstruction, cartes de source mises à part. Le module de
 * traduction inscrit dans le fichier d'entrée des clés tirées du chemin de construction
 * (`locale_fr_46json_<8 hexa>`) : neutralisées, ainsi que le nom de ce fichier. Aucune autre différence n'est admise.
 */
export function compareClient (published, rebuilt) {
  const contents = (dir) => walk(dir).map((f) => f.path).filter((p) => /\.(js|css)$/.test(p))
    .map((path) => ({ path, hash: createHash('sha256').update(text(join(dir, path)).replace(/_46json_[0-9a-f]{8}\b/g, '_46json')).digest('hex') }))
  const again = new Set(contents(rebuilt).map((f) => f.hash))
  const image = contents(published)
  return { total: image.length, differents: image.filter((f) => !again.has(f.hash)).map((f) => f.path) }
}

/** Paquets npm nommés par les cartes de source du navigateur. */
export function clientPackages (dir) {
  const found = new Set()
  for (const { path } of walk(dir)) {
    if (!path.endsWith('.map')) continue
    for (const [, store, name] of json(join(dir, path)).sources.join('\n').matchAll(PNPM_SOURCE)) {
      const version = store.slice(name.replace('/', '+').length + 1).match(/^\d[^(_]*/)?.[0]
      if (version) found.add(`${name} ${version}`)
    }
  }
  return found
}

/** Licences déclarées par les paquets installés dans les sources : « nom version » → licence. */
function npmLicences (sources) {
  const found = new Map()
  const store = join(sources, 'node_modules/.pnpm')
  for (const dir of readdirSync(store)) {
    const modules = join(store, dir, 'node_modules')
    if (!existsSync(modules)) continue
    const names = readdirSync(modules).flatMap((n) => (n.startsWith('@') ? readdirSync(join(modules, n)).map((m) => `${n}/${m}`) : [n]))
    for (const name of names) {
      const file = join(modules, name, 'package.json')
      if (!existsSync(file)) continue
      const { version, license } = json(file)
      const value = typeof license === 'string' ? license : license?.type
      if (value) found.set(`${name} ${version}`, value)
    }
  }
  return found
}

async function consoleRows (ctx, root, seen, gaps) {
  const rows = []
  const published = join(root, 'app/.output/public/_nuxt')
  const rebuilt = join(ctx.sources, 'apps/console/.output/public/_nuxt')
  const client = existsSync(rebuilt) ? clientPackages(rebuilt) : new Set()
  if (!client.size) gaps.push('console : reconstruction sans carte de source, composants du navigateur inconnus')
  else {
    const { total, differents } = compareClient(published, rebuilt)
    ctx.log(`console : ${total - differents.length} fichiers du navigateur sur ${total} identiques à la reconstruction`)
    if (!total || differents.length) gaps.push(`console : ${differents.length} fichiers du navigateur sur ${total} différents de la reconstruction (${differents.slice(0, 5).join(', ')})`)
  }
  const server = new Set([...seen].filter((c) => c.startsWith('npm ')).map((c) => c.slice('npm '.length)))
  // Collections d'icônes : fondues dans le serveur sans carte de source, version lue au verrou.
  const manifest = json(join(ctx.sources, 'apps/console/package.json'))
  const icons = new Set(Object.keys(manifest.dependencies).filter((n) => n.startsWith('@iconify-json/')).flatMap((n) => [...ctx.pnpmLock.keys()].filter((k) => k.startsWith(`${n} `))))
  const licences = npmLicences(ctx.sources)
  for (const id of new Set([...server, ...client, ...icons])) {
    const [nom, version] = id.split(' ')
    const integrity = ctx.pnpmLock.get(id)
    if (!integrity) gaps.push(`npm ${id} : absent de pnpm-lock.yaml`)
    const where = icons.has(id) ? 'collection d\'icônes fondue dans le serveur, sans carte de source' : server.has(id) ? (client.has(id) ? 'présent côté serveur et navigateur' : 'présent côté serveur') : 'présent côté navigateur'
    rows.push(row('npm', nom, version, { licence: licences.get(id) ?? UNKNOWN_LICENSE, source: `pkg:npm/${nom.replace('@', '%40')}@${encode(version)}`, empreinte: integrity ? `sha512:${integrity}` : '', preuve: server.has(id) ? 'constate' : icons.has(id) ? 'lu' : 'compile', note: where }))
  }
  // Node.js dit lui-même ce qu'il embarque : exécuté avec le chargeur et les bibliothèques de l'image.
  const libraries = ['usr/lib/x86_64-linux-gnu', 'lib/x86_64-linux-gnu'].map((d) => join(root, d)).join(':')
  const versions = JSON.parse(await ctx.run(join(root, 'lib64/ld-linux-x86-64.so.2'), ['--library-path', libraries, join(root, 'nodejs/bin/node'), '-p', 'JSON.stringify(process.versions)'], { env: {} }))
  const node = versions.node
  rows.push(row('natif', 'Node.js', node, { licence: 'MIT', source: `https://nodejs.org/dist/v${node}/`, note: 'binaire /nodejs/bin/node de l\'image distroless' }))
  const inside = (name, version, preuve, note) => {
    const nom = `${NODE_NAMES[name] ?? name} (dans Node.js)`
    const known = ctx.licences('natif', nom, version)
    rows.push(row('natif', nom, version, { ...known, source: `https://github.com/nodejs/node/tree/v${node}/deps`, preuve, note: notes(note, known.note) }))
  }
  for (const [name, version] of Object.entries(versions)) {
    if (version && !NODE_IGNORED.includes(name)) inside(name, version.replace(/-.*$/, ''), 'constate', 'version inscrite dans la table process.versions du binaire')
  }
  // Deux bibliothèques absentes de cette table : lues dans les sources de la même version.
  for (const [name, file, pattern] of [['histogram', 'histogram/include/hdr/hdr_histogram_version.h', /HDR_HISTOGRAM_VERSION "([^"]+)"/], ['minimatch', 'minimatch/package.json', /"version": "([^"]+)"/]]) {
    const response = await ctx.fetch(`https://raw.githubusercontent.com/nodejs/node/v${node}/deps/${file}`)
    const version = response.ok ? pattern.exec(await response.text())?.[1] : null
    if (version) inside(name, version, 'lu', `version lue dans les sources de Node.js ${node}`)
    else gaps.push(`${name} (dans Node.js) : version illisible dans les sources de Node.js ${node}, HTTP ${response.status}`)
  }
  return rows
}

function fileRows (ctx, artefact, root, gaps) {
  return ctx.declared.fichiers.filter((f) => f.artefact === artefact.id).flatMap((f) => {
    const dir = join(root, f.dossier)
    const found = existsSync(dir) ? Object.fromEntries(readdirSync(dir).filter((n) => !n.endsWith('.txt')).sort().map((n) => [n, sha256Of(join(dir, n))])) : {}
    if (JSON.stringify(found) !== JSON.stringify(f.empreintes)) {
      gaps.push(`${f.nom} : fichiers de ${f.dossier} différents de releve-sbom.json`)
      return []
    }
    return [row('donnees', f.nom, f.version, { licence: f.licence, source: f.source, note: f.note })]
  })
}

async function imageFacts (ctx, artefact, gaps) {
  const dir = join(ctx.pieces, 'images', artefact.image)
  const root = join(dir, 'racine')
  const image = json(join(dir, 'image.json'))
  if (image.revision !== ctx.commit) gaps.push(`image construite sur ${image.revision ?? 'un commit inconnu'}, ${ctx.commit} attendu`)
  const seen = observe(root)
  const rows = systemRows(root, ctx.licences)
  const [dockerfile, ...stages] = artefact.base
  const base = baseImage(text(join(ctx.sources, dockerfile)), ...stages)
  if (!base) gaps.push(`image de base illisible dans ${dockerfile} (étape ${stages.join(' ou ')})`)
  else rows.push(row('natif', `image ${base.image}`, base.tag, { ...ctx.licences('natif', `image ${base.image}`, base.tag), source: base.image.startsWith('gcr.io/distroless/') ? 'https://github.com/GoogleContainerTools/distroless' : `https://hub.docker.com/_/${base.image}`, empreinte: `sha256:${base.digest}`, preuve: 'lu', note: 'image de base, épinglée par empreinte ; ses paquets sont détaillés' }))
  if (artefact.paquet) {
    rows.push(...await rustRows(ctx, artefact, gaps))
    checkCompiler(ctx, readFileSync(join(root, 'usr/local/bin', artefact.paquet)).toString('latin1'), artefact.paquet, gaps)
  }
  if (artefact.image === 'rmm-console') rows.push(...await consoleRows(ctx, root, seen, gaps))
  if (artefact.image === 'rmm-caddy') rows.push(...goRows(ctx, root, seen, gaps))
  rows.push(...fileRows(ctx, artefact, root, gaps))
  return { rows, seen, subject: { nom: `${REGISTRY}/${artefact.image}:v${ctx.version}`, type: 'container', sha256: image.sha256, empreinte_de: 'manifeste OCI', date: image.date } }
}

// --- Agents -----------------------------------------------------------------------------------------

/** Fichiers d'une archive zip (APK) dont le nom correspond : nom → contenu. */
export function unzip (archive, pattern) {
  const files = new Map()
  const end = archive.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  if (end < 0) throw new PublishError('archive zip illisible')
  let at = archive.readUInt32LE(end + 16)
  for (let n = archive.readUInt16LE(end + 10); n > 0; n -= 1) {
    const [method, size, nameLength, extra, comment, local] = [archive.readUInt16LE(at + 10), archive.readUInt32LE(at + 20), archive.readUInt16LE(at + 28), archive.readUInt16LE(at + 30), archive.readUInt16LE(at + 32), archive.readUInt32LE(at + 42)]
    const name = archive.toString('utf8', at + 46, at + 46 + nameLength)
    if (pattern.test(name)) {
      const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28)
      const data = archive.subarray(start, start + size)
      files.set(name, method === 0 ? data : inflateRawSync(data))
    }
    at += 46 + nameLength + extra + comment
  }
  return files
}

/** Flux gzip possibles d'un paquet : membres de l'archive `ar` d'un .deb, sinon chaque motif gzip (.rpm). */
function * gzipStreams (file) {
  const magic = Buffer.from([0x1f, 0x8b, 0x08])
  if (file.toString('latin1', 0, 8) === '!<arch>\n') {
    for (let at = 8; at + 60 <= file.length;) {
      const size = Number(file.toString('latin1', at + 48, at + 58))
      if (!Number.isInteger(size)) throw new PublishError('archive .deb illisible')
      const member = file.subarray(at + 60, at + 60 + size)
      if (member.indexOf(magic) === 0) yield member
      at += 60 + size + (size % 2) // membres alignés sur deux octets
    }
    return
  }
  for (let at = file.indexOf(magic); at >= 0; at = file.indexOf(magic, at + 1)) yield file.subarray(at)
}

/** Un paquet .deb ou .rpm contient-il ce binaire, octet pour octet ? (contenu compressé par gzip) */
export function packageContains (file, binary) {
  for (const stream of gzipStreams(file)) {
    try {
      if (gunzipSync(stream).includes(binary)) return true
    } catch (error) {
      if (!/^(Z_|ERR_)/.test(error.code ?? '')) throw error // un motif gzip dans un en-tête n'est pas un flux : suivant
    }
  }
  return false
}

async function agentFacts (ctx, artefact, gaps) {
  const channel = join(ctx.pieces, 'agents', artefact.canal)
  const { manifest, date } = json(join(channel, 'canal.json'))
  if (manifest.version !== ctx.version || manifest.commit !== ctx.commit) gaps.push(`agent ${manifest.version} du commit ${manifest.commit}, ${ctx.version} du commit ${ctx.commit} attendu`)
  const [file] = manifest.files
  const path = join(channel, file.path)
  const seen = new Set()
  const content = []
  if (artefact.canal === 'agent-android') {
    const work = mkdtempSync(join(tmpdir(), 'releve-apk-'))
    try {
      for (const [name, data] of unzip(readFileSync(path), /^lib\/[^/]+\/[^/]+\.so$/)) {
        writeFileSync(join(work, basename(name)), data)
        for (const c of observe(join(work, basename(name)))) seen.add(c)
        content.push([name, data.toString('latin1')])
      }
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
    if (content.length !== artefact.cibles.length) gaps.push(`${content.length} bibliothèques natives dans l'APK, ${artefact.cibles.length} attendues`)
  } else {
    for (const c of observe(path)) seen.add(c)
    content.push([file.name, readFileSync(path).toString('latin1')])
  }
  for (const [name, c] of content) checkCompiler(ctx, c, name, gaps)
  const rows = [...await rustRows(ctx, artefact, gaps), ...linkedRows(ctx, artefact, content.map(([, c]) => c), gaps)]
  const distributions = []
  if (artefact.paquets) {
    const dir = join(ctx.pieces, 'agents', artefact.paquets)
    const packages = existsSync(join(dir, 'canal.json')) ? json(join(dir, 'canal.json')).manifest.files.filter((f) => f.arch === file.arch) : []
    if (!packages.length) gaps.push(`paquets ${artefact.paquets} absents`)
    for (const p of packages) {
      if (packageContains(readFileSync(join(dir, p.path)), readFileSync(path))) distributions.push({ nom: p.name, sha256: p.sha256 })
      else gaps.push(`${p.name} ne contient pas le binaire publié`)
    }
  }
  return { rows, seen, distributions, subject: { nom: file.name, type: 'application', sha256: file.sha256, empreinte_de: 'fichier', date } }
}

// --- Assemblage -------------------------------------------------------------------------------------

/** SBOM et ligne d'index d'un artefact, ou ses manques. */
async function describeArtefact (ctx, artefact) {
  const gaps = []
  const failed = ctx.failures[artefact.id]
  if (failed) return { gaps: [`artefact manquant : ${failed}`] }
  const facts = await (artefact.image ? imageFacts : agentFacts)(ctx, artefact, gaps)
  const { rows, errors } = parseTable(formatTable(facts.rows), artefact.id)
  gaps.push(...errors)
  const { unexpected, confirmed } = compare(rows, facts.seen)
  gaps.push(...unexpected.map((c) => `${c} : présent dans l'artefact, inexpliqué par les sources du commit`))
  if (!confirmed.length) gaps.push('aucun composant reconnu dans l\'artefact')
  for (const r of rows) if (r.portee === 'execution' && r.preuve === 'resolu' && facts.seen.has(key(r))) r.preuve = 'constate'
  for (const type of artefact.attendus ?? RUST_EXPECTED) if (!rows.some((r) => r.portee === 'execution' && r.type === type)) gaps.push(`aucun composant de type ${type}`)
  if (gaps.length) return { gaps: [...new Set(gaps)] }
  const subject = { id: artefact.id, version: ctx.version, ...facts.subject }
  const bom = JSON.parse(sbom(subject, rows, 'cyclonedx'))
  bom.metadata.component.properties = [{ name: 'rmm:commit', value: ctx.commit }, { name: 'rmm:systeme', value: artefact.systeme }]
  const count = (test) => rows.filter(test).length
  return {
    gaps,
    bom: `${JSON.stringify(bom, null, 2)}\n`,
    entry: {
      ...subject,
      commit: ctx.commit,
      systeme: artefact.systeme,
      ...(facts.distributions?.length ? { distributions: facts.distributions } : {}),
      composants: { execution: count((r) => r.portee === 'execution'), construction: count((r) => r.portee === 'construction'), constates: count((r) => r.portee === 'execution' && r.preuve === 'constate'), licences_non_relevees: count((r) => r.licence === UNKNOWN_LICENSE) },
    },
  }
}

/** Relevé complet d'une version dans `sortie`, ou liste des manques et aucun fichier. */
export async function produce ({ version, commit, sources, pieces, sortie, artefacts = ARTEFACTS, declared = json(new URL('./releve-sbom.json', import.meta.url)), exec = run, fetch: doFetch = fetch, log = console.log }) {
  if (!VERSION.test(version) || !COMMIT.test(commit)) throw new PublishError('version x.y.z et commit de 40 caractères attendus')
  if (existsSync(sortie) && readdirSync(sortie).length) throw new PublishError(`${sortie} n'est pas vide`)
  const options = { cwd: sources }
  const verbose = await exec('rustc', ['-vV'], options)
  const ctx = {
    version, commit, sources, pieces, declared, log, run: exec, fetch: doFetch,
    failures: json(join(pieces, 'telechargement.json')),
    licences: licenceReference(),
    cargoLock: cargoLock(text(join(sources, 'Cargo.lock'))),
    pnpmLock: pnpmLock(text(join(sources, 'pnpm-lock.yaml'))),
    native: nativeCrates(JSON.parse(await exec('cargo', ['metadata', '--locked', '--format-version', '1'], options))),
    rustc: { release: /^release: (.+)$/m.exec(verbose)?.[1], commit: /^commit-hash: (.+)$/m.exec(verbose)?.[1], sysroot: (await exec('rustc', ['--print', 'sysroot'], options)).trim() },
  }
  const gaps = []
  const done = []
  for (const artefact of artefacts) {
    const result = await describeArtefact(ctx, artefact)
    gaps.push(...result.gaps.map((g) => `${artefact.id} : ${g}`))
    if (result.gaps.length) continue
    done.push(result)
    const c = result.entry.composants
    log(`${artefact.id} : ${c.execution} composants embarqués (${c.constates} constatés dans l'artefact), ${c.construction} de construction, ${c.licences_non_relevees} licences non relevées`)
  }
  if (gaps.length) return { gaps }
  mkdirSync(sortie, { recursive: true })
  for (const { bom, entry } of done) {
    entry.fichier = `${entry.id}.cdx.json`
    writeFileSync(join(sortie, entry.fichier), bom)
    entry.fichier_sha256 = sha256Of(join(sortie, entry.fichier))
  }
  const index = { schema: RELEVE_SCHEMA, version, commit, format: 'CycloneDX 1.6', outil: { script: 'tools/release/releve-sbom.mjs', rustc: ctx.rustc.release }, limites: LIMITS, artefacts: done.map((d) => d.entry) }
  writeFileSync(join(sortie, RELEVE_INDEX), `${JSON.stringify(index, null, 2)}\n`)
  return { gaps, index }
}

// --- Registre et pages publiques --------------------------------------------------------------------

const channelsOf = (a) => [a.canal, a.paquets].filter(Boolean)

/** Télécharge et vérifie les artefacts publiés. Un échec est écrit, pas levé : `produire` en fait un manque. */
export async function download ({ version, pieces, artefacts = ARTEFACTS, config = loadPublicConfig(), exec = run, fetch: doFetch = fetch, log = console.log }) {
  if (existsSync(pieces) && readdirSync(pieces).length) throw new PublishError(`${pieces} n'est pas vide`)
  mkdirSync(pieces, { recursive: true })
  const channels = new Map()
  const channel = async (name) => {
    const dir = join(pieces, 'agents', name)
    const one = { ...config, channels: config.channels.filter((c) => c.name === name) }
    const { sources } = await stagePublicRelease({ config: one, version, dir, fetch: doFetch, log })
    const [{ dir: osDir, manifest }] = Object.values(sources)
    const page = await (await doFetch(`${config.baseUrl}/${one.channels[0].id}/releases/${encode(version)}`)).json()
    const files = manifest.files.map((f) => ({ ...f, path: join(basename(osDir), f.path) }))
    writeFileSync(join(dir, 'canal.json'), JSON.stringify({ manifest: { ...manifest, files }, date: isoSeconds(page.publishedAt) }))
  }
  const image = async (name) => {
    const dir = join(pieces, 'images', name)
    const work = mkdtempSync(join(tmpdir(), 'releve-skopeo-'))
    mkdirSync(dir, { recursive: true })
    try {
      await exec('skopeo', ['--tmpdir', work, 'copy', '--quiet', '--preserve-digests', `docker://${REGISTRY}/${name}:v${version}`, `oci-archive:${join(dir, 'image.tar')}`])
      const facts = await extractImage(join(dir, 'image.tar'), join(dir, 'racine'), exec)
      writeFileSync(join(dir, 'image.json'), JSON.stringify(facts))
      log(`vérifié : image ${name}:v${version} ${facts.sha256}`)
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  }
  const failures = {}
  await Promise.all(artefacts.map(async (a) => {
    try {
      if (a.image) return await image(a.image)
      for (const name of channelsOf(a)) {
        if (!channels.has(name)) channels.set(name, channel(name))
        await channels.get(name)
      }
    } catch (error) {
      if (!(error instanceof PublishError)) throw error
      failures[a.id] = error.message
    }
  }))
  writeFileSync(join(pieces, 'telechargement.json'), JSON.stringify(failures))
  return failures
}

/** L'artefact est-il publié ? Toute réponse autre que « oui » compte comme « pas encore » : l'attente est bornée. */
async function published ({ version, config, exec, fetch: doFetch }, artefact) {
  try {
    if (artefact.image) await exec('skopeo', ['inspect', '--raw', `docker://${REGISTRY}/${artefact.image}:v${version}`])
    for (const name of channelsOf(artefact)) {
      const response = await doFetch(`${config.baseUrl}/${config.channels.find((c) => c.name === name).id}/releases/${encode(version)}`)
      if (!response.ok) return `${name} : HTTP ${response.status}`
    }
    return null
  } catch (error) {
    return error.message
  }
}

/** Attend que tous les artefacts de la version soient publiés, ou échoue en nommant les absents. */
export async function waitFor ({ version, minutes = 120, artefacts = ARTEFACTS, config = loadPublicConfig(), exec = run, fetch: doFetch = fetch, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), now = Date.now, log = console.log }) {
  const deadline = now() + minutes * 60_000
  let missing = artefacts
  let shown = ''
  for (;;) {
    const states = await Promise.all(missing.map(async (a) => [a, await published({ version, config, exec, fetch: doFetch }, a)]))
    const waiting = states.filter(([, reason]) => reason)
    missing = waiting.map(([a]) => a)
    if (!missing.length) return log(`version ${version} : ${artefacts.length} artefacts publiés`)
    const line = missing.map((a) => a.id).join(', ')
    if (line !== shown) log(`pas encore publiés : ${line}`)
    shown = line
    if (now() >= deadline) throw new PublishError(`artefacts de ${version} absents après ${minutes} minutes : ${waiting.map(([a, reason]) => `${a.id} (${reason})`).join(' ; ')}`)
    await sleep(60_000)
  }
}

// --- Ligne de commande ------------------------------------------------------------------------------

const USAGE = `usage : releve-sbom.mjs attendre --version <x.y.z> [--delai <minutes>]
        releve-sbom.mjs telecharger --version <x.y.z> --pieces <dossier>
        releve-sbom.mjs produire --version <x.y.z> --commit <sha> --sources <dossier> --pieces <dossier> --sortie <dossier>
        releve-sbom.mjs verifier <sortie> --version <x.y.z> --commit <sha>`

async function main ([command, ...rest]) {
  const required = { attendre: ['version'], telecharger: ['version', 'pieces'], produire: ['version', 'commit', 'sources', 'pieces', 'sortie'], verifier: ['version', 'commit'] }[command]
  const directory = command === 'verifier' ? rest.shift() : null
  const o = {}
  for (let i = 0; i < rest.length; i += 2) o[rest[i].replace(/^--/, '')] = rest[i + 1]
  if (!required || required.some((name) => !o[name]) || (command === 'verifier' && !directory)) {
    console.error(USAGE)
    return 2
  }
  if (!VERSION.test(o.version)) throw new PublishError(`version ${o.version} : x.y.z attendu, sans « v »`)
  for (const name of ['sources', 'pieces', 'sortie']) if (o[name]) o[name] = resolve(o[name])
  if (command === 'attendre') await waitFor({ version: o.version, minutes: Number(o.delai ?? 120) })
  if (command === 'telecharger') {
    const failures = Object.entries(await download(o))
    for (const [id, reason] of failures) console.error(`✗ ${id} : ${reason}`)
    return failures.length ? 1 : 0
  }
  if (command === 'produire') {
    const { gaps, index } = await produce(o)
    for (const g of gaps) console.error(`✗ ${g}`)
    if (gaps.length) console.error(`relevé incomplet : ${gaps.length} manque(s), aucun fichier écrit`)
    else console.log(`relevé ${o.version} : ${index.artefacts.length} artefacts, commit ${o.commit}`)
    return gaps.length ? 1 : 0
  }
  if (command === 'verifier') {
    const { present, errors } = checkReleve(directory, o)
    if (!present) errors.push(`${directory} : ${RELEVE_INDEX} absent`)
    for (const e of errors) console.error(`✗ ${e}`)
    if (!errors.length) console.log(`relevé ${o.version} : cohérent`)
    return errors.length ? 1 : 0
  }
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (error) => {
    console.error(error instanceof PublishError ? `✗ ${error.message}` : error)
    process.exitCode = 1
  })
}
