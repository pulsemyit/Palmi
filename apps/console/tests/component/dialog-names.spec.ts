// Nom et description des boîtes de dialogue pour un lecteur d'écran (#527) : on résout les identifiants
// d'`aria-labelledby` et d'`aria-describedby`, présents même quand ils désignent un élément vide.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import RmmModal from '~/components/RmmModal.vue'

import { mount, resetApp, waitFor } from './helpers'

beforeEach(resetApp)
afterEach(resetApp)

const referenced = (dialog: Element, attribute: string) => document.getElementById(dialog.getAttribute(attribute) ?? '')?.textContent?.trim()

async function openModal(props: { title: string; description?: string }) {
  await mount(RmmModal, { props: { ...props, open: true, primaryLabel: 'Enregistrer' } })
  await waitFor(() => !!document.body.querySelector('[role="dialog"]'))
  return document.body.querySelector('[role="dialog"]')!
}

// Éléments de la boîte dont le texte est exactement celui-ci : un seul, sinon un lecteur d'écran le lit deux fois.
const carrying = (dialog: Element, text: string) => [...dialog.querySelectorAll('*')].filter((el) => el.children.length === 0 && el.textContent?.trim() === text)

describe('RmmModal', () => {
  it('relie le titre et la description visibles, sans les doubler en texte masqué', async () => {
    const dialog = await openModal({ title: 'Retirer l’entrée ?', description: 'Cette action est immédiate.' })
    expect(carrying(dialog, 'Retirer l’entrée ?')).toEqual([document.getElementById(dialog.getAttribute('aria-labelledby')!)])
    expect(carrying(dialog, 'Cette action est immédiate.')).toEqual([document.getElementById(dialog.getAttribute('aria-describedby')!)])
    expect(carrying(dialog, 'Retirer l’entrée ?')[0]!.className).toContain('rmm-h2')
  })

  it('porte son titre et sa description', async () => {
    const dialog = await openModal({ title: 'Retirer l’entrée ?', description: 'Cette action est immédiate.' })
    expect(referenced(dialog, 'aria-labelledby')).toBe('Retirer l’entrée ?')
    expect(referenced(dialog, 'aria-describedby')).toBe('Cette action est immédiate.')
  })

  it('sans description : garde son nom, sans description inventée', async () => {
    const dialog = await openModal({ title: 'Nouveau groupe' })
    expect(referenced(dialog, 'aria-labelledby')).toBe('Nouveau groupe')
    expect(referenced(dialog, 'aria-describedby') ?? '').toBe('')
  })
})
