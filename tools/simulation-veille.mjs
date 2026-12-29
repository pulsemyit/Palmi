// Simulation de la veille des dépendances (issue #80, cas TEST-37 du dossier CSPN) : le dépôt ne change pas,
// seule la base d'avis change. Les avis servis ici sont FICTIFS et ne quittent pas la machine.
//
//   sh tools/audit-dependances.sh simulation        # télécharge cargo-audit, puis lance ce fichier
//   node tools/simulation-veille.mjs <cargo-audit> <arguments de l'audit pnpm>…
//
// Rust et npm : vert sans avis, rouge dès que l'avis paraît, et l'avis est nommé. Exceptions : le lendemain de la
// première échéance réelle du dépôt, le contrôle échoue. Une veille qui ne détecterait plus rien échoue ici.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { auditExceptions } from './exceptions.mjs'

const RUST_ID = 'RUSTSEC-2099-0001'
const NPM_ID = 'GHSA-test-test-test'
const [cargoAudit, ...npmArgs] = process.argv.slice(2)
if (!cargoAudit || npmArgs.length === 0) {
  console.error("usage : node tools/simulation-veille.mjs <cargo-audit> <arguments de l'audit pnpm>…")
  process.exit(2)
}

/** Code de sortie et sortie complète d'une commande. */
const run = (command, args, env = {}) => new Promise((done, fail) => {
  const child = spawn(command, args, { env: { ...process.env, ...env } })
  let output = ''
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { output += d })
  child.on('error', fail)
  child.on('close', (code) => done({ code, output }))
})

function expect (what, { code, output }, red, cited) {
  if ((code !== 0) !== red || (cited && !output.includes(cited))) {
    throw new Error(`${what} : ${red ? 'échec' : 'réussite'} attendu(e)${cited ? `, citant ${cited}` : ''}, code ${code}\n${output}`)
  }
  console.log(`✓ ${what} : ${red ? `rouge, ${cited} cité` : 'vert'}`)
}

async function rust () {
  const base = mkdtempSync(join(tmpdir(), 'rmm-avis-'))
  try {
    const crate = /\[\[package\]\]\nname = "([^"]+)"\nversion = "[^"]+"\nsource = "registry/.exec(readFileSync('Cargo.lock', 'utf8'))?.[1]
    if (!crate) throw new Error('aucun crate de registre lu dans Cargo.lock')
    const audit = () => run(cargoAudit, ['audit', '--file', 'Cargo.lock', '--db', base, '--no-fetch'])
    mkdirSync(join(base, 'crates', crate), { recursive: true })
    expect("Rust, avant l'avis", await audit(), false)
    writeFileSync(join(base, 'crates', crate, `${RUST_ID}.md`),
      `\`\`\`toml\n[advisory]\nid = "${RUST_ID}"\npackage = "${crate}"\ndate = "2026-12-25"\n\n[versions]\npatched = []\n\`\`\`\n\n# Avis FICTIF\n\nSimulation.\n`)
    expect(`Rust, avis fictif paru sur ${crate}`, await audit(), true, RUST_ID)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
}

// Faux registre : répond au seul point d'accès des avis. L'avis vise le premier paquet que pnpm déclare.
async function npm () {
  let published = false
  let target = ''
  const server = createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const raw = Buffer.concat(chunks)
      const body = JSON.parse(req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw)
      target = Object.keys(body)[0]
      const advisory = { id: 1, url: `https://github.com/advisories/${NPM_ID}`, title: 'Avis FICTIF', severity: 'high', vulnerable_versions: '>=0.0.0', cwe: [], cvss: { score: 0, vectorString: null } }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(published ? { [target]: [advisory] } : {}))
    })
  })
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready))
  try {
    const audit = () => run('pnpm', [...npmArgs, '--registry', `http://127.0.0.1:${server.address().port}/`])
    expect("npm, avant l'avis", await audit(), false)
    if (!target) throw new Error("pnpm n'a pas interrogé le registre fictif")
    published = true
    expect(`npm, avis fictif paru sur ${target}`, await audit(), true, 'Avis FICTIF')
  } finally {
    server.close()
  }
}

async function exceptions () {
  const files = ['.cargo/audit.toml', 'pnpm-workspace.yaml']
  const due = files.flatMap((f) => auditExceptions(readFileSync(f, 'utf8'), f)).map((e) => e.due).filter(Boolean).sort()[0]
  if (!due) return console.log("- exceptions : aucune dans le dépôt, rien à faire expirer")
  const on = (day) => run(process.execPath, ['tools/exceptions.mjs', 'audit', ...files], { EXCEPTIONS_TODAY: day })
  const next = new Date(Date.parse(due) + 86400000).toISOString().slice(0, 10)
  expect(`Exceptions, au jour de l'échéance (${due})`, await on(due), false)
  expect(`Exceptions, le lendemain (${next})`, await on(next), true, 'échéance dépassée')
}

const failures = (await Promise.allSettled([rust(), npm(), exceptions()])).filter((r) => r.status === 'rejected')
for (const { reason } of failures) console.error(`✗ ${reason.message}`)
if (failures.length > 0) process.exit(1)
console.log('Simulation réussie : avis fictifs, aucun fichier du dépôt modifié.')
