// « Fin de support Windows » (#522) : table des dates de fin de support, reconnaissance du système d'un
// appareil, regroupement par système et export CSV.
//
// Les dates sont celles des pages officielles de Microsoft, hors support étendu payant (ESU) : fin du
// support étendu (« Extended End Date ») quand la page en donne une, sinon fin du support standard
// (« Mainstream End Date »), et fin de la version (« End Date ») pour le cycle de vie moderne. Ces pages
// affichent l'heure du Pacifique ; la date retenue est le jour civil dans ce fuseau. Toute modification
// d'une date reprend la page et met à jour sa date de vérification.
//
// Un système n'est reconnu que si son numéro de build ET son édition concordent : un même build sert à
// plusieurs éditions (26100 : Windows 11 24H2, LTSC 2024, Windows Server 2025). L'agent ne transmet pas
// l'identifiant d'édition du registre : l'édition se lit dans le nom du produit, par liste fermée. Dans le
// doute : aucune date (« date inconnue »), jamais « à jour ».
import type { Schemas } from '@rmm/api-client'

import { toCsv } from './device-query'

type Machine = Schemas['MachineDto']

/** En deçà de ce nombre de jours avant la fin de support : « fin proche ». */
export const SOON_DAYS = 180
/** Taille d'une page de lecture (maximum de `GET /machines`) et nombre de pages lues au plus. */
export const READ_PAGE_SIZE = 200
export const READ_MAX_PAGES = 50

/** Groupe d'éditions ; `single` : une seule date pour toutes les éditions reconnues. */
export type EditionGroup = 'consumer' | 'business' | 'ltsc' | 'iot' | 'single'

export interface LifecycleSource {
  url: string
  /** Date de vérification de la page, `AAAA-MM-JJ`. */
  checkedOn: string
}

export interface LifecycleEntry {
  /** Système et version, noms propres non traduits. */
  product: string
  build: number
  edition: EditionGroup
  /** Dernier jour de support, `AAAA-MM-JJ`. */
  end: string
  source: LifecycleSource
}

/** Page produit du cycle de vie, avec la date à laquelle cette page-là a été lue. */
const page = (slug: string, checkedOn: string): LifecycleSource => ({ url: `https://learn.microsoft.com/en-us/lifecycle/products/${slug}`, checkedOn })

const W7 = page('windows-7', '2026-12-30')
const W81 = page('windows-81', '2026-12-30')
const W10_HOME = page('windows-10-home-and-pro', '2026-12-30')
const W10_ENT = page('windows-10-enterprise-and-education', '2026-12-30')
const W10_IOT = page('windows-10-iot-enterprise', '2026-12-30')
const W11_HOME = page('windows-11-home-and-pro', '2026-12-30')
const W11_ENT = page('windows-11-enterprise-and-education', '2026-12-30')
const W11_IOT = page('windows-11-iot-enterprise', '2026-12-30')
const W2008R2 = page('windows-server-2008-r2', '2026-12-30')

/** Une version client : date Famille/Pro, puis date Entreprise/Éducation. */
function client(product: string, build: number, home: [string, LifecycleSource], business: [string, LifecycleSource]): LifecycleEntry[] {
  return [
    { product, build, edition: 'consumer', end: home[0], source: home[1] },
    { product, build, edition: 'business', end: business[0], source: business[1] },
  ]
}
const w10 = (version: string, build: number, home: string, business: string) => client(`Windows 10 ${version}`, build, [home, W10_HOME], [business, W10_ENT])
const w11 = (version: string, build: number, home: string, business: string) => client(`Windows 11 ${version}`, build, [home, W11_HOME], [business, W11_ENT])
const one = (product: string, build: number, edition: EditionGroup, end: string, source: LifecycleSource): LifecycleEntry => ({ product, build, edition, end, source })

const iot = (version: string, build: number, end: string) => one(`Windows ${version}`, build, 'iot', end, version.startsWith('10 ') ? W10_IOT : W11_IOT)

export const WINDOWS_LIFECYCLE: readonly LifecycleEntry[] = [
  one('Windows 7', 7600, 'single', '2013-04-09', W7),
  one('Windows 7 SP1', 7601, 'single', '2020-01-14', W7),
  one('Windows 8.1', 9600, 'single', '2023-01-10', W81),

  ...w10('1507', 10240, '2017-05-09', '2017-05-09'),
  ...w10('1511', 10586, '2017-10-10', '2017-10-10'),
  ...w10('1607', 14393, '2018-04-10', '2019-04-09'),
  ...w10('1703', 15063, '2018-10-09', '2019-10-08'),
  ...w10('1709', 16299, '2019-04-09', '2020-10-13'),
  ...w10('1803', 17134, '2019-11-12', '2021-05-11'),
  ...w10('1809', 17763, '2020-11-10', '2021-05-11'),
  ...w10('1903', 18362, '2020-12-08', '2020-12-08'),
  ...w10('1909', 18363, '2021-05-11', '2022-05-10'),
  ...w10('2004', 19041, '2021-12-14', '2021-12-14'),
  ...w10('20H2', 19042, '2022-05-10', '2023-05-09'),
  ...w10('21H1', 19043, '2022-12-13', '2022-12-13'),
  ...w10('21H2', 19044, '2023-06-13', '2024-06-11'),
  ...w10('22H2', 19045, '2025-10-14', '2025-10-14'),

  // IoT Enterprise hors canal à long terme. Les builds qui ont aussi une version à long terme (10240, 14393,
  // 17763, 19044, 26100) n'ont pas de ligne ici : le nom « IoT Enterprise » ne dit pas avec certitude de
  // laquelle il s'agit, et leurs dates diffèrent. Ces appareils restent à « date inconnue ».
  iot('10 1511', 10586, '2017-10-10'),
  iot('10 1703', 15063, '2019-10-08'),
  iot('10 1709', 16299, '2020-10-13'),
  iot('10 1803', 17134, '2021-05-11'),
  iot('10 1903', 18362, '2020-12-08'),
  iot('10 1909', 18363, '2022-05-10'),
  iot('10 2004', 19041, '2021-12-14'),
  iot('10 20H2', 19042, '2023-05-09'),
  iot('10 21H1', 19043, '2022-12-13'),
  iot('10 22H2', 19045, '2025-10-14'),

  one('Windows 10 LTSB 2015', 10240, 'ltsc', '2025-10-14', page('windows-10-2015-ltsb', '2026-12-30')),
  one('Windows 10 LTSB 2015', 10240, 'iot', '2025-10-14', page('windows-10-iot-enterprise-ltsb-2015', '2026-12-30')),
  one('Windows 10 LTSB 2016', 14393, 'ltsc', '2026-10-13', page('windows-10-2016-ltsb', '2026-12-30')),
  one('Windows 10 LTSB 2016', 14393, 'iot', '2026-10-13', page('windows-10-iot-enterprise-ltsb-2016', '2026-12-30')),
  one('Windows 10 LTSC 2019', 17763, 'ltsc', '2029-01-09', page('windows-10-enterprise-ltsc-2019', '2026-12-30')),
  one('Windows 10 LTSC 2019', 17763, 'iot', '2029-01-09', page('windows-10-iot-enterprise-ltsc-2019', '2026-12-30')),
  one('Windows 10 LTSC 2021', 19044, 'ltsc', '2027-01-12', page('windows-10-enterprise-ltsc-2021', '2026-12-30')),
  one('Windows 10 LTSC 2021', 19044, 'iot', '2032-01-13', page('windows-10-iot-enterprise-ltsc-2021', '2026-12-30')),

  ...w11('21H2', 22000, '2023-10-10', '2024-10-08'),
  ...w11('22H2', 22621, '2024-10-08', '2025-10-14'),
  ...w11('23H2', 22631, '2025-11-11', '2026-11-10'),
  ...w11('24H2', 26100, '2026-10-13', '2027-10-12'),
  ...w11('25H2', 26200, '2027-10-12', '2028-10-10'),
  // La page release-information donne le 10 pour Famille et Pro ; la page produit, le 9 : on suit celle-ci.
  ...w11('26H2', 26300, '2028-10-09', '2029-10-09'),
  ...w11('26H1', 28000, '2028-03-14', '2029-03-13'),
  iot('11 21H2', 22000, '2024-10-08'),
  iot('11 22H2', 22621, '2025-10-14'),
  iot('11 23H2', 22631, '2026-11-10'),
  iot('11 25H2', 26200, '2028-10-10'),
  // La page IoT donne un jour de moins que la page Entreprise et Éducation pour 26H2.
  iot('11 26H2', 26300, '2029-10-08'),
  one('Windows 11 LTSC 2024', 26100, 'ltsc', '2029-10-09', page('windows-11-enterprise-ltsc-2024', '2026-12-30')),
  one('Windows 11 LTSC 2024', 26100, 'iot', '2034-10-10', page('windows-11-iot-enterprise-ltsc-2024', '2026-12-30')),

  one('Windows Server 2008 R2', 7600, 'single', '2013-04-09', W2008R2),
  one('Windows Server 2008 R2 SP1', 7601, 'single', '2020-01-14', W2008R2),
  one('Windows Server 2012', 9200, 'single', '2023-10-10', page('windows-server-2012', '2026-12-30')),
  one('Windows Server 2012 R2', 9600, 'single', '2023-10-10', page('windows-server-2012-r2', '2026-12-30')),
  one('Windows Server 2016', 14393, 'single', '2027-01-12', page('windows-server-2016', '2026-12-30')),
  one('Windows Server 2019', 17763, 'single', '2029-01-09', page('windows-server-2019', '2026-12-30')),
  one('Windows Server 2022', 20348, 'single', '2031-10-14', page('windows-server-2022', '2026-12-30')),
  one('Windows Server 2025', 26100, 'single', '2034-11-14', page('windows-server-2025', '2026-12-30')),
]

// Éditions de serveur listées par chaque page, telles qu'elles terminent le nom du produit.
const BASE_SERVER = ['Standard', 'Datacenter', 'Essentials']
const SERVERS: Record<string, { name: string, editions: string[] }[]> = {
  7600: [{ name: '2008 R2', editions: ['Standard', 'Datacenter', 'Enterprise', 'Web', 'HPC Edition'] }],
  7601: [{ name: '2008 R2', editions: ['Standard', 'Datacenter', 'Enterprise', 'Web', 'HPC Edition'] }],
  9200: [{ name: '2012', editions: [...BASE_SERVER, 'Foundation'] }],
  9600: [{ name: '2012 R2', editions: [...BASE_SERVER, 'Foundation'] }],
  14393: [{ name: '2016', editions: [...BASE_SERVER, 'MultiPoint Premium'] }],
  17763: [{ name: '2019', editions: BASE_SERVER }],
  20348: [{ name: '2022', editions: [...BASE_SERVER, 'Datacenter Azure Edition', 'Datacenter: Azure Edition'] }],
  26100: [{ name: '2025', editions: [...BASE_SERVER, 'Datacenter Azure Edition', 'Datacenter: Azure Edition'] }],
}

const CONSUMER = ['Home', 'Home N', 'Home Single Language', 'Pro', 'Pro N', 'Pro Education', 'Pro Education N', 'Pro for Workstations', 'Pro N for Workstations', 'SE']
const BUSINESS = ['Enterprise', 'Enterprise N', 'Education', 'Education N', 'Enterprise multi-session', 'Enterprise for Virtual Desktops']
const EDITIONS_7 = ['Starter', 'Starter N', 'Home Basic', 'Home Premium', 'Home Premium N', 'Professional', 'Professional N', 'Enterprise', 'Enterprise N', 'Ultimate', 'Ultimate N']
const EDITIONS_81 = ['Pro', 'Pro N', 'Professional', 'Professional N', 'Pro with Media Center', 'Enterprise', 'Enterprise N']

/** Entrée de la table d'un nom de produit client (`Windows 10 Pro`) et d'un build. */
function clientMatch(release: string, edition: string, build: number): LifecycleEntry | undefined {
  const find = (group: EditionGroup, prefix: string) =>
    WINDOWS_LIFECYCLE.find((e) => e.build === build && e.edition === group && e.product.startsWith(prefix))
  if (release === '7') return EDITIONS_7.includes(edition) ? find('single', 'Windows 7') : undefined
  if (release === '8.1') return EDITIONS_81.includes(edition) ? find('single', 'Windows 8.1') : undefined

  const lts = /^(IoT Enterprise|Enterprise|Enterprise N) (?:(LTSC) (\d{4})|(\d{4}) (LTSB))$/.exec(edition)
    ?? /^(IoT Enterprise|Enterprise|Enterprise N) (LTSB) (\d{4})$/.exec(edition)
  if (lts) {
    const channel = lts[2] ?? lts[5]
    const year = lts[3] ?? lts[4]
    return find(lts[1] === 'IoT Enterprise' ? 'iot' : 'ltsc', `Windows ${release} ${channel} ${year}`)
  }
  const group = CONSUMER.includes(edition) ? 'consumer' : BUSINESS.includes(edition) ? 'business' : edition === 'IoT Enterprise' ? 'iot' : null
  if (!group) return undefined
  return WINDOWS_LIFECYCLE.find((e) => e.build === build && e.edition === group && e.product.startsWith(`Windows ${release} `) && !/LTS[BC]/.test(e.product))
}

/** Build principal (`26100.2314` → 26100) ; `null` s'il n'est pas lisible. */
export function parseBuild(osBuild: string | null | undefined): number | null {
  const match = /^(\d{4,6})(?:\.\d+)?$/.exec((osBuild ?? '').trim())
  return match ? Number(match[1]) : null
}

/** Entrée de la table d'un appareil ; `null` au moindre doute. */
export function identifyWindows(osName: string | null | undefined, osBuild: string | null | undefined): LifecycleEntry | null {
  const build = parseBuild(osBuild)
  const name = (osName ?? '').trim().replace(/\s+/g, ' ')
  if (build === null || !name) return null

  if (name.startsWith('Windows Server ')) {
    const server = SERVERS[build]?.find((s) => s.editions.some((edition) => name === `Windows Server ${s.name} ${edition}`))
    if (!server) return null
    return WINDOWS_LIFECYCLE.find((e) => e.build === build && e.product.startsWith(`Windows Server ${server.name}`)) ?? null
  }

  const match = /^Windows (7|8\.1|10|11) (.+)$/.exec(name)
  return match ? clientMatch(match[1] as string, match[2] as string, build) ?? null : null
}

const DAY_MS = 86_400_000

/** Jours civils entre aujourd'hui (à l'horloge du poste) et la date ; négatif une fois la date passée. */
export function daysUntil(end: string, now: Date): number {
  const [y, m, d] = end.split('-').map(Number) as [number, number, number]
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / DAY_MS)
}

/** Ordre du tri : terminé, fin proche, date inconnue, pris en charge. */
export const SUPPORT_STATES = ['ended', 'soon', 'unknown', 'supported'] as const
export type SupportState = (typeof SUPPORT_STATES)[number]

/** « Terminé » à partir du lendemain de la date : le jour même, le système est encore pris en charge. */
export function supportState(end: string | null, now: Date): SupportState {
  if (end === null) return 'unknown'
  const days = daysUntil(end, now)
  if (days < 0) return 'ended'
  return days <= SOON_DAYS ? 'soon' : 'supported'
}

export interface SupportRow {
  key: string
  /** Système et version ; pour un système non reconnu, ce que l'appareil a transmis. */
  system: string
  /** Éditions à préciser (les dates diffèrent, ou canal à long terme) ; vide sinon. */
  editions: EditionGroup[]
  state: SupportState
  end: string | null
  sources: LifecycleSource[]
  machines: Machine[]
}

/** Système transmis par un appareil non reconnu : nom, version et build. */
function reportedSystem(m: Machine): string {
  const build = m.os_build?.trim()
  return [m.os_name?.trim() || 'Windows', m.os_version?.trim(), build ? `(${build})` : ''].filter(Boolean).join(' ')
}

export function supportRows(machines: readonly Machine[], now: Date): SupportRow[] {
  const rows = new Map<string, SupportRow>()
  for (const machine of machines) {
    const entry = identifyWindows(machine.os_name, machine.os_build)
    let row: Omit<SupportRow, 'machines'>
    if (entry) {
      // Toutes les éditions d'un système : même date → une seule ligne ; dates différentes → une par date.
      const siblings = WINDOWS_LIFECYCLE.filter((e) => e.product === entry.product)
      const sameDate = siblings.filter((e) => e.end === entry.end)
      const differs = sameDate.length !== siblings.length
      row = {
        key: `${entry.product}|${entry.end}`,
        system: entry.product,
        editions: differs ? sameDate.map((e) => e.edition) : [],
        state: supportState(entry.end, now),
        end: entry.end,
        sources: [...new Map(sameDate.map((e) => [e.source.url, e.source])).values()],
      }
    } else {
      // Le build reste affiché sans sa révision, pour ne pas faire une ligne par correctif installé.
      const system = reportedSystem({ ...machine, os_build: String(parseBuild(machine.os_build) ?? machine.os_build ?? '') })
      row = { key: `?|${system}`, system, editions: [], state: 'unknown', end: null, sources: [] }
    }
    const existing = rows.get(row.key)
    if (existing) existing.machines.push(machine)
    else rows.set(row.key, { ...row, machines: [machine] })
  }
  return [...rows.values()]
    .map((row) => ({ ...row, machines: [...row.machines].sort((a, b) => a.hostname.localeCompare(b.hostname)) }))
    .sort((a, b) =>
      SUPPORT_STATES.indexOf(a.state) - SUPPORT_STATES.indexOf(b.state)
      || (a.end ?? '').localeCompare(b.end ?? '')
      || a.system.localeCompare(b.system))
}

/** Libellés traduits du fichier CSV. */
export interface SupportCsvLabels {
  header: string[]
  group: (id: string) => string
  editions: (groups: EditionGroup[]) => string
  state: (state: SupportState) => string
}

/** Colonnes : appareil, groupe, système, nom complet transmis par l'appareil, édition, version, build, état, fin de support, source, vérifiée le. */
export function supportCsv(rows: readonly SupportRow[], labels: SupportCsvLabels): string {
  return toCsv([
    labels.header,
    ...rows.flatMap((row) => row.machines.map((m) => [
      m.hostname,
      labels.group(m.group_id),
      row.end === null ? m.os_name ?? '' : row.system,
      // L'édition de l'appareil, que « système » et « édition » taisent quand les dates sont les mêmes.
      m.os_name ?? '',
      labels.editions(row.editions),
      m.os_version ?? '',
      m.os_build ?? '',
      labels.state(row.state),
      row.end ?? '',
      row.sources.map((s) => s.url).join(' '),
      row.sources[0]?.checkedOn ?? '',
    ])),
  ])
}
