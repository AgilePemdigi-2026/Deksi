import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createServer } from 'vite'
const vite = await createServer({ configFile: false, cacheDir: '.artifacts/indicator-review-unit', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
after(() => vite.close())
const api = await vite.ssrLoadModule('/src/features/dashboard/indicatorAIClient.ts')
const state = await vite.ssrLoadModule('/src/features/admin/indicatorReviewState.ts')
const key = '00000000-0000-4000-8000-000000000001', hash = 'a'.repeat(64), content = 'b'.repeat(64)
const expert = { expertName: 'Ekonom Sintetis', reviewedOn: '2025-04-02', confirmed: true }
const marker = { id: 7, requestKey: key, indicatorCode: 'pdb', period: 'Q1 2025', contentDigest: content, resultDigest: hash, decision: 'approved', expertReview: expert }
const response = body => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } })

test('review marker stores identity only, survives reload and cannot overwrite another operation', () => {
  const entries = new Map(), storage = { getItem: k => entries.get(k) ?? null, setItem: (k,v) => entries.set(k,v), removeItem: k => entries.delete(k) }
  assert(state.saveIndicatorReview(storage, marker))
  assert.deepEqual(state.loadIndicatorReview(storage).pending, marker)
  assert(!JSON.stringify([...entries.values()]).includes('narrative'))
  assert(!state.saveIndicatorReview(storage, { ...marker, id: 8 }))
  assert(!state.clearIndicatorReview(storage, { ...marker, id: 8 }))
  assert(state.clearIndicatorReview(storage, marker))
  assert.equal(entries.size, 0)
})

test('corrupt or unavailable session storage fails closed', () => {
  assert(state.loadIndicatorReview(undefined).error)
  assert(state.loadIndicatorReview({ getItem: () => '{broken' }).error)
  assert(!state.saveIndicatorReview({ getItem: () => null, setItem() {} }, marker))
})

test('uncertain recovery requires exact request, content, expert and append-only audit identity', () => {
  const reviewed = { ...expert, recordedAt: '2025-04-03T00:00:00Z', contentDigest: content, resultDigest: hash }
  const row = { id: 7, requestKey: key, indicatorCode: 'pdb', period: 'Q1 2025', contentDigest: content, resultDigest: hash, status: 'approved', current: true,
    review: { decision: 'approved', contentDigest: content, resultDigest: hash, notes: '', reviewedAt: reviewed.recordedAt, expertReview: reviewed } }
  assert(state.matchesIndicatorDecision(marker, row))
  assert(state.matchesIndicatorDecision(marker, { ...row, status: 'stale', current: false }))
  for (const patch of [{ id: 8 }, { requestKey: key.replace(/1$/, '2') }, { indicatorCode: 'tpt' }, { contentDigest: hash }, { review: null }, { review: { ...row.review, expertReview: { ...reviewed, expertName: 'Orang berbeda' } } }]) {
    assert(!state.matchesIndicatorDecision(marker, { ...row, ...patch }))
  }
})

test('expert identity/confirmation validates before any request and POST uses exact review namespace', async () => {
  const calls = []
  await assert.rejects(api.recordIndicatorAIReview(7, content, 'approved', '', { ...expert, confirmed: false }, { fetcher: async () => assert.fail('Invalid confirmation must not fetch') }))
  await api.recordIndicatorAIReview(7, content, 'approved', 'SYNTHETIC REVIEW', expert, { fetcher: async (path, init) => { calls.push({ path, init }); return response(path === '/api/auth/csrf/' ? { csrfToken: 'synthetic-csrf' } : { id: 7, status: 'approved', contentDigest: content, resultDigest: hash }) } })
  assert.equal(calls[1].path, '/api/admin/indicator-ai/7/review/')
  assert.deepEqual(JSON.parse(calls[1].init.body), { contentDigest: content, decision: 'approved', notes: 'SYNTHETIC REVIEW', expertReview: expert })
})

test('one deadline covers CSRF and the complete mutation response body', async () => {
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  await assert.rejects(api.recordIndicatorAIReview(7, content, 'approved', '', expert, {
    timeoutMs: 45,
    fetcher: async path => {
      if (path === '/api/auth/csrf/') { await pause(30); return response({ csrfToken: 'synthetic-csrf' }) }
      return { ok: true, json: async () => { await pause(30); return { id: 7, status: 'approved' } } }
    },
  }))
})
