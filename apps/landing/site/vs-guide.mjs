// Guide « Quel RMM open source choisir ? » (issue #424), français et anglais : les mêmes faits, les mêmes
// lignes, les mêmes adresses. Ni verdict, ni classement, ni tarif PALMI Cloud, ni logo. Balisage : celui des
// comparatifs (`riche` de vs.mjs) : liens `[libellé](adresse)` et `@clé` pour une page du site.
// Preuves : docs/preuves/comparatifs/2026-12-28/ (tests/guide.test.mjs vérifie chaque passage cité).

/** Clé de la page dans le manifeste (sous `comparatifs`, sans être un « PALMI vs X »). */
export const GUIDE_KEY = 'rmm-open-source'

/** Date de la dernière modification du guide (`<lastmod>` du sitemap). */
export const MAJ_GUIDE = '2026-12-30'

const GH = 'https://github.com/'
const BREEZE = `${GH}LanternOps/breeze`
const MESH = `${GH}MeshCentral-org/MeshCentral`
const MEDULLA = `${GH}medulla-tech/medulla`
const NETLOCK = `${GH}0x101-Cyber-Security/NetLock-RMM`
const OPENRMM = `${GH}openrmm-project/openrmm`
const OPENUEM = `${GH}open-uem/openuem-console`
const RMMZIT = `${GH}Max-Zit/rmmzit`
const TACTICAL = 'https://docs.tacticalrmm.com/license/'
const BREEZE_MCP = 'https://docs.breezermm.com/features/mcp-server/'

export const GUIDE_FR = {
  slug: 'rmm-open-source',
  crumb: 'RMM open source',
  kick: 'Guide',
  title: 'Quel RMM open source choisir ? Projets, licences et limites',
  h1: 'Quel RMM open source choisir ?',
  description: 'Breeze, MeshCentral, Medulla, NetLock RMM, OpenRMM, OpenUEM, PALMI et RMMZit : licences, fonctions documentées et limites de chaque projet, avec sources datées.',
  resume: 'Huit projets, leurs licences et leurs limites, avec sources datées.',
  mention: 'Guide rédigé par Pulse myIT, éditeur de PALMI. Sources consultées le 28/12/2026. Nous n\'avons pas testé les autres outils. Leur mention n\'implique aucun partenariat.',
  reponse: 'Huit projets open source à examiner : Breeze, Medulla, MeshCentral, NetLock RMM, OpenRMM, OpenUEM, PALMI et RMMZit. Pour prendre la main, regardez MeshCentral. Pour l\'inventaire, les correctifs Windows et le bureau à distance par client, essayez PALMI, en version 0.x, sans supervision ni alertes. Si la supervision compte, examinez Breeze, Medulla, NetLock RMM, OpenRMM ou RMMZit. Le tableau précise les licences : certains ont du code non publié ou sous licence commerciale. Testez avant de décider.',
  tableau: {
    titre: 'Projets et licences',
    intro: 'Ordre alphabétique, sans classement. Le tableau dit ce que chaque projet documente, pas ce que nous avons constaté en l\'utilisant.',
    head: ['Projet', 'Licence', 'Ce qu\'il documente', 'Limites à connaître', 'Source'],
    rows: [
      ['Breeze', 'Cœur AGPL-3.0 ; extensions `ee/` sous licence commerciale', 'RMM et tickets ; une organisation par client ; bureau à distance, correctifs ; serveur MCP', 'Les extensions `ee/` demandent un accord commercial en production',
        `[Dépôt](${BREEZE}) : « require a commercial agreement for production use » ; [LICENSE](${BREEZE}/blob/main/LICENSE) ; [ee/LICENSE](${BREEZE}/blob/main/ee/LICENSE) ; [PALMI et Breeze](@palmi-vs-breeze)`],
      ['Medulla', 'Licence GPL, version à vérifier : le dépôt contient les textes des versions 2 et 3', 'RMM français : mises à jour Windows et Linux, prise en main, supervision, gestion des mobiles Android', 'Les fichiers de licence ne citent pas une seule version de la GPL',
        `[Dépôt](${MEDULLA}) : « Monitoring with probes (Reflex) » ; [LICENCE.txt](${MEDULLA}/blob/master/LICENCE.txt) ; [COPYING.GPLv3](${MEDULLA}/blob/master/COPYING.GPLv3) ; [COPYRIGHT.txt](${MEDULLA}/blob/master/COPYRIGHT.txt) : « or (at your option) any later version » ; [PALMI et Medulla](@palmi-vs-medulla)`],
      ['MeshCentral', 'Apache-2.0', 'Bureau à distance, terminal et fichiers dans le navigateur', 'Gestion des correctifs Windows : non vérifié',
        `[Dépôt](${MESH}) : « web-based remote desktop, terminal and file management » ; [PALMI et MeshCentral](@palmi-vs-meshcentral)`],
      ['NetLock RMM', 'Cœur sous AGPL', 'Prise en main Windows et Linux ; correctifs Windows, Linux, macOS et Docker ; plusieurs clients', 'Le code de certaines fonctions n\'est pas publié ; édition Community limitée à 25 appareils',
        `[Dépôt](${NETLOCK}) : « not every feature's source is published » ; [tarifs](https://netlockrmm.com/pricing/) : « Up to 25 devices » ; [PALMI et NetLock RMM](@palmi-vs-netlock-rmm)`],
      ['OpenRMM', 'AGPL-3.0', 'Agent Go pour Windows, Linux et macOS ; correctifs, supervision et alertes ; serveur MCP avec validation humaine', 'Versions 0.x (v0.15.1 à la date de consultation)',
        `[Dépôt](${OPENRMM}) : « inventory of missing OS updates on Windows, Linux and macOS » ; [versions](${OPENRMM}/releases)`],
      ['OpenUEM', 'Apache-2.0', 'Gestion de postes : inventaire, assistance VNC, paquets Winget ; plusieurs organisations', 'Se présente comme un gestionnaire unifié de postes (UEM) ; correctifs Windows : non vérifié',
        `[Dépôt](${OPENUEM}) : « Start a VNC remote assistance session » ; [documentation](https://openuem.eu/docs/intro/) : « unified endpoint manager »`],
      ['PALMI', 'AGPL-3.0-only pour l\'agent, le serveur et la console', 'Windows, Linux, macOS, Android : inventaire, bureau à distance, scripts, correctifs Windows ; une organisation par client ; serveur MCP', 'Version 0.x ; ni supervision, ni alertes, ni tickets, ni sauvegarde ; correctifs Windows seulement',
        `[Licence](@open-source) ; [correctifs Windows](@correctifs-windows) ; [code](${GH}pulsemyit/Palmi)`],
      ['RMMZit', 'AGPL-3.0', 'Windows et Linux : supervision, alertes, correctifs Windows et paquets Linux, bureau à distance', 'Pas d\'agent macOS ; première version en octobre 2026',
        `[Dépôt](${RMMZIT}) : « agents exist for Windows and Linux only » ; « the first release was in October 2026 »`]
    ]
  },
  tactical: `**Et Tactical RMM ?** Il est souvent cité, mais sa licence dit « The Tactical RMM License is not an open-source software license. » Il n'est donc pas dans le tableau. Elle permet de l'utiliser pour gérer les réseaux de ses clients et restreint d'autres usages commerciaux : [lisez la licence](${TACTICAL}) et le [comparatif PALMI et Tactical RMM](@palmi-vs-tactical-rmm).`,
  faqTitre: 'Questions fréquentes',
  faq: [
    { q: 'Quels projets moins connus examiner ?', a: `[OpenRMM](${OPENRMM}) (AGPL-3.0, versions 0.x), [OpenUEM](${OPENUEM}) (Apache-2.0, gestion de postes) et [RMMZit](${RMMZIT}) (AGPL-3.0, Windows et Linux), en plus de Breeze, NetLock RMM, Medulla et PALMI. Pour chacun, vérifiez la licence de l'agent et du serveur, le code publié et les fonctions de l'édition que vous hébergerez.` },
    { q: 'Quel RMM auto-hébergé pour gérer plusieurs clients ?', a: 'PALMI gère [une organisation cloisonnée par client](@msp), avec quatre rôles et un journal d\'audit par organisation. D\'autres projets du tableau documentent aussi plusieurs clients : Breeze, Medulla, NetLock RMM, OpenRMM, OpenUEM et RMMZit. Testez le cloisonnement avec deux clients fictifs et un technicien affecté à un seul.' },
    { q: 'Quelle alternative libre à Tactical RMM ?', a: 'Cela dépend de vos usages. Tactical RMM documente des contrôles automatiques avec alertes ; PALMI n\'a ni supervision ni alertes. Si vous en avez besoin, regardez Breeze, Medulla, NetLock RMM, OpenRMM ou RMMZit. Pour l\'inventaire, les correctifs Windows, les scripts et le bureau à distance, vous pouvez essayer PALMI. Faites la liste de vos scripts avant de changer.' },
    { q: 'Peut-on garder MeshCentral et ajouter les correctifs Windows ?', a: 'Oui, à évaluer séparément, avec un second agent. PALMI liste les [correctifs Windows](@correctifs-windows) en attente et les installe quand vous le demandez. Nous n\'avons pas testé la cohabitation des deux agents : commencez sur un poste de test. PALMI ne redémarre pas le poste de lui-même. Cette fonction concerne uniquement Windows.' },
    { q: 'Quel RMM publie son agent et son serveur sous licence libre ?', a: 'PALMI publie son agent, son serveur et sa console sous [AGPL-3.0-only](@open-source). Il n\'est pas le seul : OpenRMM et RMMZit sont aussi sous AGPL-3.0, et d\'autres projets du tableau sous Apache-2.0 ou GPL. Chez Breeze, des extensions relèvent d\'une licence commerciale ; chez NetLock RMM, une partie du code n\'est pas publiée.' },
    { q: 'Existe-t-il un RMM open source français ?', a: 'Oui. Medulla et PALMI sont tous deux édités en France : Medulla par [NATSU, à Paris](https://medulla-tech.io/info-legale/mentions-legales/), PALMI par Pulse myIT, à Clisson. Voir le [comparatif PALMI et Medulla](@palmi-vs-medulla).' },
    { q: 'Correctifs Windows et bureau à distance dans la même console ?', a: 'PALMI liste et installe les correctifs Windows et ouvre le bureau à distance depuis la même console. Breeze, Medulla, NetLock RMM, OpenRMM et RMMZit documentent aussi les deux. Les systèmes couverts diffèrent : vérifiez-les dans leurs sources.' },
    { q: 'Quel RMM propose un serveur MCP avec validation humaine ?', a: `Dans PALMI, le serveur MCP est désactivé par défaut. Un assistant autorisé lit le parc et propose un script ; une personne le valide dans la console, et la proposition expire après 15 minutes. Pour le dépannage visuel, la personne valide la session, pas chaque clic ([agents IA](@agents-ia)). Breeze et OpenRMM documentent aussi un serveur MCP avec validation, chacun avec ses réglages : [Breeze](${BREEZE_MCP}) refuse par défaut les actions de niveau 3 par MCP, propose une validation en option et admet des exceptions ; [OpenRMM](${OPENRMM}) permet d'approuver des scripts à l'avance, option désactivée par défaut.` },
    { q: 'Que vérifier avant d\'installer un RMM ?', a: 'La licence de l\'agent et du serveur, le code publié en entier ou non, la signature des agents, la double authentification, la restriction par adresses IP, la sauvegarde du serveur, et un essai sur un parc pilote.' }
  ],
  liens: 'Pour aller plus loin : [comparatifs détaillés](@comparatifs), [installation de PALMI](@doc-installation) et [licence de PALMI](@open-source).',
  carte: 'Lire le guide : projets, licences et limites, sans classement'
}

export const GUIDE_EN = {
  slug: 'open-source-rmm',
  crumb: 'Open source RMM',
  kick: 'Guide',
  title: 'Which open source RMM should you choose? Projects and licenses',
  h1: 'Which open source RMM should you choose?',
  description: 'Breeze, MeshCentral, Medulla, NetLock RMM, OpenRMM, OpenUEM, PALMI and RMMZit: licenses, documented features and limits of each project, with dated sources.',
  resume: 'Eight projects, their licenses and limits, with dated sources.',
  mention: 'Guide written by Pulse myIT, the company behind PALMI. Sources checked on 28 December 2026. We have not tested the other tools. Mentioning them implies no partnership.',
  reponse: 'Eight open source projects to look at: Breeze, Medulla, MeshCentral, NetLock RMM, OpenRMM, OpenUEM, PALMI and RMMZit. For remote control, look at MeshCentral. For inventory, Windows patching and remote desktop per client, try PALMI, still 0.x, with no monitoring or alerting. If monitoring matters, check Breeze, Medulla, NetLock RMM, OpenRMM or RMMZit. The table gives the licenses: some have unpublished code or parts under a commercial license. Test before you decide.',
  tableau: {
    titre: 'Projects and licenses',
    intro: 'Alphabetical order, no ranking. The table reports what each project documents, not what we observed by using it.',
    head: ['Project', 'License', 'What it documents', 'Limits to know', 'Source'],
    rows: [
      ['Breeze', 'AGPL-3.0 core; `ee/` extensions under a commercial license', 'RMM and ticketing; one organization per client; remote desktop, patching; MCP server', 'The `ee/` extensions require a commercial agreement in production',
        `[Repository](${BREEZE}): “require a commercial agreement for production use”; [LICENSE](${BREEZE}/blob/main/LICENSE); [ee/LICENSE](${BREEZE}/blob/main/ee/LICENSE); [PALMI and Breeze](@palmi-vs-breeze)`],
      ['Medulla', 'GPL license, version to check: the repository holds the texts of versions 2 and 3', 'French RMM: Windows and Linux updates, remote control, monitoring, Android mobile device management', 'The license files do not name a single GPL version',
        `[Repository](${MEDULLA}): “Monitoring with probes (Reflex)”; [LICENCE.txt](${MEDULLA}/blob/master/LICENCE.txt); [COPYING.GPLv3](${MEDULLA}/blob/master/COPYING.GPLv3); [COPYRIGHT.txt](${MEDULLA}/blob/master/COPYRIGHT.txt): “or (at your option) any later version”; [PALMI and Medulla](@palmi-vs-medulla)`],
      ['MeshCentral', 'Apache-2.0', 'Remote desktop, terminal and files in the browser', 'Windows patch management: not verified',
        `[Repository](${MESH}): “web-based remote desktop, terminal and file management”; [PALMI and MeshCentral](@palmi-vs-meshcentral)`],
      ['NetLock RMM', 'Core under AGPL', 'Remote control for Windows and Linux; patching for Windows, Linux, macOS and Docker; multiple clients', 'The source of some features is not published; Community edition limited to 25 devices',
        `[Repository](${NETLOCK}): “not every feature's source is published”; [pricing](https://netlockrmm.com/pricing/): “Up to 25 devices”; [PALMI and NetLock RMM](@palmi-vs-netlock-rmm)`],
      ['OpenRMM', 'AGPL-3.0', 'Go agent for Windows, Linux and macOS; patching, monitoring and alerts; MCP server with human approval', '0.x versions (v0.15.1 on the date checked)',
        `[Repository](${OPENRMM}): “inventory of missing OS updates on Windows, Linux and macOS”; [releases](${OPENRMM}/releases)`],
      ['OpenUEM', 'Apache-2.0', 'Endpoint management: inventory, VNC assistance, Winget packages; multiple organizations', 'Describes itself as a unified endpoint manager (UEM); Windows patching: not verified',
        `[Repository](${OPENUEM}): “Start a VNC remote assistance session”; [documentation](https://openuem.eu/docs/intro/): “unified endpoint manager”`],
      ['PALMI', 'AGPL-3.0-only for the agent, server and console', 'Windows, Linux, macOS, Android: inventory, remote desktop, scripts, Windows updates; one organization per client; MCP server', 'Version 0.x; no monitoring, no alerting, no ticketing, no backup; Windows patching only',
        `[License](@open-source); [Windows updates](@correctifs-windows); [code](${GH}pulsemyit/Palmi)`],
      ['RMMZit', 'AGPL-3.0', 'Windows and Linux: monitoring, alerts, Windows updates and Linux packages, remote desktop', 'No macOS agent; first release in October 2026',
        `[Repository](${RMMZIT}): “agents exist for Windows and Linux only”; “the first release was in October 2026”`]
    ]
  },
  tactical: `**What about Tactical RMM?** It is often mentioned, but its license says “The Tactical RMM License is not an open-source software license.” So it is not in the table. The license permits using it to manage customer networks and restricts other commercial uses: [read the license](${TACTICAL}) and the [PALMI and Tactical RMM comparison](@palmi-vs-tactical-rmm).`,
  faqTitre: 'Frequently asked questions',
  faq: [
    { q: 'Which lesser-known projects are worth a look?', a: `[OpenRMM](${OPENRMM}) (AGPL-3.0, 0.x versions), [OpenUEM](${OPENUEM}) (Apache-2.0, endpoint management) and [RMMZit](${RMMZIT}) (AGPL-3.0, Windows and Linux), besides Breeze, NetLock RMM, Medulla and PALMI. For each one, check the license of the agent and server, which code is published and which features ship in the edition you will host.` },
    { q: 'Which self-hosted RMM can manage several clients?', a: 'PALMI keeps [one isolated organization per client](@msp), with four roles and an audit log per organization. Other projects in the table also document multiple clients: Breeze, Medulla, NetLock RMM, OpenRMM, OpenUEM and RMMZit. Test isolation with two dummy clients and a technician assigned to only one.' },
    { q: 'Which open source alternative to Tactical RMM?', a: 'It depends on how you use it. Tactical RMM documents automated checks with alerting; PALMI has no monitoring and no alerting. If you need them, look at Breeze, Medulla, NetLock RMM, OpenRMM or RMMZit. For inventory, Windows updates, scripts and remote desktop, you can try PALMI. List the scripts you rely on before switching.' },
    { q: 'Can you keep MeshCentral and add Windows patching?', a: 'Yes, evaluated separately, with a second agent. PALMI lists pending [Windows updates](@correctifs-windows) and installs them when you ask. We have not tested the two agents side by side: start on a test machine. PALMI does not reboot the machine on its own. This feature covers Windows only.' },
    { q: 'Which RMM publishes its agent and server under an open source license?', a: 'PALMI publishes its agent, server and console under [AGPL-3.0-only](@open-source). It is not the only one: OpenRMM and RMMZit are also AGPL-3.0, and other projects in the table are Apache-2.0 or GPL. In Breeze, some extensions fall under a commercial license; in NetLock RMM, part of the code is not published.' },
    { q: 'Is there a French open source RMM?', a: 'Yes. Medulla and PALMI are both published by French companies: Medulla by [NATSU, in Paris](https://medulla-tech.io/info-legale/mentions-legales/), PALMI by Pulse myIT, in Clisson. See the [PALMI and Medulla comparison](@palmi-vs-medulla).' },
    { q: 'Windows patching and remote desktop in the same console?', a: 'PALMI lists and installs Windows updates and opens the remote desktop from the same console. Breeze, Medulla, NetLock RMM, OpenRMM and RMMZit document both as well. The systems covered differ: check them in their sources.' },
    { q: 'Which RMM offers an MCP server with human approval?', a: `In PALMI, the MCP server is disabled by default. An authorized assistant reads the fleet and proposes a script; a person approves it in the console, and the proposal expires after 15 minutes. For visual troubleshooting, the person approves the session, not each click ([AI agents](@agents-ia)). Breeze and OpenRMM also document an MCP server with approval, each with its own settings: [Breeze](${BREEZE_MCP}) refuses tier 3 actions over MCP by default, offers approval as an option and allows exceptions; [OpenRMM](${OPENRMM}) lets scripts be approved in advance, an option that is off by default.` },
    { q: 'What should you check before installing an RMM?', a: 'The license of the agent and server, whether all the code is published, agent signing, two-factor authentication, IP address restrictions, server backup, and a trial on a pilot fleet.' }
  ],
  liens: 'Further reading: [detailed comparisons](@comparatifs), [installing PALMI](@doc-installation) and [the PALMI license](@open-source).',
  carte: 'Read the guide: projects, licenses and limits, without a ranking'
}
