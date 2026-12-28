// Guide « Quel RMM open source choisir ? » (issue #424) : deux langues au même contenu factuel, passages cités
// retrouvés dans leur preuve, PALMI avec ses limites, ni prix ni « meilleur », liens et référencement. node:test.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ordinaire } from './ordinaire.mjs'
import { SITE_URL, renderPage } from '../serve.mjs'
import { esc } from '../site/composants.mjs'
import { texte } from '../site/gabarit.mjs'
import { fileOf, page } from '../site/pages.mjs'
import { TARIFS } from '../site/tarifs.mjs'
import { GUIDE_EN, GUIDE_FR, GUIDE_KEY, MAJ_GUIDE } from '../site/vs-guide.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const DEPOT = join(ROOT, '../..')
const PREUVES = join(DEPOT, 'docs/preuves/comparatifs/2026-12-28')
const read = (file) => ordinaire(readFileSync(join(ROOT, file), 'utf8'))
const LANGS = ['fr', 'en']
const GUIDE = { fr: GUIDE_FR, en: GUIDE_EN }
const html = (l) => read(fileOf(GUIDE_KEY, l))
const normalise = (s) => s.replace(/’/g, "'").replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
const textes = (g) => [g.reponse, g.mention, ...g.tableau.rows.flat(), g.tactical, ...g.faq.flatMap((q) => [q.q, q.a])]
const adresses = (s) => [...s.matchAll(/\]\((https?:[^)\s]+|@[a-z-]+)\)/g)].map((m) => m[1])
const PROJETS = ['Breeze', 'Medulla', 'MeshCentral', 'NetLock RMM', 'OpenRMM', 'OpenUEM', 'PALMI', 'RMMZit']

test('guide : deux pages aux adresses prévues, sous l’index des comparatifs, title et h1 du texte', () => {
  const p = page(GUIDE_KEY)
  assert.equal(p.parent, 'comparatifs')
  assert.equal(p.fr.path, '/comparatifs/rmm-open-source/')
  assert.equal(p.en.path, '/en/compare/open-source-rmm/')
  assert.equal(GUIDE_FR.h1, 'Quel RMM open source choisir ?')
  assert.equal(GUIDE_EN.h1, 'Which open source RMM should you choose?')
  for (const l of LANGS) {
    assert.ok(html(l).includes(`<h1>${GUIDE[l].h1}</h1>`), `${l} : h1`)
    assert.ok(html(l).includes(`<title>${GUIDE[l].title}</title>`), `${l} : title`)
    assert.ok(!/PALMI vs/.test(p[l].crumb + p[l].title), `${l} : le guide n’est pas un « PALMI vs X »`)
  }
})

test('guide : ordre mention, réponse courte (60 à 90 mots), tableau, Tactical RMM, questions, liens', () => {
  for (const l of LANGS) {
    const h = html(l)
    const mots = texte(GUIDE[l].reponse).split(/\s+/).length
    assert.ok(mots >= 60 && mots <= 90, `${l} : ${mots} mots`)
    const reperes = [`<p class="vsnote">${esc(GUIDE[l].mention)}</p>`, '<div class="bref">', '<table class="tbl vs guide">', 'Tactical RMM License', '<details>', texte(GUIDE[l].liens).slice(0, 12)]
    let avant = h.indexOf('<main')
    for (const r of reperes) {
      const i = h.indexOf(r, avant)
      assert.ok(i > avant, `${l} : « ${r.slice(0, 40)} » absent ou mal placé`)
      avant = i
    }
    assert.ok(GUIDE[l].mention.includes('Pulse myIT') && GUIDE[l].mention.includes(l === 'fr' ? '28/12/2026' : '28 December 2026'), l)
    // La première phrase répond à « quels RMM open source existent ? » : les huit projets, dans l'ordre du tableau.
    const premiere = GUIDE[l].reponse.split(/\.(?=\s)/)[0]
    assert.deepEqual(premiere.match(new RegExp(PROJETS.join('|'), 'g')), PROJETS, `${l} : première phrase`)
  }
})

test('guide : huit projets par ordre alphabétique, annoncé au lecteur ; Tactical RMM hors du tableau', () => {
  for (const l of LANGS) {
    const noms = GUIDE[l].tableau.rows.map((r) => r[0])
    assert.deepEqual(noms, PROJETS)
    assert.deepEqual(noms, [...noms].sort((a, b) => a.localeCompare(b, 'fr')))
    assert.match(GUIDE[l].tableau.intro, l === 'fr' ? /Ordre alphabétique/ : /Alphabetical order/)
    const table = html(l).match(/<table class="tbl vs guide">[\s\S]*?<\/table>/)[0]
    assert.ok(!table.includes('Tactical'), l)
    assert.ok([...table.matchAll(/<td( data-label="[^"]+")?>/g)].every((m) => m[1]), `${l} : cellule sans étiquette`)
    assert.ok(GUIDE[l].tactical.includes('The Tactical RMM License is not an open-source software license.'))
  }
})

test('guide : mêmes faits en français et en anglais (lignes, adresses, licences, versions, chiffres)', () => {
  const faits = (s) => (s.match(/AGPL-3\.0(-only)?|Apache-2\.0|GPL|v?\d+\.\d+(\.\d+|\.x|x)?|\b\d+\b/g) ?? []).sort()
  assert.equal(GUIDE_EN.tableau.rows.length, GUIDE_FR.tableau.rows.length)
  assert.equal(GUIDE_EN.faq.length, GUIDE_FR.faq.length)
  assert.equal(GUIDE_FR.faq.length, 9)
  const paires = [
    ...GUIDE_FR.tableau.rows.map((r, i) => [r[0], r.join(' '), GUIDE_EN.tableau.rows[i].join(' ')]),
    ...GUIDE_FR.faq.map((q, i) => [q.q, q.a, GUIDE_EN.faq[i].a]),
    ['Tactical', GUIDE_FR.tactical, GUIDE_EN.tactical]
  ]
  for (const [nom, fr, en] of paires) {
    assert.deepEqual(adresses(en), adresses(fr), `${nom} : adresses`)
    assert.deepEqual(faits(en), faits(fr), `${nom} : licences et chiffres`)
    for (const projet of PROJETS) assert.equal(en.includes(projet), fr.includes(projet), `${nom} : ${projet}`)
  }
})

const captures = () => readdirSync(join(PREUVES, 'concurrents')).map((f) => {
  const brut = readFileSync(join(PREUVES, 'concurrents', f), 'utf8')
  return { f, source: brut.match(/^Source : (\S+)/)[1], contenu: normalise(brut) }
})

test('guide : chaque passage cité se retrouve mot pour mot dans une preuve, chaque adresse externe a la sienne', () => {
  const preuves = captures()
  const readme = readFileSync(join(PREUVES, 'README.md'), 'utf8')
  let n = 0
  for (const l of LANGS) {
    const cites = [...GUIDE[l].tableau.rows.map((r) => r[4]), GUIDE[l].tactical].join('\n')
    for (const m of cites.matchAll(/«\s*([^»]+?)\s*»|“([^”]+)”/g)) {
      const q = m[1] ?? m[2]
      assert.ok(preuves.some((p) => p.contenu.includes(normalise(q))), `${l} : passage absent des preuves : « ${q} »`)
      n++
    }
    for (const url of textes(GUIDE[l]).flatMap(adresses).filter((u) => u.startsWith('http'))) {
      if (url.startsWith('https://github.com/pulsemyit/')) continue
      assert.ok(readme.includes(`| ${url} |`), `${l} : ${url} sans preuve`)
    }
  }
  assert.equal(n, 24, `${n} passages`) // douze par langue
  for (const [, f] of readme.matchAll(/`concurrents\/([^`]+)`/g)) assert.ok(existsSync(join(PREUVES, 'concurrents', f)), f)
})

test('guide : les faits sur les autres projets sans citation visible ont aussi leur passage relevé', () => {
  const preuves = captures()
  const attendus = [
    ['breeze-readme', 'Manage each customer as an organization'], ['breeze-readme', 'resolve tickets'], ['breeze-readme', 'MCP server'],
    ['breeze-mcp', 'Tier 3 actions cannot be executed over MCP'], ['breeze-mcp', 'exempt from this deny'],
    ['meshcentral-readme', 'Apache 2.0'], ['medulla-readme', 'Mobile device management (MDM) for Android'],
    ['medulla-readme', 'Update management for Windows and Linux'], ['medulla-msp', 'cloisonnement strict des données'],
    ['medulla-mentions-legales', 'édité par la société NATSU'], ['netlock-readme', 'core stays open under the AGPL'],
    ['netlock-multi-tenancy', 'Manage unlimited customers'], ['openrmm-readme', 'human-approval guardrail'],
    ['openrmm-readme', 'off by default'], ['openrmm-readme', 'Client→Site→Agent'], ['openuem-license', 'Apache License'],
    ['openuem-organizations', 'different organizations'], ['openuem-console-readme', 'using Winget'],
    ['rmmzit-readme', 'AGPLv3'], ['rmmzit-readme', 'per-customer access'], ['rmmzit-readme', 'raises alerts'],
    ['tactical-readme', 'alerting'], ['tactical-licence', 'in-house networks/systems and/or customer networks']
  ]
  for (const [nom, passage] of attendus) assert.ok(preuves.find((p) => p.f === `${nom}.txt`)?.contenu.includes(passage), `${nom} : ${passage}`)
})

test('guide : PALMI avec ses limites, prouvées dans le dépôt', () => {
  const dans = (fichier, passage) => assert.ok(normalise(readFileSync(join(DEPOT, fichier), 'utf8')).includes(normalise(passage)), `${fichier} : ${passage}`)
  dans('Cargo.toml', 'license = "AGPL-3.0-only"')
  for (const f of ['package.json', 'apps/console/package.json']) dans(f, '"license": "AGPL-3.0-only"')
  dans('docs/console/mcp.md', 'Le serveur MCP est **coupé par défaut**')
  dans('docs/console/mcp.md', 'vous validez **la session**, pas chaque clic')
  dans('docs/console/mcp.md', 'la demande est en attente 15 minutes au plus')
  dans('apps/landing/site/contenu-fr.mjs', 'Elle concerne Windows seulement, et PALMI ne redémarre pas l’appareil de lui-même')
  dans('apps/landing/site/contenu-fr.mjs', 'une organisation cloisonnée par client, quatre rôles')
  dans('apps/landing/site/contenu-fr.mjs', 'Pas de supervision ni d’alertes')
  dans('apps/landing/site/contenu-fr.mjs', 'ni sauvegarde ou antivirus managés')
  const limites = { fr: ['0.x', 'ni supervision', 'ni alertes', 'ni tickets', 'ni sauvegarde', 'correctifs Windows seulement'], en: ['0.x', 'no monitoring', 'no alerting', 'no ticketing', 'no backup', 'Windows patching only'] }
  for (const l of LANGS) {
    const ligne = GUIDE[l].tableau.rows.find((r) => r[0] === 'PALMI')[3]
    for (const x of limites[l]) assert.ok(ligne.includes(x), `${l} : ${x}`)
  }
})

test('guide : ni verdict, ni « meilleur », ni prix PALMI, ni étoiles, ni logo, ni tiret long', () => {
  for (const l of LANGS) {
    const main = html(l).match(/<main[\s\S]*<\/main>/)[0]
    assert.ok(!/meilleur|\bbest\b|\bstars?\b|étoiles|Choisir [^<?]{1,20} si|Choose [^<?]{1,20} if|<img|id="verdict"|class="choix/i.test(main), l)
    const source = JSON.stringify(GUIDE[l])
    assert.ok(!/[\u2013\u2014]|€|\$\d/.test(source), `${l} : tiret long ou montant`)
    const { mensuel, annuel, palier } = TARIFS.cloud
    for (const c of [mensuel, annuel, palier.mensuel, palier.annuel]) {
      assert.ok(!new RegExp(`(?<![\\d.,])${(c / 100).toFixed(2).replace('.', '[.,]')}(?!\\d)`).test(html(l)), `${l} : tarif PALMI Cloud`)
    }
    const graphe = JSON.parse(html(l).match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph']
    assert.deepEqual(graphe.flatMap((n) => n.offers ?? []).map((o) => o.price), ['0.00'], l)
  }
})

test('guide : hreflang, canonique, FAQPage identique au visible, date, sitemap, llms et llms-full', () => {
  const p = page(GUIDE_KEY)
  for (const l of LANGS) {
    const h = renderPage(html(l), SITE_URL)
    assert.ok(h.includes(`<link rel="canonical" href="${SITE_URL}${p[l].path}">`))
    for (const [lang, cible] of [['fr', 'fr'], ['en', 'en'], ['x-default', 'fr']]) assert.ok(h.includes(`<link rel="alternate" hreflang="${lang}" href="${SITE_URL}${p[cible].path}">`), `${l} : ${lang}`)
    const web = JSON.parse(h.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1])['@graph'].find((n) => [].concat(n['@type']).includes('FAQPage'))
    assert.equal(web.dateModified, MAJ_GUIDE)
    const visible = [...h.matchAll(/<details><summary><h3>([\s\S]*?)<\/h3><\/summary><div>([\s\S]*?)<\/div><\/details>/g)].map((m) => [texte(m[1]), texte(m[2])])
    assert.deepEqual(web.mainEntity.map((q) => [ordinaire(q.name), ordinaire(q.acceptedAnswer.text)]), visible)
    assert.equal(visible.length, 9)
    assert.ok(read('sitemap.xml').includes(`<loc>{{SITE_URL}}${p[l].path}</loc>\n    <lastmod>${MAJ_GUIDE}</lastmod>`), `${l} : sitemap`)
    for (const f of ['llms.txt', 'llms-full.txt']) assert.ok(read(f).includes(`{{SITE_URL}}${p[l].path}`), `${l} : ${f}`)
  }
  assert.ok(!/Alternative (à|to) RMM|PALMI vs RMM|PALMI vs Open source/.test(read('llms.txt')))
})

test('guide : liens depuis l’accueil, l’index, Open source, Tactical RMM, MeshCentral et le plan ; liens sortants', () => {
  const p = page(GUIDE_KEY)
  for (const l of LANGS) {
    const lien = `href="${p[l].path}"`
    const accueil = read(l === 'fr' ? 'index.html' : 'en/index.html')
    assert.ok(accueil.includes(`<p class="suite"><a ${lien}>`), `${l} : accueil`)
    const index = read(fileOf('comparatifs', l))
    assert.ok(index.indexOf('id="guide"') > 0 && index.indexOf('id="guide"') < index.indexOf('id="besoins"'), `${l} : en tête de l’index`)
    assert.ok(index.includes(lien), `${l} : index`)
    for (const k of ['open-source', 'palmi-vs-tactical-rmm', 'palmi-vs-meshcentral']) {
      assert.ok((read(fileOf(k, l)).match(/<p class="voir">[\s\S]*?<\/p>/)?.[0] ?? '').includes(lien), `${l} : ${k}`)
    }
    assert.ok(read(fileOf('plan', l)).includes(lien), `${l} : plan du site`)
    const h = html(l)
    for (const k of ['comparatifs', 'doc-installation', 'open-source', 'palmi-vs-medulla', 'palmi-vs-meshcentral', 'palmi-vs-breeze', 'palmi-vs-netlock-rmm', 'palmi-vs-tactical-rmm']) {
      assert.ok(h.includes(`href="${page(k)[l].path}"`), `${l} : lien vers ${k}`)
    }
    const main = h.match(/<main[\s\S]*<\/main>/)[0].replace(/<section class="final">[\s\S]*?<\/section>/, '')
    for (const [balise, href] of main.matchAll(/<a [^>]*?href="(https?:\/\/[^"]+)"[^>]*>/g)) assert.ok(balise.includes('rel="nofollow noopener"'), `${l} : ${href}`)
  }
})

test('README : résumé anglais sous l’en-tête, guide anglais lié des deux README', () => {
  const readme = readFileSync(join(DEPOT, 'README.md'), 'utf8')
  const debut = readme.indexOf('## In English')
  assert.ok(debut > 0 && debut < readme.indexOf('## Ce que fait PALMI'))
  const bloc = readme.slice(debut, readme.indexOf('## Ce que fait PALMI'))
  for (const x of ['(README.en.md)', '(LICENSE)', '(docs/console/mcp.md)', '/en/compare/open-source-rmm/', 'pre-1.0', 'no monitoring', 'no alerting', 'no ticketing', 'no backup', 'Windows updates when you ask', 'no patching for other systems']) assert.ok(bloc.includes(x), x)
  for (const [, cible] of bloc.matchAll(/\]\((?!https?:)([^)#]+)\)/g)) assert.ok(existsSync(join(DEPOT, cible)), cible)
  for (const [, chemin] of bloc.matchAll(/\]\(https:\/\/palmi-project\.org([^)#]*)\)/g)) assert.ok(existsSync(join(ROOT, `.${chemin}`, 'index.html')), chemin)
  assert.equal(readFileSync(join(DEPOT, 'README.en.md'), 'utf8').split('/en/compare/open-source-rmm/').length - 1, 1)
})
