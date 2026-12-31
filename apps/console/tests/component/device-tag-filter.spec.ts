// Filtre par étiquette (#458) : l'adresse rend la valeur émise avec un léger retard, pendant lequel la frappe
// continue (une étiquette peut en commencer une autre).
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import DeviceTagFilter from '~/components/DeviceTagFilter.vue'

import { createFakeClient, mount, ok, resetApp, waitFor } from './helpers'

const fake = createFakeClient({ 'GET /machine-tags': () => ok({ items: [{ tag: 'Paie', machine_count: 1 }, { tag: 'Paie Lyon', machine_count: 1 }], next_offset: null }) })
mockNuxtImport('useRmmClient', () => () => fake.client)

beforeEach(resetApp)
afterEach(resetApp)

describe('filtre par étiquette', () => {
  it('le retour de la valeur émise ne réécrit pas le champ ; un changement venu d’ailleurs, si', async () => {
    const w = await mount(DeviceTagFilter, { props: { modelValue: '' } })
    const field = w.get('[data-test="filter-tag"]')
    const input = field.element as HTMLInputElement
    const type = async (text: string) => {
      input.value = text
      await field.trigger('input')
    }
    await type('Paie')
    await field.trigger('keydown', { key: 'Enter' })
    await type('Paie L')
    await w.setProps({ modelValue: 'Paie' })
    expect(input.value).toBe('Paie L')

    // Puce retirée : le champ se vide, et la même étiquette peut être redemandée.
    await w.setProps({ modelValue: '' })
    await waitFor(() => input.value === '')
    await type('Paie')
    await field.trigger('keydown', { key: 'Enter' })
    await field.trigger('change')
    expect(w.emitted('update:modelValue')).toEqual([['Paie'], ['Paie']])
  })
})
