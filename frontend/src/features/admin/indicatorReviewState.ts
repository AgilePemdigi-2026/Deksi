import { codes } from '../dashboard/model'
import type { IndicatorAdminItem, IndicatorReviewInput } from '../dashboard/indicatorAIClient'
import { validIndicatorExpert } from '../dashboard/indicatorAIClient'

const KEY = 'deksi:indicator-review:pending:v1'
const HASH = /^[a-f0-9]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const ERROR = 'Penyimpanan sesi belum dapat memastikan keputusan. Jangan mengirim ulang tinjauan.'
type SessionStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | undefined
export interface IndicatorReviewMarker {
  id: number; requestKey: string; indicatorCode: string; period: string; contentDigest: string; resultDigest: string;
  decision: 'approved' | 'rejected'; expertReview: IndicatorReviewInput | null;
}
function valid(value: unknown): value is IndicatorReviewMarker {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const m = value as IndicatorReviewMarker
  if (Object.keys(m).length !== 8 || !Number.isSafeInteger(m.id) || m.id < 1 || !UUID.test(m.requestKey) || !(codes.some(c => c === m.indicatorCode) || m.indicatorCode === 'overview') ||
      typeof m.period !== 'string' || !m.period.trim() || m.period.length > 160 || !HASH.test(m.contentDigest) || !HASH.test(m.resultDigest)) return false
  if (m.decision === 'rejected') return m.expertReview === null
  const e = m.expertReview
  return m.decision === 'approved' && e !== null && typeof e === 'object' && Object.keys(e).length === 3 && validIndicatorExpert(e)
}
function same(a: IndicatorReviewMarker, b: IndicatorReviewMarker): boolean {
  return a.id === b.id && a.requestKey === b.requestKey && a.indicatorCode === b.indicatorCode && a.period === b.period && a.contentDigest === b.contentDigest && a.resultDigest === b.resultDigest &&
    a.decision === b.decision && a.expertReview?.expertName === b.expertReview?.expertName && a.expertReview?.reviewedOn === b.expertReview?.reviewedOn && a.expertReview?.confirmed === b.expertReview?.confirmed
}
export function loadIndicatorReview(storage: SessionStore): { pending: IndicatorReviewMarker | null; error: string } {
  try {
    if (!storage) throw Error(ERROR)
    const raw = storage.getItem(KEY)
    if (raw === null) return { pending: null, error: '' }
    const value = JSON.parse(raw)
    return valid(value) ? { pending: value, error: '' } : { pending: null, error: ERROR }
  } catch { return { pending: null, error: ERROR } }
}
export function saveIndicatorReview(storage: SessionStore, marker: IndicatorReviewMarker): boolean {
  try {
    if (!storage || !valid(marker)) return false
    const old = loadIndicatorReview(storage)
    if (old.error || (old.pending && !same(old.pending, marker))) return false
    storage.setItem(KEY, JSON.stringify(marker))
    const saved = loadIndicatorReview(storage)
    return !saved.error && saved.pending !== null && same(saved.pending, marker)
  } catch { return false }
}
export function clearIndicatorReview(storage: SessionStore, marker: IndicatorReviewMarker): boolean {
  try {
    if (!storage) return false
    const stored = loadIndicatorReview(storage)
    if (stored.error || !stored.pending || !same(stored.pending, marker)) return false
    storage.removeItem(KEY)
    return storage.getItem(KEY) === null
  } catch { return false }
}
export function matchesIndicatorDecision(marker: IndicatorReviewMarker, row: IndicatorAdminItem): boolean {
  const review = row.review
  if (row.id !== marker.id || row.requestKey !== marker.requestKey || row.indicatorCode !== marker.indicatorCode || row.period !== marker.period ||
      row.contentDigest !== marker.contentDigest || row.resultDigest !== marker.resultDigest || !review || review.decision !== marker.decision ||
      review.contentDigest !== marker.contentDigest || review.resultDigest !== marker.resultDigest) return false
  const recordedStatus = row.status === marker.decision || (row.status === 'stale' && row.current === false)
  return marker.decision === 'rejected' ? recordedStatus && review.expertReview === null
    : recordedStatus && !!marker.expertReview && !!review.expertReview &&
      review.expertReview.expertName === marker.expertReview.expertName && review.expertReview.reviewedOn === marker.expertReview.reviewedOn && review.expertReview.recordedAt === review.reviewedAt
}
