// Paramètres › Profil : courriel des demandes d'agent IA (issue #163). Désactivé par défaut, enregistré au geste,
// indisponible et expliqué sans serveur de courriel.
import { registerEndpoint } from '@nuxt/test-utils/runtime'
import { readBody } from 'h3'
import { afterEach, beforeEach, expect, it } from 'vitest'

import AiActionMailCard from '~/components/AiActionMailCard.vue'

import { mount, resetApp, waitFor } from './helpers'

const state = { enabled: false, available: true, failing: false, sent: [] as unknown[] }
registerEndpoint('/api/console/ai-action-mail', { method: 'GET', handler: () => ({ enabled: state.enabled, available: state.available }) })
registerEndpoint('/api/console/ai-action-mail', {
  method: 'PUT',
  handler: async (event) => {
    const body = (await readBody(event)) as { enabled: boolean }
    state.sent.push(body)
    if (state.failing) throw new Error('panne')
    state.enabled = body.enabled
    return { enabled: state.enabled, available: state.available }
  },
})

beforeEach(async () => {
  await resetApp()
  Object.assign(state, { enabled: false, available: true, failing: false, sent: [] })
})
afterEach(resetApp)

async function open() {
  const w = await mount(AiActionMailCard)
  await waitFor(() => w.find('[data-test="ai-action-mail-switch"]').exists())
  return { w, toggle: () => w.get('[data-test="ai-action-mail-switch"]') }
}

it('désactivé, puis activé au geste', async () => {
  const { w, toggle } = await open()
  expect(toggle().attributes('aria-checked')).toBe('false')
  expect(w.text()).toContain('Il ne contient ni le script ni le nom des appareils')
  await toggle().trigger('click')
  await waitFor(() => toggle().attributes('aria-checked') === 'true')
  expect(state.sent).toEqual([{ enabled: true }])
})

it('sans serveur de courriel : interrupteur bloqué et motif affiché', async () => {
  state.available = false
  const { w, toggle } = await open()
  expect(toggle().attributes('disabled')).toBeDefined()
  expect(w.text()).toContain('aucun serveur de courriel n’est configuré')
})

it('sans serveur de courriel, un réglage resté actif peut être coupé', async () => {
  Object.assign(state, { available: false, enabled: true })
  const { toggle } = await open()
  expect(toggle().attributes('disabled')).toBeUndefined()
  await toggle().trigger('click')
  await waitFor(() => toggle().attributes('aria-checked') === 'false')
})

it('échec : dit, et l’interrupteur garde l’état enregistré', async () => {
  state.failing = true
  const { w, toggle } = await open()
  await toggle().trigger('click')
  await waitFor(() => w.find('[role="alert"]').exists())
  expect(toggle().attributes('aria-checked')).toBe('false')
})
