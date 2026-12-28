// Lecteur SSE par `fetch` (flux d'une exécution, lot 2) : découpage des événements et suivi avec
// reconnexion ou fin propre.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DEFAULT_RETRY_DELAYS, followExecution, parseSse, type SseMessage, toExecutionEvent } from '../../app/utils/sse'
import { errorBody, fakeApi, route, sseStream, TOKEN } from './support/fake-api'

function streamOf(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(typeof c === 'string' ? encoder.encode(c) : c)
      controller.close()
    },
  })
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<SseMessage[]> {
  const out: SseMessage[] = []
  for await (const m of parseSse(stream)) out.push(m)
  return out
}

describe('parseSse', () => {
  it('rend les champs event, data et id, et « message » par défaut', async () => {
    const messages = await collect(streamOf(['event: snapshot\ndata: {"a":1}\nid: 7\n\n', 'data: brut\n\n']))
    expect(messages).toEqual([
      { event: 'snapshot', data: '{"a":1}', id: '7' },
      { event: 'message', data: 'brut', id: '7' },
    ])
  })

  it('joint les lignes data multiples et ignore les commentaires de maintien de connexion', async () => {
    const messages = await collect(streamOf([':\n\n', ': keep-alive\n', 'event: output\ndata: ligne 1\ndata: ligne 2\n\n']))
    expect(messages).toEqual([{ event: 'output', data: 'ligne 1\nligne 2', id: undefined }])
  })

  it('accepte les fins de ligne CRLF et CR, même coupées entre deux morceaux', async () => {
    const messages = await collect(streamOf(['event: a\r\ndata: 1\r', '\n\r\n', 'event: b\rdata: 2\r\r']))
    expect(messages.map((m) => [m.event, m.data])).toEqual([
      ['a', '1'],
      ['b', '2'],
    ])
  })

  it('recolle un événement coupé au milieu d’une ligne et d’un caractère UTF-8', async () => {
    const bytes = new TextEncoder().encode('event: output\ndata: {"data":"terminé"}\n\n')
    const cut = bytes.indexOf(0xc3) + 1 // au milieu du « é » (0xC3 0xA9)
    const messages = await collect(streamOf([bytes.slice(0, 9), bytes.slice(9, cut), bytes.slice(cut)]))
    expect(messages).toHaveLength(1)
    expect(JSON.parse(messages[0]!.data)).toEqual({ data: 'terminé' })
  })

  it('ignore un message inachevé à la fermeture du flux', async () => {
    const messages = await collect(streamOf(['event: end\ndata: {"type":"end"}\n\n', 'event: output\ndata: {"x":1}\n']))
    expect(messages.map((m) => m.event)).toEqual(['end'])
  })

  it('lit le type dans les données, sinon dans le nom de l’événement, et écarte l’inconnu', () => {
    expect(toExecutionEvent({ event: 'end', data: '{}' })).toEqual({ type: 'end' })
    expect(toExecutionEvent({ event: 'message', data: '{"type":"lagged","missed":3}' })).toEqual({ type: 'lagged', missed: 3 })
    expect(toExecutionEvent({ event: 'bizarre', data: '{}' })).toBeNull()
    expect(toExecutionEvent({ event: 'output', data: 'pas du json' })).toBeNull()
  })
})

const ID = '11111111-1111-4111-8111-111111111111'
const M1 = '22222222-2222-4222-8222-222222222222'
const snapshot = { type: 'snapshot', results: [{ machine_id: M1, status: 'running', stdout: '', stderr: '', output_truncated: false }] }

describe('followExecution', () => {
  it('suit le flux jusqu’à `end`, avec le jeton et l’en-tête text/event-stream', async () => {
    const s = sseStream()
    const api = fakeApi([route('GET', `/executions/${ID}/events`, () => s.response())])
    const events: string[] = []
    const done = followExecution(api.client, ID, (e) => events.push(e.type), { sleep: vi.fn() })
    s.send('snapshot', snapshot)
    s.send('output', { type: 'output', machine_id: M1, seq: 0, stream: 'stdout', data: 'ok\n' })
    s.send('finished', { type: 'finished', machine_id: M1, status: 'completed', exit_code: 0, duration_ms: 12, output_truncated: false })
    s.send('end', { type: 'end' })
    await expect(done).resolves.toEqual({ kind: 'end' })
    expect(events).toEqual(['snapshot', 'output', 'finished', 'end'])
    const [request] = api.calls('GET', `/executions/${ID}/events`)
    expect(request?.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`)
    expect(request?.headers.get('Accept')).toBe('text/event-stream')
  })

  it('se reconnecte après une coupure avant `end`, après une attente', async () => {
    const first = sseStream()
    const second = sseStream()
    const streams = [first, second]
    const api = fakeApi([route('GET', `/executions/${ID}/events`, () => streams.shift()!.response())])
    const sleep = vi.fn(async () => undefined)
    const events: string[] = []
    const done = followExecution(api.client, ID, (e) => events.push(e.type), { sleep, retryDelaysMs: [10, 20], random: () => 0 })
    first.send('snapshot', snapshot)
    first.close()
    second.send('snapshot', snapshot)
    second.send('end', { type: 'end' })
    await expect(done).resolves.toEqual({ kind: 'end' })
    expect(events).toEqual(['snapshot', 'snapshot', 'end'])
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep).toHaveBeenCalledWith(10, undefined)
    expect(api.calls('GET', `/executions/${ID}/events`)).toHaveLength(2)
  })

  it('rouvre le flux sans attendre après `lagged` (le serveur renvoie un snapshot complet)', async () => {
    const first = sseStream()
    const second = sseStream()
    const streams = [first, second]
    const api = fakeApi([route('GET', `/executions/${ID}/events`, () => streams.shift()!.response())])
    const sleep = vi.fn(async () => undefined)
    const done = followExecution(api.client, ID, () => undefined, { sleep })
    first.send('snapshot', snapshot)
    first.send('lagged', { type: 'lagged', missed: 4 })
    second.send('snapshot', snapshot)
    second.send('end', { type: 'end' })
    await expect(done).resolves.toEqual({ kind: 'end' })
    expect(sleep).not.toHaveBeenCalled()
    expect(api.calls('GET', `/executions/${ID}/events`)).toHaveLength(2)
  })

  it('abandonne sans réessayer sur une exécution introuvable', async () => {
    const api = fakeApi([route('GET', `/executions/${ID}/events`, () => errorBody(404, 'not_found'))])
    const sleep = vi.fn(async () => undefined)
    await expect(followExecution(api.client, ID, () => undefined, { sleep })).resolves.toEqual({ kind: 'failed', status: 404, code: 'not_found' })
    expect(sleep).not.toHaveBeenCalled()
  })

  it('abandonne après les reconnexions prévues', async () => {
    const api = fakeApi([route('GET', `/executions/${ID}/events`, () => errorBody(502, 'agent_disconnected'))])
    const sleep = vi.fn(async () => undefined)
    await expect(followExecution(api.client, ID, () => undefined, { sleep, retryDelaysMs: [1, 2, 3] })).resolves.toEqual({ kind: 'failed' })
    expect(sleep).toHaveBeenCalledTimes(3)
    expect(api.calls('GET', `/executions/${ID}/events`)).toHaveLength(4)
  })

  it('se termine proprement quand le suivi est abandonné', async () => {
    const s = sseStream()
    const api = fakeApi([route('GET', `/executions/${ID}/events`, () => s.response())])
    const controller = new AbortController()
    const events: string[] = []
    const done = followExecution(api.client, ID, (e) => {
      events.push(e.type)
      controller.abort()
    }, { signal: controller.signal })
    s.send('snapshot', snapshot)
    await expect(done).resolves.toEqual({ kind: 'aborted' })
    expect(events).toEqual(['snapshot'])
  })
})

// Issue #418 : horloge simulée, délais réels de la console.
describe('followExecution pendant un redémarrage du serveur', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** Suit une exécution dont le flux se coupe à 0 s ; le serveur ne répond de nouveau qu'après `downMs`. */
  async function follow(downMs: number, random: () => number) {
    const first = sseStream()
    const back = sseStream()
    const start = Date.now()
    const attempts: number[] = []
    const api = fakeApi([
      route('GET', `/executions/${ID}/events`, () => {
        attempts.push(Date.now() - start)
        if (attempts.length === 1) return first.response()
        return Date.now() - start < downMs ? errorBody(502, 'bad_gateway') : back.response()
      }),
    ])
    const events: string[] = []
    const onRetry = vi.fn()
    let endedAt: number | null = null
    const done = followExecution(api.client, ID, (e) => events.push(e.type), { random, onRetry }).then((outcome) => {
      endedAt = Date.now() - start
      return outcome
    })
    first.send('snapshot', snapshot)
    first.close()
    back.send('snapshot', snapshot)
    back.send('end', { type: 'end' })
    await vi.advanceTimersByTimeAsync(120_000)
    return { attempts, events, onRetry, done, endedAt: () => endedAt }
  }

  it('reprend seul après 45 s d’indisponibilité, en peu de requêtes', async () => {
    const { attempts, events, onRetry, done } = await follow(45_000, () => 0)
    await expect(done).resolves.toEqual({ kind: 'end' })
    expect(events).toEqual(['snapshot', 'snapshot', 'end'])
    expect(attempts).toEqual([0, 1000, 3000, 7000, 14_000, 24_000, 36_000, 48_000])
    expect(onRetry).toHaveBeenCalledTimes(7)
  })

  it('abandonne après une minute au moins, 90 s au plus, si le serveur ne revient pas', async () => {
    for (const [draw, total] of [[0, 60_000], [1, 90_000]] as const) {
      const { attempts, done, endedAt } = await follow(Number.POSITIVE_INFINITY, () => draw)
      await expect(done).resolves.toEqual({ kind: 'failed' })
      expect(endedAt()).toBe(total)
      expect(attempts).toHaveLength(DEFAULT_RETRY_DELAYS.length + 1)
    }
  })

  it('espace les essais de plus en plus et décale les suivis coupés ensemble', async () => {
    expect([...DEFAULT_RETRY_DELAYS].sort((a, b) => a - b)).toEqual(DEFAULT_RETRY_DELAYS)
    const early = await follow(Number.POSITIVE_INFINITY, () => 0.1)
    const late = await follow(Number.POSITIVE_INFINITY, () => 0.9)
    for (let i = 1; i < early.attempts.length; i++) expect(late.attempts[i]).toBeGreaterThan(early.attempts[i]!)
  })
})
