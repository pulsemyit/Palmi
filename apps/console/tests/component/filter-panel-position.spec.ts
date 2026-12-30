// Panneau « Filtres » (#477) : au bureau il reste entier dans la fenêtre, quel que soit l'emplacement du
// bouton. happy-dom ne calcule aucune mise en page : la largeur de la fenêtre, la place du bouton et la
// largeur du panneau (règle CSS du composant) sont simulées.
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { nextTick } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'

import FilterPanel from '~/components/FilterPanel.vue'

const BUTTON = 110
const layout = { window: 1280, button: 0 }

async function openPanel(window_: number, button: number) {
  Object.assign(layout, { window: window_, button })
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockImplementation(() => layout.window)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => Math.min(560, layout.window - 48))
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ left: layout.button, right: layout.button + BUTTON, width: BUTTON }) as DOMRect,
  )
  const wrapper = await mountSuspended(FilterPanel, { attachTo: document.body })
  await wrapper.get('[data-test=filters-toggle]').trigger('click')
  await nextTick()
  return wrapper
}

/** Bords du panneau dans la fenêtre, d'après le décalage posé par le composant. */
function edges(wrapper: Awaited<ReturnType<typeof openPanel>>) {
  const panel = wrapper.get<HTMLElement>('[data-test=filters-panel]').element
  const left = layout.button + (Number.parseFloat(panel.style.getPropertyValue('--filters-left')) || 0)
  return { left, right: left + panel.offsetWidth }
}

describe('FilterPanel : le panneau reste dans la fenêtre', () => {
  afterEach(() => vi.restoreAllMocks())

  it('s’aligne sur le bord gauche du bouton quand la place y est', async () => {
    const wrapper = await openPanel(1440, 300)
    expect(edges(wrapper)).toEqual({ left: 300, right: 860 })
    wrapper.unmount()
  })

  it('s’ouvre vers la gauche quand la place manque à droite', async () => {
    const wrapper = await openPanel(1280, 867)
    expect(edges(wrapper).right).toBe(867 + BUTTON)
    wrapper.unmount()
  })

  it('ne se décale que de ce qui manque quand aucun des deux côtés ne suffit', async () => {
    // 16 px de marge à droite : le panneau finit à 784, et passe toujours sous le bouton (450 à 560).
    const wrapper = await openPanel(800, 450)
    expect(edges(wrapper)).toEqual({ left: 224, right: 784 })
    wrapper.unmount()
  })

  it('se replace au redimensionnement et retire son écouteur à la fermeture', async () => {
    const removed = vi.spyOn(window, 'removeEventListener')
    const wrapper = await openPanel(1440, 700)
    layout.window = 1024
    window.dispatchEvent(new Event('resize'))
    await nextTick()
    expect(edges(wrapper).right).toBeLessThanOrEqual(1024)
    await wrapper.get('[data-test=filters-toggle]').trigger('click')
    expect(removed).toHaveBeenCalledWith('resize', expect.any(Function))
    wrapper.unmount()
  })
})
