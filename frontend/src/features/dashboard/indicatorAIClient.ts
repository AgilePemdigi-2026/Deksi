import type { DashboardCard } from './client'
import { object, requestJson } from './client'
import { decimalPattern, validDate } from '../indicators/data'
import { codes } from './model'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const HASH = /^[a-f0-9]{64}$/
const statuses = ['queued', 'running', 'ready', 'failed', 'unknown', 'approved', 'rejected', 'stale'] as const
const bindingKeys = ['value', 'unit', 'period', 'observationDate', 'frequency', 'dataType', 'sourceId', 'publicationDate', 'retrievedAt'] as const
export type IndicatorBinding = { value: string; unit: string; period: string; observationDate: string; frequency: string; dataType: string; sourceId: string; publicationDate: string | null; retrievedAt: string | null }
export type IndicatorNarrative = { summary: string; meaning: string; impact: string; limitations: string; factRefs: string[] }
export type IndicatorExpert = { expertName: string; reviewedOn: string; recordedAt: string; contentDigest: string; resultDigest: string }
export type IndicatorAIResult = {
  requestKey: string; indicatorCode: string; status: typeof statuses[number]; period: string; binding: IndicatorBinding;
  inputDigest: string; resultDigest: string; contentDigest?: string; narrative?: IndicatorNarrative | null; expertReview: IndicatorExpert | null;
}
export type AIOptions = { signal?: AbortSignal; fetcher?: typeof fetch; timeoutMs?: number; onDispatch?: () => void }
const messages: Record<string, string> = {
  daily_limit: 'Kuota penjelasan AI hari ini sudah terpakai. Hasil tersimpan tetap dapat dibaca.',
  quota_disabled: 'Kuota penjelasan AI belum diaktifkan pengelola.',
  disabled: 'Penjelasan AI belum diaktifkan pengelola.',
  unavailable_input: 'Angka atau bukti sumber belum memenuhi syarat penjelasan AI.',
  raw_unavailable: 'Bukti sumber belum lengkap atau keutuhannya tidak dapat dipastikan. Penjelasan AI belum dibuat.',
  observation_unavailable: 'Data yang telah ditinjau dan dipublikasikan belum tersedia untuk konteks ini.',
  unsupported_context: 'Jenis pengukuran atau sumber pada kartu ini belum didukung. Data tidak dianggap nol.',
  binding_mismatch: 'Angka, periode, atau sumber berubah. Muat ulang kartu sebelum meminta penjelasan.',
  review_conflict: 'Teks, data, atau keputusan sudah berbeda. Periksa catatan tersimpan; jangan kirim ulang.',
  no_available_metrics: 'Data untuk penjelasan AI belum tersedia.',
  stale_input: 'Data atau sumber berubah. Muat ulang kartu sebelum meminta penjelasan.',
  request_conflict: 'Konteks permintaan berbeda. Periksa hasil tersimpan terlebih dahulu.',
  forbidden: 'Akun ini tidak memiliki izin mencatat tinjauan ahli.',
  not_found: 'Permintaan belum ditemukan. Jangan mengirim ulang sebelum statusnya dipastikan.',
  invalid_request: 'Konteks penjelasan AI tidak lengkap atau tidak sesuai.',
  request_failed: 'Penjelasan AI belum dapat diperiksa. Jangan mengirim ulang jika hasilnya belum pasti.',
}
export class IndicatorAIError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, status: number) { super(messages[code] ?? messages.request_failed); this.name = 'IndicatorAIError'; this.code = code; this.status = status }
}
function invalid(): never { throw new Error('Respons penjelasan AI tidak sesuai dengan data kartu.') }
function bounded(value: unknown, limit = 160): string {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || [...value].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return invalid()
  return value
}
function checkedBinding(value: unknown): IndicatorBinding {
  const row = object(value)
  if (Object.keys(row).length !== bindingKeys.length || bindingKeys.some(key => !(key in row))) return invalid()
  const result = Object.fromEntries(bindingKeys.map(key => [key, row[key]])) as IndicatorBinding
  for (const key of bindingKeys.slice(0, 7)) bounded(result[key])
  if (result.value.length > 80 || !decimalPattern.test(result.value) || !validDate(result.observationDate)) return invalid()
  if (result.publicationDate !== null && (typeof result.publicationDate !== 'string' || !validDate(result.publicationDate))) return invalid()
  if (result.retrievedAt !== null && (typeof result.retrievedAt !== 'string' || result.retrievedAt.length > 80 || !Number.isFinite(Date.parse(result.retrievedAt)))) return invalid()
  return result
}
export function indicatorBinding(card: DashboardCard): IndicatorBinding {
  if (!card.available || !codes.some(code => code === card.id)) return invalid()
  return checkedBinding(Object.fromEntries(bindingKeys.map(key => [key, card[key]])))
}
export function indicatorContextKey(card: DashboardCard): string {
  return JSON.stringify([card.id, ...bindingKeys.map(key => card[key]), card.available])
}
export function matchesIndicatorCard(result: IndicatorAIResult, card: DashboardCard): boolean {
  return card.available && result.indicatorCode === card.id && result.period === card.period && bindingKeys.every(key => result.binding[key] === card[key])
}
function checkedExpert(value: unknown, contentDigest: string | undefined, resultDigest: string): IndicatorExpert | null {
  if (value == null) return null
  const row = object(value)
  const expertName = bounded(row.expertName, 120)
  if (expertName !== expertName.trim() || /[<>&]/.test(expertName) || typeof row.reviewedOn !== 'string' || !validDate(row.reviewedOn) ||
      typeof row.recordedAt !== 'string' || !Number.isFinite(Date.parse(row.recordedAt)) || row.contentDigest !== contentDigest || row.resultDigest !== resultDigest) return invalid()
  return { expertName, reviewedOn: row.reviewedOn, recordedAt: row.recordedAt, contentDigest: contentDigest!, resultDigest }
}
function checkedNarrative(value: unknown): IndicatorNarrative {
  const row = object(value), fields = ['summary', 'meaning', 'impact', 'limitations'] as const
  if (Object.keys(row).length !== 5 || fields.some(key => !(key in row)) || !('factRefs' in row)) return invalid()
  for (const key of fields) if (/[<>\d]|https?:\/\/|www\./i.test(bounded(row[key], 600))) return invalid()
  if (!Array.isArray(row.factRefs) || !row.factRefs.includes('facts.current') || row.factRefs.some(ref => !['facts.current', 'facts.comparison'].includes(ref)) || new Set(row.factRefs).size !== row.factRefs.length) return invalid()
  return { summary: row.summary as string, meaning: row.meaning as string, impact: row.impact as string, limitations: row.limitations as string, factRefs: row.factRefs as string[] }
}
export function parseIndicatorAIResult(value: unknown, admin = false): IndicatorAIResult {
  const row = object(value)
  if (typeof row.requestKey !== 'string' || !UUID.test(row.requestKey) || typeof row.indicatorCode !== 'string' || !codes.some(code => code === row.indicatorCode) ||
      !statuses.includes(row.status as typeof statuses[number]) || typeof row.inputDigest !== 'string' || !HASH.test(row.inputDigest) || typeof row.resultDigest !== 'string' || !HASH.test(row.resultDigest)) return invalid()
  const binding = checkedBinding(row.binding)
  if (row.period !== binding.period) return invalid()
  const readable = row.status === 'ready' || row.status === 'approved'
  const contentDigest = row.contentDigest == null ? undefined : bounded(row.contentDigest, 64)
  if (contentDigest !== undefined && !HASH.test(contentDigest)) return invalid()
  const narrative = row.narrative == null ? null : checkedNarrative(row.narrative)
  if (readable && (!narrative || !contentDigest)) return invalid()
  const expertReview = checkedExpert(row.expertReview, contentDigest, row.resultDigest)
  if (expertReview && row.status !== 'approved') return invalid()
  return { requestKey: row.requestKey, indicatorCode: row.indicatorCode, status: row.status as IndicatorAIResult['status'], period: binding.period, binding,
    inputDigest: row.inputDigest, resultDigest: row.resultDigest, contentDigest, narrative: readable || admin ? narrative : null, expertReview }
}
async function api(path: string, init: RequestInit, options: AIOptions): Promise<unknown> {
  const transport: typeof fetch = async (input, request) => {
    const response = await (options.fetcher ?? fetch)(input, request)
    if (!response.ok) {
      let code = response.status === 403 || response.status === 401 ? 'forbidden' : response.status === 429 ? 'daily_limit' : 'request_failed'
      try { const error = object(await response.json()); if (typeof error.code === 'string' && error.code in messages) code = error.code } catch { /* Never expose provider/server exception text. */ }
      throw new IndicatorAIError(code, response.status)
    }
    return response
  }
  return requestJson(path, init, options.signal, transport, options.timeoutMs ?? 15000)
}
async function post(path: string, body: unknown, options: AIOptions) {
  const start = performance.now(), budget = options.timeoutMs ?? 15000
  const remaining = () => {
    const time = budget - (performance.now() - start)
    if (time <= 0) throw new Error('Batas waktu pengiriman tercapai. Periksa status tersimpan sebelum mencoba lagi.')
    return time
  }
  const csrf = object(await api('/api/auth/csrf/', {}, { ...options, timeoutMs: remaining() }))
  if (typeof csrf.csrfToken !== 'string' || !csrf.csrfToken || csrf.csrfToken.length > 256) return invalid()
  if (options.signal?.aborted) throw options.signal.reason
  const timeoutMs = remaining()
  options.onDispatch?.()
  return api(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRFToken': csrf.csrfToken }, body: JSON.stringify(body) }, { ...options, timeoutMs })
}
export async function createIndicatorAIRequest(card: DashboardCard, key: string, options: AIOptions = {}): Promise<IndicatorAIResult> {
  const binding = indicatorBinding(card)
  if (!UUID.test(key)) return invalid()
  const result = parseIndicatorAIResult(object(await post('/api/public-indicator-ai/requests/', { requestKey: key, indicatorCode: card.id, binding }, options)).request)
  if (!matchesIndicatorCard(result, card)) return invalid()
  return result
}
export async function getIndicatorAIRequest(key: string, options: AIOptions = {}): Promise<IndicatorAIResult> {
  if (!UUID.test(key)) return invalid()
  const result = parseIndicatorAIResult(object(await api(`/api/public-indicator-ai/requests/${key}/`, {}, options)).request)
  if (result.requestKey !== key) return invalid()
  return result
}

export interface IndicatorAdminItem extends IndicatorAIResult { id: number; snapshot: Record<string, unknown>; current?: boolean; review?: null | { decision: 'approved' | 'rejected'; contentDigest: string; resultDigest: string; notes: string; reviewedAt: string; expertReview: IndicatorExpert | null } }
function adminItem(value: unknown): IndicatorAdminItem {
  const row = object(value), parsed = parseIndicatorAIResult(row, true)
  if (!Number.isSafeInteger(row.id) || Number(row.id) < 1) return invalid()
  const result: IndicatorAdminItem = { ...parsed, id: row.id as number, snapshot: object(row.snapshot) }
  if ('current' in row) { if (typeof row.current !== 'boolean') return invalid(); result.current = row.current }
  if ('review' in row) {
    result.review = null
    if (row.review !== null) {
      const review = object(row.review)
      if (!['approved', 'rejected'].includes(String(review.decision)) || typeof review.contentDigest !== 'string' || !HASH.test(review.contentDigest) ||
          typeof review.resultDigest !== 'string' || !HASH.test(review.resultDigest) || typeof review.notes !== 'string' || review.notes.length > 500 || typeof review.reviewedAt !== 'string' || !Number.isFinite(Date.parse(review.reviewedAt))) return invalid()
      result.review = { decision: review.decision as 'approved' | 'rejected', contentDigest: review.contentDigest, resultDigest: review.resultDigest, notes: review.notes, reviewedAt: review.reviewedAt, expertReview: checkedExpert(review.expertReview, review.contentDigest, review.resultDigest) }
    }
  }
  return result
}
export async function getIndicatorAIQueue(options: AIOptions = {}): Promise<IndicatorAdminItem[]> {
  const body = object(await api('/api/admin/indicator-ai/', {}, options))
  if (!Array.isArray(body.items) || body.items.length > 100) return invalid()
  const items = body.items.map(adminItem)
  if (new Set(items.map(item => item.id)).size !== items.length) return invalid()
  return items
}
export async function getIndicatorAIDetail(id: number, options: AIOptions = {}): Promise<IndicatorAdminItem> {
  if (!Number.isSafeInteger(id) || id < 1) return invalid()
  const result = adminItem(await api(`/api/admin/indicator-ai/${id}/`, {}, options))
  if (result.id !== id || typeof result.current !== 'boolean' || result.review === undefined) return invalid()
  return result
}
export type IndicatorReviewInput = { expertName: string; reviewedOn: string; confirmed: true }
export function validIndicatorExpert(value: unknown): value is IndicatorReviewInput {
  try {
    const e = object(value)
    return e.confirmed === true && typeof e.expertName === 'string' && e.expertName === e.expertName.trim() &&
      !/[<>&]/.test(bounded(e.expertName, 120)) && typeof e.reviewedOn === 'string' && validDate(e.reviewedOn)
  } catch { return false }
}
export async function recordIndicatorAIReview(id: number, contentDigest: string, decision: 'approved' | 'rejected', notes: string, expertReview: IndicatorReviewInput | null, options: AIOptions = {}): Promise<void> {
  if (!Number.isSafeInteger(id) || id < 1 || !HASH.test(contentDigest) || notes.length > 500 || !['approved', 'rejected'].includes(decision)) return invalid()
  if (decision === 'approved') {
    if (!validIndicatorExpert(expertReview)) return invalid()
  } else if (expertReview !== null) return invalid()
  const result = object(await post(`/api/admin/indicator-ai/${id}/review/`, { contentDigest, decision, notes, expertReview }, options))
  if (result.id !== id || !['approved', 'rejected'].includes(String(result.status))) return invalid()
}
