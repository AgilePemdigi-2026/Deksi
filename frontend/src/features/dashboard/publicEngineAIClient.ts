import type { Gdp } from './economicEngineClient'

const API_BASE = '/api'

export type PublicEngineAIStatus = 'queued' | 'running' | 'ready' | 'failed' | 'unknown' | 'approved' | 'rejected' | 'stale'
export type ExpertReviewInput = { expertName: string; reviewedOn: string; confirmed: true }
export type ExpertReview = { expertName: string; reviewedOn: string; recordedAt: string; contentDigest: string; resultDigest: string }
export type PublicEngineAIRequest = { requestKey: string; status: PublicEngineAIStatus; period: string; resultDigest?: string; contentDigest?: string; metricsBinding?: unknown; narrative?: unknown; expertReview?: ExpertReview | null }
export type PublicEngineAIReview = { id: number; period: string; status?: PublicEngineAIStatus; resultDigest: string; contentDigest: string; snapshot: unknown; narrative: unknown; expertReview?: ExpertReview | null }
export type EngineReviewDecision = 'approved' | 'rejected'
export type EngineReviewReadback = { id: number; period: string; status: PublicEngineAIStatus; contentDigest: string; resultDigest: string; current: boolean;
  review: { decision: EngineReviewDecision; contentDigest: string; resultDigest: string; notes: string; reviewedAt: string; expertReview?: ExpertReview | null } | null }
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const digestPattern = /^[a-f0-9]{64}$/
const statuses = new Set<PublicEngineAIStatus>(['queued', 'running', 'ready', 'failed', 'unknown', 'approved', 'rejected', 'stale'])
const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null

function validExpertIdentity(value: Record<string, unknown>): boolean {
  const name = value.expertName, day = value.reviewedOn
  if (typeof name !== 'string' || !name.trim() || name !== name.trim() || name.length > 120 || [...name].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 || '<>&'.includes(char)) ||
      typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false
  const timestamp = Date.parse(`${day}T00:00:00Z`)
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === day
}

export function validExpertReviewInput(value: unknown): value is ExpertReviewInput {
  const row = object(value)
  return Boolean(row && Object.keys(row).length === 3 && row.confirmed === true && validExpertIdentity(row))
}

function checkedExpertReview(value: unknown, contentDigest: unknown, resultDigest: unknown): ExpertReview | null {
  if (value === null || value === undefined) return null
  const row = object(value)
  if (!row || !validExpertIdentity(row) || typeof row.recordedAt !== 'string' || !Number.isFinite(Date.parse(row.recordedAt)) ||
      typeof row.contentDigest !== 'string' || !digestPattern.test(row.contentDigest) || row.contentDigest !== contentDigest ||
      typeof row.resultDigest !== 'string' || !digestPattern.test(row.resultDigest) || row.resultDigest !== resultDigest) throw new Error('Identitas tinjauan ahli tidak cocok dengan penjelasan.')
  return row as ExpertReview
}

export function matchesMetricBindings(value: unknown, data: Gdp): boolean {
  const bindings = object(value)
  const available = Object.entries(data.metrics).filter(([, metric]) => metric.available)
  if (!bindings || available.length === 0 || Object.keys(bindings).length !== available.length) return false
  return available.every(([id, metric]) => {
    const binding = object(bindings[id])
    return binding?.inputDigest === metric.inputDigest && binding?.resultDigest === metric.resultDigest
  })
}

function parseRequest(value: unknown, metadataOnly = false): PublicEngineAIRequest {
  const row = object(value)
  if (!row || typeof row.requestKey !== 'string' || !uuidPattern.test(row.requestKey) || typeof row.status !== 'string' ||
    !statuses.has(row.status as PublicEngineAIStatus) || typeof row.period !== 'string' || !row.period.trim()) throw new Error('Respons Economic Engine AI tidak valid.')
  if (row.resultDigest !== undefined && (typeof row.resultDigest !== 'string' || !digestPattern.test(row.resultDigest))) throw new Error('Identitas hasil Economic Engine AI tidak valid.')
  if (!metadataOnly && ['ready', 'approved'].includes(row.status)) {
    if ((typeof row.narrative !== 'string' && !object(row.narrative)) || typeof row.contentDigest !== 'string' ||
        !digestPattern.test(row.contentDigest) || typeof row.resultDigest !== 'string' || !digestPattern.test(row.resultDigest) || !object(row.metricsBinding)) throw new Error('Narasi tersimpan atau identitasnya tidak valid.')
    const expertReview = checkedExpertReview(row.expertReview, row.contentDigest, row.resultDigest)
    if (expertReview && row.status !== 'approved') throw new Error('Status tinjauan ahli tidak cocok.')
    return { ...row, expertReview } as PublicEngineAIRequest
  }
  return row as PublicEngineAIRequest
}

async function csrf(fetcher: typeof fetch): Promise<string> {
  const response = await fetcher(`${API_BASE}/auth/csrf/`, { method: 'GET', credentials: 'include', cache: 'no-store', redirect: 'error' })
  if (!response.ok) throw new Error('Token keamanan tidak tersedia. Coba lagi.')
  const body = object(await response.json().catch(() => null))
  if (typeof body?.csrfToken !== 'string' || !body.csrfToken) throw new Error('Token keamanan tidak valid.')
  return body.csrfToken
}

export async function createPublicEngineAIRequest(quarter: string, fetcher: typeof fetch = fetch,
  getCsrf: (fetcher: typeof fetch) => Promise<string> = csrf, makeKey: () => string = () => crypto.randomUUID(), existingKey?: string): Promise<PublicEngineAIRequest> {
  if (!/^[0-9]{4}-(03-31|06-30|09-30|12-31)$/.test(quarter) || Number.isNaN(Date.parse(`${quarter}T00:00:00Z`))) throw new Error('Periode triwulan tidak valid.')
  const requestKey = existingKey ?? makeKey()
  if (!uuidPattern.test(requestKey)) throw new Error('Identitas permintaan tidak valid.')
  const token = await getCsrf(fetcher)
  const response = await fetcher(`${API_BASE}/public-engine-ai/requests/`, {
    method: 'POST', credentials: 'include', cache: 'no-store', redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-CSRFToken': token }, body: JSON.stringify({ requestKey, quarter }),
  })
  const body = object(await response.json().catch(() => null))
  if (!response.ok) throw new Error(response.status === 409 ? 'Data atau permintaan berubah. Muat ulang perhitungan sebelum mencoba kembali.'
    : response.status === 429 ? 'Batas permintaan harian tercapai. Coba lagi nanti.'
    : response.status === 403 ? 'Permintaan ditolak oleh pemeriksaan keamanan.' : `Permintaan narasi belum dapat diproses (HTTP ${response.status}).`)
  const row = parseRequest(body?.request, true)
  if (row.period !== quarterLabel(quarter)) throw new Error('Respons permintaan tidak cocok dengan periode yang dipilih.')
  return row
}

export function quarterLabel(date: string): string {
  const match = /^([0-9]{4})-(03|06|09|12)-[0-9]{2}$/.exec(date)
  return match ? `Q${Number(match[2]) / 3} ${match[1]}` : date
}

export async function getPublicEngineAIRequest(key: string, fetcher: typeof fetch = fetch): Promise<PublicEngineAIRequest> {
  if (!uuidPattern.test(key)) throw new Error('Identitas permintaan tidak valid.')
  const response = await fetcher(`${API_BASE}/public-engine-ai/requests/${encodeURIComponent(key)}/`, { method: 'GET', credentials: 'omit', cache: 'no-store', redirect: 'error' })
  if (!response.ok) throw new Error(response.status === 404 ? 'Permintaan tidak ditemukan.' : `Status narasi belum dapat diperiksa (HTTP ${response.status}).`)
  const body = object(await response.json().catch(() => null)), row = parseRequest(body?.request)
  if (row.requestKey !== key) throw new Error('Status permintaan tidak cocok.')
  return row
}

async function reviewDeadline<T>(run: (signal: AbortSignal) => Promise<T>, timeoutMs = 15_000): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new Error('Waktu pemeriksaan review habis. Hasil belum dapat dipastikan.')) }, timeoutMs)
  })
  try { return await Promise.race([run(controller.signal), timeout]) }
  finally { clearTimeout(timer) }
}

export async function fetchPublicEngineAIReviews(fetcher: typeof fetch = fetch): Promise<PublicEngineAIReview[]> {
  return reviewDeadline(async signal => {
  const response = await fetcher(`${API_BASE}/admin/public-engine-ai/`, { method: 'GET', signal, credentials: 'include', cache: 'no-store', redirect: 'error' })
  if (!response.ok) throw new Error(response.status === 401 ? 'Sesi Admin berakhir. Masuk kembali.' : response.status === 403 ? 'Akun tidak memiliki izin review Economic Engine AI.' : 'Daftar review tidak dapat dimuat.')
  const body = object(await response.json().catch(() => null))
  if (!Array.isArray(body?.items)) throw new Error('Respons daftar review tidak valid.')
  return body.items.map(value => {
    const row = object(value)
    if (!row || !Number.isSafeInteger(row.id) || typeof row.period !== 'string' || typeof row.resultDigest !== 'string' || !digestPattern.test(row.resultDigest) ||
      typeof row.contentDigest !== 'string' || !digestPattern.test(row.contentDigest) || row.narrative == null) throw new Error('Item review tidak valid.')
    if (row.status !== undefined && !['ready', 'approved'].includes(String(row.status))) throw new Error('Status tinjauan tidak valid.')
    const expertReview = checkedExpertReview(row.expertReview, row.contentDigest, row.resultDigest)
    return { ...row, expertReview } as PublicEngineAIReview
  })
  })
}

export class EngineReviewSubmissionError extends Error {
  readonly definiteFailure: boolean
  constructor(message: string, definiteFailure: boolean) { super(message); this.definiteFailure = definiteFailure }
}

export async function submitPublicEngineAIReview(item: PublicEngineAIReview, decision: 'approved' | 'rejected', notes: string,
  fetcher: typeof fetch = fetch, getCsrf: (fetcher: typeof fetch) => Promise<string> = csrf, timeoutMs = 15_000, expertReview: ExpertReviewInput | null = null): Promise<void> {
  if (!Number.isSafeInteger(item.id) || !digestPattern.test(item.contentDigest) || !['approved', 'rejected'].includes(decision) || notes.length > 500) throw new EngineReviewSubmissionError('Keputusan atau catatan review tidak valid.', true)
  if ((decision === 'approved' && !validExpertReviewInput(expertReview)) || (decision === 'rejected' && expertReview !== null)) throw new EngineReviewSubmissionError('Nama ahli, tanggal tinjauan, dan konfirmasi hasil tinjauan wajib diisi.', true)
  let dispatched = false
  try {
    return await reviewDeadline(async signal => {
      const scopedFetch: typeof fetch = (url, init) => fetcher(url, { ...init, signal })
      const token = await getCsrf(scopedFetch)
      if (signal.aborted) throw new Error('Waktu pemeriksaan review habis.')
      dispatched = true
      const response = await fetcher(`${API_BASE}/admin/public-engine-ai/${item.id}/review/`, {
        method: 'POST', signal, credentials: 'include', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json', 'X-CSRFToken': token }, body: JSON.stringify({ contentDigest: item.contentDigest, decision, notes, expertReview }),
      })
      if (!response.ok) throw new EngineReviewSubmissionError(response.status === 409 ? 'Snapshot berubah atau sudah diputuskan. Periksa status tersimpan.' : response.status === 403 ? 'Review ditolak: periksa sesi, izin, atau token keamanan.' : `Hasil keputusan belum dapat dipastikan (HTTP ${response.status}).`, [400, 401, 403, 404, 405].includes(response.status))
      const body = object(await response.json().catch(() => null))
      if (body?.id !== item.id || body.status !== decision || (decision === 'approved' && body.contentDigest !== item.contentDigest) || (decision === 'rejected' && body.contentDigest !== '')) throw new Error('Respons review tidak cocok. Periksa status tersimpan.')
    }, timeoutMs)
  } catch (error) {
    if (error instanceof EngineReviewSubmissionError) throw error
    throw new EngineReviewSubmissionError(error instanceof Error ? error.message : 'Hasil keputusan belum dapat dipastikan.', !dispatched)
  }
}

export async function fetchPublicEngineAIReview(id: number, fetcher: typeof fetch = fetch, timeoutMs = 15_000): Promise<EngineReviewReadback> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Identitas review tidak valid.')
  return reviewDeadline(async signal => {
    const response = await fetcher(`${API_BASE}/admin/public-engine-ai/${id}/`, {
      method: 'GET', signal, credentials: 'include', cache: 'no-store', redirect: 'error',
    })
    if (!response.ok) throw new Error(response.status === 403 ? 'Akses pemeriksaan review ditolak.' : 'Keputusan tersimpan belum dapat diperiksa.')
    const body = object(await response.json().catch(() => null)), row = object(body?.request)
    const audit = object(row?.review)
    if (!row || row.id !== id || typeof row.period !== 'string' || typeof row.current !== 'boolean' ||
        typeof row.status !== 'string' || !statuses.has(row.status as PublicEngineAIStatus) ||
        typeof row.contentDigest !== 'string' || !digestPattern.test(row.contentDigest) ||
        typeof row.resultDigest !== 'string' || !digestPattern.test(row.resultDigest) ||
        !(row.review === null || (audit && ['approved', 'rejected'].includes(String(audit.decision)) &&
          typeof audit.contentDigest === 'string' && digestPattern.test(audit.contentDigest) &&
          typeof audit.resultDigest === 'string' && digestPattern.test(audit.resultDigest) &&
          typeof audit.notes === 'string' && typeof audit.reviewedAt === 'string'))) throw new Error('Respons pemeriksaan review tidak valid.')
    if (audit) checkedExpertReview(audit.expertReview, audit.contentDigest, audit.resultDigest)
    return row as EngineReviewReadback
  }, timeoutMs)
}
