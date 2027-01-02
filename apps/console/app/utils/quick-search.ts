// Recherche rapide de la console (Ctrl+K ou ⌘K, #457) : ce qui se cherche et avec quel droit, les bornes,
// les pages proposées, les actions d'un appareil et les touches. Aucune route nouvelle : la console lit les
// listes existantes (components/QuickSearch.vue).

import type { Schemas } from '@rmm/api-client'

import { agentLacksDesktop, DESKTOP_OS_FAMILIES } from '~/utils/desktop-session'
import { fold } from '~/utils/script-library'

type Capability = Schemas['CapabilityDto']
type Machine = Schemas['MachineDto']

/** Rien n'est cherché en dessous. */
export const MIN_QUERY = 2
/** Longueur maximale de la saisie. */
export const MAX_QUERY = 100
/** Attente après la dernière frappe avant d'interroger le serveur, en millisecondes. */
export const SEARCH_DELAY_MS = 200
/** Résultats affichés par famille. */
export const MAX_SHOWN = 5
/** Scripts, paquets et tâches lus pour être filtrés ici : la page la plus grande que le serveur rende. */
export const LIST_LIMIT = 200

/** Familles demandées au serveur, dans l'ordre d'affichage, avec la capacité que leur route exige. */
export const REMOTE_FAMILIES = ['devices', 'scripts', 'packages', 'scheduledTasks'] as const
export type RemoteFamily = (typeof REMOTE_FAMILIES)[number]

const FAMILY_CAPABILITY: Record<RemoteFamily, Capability> = {
  devices: 'view_machines',
  scripts: 'run_commands',
  packages: 'view_machines',
  scheduledTasks: 'view_machines',
}

/** Familles que le rôle permet : les autres ne sont pas demandées (aucun appel refusé n'est envoyé). */
export function allowedFamilies(can: (capability: Capability) => boolean): RemoteFamily[] {
  return REMOTE_FAMILIES.filter((family) => can(FAMILY_CAPABILITY[family]))
}

/** La saisie ouvre-t-elle une recherche ? */
export function searchable(query: string): boolean {
  return query.trim().length >= MIN_QUERY
}

/** Éléments dont l'un des textes contient la saisie, sans tenir compte de la casse ni des accents. */
export function matching<T>(items: readonly T[], query: string, texts: (item: T) => readonly string[]): T[] {
  const needle = fold(query.trim())
  return items.filter((item) => texts(item).some((text) => fold(text).includes(needle)))
}

/** Ce dont dépend l'affichage d'une page : les mêmes droits que son écran et son entrée de menu. */
export interface PageRights {
  can: (capability: Capability) => boolean
  canStop: (capability: Capability) => boolean
  isInstanceAdmin: boolean
  billing: boolean
}

export interface ConsolePage {
  to: string
  /** Clé i18n du titre. */
  label: string
  /** Rubrique, affichée sous le titre (clé i18n). */
  section?: string
  icon: string
  visible?: (rights: PageRights) => boolean
}

const needs = (capability: Capability) => (rights: PageRights) => rights.can(capability)

export const CONSOLE_PAGES: readonly ConsolePage[] = [
  { to: '/devices', label: 'nav.devices', icon: 'devices', visible: needs('view_machines') },
  { to: '/needs-attention', label: 'attention.title', icon: 'checklist', visible: needs('view_machines') },
  { to: '/devices/software', label: 'fleetSoftware.title', section: 'nav.devices', icon: 'apps', visible: needs('view_machines') },
  { to: '/devices/updates', label: 'fleetUpdates.title', section: 'nav.devices', icon: 'update', visible: needs('view_machines') },
  { to: '/devices/end-of-support', label: 'endOfSupport.title', section: 'nav.devices', icon: 'event-busy', visible: needs('view_machines') },
  { to: '/devices/enrollment', label: 'enrollment.title', section: 'nav.devices', icon: 'key', visible: needs('manage_enrollment') },
  { to: '/executions', label: 'executions.title', section: 'nav.executions', icon: 'history', visible: needs('view_machines') },
  { to: '/scripts', label: 'scripts.title', section: 'nav.executions', icon: 'library-books', visible: needs('run_commands') },
  { to: '/scheduled-tasks', label: 'scheduledTasks.title', section: 'nav.executions', icon: 'event-repeat', visible: needs('view_machines') },
  { to: '/audit', label: 'audit.title', icon: 'history', visible: needs('view_audit') },
  { to: '/terminal-recordings', label: 'terminalRecordings.title', section: 'nav.events', icon: 'terminal', visible: needs('view_audit') },
  { to: '/ai-actions', label: 'nav.aiActions', icon: 'smart-toy', visible: (rights) => rights.canStop('run_commands') },
  { to: '/event-logs', label: 'events.title', icon: 'receipt-long', visible: needs('read_event_logs') },
  { to: '/packages', label: 'packages.title', icon: 'deployed-code', visible: needs('view_machines') },
  { to: '/deployments', label: 'deployments.title', section: 'nav.packages', icon: 'play-arrow', visible: needs('view_machines') },
  { to: '/maintenance-windows', label: 'maintenance.title', section: 'nav.packages', icon: 'schedule', visible: needs('view_machines') },
  { to: '/agent-updates', label: 'agentUpdates.title', section: 'nav.packages', icon: 'update', visible: needs('view_machines') },
  { to: '/users', label: 'users.title', icon: 'group' },
  { to: '/settings/profile', label: 'settings.nav.profile', section: 'nav.settings', icon: 'person' },
  { to: '/settings/security', label: 'settings.nav.security', section: 'nav.settings', icon: 'shield-lock' },
  { to: '/settings/ai-agents', label: 'settings.nav.aiAgents', section: 'nav.settings', icon: 'hub' },
  { to: '/settings/organization', label: 'settings.nav.organization', section: 'nav.settings', icon: 'corporate-fare' },
  { to: '/settings/policies', label: 'settings.nav.policies', section: 'nav.settings', icon: 'shield-lock' },
  { to: '/settings/billing', label: 'settings.nav.billing', section: 'nav.settings', icon: 'payments', visible: (rights) => rights.billing },
  { to: '/server', label: 'nav.server', icon: 'dns', visible: (rights) => rights.isInstanceAdmin },
  { to: '/help', label: 'nav.help', icon: 'help' },
]

export function visiblePages(rights: PageRights): ConsolePage[] {
  return CONSOLE_PAGES.filter((page) => !page.visible || page.visible(rights))
}

export interface DeviceAction {
  key: 'open' | 'terminal' | 'desktop' | 'script'
  icon: string
  to: string
}

/**
 * Pages ouvrables depuis un appareil, avec les règles de sa fiche : terminal, prise en main et script
 * demandent le droit, un système qui les permet et un poste en ligne. Ouvrir une page seulement : rien
 * n'est exécuté depuis la recherche.
 */
export function deviceActions(machine: Machine, can: (capability: Capability) => boolean): DeviceAction[] {
  const base = `/devices/${machine.id}`
  const family = machine.os_family ?? ''
  const reachable = machine.status === 'online' && !machine.disabled_at
  const actions: DeviceAction[] = [{ key: 'open', icon: 'info', to: base }]
  if (!reachable) return actions
  if (can('open_terminal') && family !== 'android') actions.push({ key: 'terminal', icon: 'terminal', to: `${base}/terminal` })
  if (can('remote_control') && DESKTOP_OS_FAMILIES.includes(family) && !agentLacksDesktop(machine)) actions.push({ key: 'desktop', icon: 'desktop-windows', to: `${base}/desktop` })
  if (can('run_commands') && family !== 'android') actions.push({ key: 'script', icon: 'code', to: `${base}/scripts` })
  return actions
}

/** Ctrl+K ou ⌘K, sans Alt (AltGr vaut Ctrl+Alt sous Windows) ni Maj. */
export function isSearchShortcut(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): boolean {
  return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k'
}

/**
 * Le clavier est-il pris ? Par un terminal ou une prise en main (`data-keyboard-capture`, et le terminal
 * xterm), ou par une boîte de dialogue ouverte, qu'on ne recouvre pas.
 */
export function keyboardIsCaptured(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[data-keyboard-capture], .xterm, [role="dialog"], [role="alertdialog"]') !== null
}
