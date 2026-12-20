import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({
  configFile: false,
  cacheDir: '.artifacts/threshold-config-unit',
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: 'custom',
})
after(() => server.close())
const { buildBatchItems, isDraftChanged, clientValidateDraft } = await server.ssrLoadModule('/src/features/admin/thresholdDraft.ts')

function entry(overrides = {}) {
  return {
    indicatorCode: 'inflasi',
    indicatorName: 'Inflasi',
    category: 'Inflasi',
    paramKey: 'batas_inflasi_yoy',
    label: 'Batas Inflasi YoY',
    value: '4',
    unit: '%',
    minAllowed: '0',
    maxAllowed: '20',
    description: '',
    direction: 'upper',
    evaluator: 'level',
    pairedKey: null,
    minSamples: null,
    status: 'active',
    configured: true,
    version: 3,
    updatedAt: null,
    updatedBy: null,
    latestValue: null,
    ...overrides,
  }
}

test('isDraftChanged detects value and status changes', () => {
  const e = entry()
  assert.equal(isDraftChanged(e, '4', 'active'), false)
  assert.equal(isDraftChanged(e, '6', 'active'), true)
  assert.equal(isDraftChanged(e, '4', 'inactive'), true)
})

test('clientValidateDraft rejects out-of-range and accepts lower bound values', () => {
  const upper = entry()
  assert.match(clientValidateDraft(upper, '-1'), /di luar rentang/)
  assert.equal(clientValidateDraft(upper, '6'), null)
  const lower = entry({ paramKey: 'batas_inflasi_bawah', value: '0', direction: 'lower', minAllowed: '-5' })
  assert.equal(clientValidateDraft(lower, '-1'), null)
  assert.notEqual(clientValidateDraft(lower, '30'), null)
})

test('buildBatchItems emits only changed items with expectedVersion', () => {
  const entries = [
    entry(),
    entry({ paramKey: 'batas_inflasi_bawah', value: '0', version: 0, configured: false, direction: 'lower', minAllowed: '-5' }),
  ]
  const drafts = { 'inflasi/batas_inflasi_yoy': '6', 'inflasi/batas_inflasi_bawah': '0' }
  const statuses = { 'inflasi/batas_inflasi_yoy': 'active', 'inflasi/batas_inflasi_bawah': 'active' }
  const items = buildBatchItems(entries, drafts, statuses)
  assert.equal(items.length, 1)
  assert.deepEqual(items[0], {
    indicatorCode: 'inflasi',
    paramKey: 'batas_inflasi_yoy',
    value: '6',
    unit: '%',
    status: 'active',
    expectedVersion: 3,
  })
})

test('buildBatchItems emits status-only change and unconfigured version zero', () => {
  const entries = [entry({ paramKey: 'batas_inflasi_bawah', value: '0', version: 0, configured: false, direction: 'lower', minAllowed: '-5' })]
  const drafts = { 'inflasi/batas_inflasi_bawah': '0' }
  const statuses = { 'inflasi/batas_inflasi_bawah': 'inactive' }
  const items = buildBatchItems(entries, drafts, statuses)
  assert.equal(items.length, 1)
  assert.equal(items[0].expectedVersion, 0)
  assert.equal(items[0].status, 'inactive')
})
