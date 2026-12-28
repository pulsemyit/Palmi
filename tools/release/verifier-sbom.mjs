// Contrôle d'un relevé de composants (`sbom/`) écrit par releve-sbom.mjs : ADR 0048, issue #74.
// Module à part : releve-sbom.mjs (qui l'écrit) et paquet-livraison.mjs (qui le reçoit) l'appliquent tous deux.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { sha256Of, walk } from './verifier-dist.mjs'

export const RELEVE_SCHEMA = 'rmm-releve-sbom/1'
export const RELEVE_INDEX = 'releve.json'
const SHA256 = /^[0-9a-f]{64}$/

const read = (path, errors) => {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    errors.push(`sbom : ${path.split('/').at(-1)} illisible : ${error.message}`)
    return null
  }
}

/**
 * Relit un dossier de relevé contre une version et un commit. Rend `errors` (relevé faux ou altéré) et
 * `covered`, l'ensemble des empreintes d'artefacts décrits. Un dossier sans index n'est pas une erreur :
 * `present` est faux, et l'appelant en fait un manque.
 */
export function checkReleve (dir, { version, commit }) {
  const errors = []
  const covered = new Set()
  if (!existsSync(join(dir, RELEVE_INDEX))) return { present: false, errors, covered }
  const index = read(join(dir, RELEVE_INDEX), errors)
  if (!index) return { present: true, errors, covered }
  if (index.schema !== RELEVE_SCHEMA) errors.push(`sbom : format ${index.schema} inconnu, ${RELEVE_SCHEMA} attendu`)
  if (index.version !== version || index.commit !== commit) errors.push(`sbom : relevé de la version ${index.version}, commit ${index.commit} ; ${version}, ${commit} attendus`)
  const listed = new Set([RELEVE_INDEX])
  const artefacts = Array.isArray(index.artefacts) ? index.artefacts : []
  if (!artefacts.length) errors.push('sbom : relevé sans artefact')
  for (const a of artefacts) {
    const name = `${a.id}.cdx.json`
    if (a.fichier !== name || listed.has(name) || !/^[a-z0-9_-]+$/.test(a.id)) { errors.push(`sbom : artefact ${a.id} mal désigné ou en double`); continue }
    listed.add(name)
    if (!existsSync(join(dir, name)) || sha256Of(join(dir, name)) !== a.fichier_sha256) { errors.push(`sbom/${name} : absent ou différent de ${RELEVE_INDEX}`); continue }
    const bom = read(join(dir, name), errors)
    const described = bom?.metadata?.component
    const property = (key) => described?.properties?.find((p) => p.name === key)?.value
    if (bom?.bomFormat !== 'CycloneDX' || !bom.components?.length) errors.push(`sbom/${name} : pas une SBOM CycloneDX, ou sans composant`)
    if (!SHA256.test(a.sha256 ?? '') || described?.hashes?.[0]?.content !== a.sha256 || described?.version !== version || property('rmm:commit') !== commit) {
      errors.push(`sbom/${name} : ne décrit pas l'artefact annoncé (empreinte, version ou commit)`)
      continue
    }
    for (const sha256 of [a.sha256, ...(a.distributions ?? []).map((d) => d.sha256)]) covered.add(sha256)
  }
  for (const { path } of walk(dir)) if (!listed.has(path)) errors.push(`sbom/${path} : absent de ${RELEVE_INDEX}`)
  return { present: true, errors, covered }
}
