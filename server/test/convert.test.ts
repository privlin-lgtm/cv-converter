import Anthropic from '@anthropic-ai/sdk'
import { readFileSync } from 'node:fs'
import request from 'supertest'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { createApp } from '../src/app.js'
import { db } from '../src/db.js'
import type { ModelOutput } from '../src/schemas/modelOutput.js'
import type { SendMessage } from '../src/services/model.js'
import { CV_END, CV_START } from '../src/services/prompt.js'

afterAll(async () => {
  await db.destroy()
})

const cvText = readFileSync(new URL('./fixtures/il-software-dev.txt', import.meta.url), 'utf8')

const validOutput: ModelOutput = {
  cv: {
    header: { name: 'Noa Ben-Ari', headline: 'Backend Developer', contactLines: ['noa.benari@example.com'] },
    sections: [
      {
        kind: 'experience',
        heading: 'Experience',
        text: '',
        entries: [
          {
            dates: 'Jan 2021 – Present',
            title: 'Senior Backend Developer',
            organisation: 'Kestrel Data Ltd.',
            location: 'Tel Aviv, Israel',
            lines: ['Led the billing service'],
          },
        ],
      },
    ],
  },
  changes: [
    { kind: 'removed', what: 'Removed the date of birth', ruleKey: 'date_of_birth' },
    { kind: 'reworded', what: 'Tightened the bullets', ruleKey: 'not_a_rule' },
  ],
  questions: [{ text: 'Are you authorized to work in the US?', ruleKey: 'work_authorization' }],
  notes: [],
}

function message(text: string, stopReason: string = 'end_turn'): Anthropic.Message {
  return {
    id: 'msg_test',
    type: 'message',
    role: 'assistant',
    model: 'fake-model',
    content: [{ type: 'text', text, citations: null }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 1000, output_tokens: 500 },
  } as unknown as Anthropic.Message
}

function apiError(status: number, retryAfter?: string) {
  const headers = new Headers(retryAfter ? { 'retry-after': retryAfter } : {})
  return Anthropic.APIError.generate(status, { type: 'error', error: { type: 'test' } }, undefined, headers)
}

type Reply = Anthropic.Message | Error | 'hang'

// Replays the replies in order (the last one repeats) and records each request.
function fakeModel(...replies: Reply[]) {
  const calls: Anthropic.MessageCreateParamsNonStreaming[] = []
  const send: SendMessage = async (params, signal) => {
    calls.push(params)
    const reply = replies[Math.min(calls.length, replies.length) - 1]
    if (reply === 'hang') {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Anthropic.APIUserAbortError()))
      })
    }
    if (reply instanceof Error) throw reply
    return reply
  }
  return { send, calls }
}

function post(send: SendMessage, body: object, deadlineMs?: number) {
  return request(createApp({ send, model: 'fake-model', deadlineMs })).post('/api/convert').send(body)
}

const ilToUs = { from: 'IL', to: 'US', text: cvText }

let log: MockInstance<typeof console.log>
let error: MockInstance<typeof console.error>
beforeEach(() => {
  log = vi.spyOn(console, 'log').mockImplementation(() => {})
  error = vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await db('rate_limits').del()
})

describe('POST /api/convert', () => {
  it('returns the result with rules joined, checks run and meta added', async () => {
    const model = fakeModel(message(JSON.stringify(validOutput)))
    const res = await post(model.send, { ...ilToUs, targetRole: 'Backend developer' })

    expect(res.status).toBe(200)
    expect(res.body.cv).toEqual(validOutput.cv)
    expect(res.body.changes[0]).toMatchObject({ ruleKey: 'date_of_birth', status: 'confirmed' })
    expect(res.body.changes[0].why).toEqual(expect.any(String))
    expect(res.body.changes[1]).toMatchObject({ ruleKey: 'not_a_rule', why: null, sources: null, status: null })
    expect(res.body.checks).toContainEqual({
      ruleKey: 'date_of_birth',
      rule: expect.stringMatching(/\S/),
      result: 'pass',
      detail: 'Not found',
    })
    expect(res.body.meta).toEqual({ model: 'fake-model', country: 'US', paperSize: 'Letter', documentName: 'Résumé' })

    expect(model.calls).toHaveLength(1)
    const [params] = model.calls
    expect(params).toMatchObject({ model: 'fake-model', max_tokens: 12000 })
    expect(params.output_config?.format?.type).toBe('json_schema')
    const user = params.messages[0].content as string
    expect(user).toContain('Kind of job: Backend developer')
    expect(user).toContain(`${CV_START}\n${cvText.trim()}\n${CV_END}`)
  })

  it('leaves directionMismatch null when the direction matches the CV', async () => {
    const res = await post(fakeModel(message(JSON.stringify(validOutput))).send, ilToUs)
    expect(res.status).toBe(200)
    expect(res.body.directionMismatch).toBeNull()
  })

  it('flags an Israeli CV sent as a CV from abroad, and still converts it', async () => {
    const model = fakeModel(message(JSON.stringify(validOutput)))
    const res = await post(model.send, { from: 'ABROAD', to: 'IL', text: cvText })
    expect(res.status).toBe(200)
    expect(res.body.directionMismatch).toEqual({
      detected: 'IL',
      signals: ['Hebrew text', 'IDF service', 'Israeli ID number', 'Israeli university', '+972 or 05x phone number', 'Israeli city'],
    })
    expect(model.calls).toHaveLength(1)
  })

  it('flags a CV from abroad sent as an Israeli CV', async () => {
    const usText = readFileSync(new URL('./fixtures/us-resume.txt', import.meta.url), 'utf8')
    const res = await post(fakeModel(message(JSON.stringify(validOutput))).send, { from: 'IL', to: 'GB', text: usText })
    expect(res.status).toBe(200)
    expect(res.body.directionMismatch).toEqual({
      detected: 'ABROAD',
      signals: ['US address or GPA', 'phone number from abroad'],
    })
  })

  it('logs metadata only, never the CV or the result', async () => {
    const model = fakeModel(message(JSON.stringify(validOutput)))
    await post(model.send, ilToUs)
    const logged = [...log.mock.calls, ...error.mock.calls].flat().join('\n')
    expect(logged).toContain('"model":"fake-model"')
    expect(logged).toContain('"inputTokens":1000')
    expect(logged).toContain('"outputTokens":500')
    expect(logged).toContain('"from":"IL","to":"US"')
    expect(logged).toContain('"latencyMs":')
    expect(logged).not.toContain('Kestrel')
    expect(logged).not.toContain('Noa')
  })

  it('retries invalid JSON once, then returns 502', async () => {
    const model = fakeModel(message('{"cv": not json'))
    const res = await post(model.send, ilToUs)
    expect(res.status).toBe(502)
    expect(res.body.error).toEqual(expect.any(String))
    expect(model.calls).toHaveLength(2)
  })

  it('retries output that fails the Zod schema, and returns the second, valid answer', async () => {
    const model = fakeModel(message(JSON.stringify({ ...validOutput, notes: 'oops' })), message(JSON.stringify(validOutput)))
    const res = await post(model.send, ilToUs)
    expect(res.status).toBe(200)
    expect(model.calls.map((call) => call.max_tokens)).toEqual([12000, 12000])
  })

  it('retries a max_tokens cut-off with max_tokens 16000', async () => {
    const model = fakeModel(message('{"cv":', 'max_tokens'), message(JSON.stringify(validOutput)))
    const res = await post(model.send, ilToUs)
    expect(res.status).toBe(200)
    expect(model.calls.map((call) => call.max_tokens)).toEqual([12000, 16000])
  })

  it.each(['schema_enforcement_failed', 'model_context_window_exceeded'])(
    'discards a %s response even when its JSON is valid, and retries once',
    async (stopReason) => {
      const discarded = { ...validOutput, notes: [{ text: 'From the discarded response', ruleKey: '' }] }
      const model = fakeModel(message(JSON.stringify(discarded), stopReason), message(JSON.stringify(validOutput)))
      const res = await post(model.send, ilToUs)
      expect(res.status).toBe(200)
      expect(JSON.stringify(res.body)).not.toContain('From the discarded response')
      expect(model.calls.map((call) => call.max_tokens)).toEqual([12000, 12000])
    },
  )

  it('returns 502 and logs the stop reason when schema enforcement fails twice', async () => {
    const model = fakeModel(message('', 'schema_enforcement_failed'))
    const res = await post(model.send, ilToUs)
    expect(res.status).toBe(502)
    expect(model.calls).toHaveLength(2)
    expect(error.mock.calls.flat().join('\n')).toContain('schema_enforcement_failed')
  })

  it('reads the JSON from the last text block, past thinking and earlier text', async () => {
    const reply = message(JSON.stringify(validOutput))
    reply.content = [
      { type: 'thinking', thinking: '', signature: 'test' },
      { type: 'text', text: 'Here is the CV.', citations: null },
      ...reply.content,
    ]
    const res = await post(fakeModel(reply).send, ilToUs)
    expect(res.status).toBe(200)
    expect(res.body.cv).toEqual(validOutput.cv)
  })

  it('returns 422 on a refusal, without retrying', async () => {
    const model = fakeModel(message('', 'refusal'))
    const res = await post(model.send, ilToUs)
    expect(res.status).toBe(422)
    expect(model.calls).toHaveLength(1)
  })

  it('returns 504 past the deadline', async () => {
    const model = fakeModel('hang')
    const res = await post(model.send, ilToUs, 50)
    expect(res.status).toBe(504)
  })

  it('applies one deadline across both attempts', async () => {
    const model = fakeModel(message('not json'), 'hang')
    const res = await post(model.send, ilToUs, 50)
    expect(res.status).toBe(504)
    expect(model.calls).toHaveLength(2)
  })

  it('accepts Israel → EU and sends the Europass rules', async () => {
    const model = fakeModel(message(JSON.stringify({ ...validOutput, changes: [{ kind: 'flagged', what: 'Where a Europass-style CV fits', ruleKey: 'europass_fit' }] })))
    const res = await post(model.send, { ...ilToUs, to: 'EU' })

    expect(res.status).toBe(200)
    expect(res.body.meta).toEqual({ model: 'fake-model', country: 'EU', paperSize: 'A4', documentName: 'Curriculum Vitae (Europass-style)' })
    expect(res.body.changes[0]).toMatchObject({ ruleKey: 'europass_fit', status: 'confirmed', why: expect.stringContaining('Netherlands') })
    expect(res.body.checks.map((check: { ruleKey: string }) => check.ruleKey)).toEqual(
      expect.arrayContaining(['length_pages', 'sensitive_data', 'language_grid']),
    )
    expect(JSON.stringify(model.calls[0].messages)).toContain('europass_fit: ')
  })

  it('returns 502 when the model call fails', async () => {
    const model = fakeModel(new Error('connection reset'))
    const res = await post(model.send, ilToUs)
    expect(res.status).toBe(502)
    expect(model.calls).toHaveLength(1)
  })

  it.each([429, 529])('retries a %i after the wait the API asks for, then succeeds', async (status) => {
    const model = fakeModel(apiError(status, '0.01'), message(JSON.stringify(validOutput)))
    const res = await post(model.send, ilToUs)
    expect(res.status).toBe(200)
    expect(model.calls).toHaveLength(2)
    expect(model.calls[1]).toEqual(model.calls[0])
  })

  it('waits a second before retrying when the API gives no wait', async () => {
    const model = fakeModel(apiError(529), message(JSON.stringify(validOutput)))
    const start = Date.now()
    const res = await post(model.send, ilToUs)
    expect(res.status).toBe(200)
    expect(Date.now() - start).toBeGreaterThanOrEqual(990)
  })

  it('returns 502 and logs the status after two retries of a 529', async () => {
    const model = fakeModel(apiError(529, '0.01'))
    const res = await post(model.send, ilToUs)
    expect(res.status).toBe(502)
    expect(model.calls).toHaveLength(3)
    expect(error.mock.calls.flat().join('\n')).toContain('529')
  })

  it.each(['100', '3600'])('returns 502 at once when a wait of %s seconds leaves too little time to convert', async (retryAfter) => {
    const model = fakeModel(apiError(429, retryAfter))
    const start = Date.now()
    const res = await post(model.send, ilToUs)
    expect(res.status).toBe(502)
    expect(model.calls).toHaveLength(1)
    expect(Date.now() - start).toBeLessThan(2000)
  })

  it('gives a retry the same deadline signal as the first call', async () => {
    const signals: AbortSignal[] = []
    const send: SendMessage = async (_params, signal) => {
      signals.push(signal)
      if (signals.length === 1) throw apiError(529, '0.01')
      return message(JSON.stringify(validOutput))
    }
    const res = await post(send, ilToUs)
    expect(res.status).toBe(200)
    expect(signals).toHaveLength(2)
    expect(signals[1]).toBe(signals[0])
  })

  it.each([400, 401, 500])('does not retry a %i', async (status) => {
    const model = fakeModel(apiError(status, '0.01'))
    const res = await post(model.send, ilToUs)
    expect(res.status).toBe(502)
    expect(model.calls).toHaveLength(1)
  })

  it.each([
    ['claude-sonnet-5-5', 'high'],
    ['claude-sonnet-5-6', 'medium'],
    ['claude-haiku-4-5', undefined],
  ])('runs %s at %s effort', async (name, effort) => {
    const model = fakeModel(message(JSON.stringify(validOutput)))
    const res = await request(createApp({ send: model.send, model: name })).post('/api/convert').send(ilToUs)
    expect(res.status).toBe(200)
    expect(model.calls[0].output_config?.effort).toBe(effort)
  })

  it.each([
    { from: 'IL', to: 'IL' },
    { from: 'ABROAD', to: 'US' },
    { from: 'ABROAD', to: 'DE' },
    { from: 'ABROAD', to: 'EU' },
    { from: 'FR', to: 'IL' },
  ])('returns 400 for the pair $from → $to', async (pair) => {
    const model = fakeModel(message(JSON.stringify(validOutput)))
    const res = await post(model.send, { ...pair, text: cvText })
    expect(res.status).toBe(400)
    expect(model.calls).toHaveLength(0)
  })

  it.each([
    { from: 'IL', to: 'US' },
    { from: 'IL', to: 'US', text: '   ' },
    { from: 'IL', to: 'US', text: cvText, targetRole: 'x'.repeat(101) },
    { from: 'IL', to: 'US', text: cvText, extra: true },
  ])('returns 400 for an invalid body %#', async (body) => {
    const model = fakeModel(message(JSON.stringify(validOutput)))
    const res = await post(model.send, body)
    expect(res.status).toBe(400)
    expect(model.calls).toHaveLength(0)
  })

  it('returns 413 for text over 20,000 characters', async () => {
    const model = fakeModel(message(JSON.stringify(validOutput)))
    const res = await post(model.send, { ...ilToUs, text: 'a'.repeat(20_001) })
    expect(res.status).toBe(413)
    expect(model.calls).toHaveLength(0)
  })

  it('accepts text of exactly 20,000 characters', async () => {
    const model = fakeModel(message(JSON.stringify(validOutput)))
    const res = await post(model.send, { ...ilToUs, text: 'a'.repeat(20_000) })
    expect(res.status).toBe(200)
  })

  it('returns 400 for malformed JSON without logging the body', async () => {
    const res = await request(createApp({ model: 'fake-model' }))
      .post('/api/convert')
      .set('Content-Type', 'application/json')
      .send('{"text": "Noa Ben-Ari')
    expect(res.status).toBe(400)
    expect([...log.mock.calls, ...error.mock.calls].flat().join('\n')).not.toContain('Noa')
  })
})
