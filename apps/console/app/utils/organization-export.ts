// Export des données de l'organisation (`POST /organization/export`, ADR 0051). rmm-server ne lit ni le nom de
// l'organisation ni ses membres (ADR 0031) : la console les joint à la demande.
import type { Schemas } from '@rmm/api-client'

/** Membre rendu par `GET /api/console/members`. */
export interface ExportMember {
  userId: string
  name: string
  email: string
  role: string
  twoFactorEnabled: boolean | null
  joinedAt: string
  lastSignInAt: string | null
  disabled: boolean
}

/** Longueur d'un texte de la demande, bornée par le serveur. */
const TEXT_MAX = 256

/** Un nom trop long est abrégé : il ne doit pas empêcher l'export. */
function short(text: string): string {
  const characters = [...text]
  return characters.length > TEXT_MAX ? `${characters.slice(0, TEXT_MAX - 1).join('')}…` : text
}

export function organizationExportRequest(organization: { id: string; name: string }, members: readonly ExportMember[]): Schemas['OrganizationExportRequestDto'] {
  return {
    organization_id: organization.id,
    name: short(organization.name),
    members: members.map((m) => ({
      user_id: m.userId,
      name: short(m.name),
      email: m.email,
      role: m.role,
      two_factor_enabled: m.twoFactorEnabled === true,
      disabled: m.disabled,
      joined_at: m.joinedAt,
      last_sign_in_at: m.lastSignInAt,
    })),
  }
}

/** Fin d'un ZIP sans commentaire : 22 octets, à partir de cette signature. */
const END_BYTES = 22
const END_SIGNATURE = [0x50, 0x4b, 0x05, 0x06]

/** L'archive a-t-elle sa fin ? Un fichier coupé en route n'est jamais proposé, quel que soit l'intermédiaire. */
export async function isCompleteArchive(archive: Blob): Promise<boolean> {
  if (archive.size < END_BYTES) return false
  const end = new Uint8Array(await archive.slice(-END_BYTES).arrayBuffer())
  return END_SIGNATURE.every((byte, i) => end[i] === byte)
}

/** Nom du fichier : organisation et jour. */
export function organizationExportFileName(slug: string | null | undefined, now: Date): string {
  const name = (slug ?? '').replace(/[^\w-]+/g, '_') || 'organisation'
  return `export-${name}-${now.toISOString().slice(0, 10)}.zip`
}

/** Refus propres à l'export (`settings.organization.export.errors.*`) ; les autres codes suivent `apiErrorKey`. */
const EXPORT_ERRORS = ['invalid', 'export_in_progress', 'exports_busy', 'organization_changed']

export function organizationExportErrorKey(error: unknown): string | null {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return typeof code === 'string' && EXPORT_ERRORS.includes(code) ? `settings.organization.export.errors.${code}` : null
}
