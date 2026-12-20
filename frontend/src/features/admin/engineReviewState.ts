import type { EngineReviewReadback, EngineReviewDecision, ExpertReviewInput } from '../dashboard/publicEngineAIClient'
import { validExpertReviewInput } from '../dashboard/publicEngineAIClient.ts'

export type PendingEngineReview = { id: number; period: string; contentDigest: string; resultDigest: string; decision: EngineReviewDecision; expertReview?: ExpertReviewInput }
const KEY = 'deksi:engine-review:pending:v1'
type ReviewStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const digest = /^[a-f0-9]{64}$/
const message = 'Penanda keputusan tidak dapat dipastikan. Pengiriman diblokir; pulihkan akses penyimpanan sesi lalu muat ulang halaman.'

export function loadPendingReview(storage: Pick<Storage, 'getItem'>): PendingEngineReview | null {
  try {
    const raw = storage.getItem(KEY)
    if (raw === null) return null
    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Number.isSafeInteger(value.id) || value.id <= 0 ||
        typeof value.period !== 'string' || !value.period || typeof value.contentDigest !== 'string' || !digest.test(value.contentDigest) ||
        typeof value.resultDigest !== 'string' || !digest.test(value.resultDigest) || !['approved', 'rejected'].includes(value.decision)) throw new Error(message)
    if (value.expertReview !== undefined && (value.decision !== 'approved' || !validExpertReviewInput(value.expertReview))) throw new Error(message)
    return { id:value.id, period:value.period, contentDigest:value.contentDigest, resultDigest:value.resultDigest, decision:value.decision,
      ...(value.expertReview === undefined ? {} : { expertReview:value.expertReview }) }
  } catch { throw new Error(message) }
}
function same(a: PendingEngineReview, b: PendingEngineReview) {
  return a.id === b.id && a.contentDigest === b.contentDigest && a.resultDigest === b.resultDigest && a.decision === b.decision && a.period === b.period &&
    a.expertReview?.expertName === b.expertReview?.expertName && a.expertReview?.reviewedOn === b.expertReview?.reviewedOn
}
export function savePendingReview(storage: ReviewStorage, marker: PendingEngineReview) {
  try {
    const previous = loadPendingReview(storage)
    if (previous && !same(previous, marker)) throw new Error(message)
    storage.setItem(KEY, JSON.stringify(marker))
    const saved = loadPendingReview(storage)
    if (!saved || !same(saved, marker)) throw new Error(message)
  } catch { throw new Error(message) }
}
export function clearPendingReview(storage: ReviewStorage, marker: PendingEngineReview) {
  try {
    const saved = loadPendingReview(storage)
    if (!saved || !same(saved, marker)) throw new Error(message)
    storage.removeItem(KEY)
    if (loadPendingReview(storage) !== null) throw new Error(message)
  } catch { throw new Error(message) }
}
export function matchesStoredDecision(marker: PendingEngineReview, row: EngineReviewReadback): boolean {
  return row.id === marker.id && row.contentDigest === marker.contentDigest && row.resultDigest === marker.resultDigest &&
    row.review?.contentDigest === marker.contentDigest && row.review.resultDigest === marker.resultDigest && row.review.decision === marker.decision &&
    (!marker.expertReview || (row.review.expertReview?.expertName === marker.expertReview.expertName && row.review.expertReview.reviewedOn === marker.expertReview.reviewedOn))
}
