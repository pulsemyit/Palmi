// Jeton de l'API (/api/auth/token) : un renouvellement refusé en 401 se lit « session expirée ».
import { registerEndpoint } from '@nuxt/test-utils/runtime'
import { createError } from 'h3'
import { beforeEach, describe, expect, it } from 'vitest'

import { getRmmApiToken, resetRmmApiToken, sessionScope } from '~/composables/useRmmApi'
import { apiErrorKey } from '~/utils/api-errors'

let status = 401
registerEndpoint('/api/auth/token', () => {
  throw createError({ statusCode: status })
})

beforeEach(() => {
  sessionScope.observe({ userId: 'u1', organizationId: 'org1' })
  resetRmmApiToken()
})

const failure = () => getRmmApiToken().then(() => null, (error: unknown) => error)

describe('renouvellement du jeton', () => {
  it('refusé en 401 : « unauthenticated »', async () => {
    status = 401
    expect(apiErrorKey(await failure())).toBe('parc.errors.unauthenticated')
  })

  it('autre panne : l’erreur reste telle quelle', async () => {
    status = 500
    expect(apiErrorKey(await failure())).toBe('parc.errors.generic')
  })
})
