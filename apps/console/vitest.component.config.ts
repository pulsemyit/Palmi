// Tests de composants et de pages (job `node`) : l'application Nuxt réelle (auto-imports, i18n, Nuxt UI)
// dans un DOM happy-dom, avec l'API Rust simulée (tests/component/helpers.ts).
import { availableParallelism } from 'node:os'

import { defineVitestConfig } from '@nuxt/test-utils/config'

export default defineVitestConfig({
  test: {
    include: ['tests/component/**/*.spec.ts'],
    environment: 'nuxt',
    environmentOptions: {
      nuxt: {
        domEnvironment: 'happy-dom',
      },
    },
    testTimeout: 30000,
    // Trois workers au plus. Chacun démarre l'application Nuxt entière et en demande les modules au même
    // processus Vite, qui n'a qu'un fil : au-delà, ils s'attendent (gain seulement sur une grosse machine libre). Sur 2 cœurs :
    // 11 workers, 105 s, 3,8 Gio, démarrage au-delà de 10 s (suites rouges) ; 3 workers, 107 s, 1,9 Gio, 6,7 s.
    maxWorkers: Math.min(3, Math.max(1, availableParallelism() - 1)),
    // Démarrage de l'application Nuxt par @nuxt/test-utils (`beforeAll`), lent sur un runner chargé. Ce délai
    // ne vaut que pour lui : tests/component/setup.ts rend aux hooks des specs celui de Vitest (10 s).
    hookTimeout: 60_000,
    // Doublure de la route des icônes (voir le fichier) : pas de journal différé après le dernier test.
    setupFiles: ['tests/component/setup.ts'],
  },
})
