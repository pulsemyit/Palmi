#!/usr/bin/env node
// Analyse nocturne de l'image PostgreSQL du Compose : job `image-postgres` de .seve/workflows/audit-quotidien.yml
// (issue #74). Mode d'emploi : docs/exploitation/audit-dependances.md § 5.
//
//   node tools/analyse-image-postgres.mjs reference          # image lue dans le Compose, sans son étiquette
//   node tools/analyse-image-postgres.mjs rapport <fichier>  # résumé du rapport de seve/trivy, ou échec
//
// Une faille n'échoue pas : elle est écrite au rapport. Une analyse qui n'a pas eu lieu échoue. Le code de sortie de
// Trivy ne suffit pas à les distinguer : sur une image où il ne reconnaît aucun paquet, il réussit et n'affiche que
// « - ». D'où l'exigence d'un nombre de failles pour les paquets Debian, et d'un détail qui retrouve ce nombre.
import { appendFileSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const COMPOSE = 'deploy/compose/docker-compose.yml'

/** Image PostgreSQL du Compose. Une seule, avec empreinte : sinon on analyserait autre chose que ce qui est installé. */
export function postgresImage (compose) {
  const found = new Set([...compose.matchAll(/^\s*image:\s*["']?((?:[^\s"'#]*\/)?postgres[:@][^\s"'#]*)/gm)].map((m) => m[1]))
  if (found.size !== 1) throw new Error(`une image PostgreSQL attendue dans le Compose, trouvé ${found.size} : ${[...found].join(', ')}`)
  const [image] = found
  if (!/@sha256:[0-9a-f]{64}$/.test(image)) throw new Error(`image PostgreSQL sans empreinte : ${image}`)
  return image
}

/** skopeo refuse une étiquette et une empreinte ensemble : l'empreinte seule désigne l'image. */
export const byDigest = (image) => image.replace(/:[^/@]*@/, '@')

const cells = (line) => line.split(/[│├┼┤]/).slice(1, -1)

/**
 * Lignes d'un tableau détaillé de Trivy. Il fusionne les cellules identiques : la bordure d'une cellule fusionnée est
 * blanche, sa valeur est alors celle du dessus ; sous une bordure tracée, une cellule vide est bien vide.
 */
function tableRows (lines) {
  const rows = []
  let border = null
  for (const line of lines) {
    if (/^[│├].*─/.test(line) && /[├┼┤]/.test(line)) { border = cells(line); continue }
    if (!line.startsWith('│') || !border) continue
    const values = cells(line).map((c) => c.trim())
    rows.push(values.map((v, i) => (/─/.test(border[i]) ? v : rows.at(-1)?.[i])))
    border = null
  }
  return rows.map(([library, id, severity, status, installed, fixed]) => ({ library, id, severity, status, installed, fixed }))
}

/** Lit le rapport texte de Trivy. Erreur s'il ne prouve pas que les paquets de l'image ont été analysés. */
export function readReport (text) {
  const lines = text.split('\n')
  const start = lines.findIndex((l) => l.trim() === 'Report Summary')
  if (start < 0) throw new Error('rapport de Trivy vide ou illisible')
  const end = lines.findIndex((l, i) => i > start && l.startsWith('└'))
  const targets = lines.slice(start, end).filter((l) => l.startsWith('│')).map((l) => cells(l).map((c) => c.trim()))
    .filter(([target]) => target !== 'Target')
    .map(([target, type, vulns, secrets]) => ({ target, type, vulns, secrets: Number(secrets) || 0 }))
  if (!targets.some((t) => t.type === 'debian' && /^\d+$/.test(t.vulns))) {
    throw new Error('Trivy n’a reconnu aucun paquet Debian dans l’image')
  }
  const analysed = targets.filter((t) => /^\d+$/.test(t.vulns)).map((t) => {
    const count = Number(t.vulns)
    if (count === 0) return { ...t, count, rows: [] }
    const title = lines.findIndex((l, i) => i > end && (l === t.target || l === `${t.target} (${t.type})`) && /^=+$/.test(lines[i + 1] ?? ''))
    const last = lines.findIndex((l, i) => i > title && l.startsWith('└'))
    const rows = title < 0 ? [] : tableRows(lines.slice(title, last))
    if (rows.length !== count || rows.some((r) => !['HIGH', 'CRITICAL'].includes(r.severity))) {
      throw new Error(`détail illisible pour ${t.target} : ${count} faille(s) annoncée(s), ${rows.length} lue(s)`)
    }
    return { ...t, count, rows }
  })
  return { targets: analysed, secrets: targets.reduce((n, t) => n + t.secrets, 0) }
}

/** Résumé écrit à la fin du job. */
export function summary (image, { targets, secrets }) {
  const out = [`Image PostgreSQL analysée : ${image}`]
  const all = targets.flatMap((t) => t.rows)
  for (const { target, type, rows } of targets) {
    const n = (severity, fixed) => rows.filter((r) => r.severity === severity && (!fixed || r.fixed)).length
    // La cible Debian porte le dossier temporaire du runner : on n'en garde que la version.
    const name = type === 'debian' ? `Paquets Debian${/ \((debian [^)]*)\)$/.exec(target)?.[1].replace('debian', '') ?? ''}` : target
    out.push(`  ${name} : ${n('CRITICAL')} CRITICAL (${n('CRITICAL', true)} avec correctif), ${n('HIGH')} HIGH (${n('HIGH', true)} avec correctif)`)
  }
  for (const r of all.filter((x) => x.severity === 'CRITICAL')) {
    out.push(`  CRITICAL ${r.id} : ${r.library} ${r.installed} → ${r.fixed || `pas de correctif (${r.status})`}`)
  }
  if (secrets) out.push(`  ${secrets} secret(s) dans l’image, voir le détail plus haut`)
  if (all.length === 0) out.push('  Aucune faille HIGH ni CRITICAL connue.')
  else {
    out.push('Rapport non bloquant. Règle des failles HIGH (document 11 du dossier CSPN, § 6) : corrigée en amont, 15 jours pour')
    out.push('la reprendre ; sans correction, une ligne au registre d’exceptions. Une CRITICAL se qualifie en premier.')
    out.push('L’image est tierce : la correction arrive par une nouvelle empreinte de son éditeur, à reporter dans le Compose.')
  }
  return out.join('\n')
}

/** Ligne de commande ; rend le code de sortie. */
export function run ([command, file], { compose = COMPOSE, output = process.env.SEVE_OUTPUT } = {}) {
  if (!['reference', 'rapport'].includes(command)) {
    console.error('usage : analyse-image-postgres.mjs reference | rapport <fichier>')
    return 2
  }
  try {
    const image = postgresImage(readFileSync(compose, 'utf8'))
    if (command === 'reference') {
      console.log(image)
      if (output) appendFileSync(output, `reference=${byDigest(image)}\n`)
    } else {
      if (!file) throw new Error('aucun rapport : une étape précédente a échoué')
      console.log(summary(image, readReport(readFileSync(file, 'utf8'))))
    }
    return 0
  } catch (error) {
    console.error(`ANALYSE DE L’IMAGE POSTGRESQL NON FAITE : ${error.message}`)
    console.error('Ce résultat ne veut PAS dire « aucune faille » : l’état de l’image est inconnu.')
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = run(process.argv.slice(2))
