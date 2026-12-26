import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const vite = await createServer({ configFile: false, plugins: [react()], cacheDir: '.artifacts/indicator-ai-unit', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom' })
after(() => vite.close())
const api = await vite.ssrLoadModule('/src/features/dashboard/indicatorAIClient.ts')
const { IndicatorAIExplanation } = await vite.ssrLoadModule('/src/features/dashboard/IndicatorAIExplanation.tsx')
const codes = ['pdb', 'inflasi', 'fiskal', 'investasi', 'birate', 'tpt']
const uuid = '00000000-0000-4000-8000-000000000001', shared = '00000000-0000-4000-8000-000000000002'
const hash = 'a'.repeat(64), content = 'b'.repeat(64)
const card = (id = 'pdb') => ({ id, available: true, name: `SYNTHETIC ${id}`, category: 'Synthetic QA', value: '5.47', unit: '%', period: 'Q1 2025', observationDate: '2025-03-31', frequency: 'quarterly', dataType: 'yoy', sourceId: 'BPS', source: 'SYNTHETIC QA', publicationDate: null, retrievedAt: '2025-04-01T00:00:00+00:00', note: null, delta: null, changeValue: null, changeUnit: null, sparkline: [] })
const narrative = { summary: 'SYNTHETIC QA ringkasan.', meaning: 'Makna angka terpilih.', impact: 'Dampak dapat berbeda pada tiap kegiatan usaha.', limitations: 'Belum cukup untuk menyimpulkan penyebab.', factRefs: ['facts.current'] }
const dto = (c = card(), extra = {}) => ({ requestKey: shared, indicatorCode: c.id, period: c.period, binding: api.indicatorBinding(c), inputDigest: hash, resultDigest: hash, status: 'ready', contentDigest: content, narrative, expertReview: null, ...extra })
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

test('all six cards get an explicit accessible AI button without API work on render', () => {
  for (const id of codes) {
    const html = renderToStaticMarkup(createElement(IndicatorAIExplanation, { card: card(id) }))
    assert.match(html, /Penjelasan AI sederhana/)
    assert.match(html, /aria-expanded="false"/)
    assert.doesNotMatch(html, /SYNTHETIC QA ringkasan/)
  }
})

test('missing data disables AI; legitimate zero does not', () => {
  const missing = renderToStaticMarkup(createElement(IndicatorAIExplanation, { card: { ...card(), available: false, value: null } }))
  assert.match(missing, /disabled/)
  assert.match(missing, /belum tersedia/i)
  const zero = renderToStaticMarkup(createElement(IndicatorAIExplanation, { card: { ...card(), value: '0' } }))
  assert.doesNotMatch(zero, /disabled/)
})

test('selected value, date, frequency, type, source and provenance are all part of identity', () => {
  const c = card(), result = dto(c)
  assert(api.matchesIndicatorCard(result, c))
  for (const [key, value] of Object.entries({ id: 'inflasi', value: '6', unit: 'Rp', period: 'Q2 2025', observationDate: '2025-06-30', frequency: 'monthly', dataType: 'level', sourceId: 'BI', publicationDate: '2025-04-02', retrievedAt: '2025-04-02T00:00:00Z' })) {
    assert(!api.matchesIndicatorCard(result, { ...c, [key]: value }), key)
  }
  assert.throws(() => api.indicatorBinding({ ...c, value: null }))
})

test('each of six explicit actions uses real routes, CSRF and the exact selected binding', async () => {
  for (const id of codes) {
    const c = card(id), calls = []
    const transport = async (path, init) => {
      calls.push({ path, init })
      return response(path === '/api/auth/csrf/' ? { csrfToken: 'synthetic-csrf' } : { request: dto(c, { status: 'queued', narrative: null }) })
    }
    const result = await api.createIndicatorAIRequest(c, uuid, { fetcher: transport })
    assert.equal(result.requestKey, shared, 'Shared result may have a canonical UUID different from this click')
    assert.equal(calls.length, 2)
    assert.equal(calls[1].path, '/api/public-indicator-ai/requests/')
    assert.equal(calls[1].init.method, 'POST')
    assert.equal(calls[1].init.headers['X-CSRFToken'], 'synthetic-csrf')
    assert.deepEqual(JSON.parse(calls[1].init.body), { requestKey: uuid, indicatorCode: id, binding: api.indicatorBinding(c) })
    assert.equal(calls[1].init.credentials, 'same-origin')
  }
})

test('status refresh is GET only and rejects another request identity or card', async () => {
  const calls = [], c = card()
  const result = await api.getIndicatorAIRequest(shared, { fetcher: async (path, init) => { calls.push({ path, init }); return response({ request: dto(c) }) } })
  assert.equal(result.status, 'ready')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, `/api/public-indicator-ai/requests/${shared}/`)
  assert(!calls[0].init.method || calls[0].init.method === 'GET')
  await assert.rejects(api.getIndicatorAIRequest(uuid, { fetcher: async () => response({ request: dto() }) }))
  await assert.rejects(api.createIndicatorAIRequest(c, uuid, { fetcher: async path => response(path === '/api/auth/csrf/' ? { csrfToken: 'synthetic-csrf' } : { request: dto(card('tpt')) }) }))
})

test('invalid UUID, missing context and malformed or forged expert output fail closed', async () => {
  await assert.rejects(api.getIndicatorAIRequest('not-a-uuid', { fetcher: async () => assert.fail('No network allowed') }))
  for (const extra of [
    { status: 'invented' }, { indicatorCode: 'other' }, { inputDigest: 'bad' },
    { narrative: { ...narrative, impact: '<script>bad</script>' } },
    { narrative: { ...narrative, summary: 'Pertumbuhan 99%' } },
    { narrative: { ...narrative, factRefs: ['facts.other'] } },
    { expertReview: { expertName: 'Ekonom Sintetis', reviewedOn: '2025-04-02', recordedAt: '2025-04-03T00:00:00Z', contentDigest: 'c'.repeat(64), resultDigest: hash } },
  ]) {
    await assert.rejects(api.getIndicatorAIRequest(shared, { fetcher: async () => response({ request: dto(card(), extra) }) }))
  }
})

test('aborted CSRF cannot dispatch a late POST; known quota errors are safe and readable', async () => {
  const controller = new AbortController(), calls = []
  await assert.rejects(api.createIndicatorAIRequest(card(), uuid, { signal: controller.signal, fetcher: async path => { calls.push(path); controller.abort(); return response({ csrfToken: 'synthetic-csrf' }) } }))
  assert.deepEqual(calls, ['/api/auth/csrf/'])
  await assert.rejects(api.getIndicatorAIRequest(shared, { fetcher: async () => response({ code: 'daily_limit', error: '<script>secret</script>' }, 429) }), error => /kuota/i.test(error.message) && !error.message.includes('secret'))
})
