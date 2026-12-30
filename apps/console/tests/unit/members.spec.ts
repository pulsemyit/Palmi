// Écran « Utilisateurs » : la double authentification d'un membre que le rôle connecté ne voit pas
// (lecteur, technicien : `null`) s'affiche « — », pas « non activée ».
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import { accountPill, canResendInvitation, currentInvitations, twoFactorKey, twoFactorState } from '../../app/utils/members'

type Tree = { [key: string]: string | Tree }
const load = (code: string): Tree => JSON.parse(readFileSync(new URL(`../../i18n/locales/${code}.json`, import.meta.url), 'utf8')) as Tree
const lookup = (tree: Tree, key: string): string | undefined => {
  let node: string | Tree | undefined = tree
  for (const part of key.split('.')) node = typeof node === 'object' ? node[part] : undefined
  return typeof node === 'string' ? node : undefined
}

describe('double authentification d’un membre', () => {
  it('activée, non activée, inconnue', () => {
    expect(twoFactorState(true)).toBe('on')
    expect(twoFactorState(false)).toBe('off')
    expect(twoFactorState(null)).toBe('unknown')
    expect(twoFactorState(undefined)).toBe('unknown')
  })

  it.each(['fr', 'en'])('%s : `null` s’affiche « — », jamais comme une 2FA désactivée', (code) => {
    const tree = load(code)
    expect(lookup(tree, twoFactorKey(null))).toBe('—')
    expect(lookup(tree, twoFactorKey(undefined))).toBe('—')
    expect(lookup(tree, twoFactorKey(false))).toBe(lookup(tree, 'users.twoFactor.off'))
    expect(lookup(tree, twoFactorKey(true))).toBe(lookup(tree, 'users.twoFactor.on'))
    expect(lookup(tree, twoFactorKey(null))).not.toBe(lookup(tree, twoFactorKey(false)))
  })
})

describe('état du compte (#125)', () => {
  it('Actif, Invité, Désactivé pour qui gère les membres ; aucune pastille pour un membre', () => {
    expect(accountPill('active', true)).toBe('active')
    expect(accountPill('invited', true)).toBe('invited')
    expect(accountPill('disabled', true)).toBe('disabled')
    expect(accountPill('active', false)).toBeNull()
    expect(accountPill('disabled', false)).toBeNull()
  })
})

describe('invitations affichées (#501)', () => {
  const NOW = Date.parse('2026-12-30T12:00:00Z')
  const row = (id: string, email: string, expiresAt: string, status = 'pending') => ({ id, email, role: 'viewer', status, expiresAt })

  it('expirée à l’échéance même ; closes et doublons écartés ; expirée d’une personne déjà membre écartée', () => {
    const shown = currentInvitations(
      [
        row('a', 'a@exemple.fr', '2026-12-30T12:00:00Z'),
        row('b', 'b@exemple.fr', '2026-12-30T12:00:01Z'),
        row('c-1', 'c@exemple.fr', '2026-12-20T12:00:00Z'),
        row('c-2', 'C@exemple.fr', '2027-01-05T12:00:00Z'),
        row('d', 'd@exemple.fr', '2027-01-05T12:00:00Z', 'canceled'),
        row('e', 'e@exemple.fr', '2026-12-01T12:00:00Z'),
      ],
      NOW,
      ['E@exemple.fr'],
    )
    expect(shown.map((i) => [i.id, i.expired])).toEqual([['a', true], ['b', false], ['c-2', false]])
  })

  it('renvoi : tous les rôles de l’invitation doivent être attribuables', () => {
    expect(canResendInvitation('viewer', ['admin', 'viewer'])).toBe(true)
    expect(canResendInvitation('viewer,owner', ['admin', 'viewer'])).toBe(false)
    expect(canResendInvitation('member', ['admin', 'viewer'])).toBe(false)
  })
})
