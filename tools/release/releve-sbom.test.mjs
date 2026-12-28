// Tests de tools/release/releve-sbom.mjs et verifier-sbom.mjs (job `version` de .seve/workflows/checks.yml, ADR 0048).
// Version synthétique complète : neuf artefacts, sources, verrous, cartes de source. cargo, rustc, skopeo et le
// Node.js de l'image sont remplacés par des réponses de la forme relevée sur la 0.17.26 ; tar est réel.
//
//   node --test tools/release/releve-sbom.test.mjs
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { PublishError } from './errors.mjs'
import { loadPublicConfig } from './public-releases.mjs'
import { ARTEFACTS, baseImage, cargoLock, compareClient, dockerVariable, download, extractImage, packageContains, parseTree, pnpmLock, produce, unzip, waitFor } from './releve-sbom.mjs'
import { checkReleve } from './verifier-sbom.mjs'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const V = '1.2.3'
const COMMIT = 'c'.repeat(40)
const RUSTC = 'a'.repeat(40)
const sha = (data) => createHash('sha256').update(data).digest('hex')
const read = (path) => readFileSync(join(REPO, path), 'utf8')
const write = (root, path, content) => {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content))
}
const quiet = () => {}
let base

const crate = (name, version) => `/registry/src/index.crates.io-0/${name}-${version}/src/lib.rs`
const binary = (magic, ...crates) => Buffer.from([`${magic}\0/rustc/${RUSTC}/library/core\0/rust/deps/hashbrown-0.17.1/src\0`, ...crates].join('\0'), 'latin1')
const ELF = '\x7fELF'
const LIBUNWIND = 'libunwind: malformed DW_CFA_def_cfa'

/** Archive zip minimale, sans compression. */
function zip (files) {
  const locals = []
  const central = []
  let offset = 0
  for (const [name, data] of Object.entries(files)) {
    const local = Buffer.alloc(30)
    local.write('PK\x03\x04', 'latin1')
    local.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.write('PK\x01\x02', 'latin1')
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    locals.push(local, Buffer.from(name), data)
    central.push(entry, Buffer.from(name))
    offset += 30 + name.length + data.length
  }
  const end = Buffer.alloc(22)
  end.write('PK\x05\x06', 'latin1')
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...central, end])
}

/** Archive `ar` d'un .deb : le membre de taille impaire est suivi d'un octet de bourrage. */
const ar = (members) => Buffer.concat([Buffer.from('!<arch>\n'), ...Object.entries(members).flatMap(([name, data]) => [Buffer.from(`${name.padEnd(16)}${'0'.padEnd(12)}${'0'.padEnd(6)}${'0'.padEnd(6)}${'100644'.padEnd(8)}${String(data.length).padEnd(10)}\`\n`), data, Buffer.alloc(data.length % 2, '\n')])])

const DECLARED = {
  crates: [
    { crate: 'ring', nom: 'ring (C)', source: 'https://example.invalid/ring', note: 'sources du crate' },
    { crate: 'openh264-sys2', crate_version: '0.9.10', nom: 'OpenH264', version: '2.7.0', licence: 'BSD-2-Clause', source: 'https://example.invalid/openh264' },
    { crate: 'wayland-backend', sauf_fonctionnalite: 'log' },
  ],
  liees: [{ artefacts: ['agent-linux-x86_64', 'agent-linux-aarch64'], nom: 'libunwind', dockerfile: 'build/agent-linux/Dockerfile', variable: 'ZIG_VERSION', marque: 'libunwind: malformed', source: 'https://example.invalid/zig' }],
  fichiers: [{ artefact: 'rmm-console-linux-amd64', dossier: 'app/.output/public/fonts', nom: 'police', version: '1.0.0', licence: 'OFL-1.1', source: 'pkg:npm/police@1.0.0', note: 'non modifiée', empreintes: { 'police.woff2': sha('police') } }],
}

const lockEntry = (name, version) => `[[package]]\nname = "${name}"\nversion = "${version}"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nchecksum = "${sha(name + version)}"\n`
const npmEntry = (id) => `  '${id}':\n    resolution: {integrity: sha512-${createHash('sha512').update(id).digest('base64')}}\n\n`

function writeSources (dir) {
  write(dir, 'Cargo.lock', ['ring', 'openh264-sys2', 'wayland-backend', 'serde', 'cc', 'derive'].map((n) => lockEntry(n, { ring: '0.17.14', 'openh264-sys2': '0.9.10', 'wayland-backend': '0.3.17' }[n] ?? '1.0.0')).join('\n'))
  write(dir, 'pnpm-lock.yaml', `lockfileVersion: '9.0'\n\npackages:\n\n${['@scope/client@2.0.0', 'serveur@1.1.0', '@iconify-json/essai@1.2.0'].map(npmEntry).join('')}snapshots:\n`)
  write(dir, 'apps/console/package.json', { dependencies: { '@iconify-json/essai': '^1.0.0' } })
  write(dir, 'node_modules/.pnpm/serveur@1.1.0/node_modules/serveur/package.json', { name: 'serveur', version: '1.1.0', license: 'MIT' })
  write(dir, 'apps/console/.output/public/_nuxt/entree-b.js', 'cle locale_fr_46json_0badcafe fin')
  write(dir, 'apps/console/.output/public/_nuxt/entree-b.js.map', { sources: ['../../../node_modules/.pnpm/@scope+client@2.0.0_vue@3.5.46/node_modules/@scope/client/dist/index.js'] })
  const from = (image, stage) => `FROM ${image}@sha256:${sha(image)} AS ${stage}\n`
  write(dir, 'build/server/Dockerfile', from('gcr.io/distroless/cc-debian13:nonroot', 'runtime'))
  write(dir, 'build/console/Dockerfile', from('gcr.io/distroless/nodejs24-debian13:nonroot', 'runtime'))
  write(dir, 'deploy/compose/caddy/Dockerfile', from('caddy:2.11.9', 'base'))
  write(dir, 'build/agent-linux/Dockerfile', 'ARG ZIG_VERSION=0.15.2\n')
  write(dir, 'deploy/compose/caddy/build/go.sum', 'example.org/module v1.0.0 h1:abc=\nexample.org/module v1.0.0/go.mod h1:def=\n')
}

/** Paquet d'essai : le motif gzip de l'en-tête rpm n'est pas un flux ; `archive` a une taille impaire. */
const packed = (kind, content) => (kind === 'deb'
  ? ar({ 'debian-binary': Buffer.from('2.0\n'), 'control.tar.gz': gzipSync('controle'), 'data.tar.gz': odd(content) })
  : Buffer.concat([Buffer.from('rpm\x1f\x8b\x08', 'latin1'), gzipSync(content)]))
const odd = (content) => { for (let n = 0; ; n += 1) { const data = gzipSync(Buffer.concat([Buffer.alloc(n, 'x'), content])); if (data.length % 2) return data } }

const dpkg = (name) => `Package: ${name}\nVersion: 1.0+deb13u1\nArchitecture: amd64\n`

function writePieces (dir) {
  const image = (name, files) => {
    for (const [path, content] of Object.entries(files)) write(dir, `images/${name}/racine/${path}`, content)
    write(dir, `images/${name}/image.json`, { digest: `sha256:${sha(name)}`, sha256: sha(name), revision: COMMIT, date: '2026-12-27T10:07:34Z' })
  }
  const debian = { 'etc/os-release': 'ID="debian"\nVERSION_ID="13"\n', 'var/lib/dpkg/status.d/libc6': dpkg('libc6'), 'var/lib/dpkg/status.d/libc6.md5sums': 'x' }
  image('rmm-server', { ...debian, 'usr/local/bin/rmm-server': binary(ELF, crate('serde', '1.0.0')) })
  image('rmm-console', {
    ...debian,
    'app/.output/public/_nuxt/entree-a.js': 'cle locale_fr_46json_cafebabe fin',
    'app/.output/public/fonts/police.woff2': 'police',
    'app/.output/server/index.mjs.map': { sources: ['../node_modules/.pnpm/serveur@1.1.0/node_modules/serveur/index.js'] },
  })
  image('rmm-caddy', {
    'lib/apk/db/installed': 'P:busybox\nV:1.37.0-r35\nA:x86_64\nL:GPL-2.0-only\n',
    'usr/bin/caddy': Buffer.from(`${ELF}\0\xff Go buildinf:\x08\x02${'\0'.repeat(16)}\x08go1.27.5\0path\tcaddy\nmod\tcaddy\t(devel)\ndep\texample.org/module\tv1.0.0\th1:abc=\n`, 'latin1'),
  })
  const agent = (channel, os, files) => {
    for (const f of files) write(dir, `agents/${channel}/${os}/${f.path}`, f.content)
    write(dir, `agents/${channel}/canal.json`, { date: '2026-12-27T10:05:00Z', manifest: { version: V, commit: COMMIT, files: files.map(({ content, ...f }) => ({ ...f, path: `${os}/${f.path}`, sha256: sha(content) })) } })
  }
  for (const arch of ['x86_64', 'aarch64']) {
    agent(`agent-windows-${arch}`, 'windows', [{ name: 'rmm-agent.exe', path: 'rmm-agent.exe', content: binary('MZ', crate('serde', '1.0.0'), arch) }])
    agent(`agent-linux-bin-${arch}`, 'linux', [{ name: 'rmm-agent', path: 'rmm-agent', arch, content: binary(ELF, crate('serde', '1.0.0'), LIBUNWIND, arch) }])
  }
  agent('agent-linux', 'linux', ['x86_64', 'aarch64'].flatMap((arch) => ['deb', 'rpm'].map((kind) => ({ name: `a-${arch}.${kind}`, path: `a-${arch}.${kind}`, arch, kind, content: packed(kind, binary(ELF, crate('serde', '1.0.0'), LIBUNWIND, arch)) }))))
  agent('agent-macos', 'macos', [{ name: 'rmm-agent', path: 'rmm-agent', content: binary('\xca\xfe\xba\xbe', crate('serde', '1.0.0')) }])
  agent('agent-android', 'android', [{ name: 'a.apk', path: 'a.apk', content: zip({ 'AndroidManifest.xml': Buffer.from('x'), 'lib/arm64-v8a/agent.so': binary(ELF, crate('serde', '1.0.0')), 'lib/x86_64/agent.so': binary(ELF) }) }])
  write(dir, 'telechargement.json', {})
}

/** cargo, rustc et Node.js de l'image ; `change` remplace une réponse. */
function commands (change = {}) {
  const local = (name) => `${name} v${V} (/travail/crates/${name})||AGPL-3.0-only`
  const answers = {
    execution: (target) => [local('rmm-x'), `ring v0.17.14|alloc,default|Apache-2.0 AND ISC`, 'serde v1.0.0|std|MIT OR Apache-2.0', ...(target.includes('linux-gnu') ? ['wayland-backend v0.3.17|client_system|MIT'] : []), ...(target.startsWith('x86_64') ? ['openh264-sys2 v0.9.10||BSD-2-Clause'] : [])],
    construction: () => ['cc v1.0.0||MIT OR Apache-2.0', 'derive v1.0.0 (proc-macro)||MIT', 'serde v1.0.0|std|MIT OR Apache-2.0'],
    std: () => ['std v0.0.0 (/toolchain/library/std)||MIT OR Apache-2.0', 'compiler_builtins v0.1.160 (/toolchain/library/compiler-builtins)|arch|MIT', 'hashbrown v0.17.1|core|MIT OR Apache-2.0'],
    metadata: () => ({ packages: [
      { name: 'ring', version: '0.17.14', links: 'ring_core', dependencies: [{ name: 'cc', kind: 'build' }] },
      { name: 'openh264-sys2', version: '0.9.10', links: null, dependencies: [{ name: 'cc', kind: 'build' }] },
      { name: 'wayland-backend', version: '0.3.17', links: null, dependencies: [{ name: 'cc', kind: 'build' }] },
      { name: 'serde', version: '1.0.0', links: null, dependencies: [{ name: 'derive', kind: null }] },
    ] }),
    ...change,
  }
  return async (command, args) => {
    if (command === 'rustc') return args[0] === '-vV' ? `rustc 1.99.1\ncommit-hash: ${RUSTC}\nrelease: 1.99.1\n` : `${join(base, 'toolchain')}\n`
    if (command.endsWith('ld-linux-x86-64.so.2')) return JSON.stringify({ node: '24.24.0', uv: '1.52.1', zlib: '1.4-02826db', nghttp3: '', modules: '137' })
    assert.equal(command, 'cargo')
    if (args[0] === 'metadata') return JSON.stringify(answers.metadata())
    const target = args[args.indexOf('--target') + 1]
    const kind = args.includes('--manifest-path') ? 'std' : args[args.indexOf('-e') + 1] === 'normal,build' ? 'construction' : 'execution'
    return `${answers[kind](target).join('\n')}\n`
  }
}
const nodeSources = async (url) => new Response(url.endsWith('package.json') ? '{ "version": "10.2.6" }' : '#define HDR_HISTOGRAM_VERSION "0.12.0"')

before(() => {
  base = mkdtempSync(join(tmpdir(), 'rmm-releve-test-'))
  writeSources(join(base, 'sources'))
  writePieces(join(base, 'pieces'))
  write(base, 'toolchain/lib/rustlib/src/rust/library/std/Cargo.toml', '')
})
after(() => rmSync(base, { recursive: true, force: true }))

/** Relevé sur une copie des pièces et des sources, modifiée par `change`. */
async function releve (t, { change = quiet, exec = commands(), ...options } = {}) {
  const dir = mkdtempSync(join(base, 'essai-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const name of ['sources', 'pieces']) cpSync(join(base, name), join(dir, name), { recursive: true })
  change(dir)
  const sortie = join(dir, 'sbom')
  const result = await produce({ version: V, commit: COMMIT, sources: join(dir, 'sources'), pieces: join(dir, 'pieces'), sortie, declared: DECLARED, exec, fetch: nodeSources, log: quiet, ...options })
  return { ...result, sortie }
}
/** Un manque : le relevé est refusé, nomme la cause, et n'écrit aucun fichier. */
async function incomplete (t, pattern, options) {
  const { gaps, sortie } = await releve(t, options)
  assert.match(gaps.join('\n'), pattern)
  assert.equal(existsSync(sortie), false)
  return gaps
}

test('relevé complet : une SBOM par artefact, avec sa version, son commit et son empreinte', async (t) => {
  const { gaps, index, sortie } = await releve(t)
  assert.deepEqual(gaps, [])
  assert.deepEqual(index.artefacts.map((a) => a.id), ARTEFACTS.map((a) => a.id))
  assert.equal(readdirSync(sortie).length, ARTEFACTS.length + 1)
  for (const a of index.artefacts) {
    const bom = JSON.parse(readFileSync(join(sortie, a.fichier), 'utf8'))
    assert.equal(bom.specVersion, '1.6')
    assert.deepEqual([bom.metadata.component.version, bom.metadata.component.hashes[0].content, bom.metadata.component.properties[0]], [V, a.sha256, { name: 'rmm:commit', value: COMMIT }])
  }
  // Une image se nomme par son étiquette ; l'empreinte est dans son propre champ, jamais accolée.
  assert.equal(index.artefacts[0].nom, `rg.fr-par.scw.cloud/pulsemyit-public/rmm-server:v${V}`)
  assert.doesNotMatch(readdirSync(sortie).map((f) => readFileSync(join(sortie, f), 'utf8')).join(''), /:v[\d.]+@sha256/)
  const { errors, covered } = checkReleve(sortie, { version: V, commit: COMMIT })
  assert.deepEqual(errors, [])
  // Les paquets deb et rpm sont couverts par la SBOM du binaire qu'ils contiennent.
  assert.equal(covered.size, ARTEFACTS.length + 4)
})

test('contenu : preuves, portées et composants natifs dits pour ce qu\'ils sont', async (t) => {
  const { sortie } = await releve(t)
  const components = (id) => new Map(JSON.parse(readFileSync(join(sortie, `${id}.cdx.json`), 'utf8')).components.map((c) => [`${c.name} ${c.version}`, { ...c, ...Object.fromEntries(c.properties.map((p) => [p.name, p.value])) }]))
  const server = components('rmm-server-linux-amd64')
  assert.equal(server.get('serde 1.0.0')['rmm:preuve'], 'constate')
  assert.equal(server.get('ring 0.17.14')['rmm:preuve'], 'resolu')
  assert.equal(server.get('ring 0.17.14').hashes[0].content, sha('ring0.17.14'))
  assert.equal(server.get('cc 1.0.0').scope, 'excluded')
  assert.match(server.get('derive 1.0.0')['rmm:note'], /macro procédurale/)
  assert.ok(server.has('OpenH264 2.7.0') && server.has('ring (C) 0.17.14') && server.has('libc6 1.0+deb13u1') && server.has('compiler_builtins 0.1.160'))
  assert.ok(!server.has('std 0.0.0'), 'std et core tiennent en une ligne')
  assert.equal(server.get('libc6 1.0+deb13u1').purl, 'pkg:deb/debian/libc6@1.0%2Bdeb13u1?arch=amd64&distro=debian-13')
  const web = components('rmm-console-linux-amd64')
  assert.equal(web.get('serveur 1.1.0')['rmm:preuve'], 'constate')
  assert.deepEqual(web.get('serveur 1.1.0').licenses, [{ expression: 'MIT' }])
  assert.equal(web.get('@scope/client 2.0.0')['rmm:preuve'], 'compile')
  assert.equal(web.get('@iconify-json/essai 1.2.0')['rmm:preuve'], 'lu')
  assert.ok(web.has('libuv (dans Node.js) 1.52.1') && web.has('zlib (dans Node.js) 1.4') && web.has('minimatch (dans Node.js) 10.2.6') && web.has('police 1.0.0'))
  assert.ok(!web.has('modules (dans Node.js) 137') && ![...web.keys()].some((k) => k.startsWith('nghttp3')))
  const caddy = components('rmm-caddy-linux-amd64')
  assert.ok(caddy.has('example.org/module v1.0.0') && caddy.has('bibliothèque standard et environnement Go 1.27.5') && caddy.has('image caddy 2.11.9'))
  assert.match(components('agent-macos').get('openh264-sys2 0.9.10')['rmm:note'], /seulement x86_64-apple-darwin/)
})

test('seconde exécution : identique à l\'octet', async (t) => {
  const [a, b] = [await releve(t), await releve(t)]
  assert.deepEqual(readdirSync(a.sortie), readdirSync(b.sortie))
  for (const file of readdirSync(a.sortie)) assert.ok(readFileSync(join(a.sortie, file)).equals(readFileSync(join(b.sortie, file))), file)
})

test('artefact manquant, ou d\'un autre commit : refusé, aucun fichier écrit', async (t) => {
  const gaps = await incomplete(t, /agent-macos : artefact manquant : introuvable/, { change: (d) => write(d, 'pieces/telechargement.json', { 'agent-macos': 'introuvable' }) })
  assert.equal(gaps.length, 1)
  await incomplete(t, /rmm-caddy-linux-amd64 : image construite sur dddd/, { change: (d) => write(d, 'pieces/images/rmm-caddy/image.json', { sha256: sha('x'), revision: 'd'.repeat(40), date: '2026-12-27T10:07:34Z' }) })
  const edit = (d, path, fn) => { const o = JSON.parse(readFileSync(join(d, path), 'utf8')); fn(o); write(d, path, o) }
  await incomplete(t, /agent-android : agent 1\.2\.3 du commit eeee/, { change: (d) => edit(d, 'pieces/agents/agent-android/canal.json', (o) => { o.manifest.commit = 'e'.repeat(40) }) })
  await incomplete(t, /a-x86_64\.deb ne contient pas le binaire publié/, { change: (d) => write(d, 'pieces/agents/agent-linux/linux/a-x86_64.deb', gzipSync('autre')) })
})

test('composant inexpliqué, compilateur différent, type absent : refusés', async (t) => {
  const server = 'pieces/images/rmm-server/racine/usr/local/bin/rmm-server'
  await incomplete(t, /rmm-server-linux-amd64 : cargo inconnu 9\.9\.9 : présent dans l'artefact/, { change: (d) => write(d, server, binary(ELF, crate('serde', '1.0.0'), crate('inconnu', '9.9.9'))) })
  await incomplete(t, /compilé par rustc bbbb/, { change: (d) => write(d, server, Buffer.from(`${ELF}\0/rustc/${'b'.repeat(40)}/\0${crate('serde', '1.0.0')}`, 'latin1')) })
  await incomplete(t, /rmm-caddy-linux-amd64 : aucun composant de type apk/, { change: (d) => rmSync(join(d, 'pieces/images/rmm-caddy/racine/lib'), { recursive: true }) })
  await incomplete(t, /npm absent 3\.0\.0 : absent de pnpm-lock/, { change: (d) => write(d, 'pieces/images/rmm-console/racine/app/.output/server/b.mjs.map', { sources: ['node_modules/.pnpm/absent@3.0.0/node_modules/absent/i.js'] }) })
  await incomplete(t, /go example\.org\/module v1\.0\.0 : absent de go\.sum/, { change: (d) => write(d, 'sources/deploy/compose/caddy/build/go.sum', '') })
})

test('déclarations périmées de releve-sbom.json : refusées, avec le composant à revoir', async (t) => {
  const execution = (...lines) => commands({ execution: () => ['serde v1.0.0||MIT', ...lines] })
  await incomplete(t, /openh264-sys2 0\.9\.11 : releve-sbom\.json décrit le code natif de la version 0\.9\.10/, { exec: commands({ execution: () => ['openh264-sys2 v0.9.11||BSD-2-Clause'], metadata: () => ({ packages: [{ name: 'openh264-sys2', version: '0.9.11', links: null, dependencies: [{ name: 'cc', kind: 'build' }] }] }) }) })
  await incomplete(t, /zstd-sys 2\.0\.0 : crate à code natif, absent/, { exec: commands({ execution: () => ['serde v1.0.0||MIT', 'zstd-sys v2.0.0||MIT'], metadata: () => ({ packages: [{ name: 'zstd-sys', version: '2.0.0', links: 'zstd', dependencies: [] }] }) }) })
  await incomplete(t, /wayland-backend 0\.3\.17 : fonctionnalité log active/, { exec: execution('wayland-backend v0.3.17|client_system,log|MIT') })
  await incomplete(t, /police : fichiers de .* différents/, { change: (d) => write(d, 'pieces/images/rmm-console/racine/app/.output/public/fonts/police.woff2', 'autre') })
  await incomplete(t, /libunwind : ZIG_VERSION absent de build\/agent-linux\/Dockerfile/, { change: (d) => write(d, 'sources/build/agent-linux/Dockerfile', 'FROM scratch\n') })
})

test('console : seules les clés tirées du chemin de construction peuvent différer', async (t) => {
  await incomplete(t, /1 fichiers du navigateur sur 1 différents/, { change: (d) => write(d, 'pieces/images/rmm-console/racine/app/.output/public/_nuxt/entree-a.js', 'cle locale_fr_46json_cafebabe autre') })
  await incomplete(t, /reconstruction sans carte de source/, { change: (d) => rmSync(join(d, 'sources/apps/console/.output'), { recursive: true }) })
  const { total, differents } = compareClient(join(base, 'pieces/images/rmm-console/racine/app/.output/public/_nuxt'), join(base, 'sources/apps/console/.output/public/_nuxt'))
  assert.deepEqual([total, differents], [1, []])
})

test('vérification d\'un relevé reçu : altération, autre version, fichier en trop', async (t) => {
  const { sortie } = await releve(t)
  const errors = (change = quiet, expected = { version: V, commit: COMMIT }) => {
    const dir = mkdtempSync(join(base, 'recu-'))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    cpSync(sortie, dir, { recursive: true })
    change(dir)
    return checkReleve(dir, expected).errors.join('\n')
  }
  assert.equal(errors(), '')
  assert.match(errors(quiet, { version: '1.2.4', commit: COMMIT }), /relevé de la version 1\.2\.3/)
  assert.match(errors((d) => write(d, 'agent-macos.cdx.json', '{}')), /agent-macos\.cdx\.json : absent ou différent/)
  assert.match(errors((d) => rmSync(join(d, 'agent-macos.cdx.json'))), /agent-macos\.cdx\.json : absent ou différent/)
  assert.match(errors((d) => write(d, 'autre.json', '{}')), /autre\.json : absent de releve\.json/)
  assert.match(errors((d) => write(d, 'releve.json', '{')), /illisible/)
  assert.equal(checkReleve(join(base, 'sources'), { version: V, commit: COMMIT }).present, false)
})

test('téléchargement : un artefact introuvable est écrit, les autres sont relus', async (t) => {
  const pieces = join(mkdtempSync(join(base, 'dl-')), 'pieces')
  t.after(() => rmSync(dirname(pieces), { recursive: true, force: true }))
  const layout = mkdtempSync(join(base, 'oci-'))
  const blob = (data) => { write(layout, `blobs/sha256/${sha(data)}`, data); return { digest: `sha256:${sha(data)}`, size: data.length } }
  write(base, 'couche/etc/essai', 'contenu')
  execFileSync('tar', ['-cf', join(base, 'couche.tar'), '-C', join(base, 'couche'), '.'])
  const config = blob(Buffer.from(JSON.stringify({ os: 'linux', architecture: 'amd64', created: '2026-12-27T11:07:34.955+01:00', config: { Labels: { 'org.opencontainers.image.revision': COMMIT } } })))
  const manifest = blob(Buffer.from(JSON.stringify({ config, layers: [blob(readFileSync(join(base, 'couche.tar')))] })))
  write(layout, 'index.json', { manifests: [manifest] })
  const exec = async (command, args) => {
    if (command !== 'skopeo') return execFileSync(command, args, { encoding: 'utf8' })
    if (args.some((a) => a.includes('/rmm-caddy:'))) throw new PublishError('skopeo : manifest unknown')
    execFileSync('tar', ['-cf', args.at(-1).replace('oci-archive:', ''), '-C', layout, '.'])
    return ''
  }
  const content = 'exe'
  const page = { version: V, publishedAt: '2026-12-27T10:05:00.123Z', files: [] }
  const doc = JSON.stringify({ version: V, commit: COMMIT, files: [{ name: 'rmm-agent.exe', path: 'x86_64/rmm-agent.exe', target: 'x86_64-pc-windows-msvc', sha256: sha(content) }] })
  page.files = [['manifest.json', doc], ['rmm-agent.exe', content]].map(([name, c]) => ({ name, bytes: c.length, sha256: sha(c) }))
  const doFetch = async (url) => (url.includes('/files/manifest.json') ? new Response(doc) : url.includes('/files/') ? new Response(content) : Response.json(page))
  const artefacts = ARTEFACTS.filter((a) => ['rmm-server-linux-amd64', 'rmm-caddy-linux-amd64', 'agent-windows-x86_64', 'agent-windows-aarch64'].includes(a.id))
  const failures = await download({ version: V, pieces, artefacts, exec, fetch: doFetch, log: quiet })
  assert.deepEqual(Object.keys(failures).sort(), ['agent-windows-aarch64', 'rmm-caddy-linux-amd64'])
  assert.match(failures['rmm-caddy-linux-amd64'], /manifest unknown/)
  const facts = JSON.parse(readFileSync(join(pieces, 'images/rmm-server/image.json'), 'utf8'))
  assert.deepEqual([facts.sha256, facts.revision, facts.date], [manifest.digest.slice(7), COMMIT, '2026-12-27T10:07:34Z'])
  assert.equal(readFileSync(join(pieces, 'images/rmm-server/racine/etc/essai'), 'utf8'), 'contenu')
  const channel = JSON.parse(readFileSync(join(pieces, 'agents/agent-windows-x86_64/canal.json'), 'utf8'))
  assert.equal(channel.date, '2026-12-27T10:05:00Z')
  assert.equal(readFileSync(join(pieces, 'agents/agent-windows-x86_64', channel.manifest.files[0].path), 'utf8'), content)
  // Une couche qui efface des fichiers fausserait l'observation : refusée plutôt qu'ignorée.
  write(base, 'couche/etc/.wh.essai', '')
  execFileSync('tar', ['-cf', join(base, 'couche.tar'), '-C', join(base, 'couche'), '.'])
  write(layout, 'index.json', { manifests: [blob(Buffer.from(JSON.stringify({ config, layers: [blob(readFileSync(join(base, 'couche.tar')))] })))] })
  execFileSync('tar', ['-cf', join(base, 'efface.tar'), '-C', layout, '.'])
  await assert.rejects(extractImage(join(base, 'efface.tar'), join(base, 'efface')), /efface des fichiers/)
})

test('attente : patiente jusqu\'à la publication, sinon échoue en nommant les absents', async () => {
  let clock = 0
  let calls = 0
  const waiting = (readyAt) => ({
    version: V, minutes: 5, log: quiet, now: () => clock, sleep: async (ms) => { clock += ms; calls += 1 }, exec: async () => '',
    fetch: async (url) => new Response('', { status: url.includes(loadPublicConfig().channels.find((c) => c.name === 'agent-macos').id) && clock < readyAt ? 404 : 200 }),
  })
  await waitFor(waiting(180_000))
  assert.equal(calls, 3)
  clock = 0
  await assert.rejects(waitFor(waiting(Infinity)), (e) => e instanceof PublishError && /absents après 5 minutes : agent-macos \(agent-macos : HTTP 404\)$/.test(e.message))
})

test('lecture des verrous, des graphes, des Dockerfiles et des paquets', () => {
  assert.throws(() => parseTree('ligne sans version'), /ligne inattendue/)
  const tree = parseTree('rmm-x v1.0.0 (/a/b c/d)||AGPL-3.0-only\nd v2.0.0+m (proc-macro)|a,b|MIT\n')
  assert.deepEqual([tree.get('rmm-x 1.0.0').local, tree.get('d 2.0.0+m').procMacro, tree.get('d 2.0.0+m').local], [true, true, false])
  assert.ok(cargoLock(read('Cargo.lock')).get(`ring ${/name = "ring"\nversion = "([^"]+)"/.exec(read('Cargo.lock'))[1]}`).checksum)
  assert.ok(pnpmLock(read('pnpm-lock.yaml')).size > 500)
  assert.equal(baseImage('FROM a:1@sha256:00 AS x', 'x'), null)
  assert.equal(baseImage(`FROM a:1@sha256:${sha('a')} AS x\nFROM scratch AS runtime\n`, 'base', 'x').tag, '1')
  assert.equal(dockerVariable('ENV A=1 \\\n    XWIN_CRT_VERSION=14.4 \\\n', 'XWIN_CRT_VERSION'), '14.4')
  assert.deepEqual([...unzip(zip({ 'a.txt': Buffer.from('a'), 'lib/b.so': Buffer.from('b') }), /\.so$/)].map(([n, d]) => `${n} ${d}`), ['lib/b.so b'])
  assert.equal(packageContains(gzipSync('avant binaire après'), Buffer.from('binaire')), true)
  assert.equal(packageContains(Buffer.from([0x1f, 0x8b, 0x08, 0, 0]), Buffer.from('binaire')), false)
})

// --- Contrôles statiques du dépôt : un écart se voit à la vérification du changement, pas au tag -------------------

test('chaque canal public d\'agent est relevé', () => {
  const covered = new Set(ARTEFACTS.flatMap((a) => [a.canal, a.paquets]).filter(Boolean))
  assert.deepEqual(loadPublicConfig().channels.map((c) => c.name).filter((n) => !covered.has(n)), [])
})

test('releve-sbom.json à jour des sources : versions déclarées, variables, images de base, polices', () => {
  const declared = JSON.parse(read('tools/release/releve-sbom.json'))
  const locked = cargoLock(read('Cargo.lock'))
  for (const c of declared.crates) {
    assert.ok([...locked.keys()].some((k) => k.startsWith(`${c.crate} `)), `${c.crate} n'est plus dans Cargo.lock : retirer son entrée`)
    if (c.crate_version) assert.ok(locked.has(`${c.crate} ${c.crate_version}`), `${c.crate} a changé de version : relire le code natif qu'il compile, puis mettre à jour son entrée`)
  }
  for (const l of declared.liees) assert.ok(dockerVariable(read(l.dockerfile), l.variable), `${l.variable} absent de ${l.dockerfile}`)
  for (const a of ARTEFACTS.filter((x) => x.base)) assert.ok(baseImage(read(a.base[0]), ...a.base.slice(1)), `${a.base[0]} : étape ${a.base.slice(1).join(' ou ')} sans image épinglée`)
  for (const f of declared.fichiers) for (const [name, sha256] of Object.entries(f.empreintes)) assert.equal(sha(readFileSync(join(REPO, 'apps/console/public/fonts', name))), sha256, name)
})

test('le canal « sbom » reste privé, rangé au tag seulement, et rien d\'autre ne l\'écrit', () => {
  const dir = '.seve/workflows'
  const writers = readdirSync(join(REPO, dir)).filter((f) => /^\s*channel:\s*['"]?sbom\b/m.test(read(`${dir}/${f}`)))
  assert.deepEqual(writers, ['sbom.yml'])
  const workflow = read(`${dir}/sbom.yml`).split('\n').filter((l) => !/^\s*#/.test(l)).join('\n')
  assert.doesNotMatch(workflow, /\bpublic:/)
  assert.doesNotMatch(workflow, /secrets\./)
  const [release, ...others] = workflow.split(/\n {6}- /).filter((s) => s.includes('uses: seve/release@'))
  assert.equal(others.length, 0)
  assert.match(release, /if: \$\{\{ startsWith\(seve\.ref, 'refs\/tags\/v'\) \}\}/)
})
