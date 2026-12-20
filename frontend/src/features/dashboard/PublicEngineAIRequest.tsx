import { useRef, useState } from 'react'
import type { Gdp } from './economicEngineClient'
import { createPublicEngineAIRequest, getPublicEngineAIRequest, matchesMetricBindings, quarterLabel, type PublicEngineAIRequest } from './publicEngineAIClient'
import './public-engine-ai.css'

function narrativeText(value: unknown): string {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const row = value as Record<string, unknown>
    return ['summary', 'meaning', 'limitations'].map(key => row[key]).filter(text => typeof text === 'string').join('\n\n')
  }
  return ''
}

const labels: Record<string, string> = {
  queued: 'Menunggu antrean', running: 'Sedang diproses', ready: 'Penjelasan tersedia',
  failed: 'Penjelasan belum berhasil dibuat', unknown: 'Hasil proses belum dapat dipastikan', approved: 'Penjelasan tersedia',
  rejected: 'Penjelasan ditarik dari publik', stale: 'Data berubah; penjelasan tidak lagi sesuai',
}

export function PublicEngineAIRequest({ data }: { data: Gdp }) {
  const available = Object.values(data.metrics).filter(metric => metric.available)
  const quarter = available[0]?.inputs.pdb_nominal.observationDate
  const [request, setRequest] = useState<PublicEngineAIRequest | null>(null)
  const keyRef = useRef<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const periodKey = available.map(metric => `${metric.id}:${metric.period}:${metric.inputDigest}:${metric.resultDigest}`).join('|')
  const matchesCurrent = request !== null && request.period === (quarter ? quarterLabel(quarter) : '') && periodKey.length > 0
  const publicText = request && ['ready', 'approved'].includes(request.status) && matchesCurrent && matchesMetricBindings(request.metricsBinding, data) ? narrativeText(request.narrative) : ''
  const expert = publicText ? request?.expertReview : null

  async function submit() {
    if (!quarter || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      let result = await createPublicEngineAIRequest(quarter, fetch, undefined, () => {
        keyRef.current = crypto.randomUUID()
        return keyRef.current
      }, keyRef.current ?? undefined)
      setRequest(result)
      if (['ready', 'approved'].includes(result.status)) result = await getPublicEngineAIRequest(result.requestKey)
      setRequest(result)
      setNotice(['ready', 'approved'].includes(result.status) ? 'Menampilkan penjelasan tersimpan untuk data ini.'
        : 'Permintaan tersimpan. Periksa status untuk melihat apakah penjelasan sudah selesai.')
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Permintaan narasi gagal.') }
    finally { setBusy(false) }
  }

  async function refresh() {
    if (!request || busy) return
    setBusy(true); setError(''); setNotice('')
    try {
      const result = await getPublicEngineAIRequest(request.requestKey)
      if (result.period !== quarterLabel(quarter ?? '')) {
        setRequest({ ...result, status: 'stale' })
        setNotice('Periode narasi berbeda dari perhitungan yang tampil. Narasi disembunyikan.')
      } else {
        setRequest(result)
        setNotice('Status tersimpan diperiksa ulang. Perhitungan tetap tersedia.')
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Status permintaan tidak dapat diperiksa.') }
    finally { setBusy(false) }
  }

  return <article className="engine-public-ai" aria-labelledby="engine-public-ai-title">
    <div className="engine-public-ai__heading"><div><p className="engine-eyebrow">PENJELASAN BERDASARKAN DATA</p>
      <h3 id="engine-public-ai-title">Penjelasan AI</h3></div>
      {request && <span className="engine-public-ai__status">{labels[request.status]}</span>}</div>
    <p className="engine-meta">Angka tetap berasal dari perhitungan DEKSI. Penjelasan dibuat setelah tombol ditekan dan dapat dibaca tanpa menunggu tinjauan ahli.</p>
    {!expert && <p className="engine-warning" role="note">Penjelasan ini dibuat dengan bantuan AI dan belum ditinjau oleh ahli ekonomi. Isinya dapat keliru. Bacalah bersama angka dan sumber yang tersedia.</p>}
    {!quarter && <p className="engine-feedback" role="status">Narasi belum dapat diminta karena periode atau metrik yang memenuhi syarat tidak tersedia.</p>}
    {quarter && !request && <button className="engine-button" type="button" disabled={busy} onClick={() => void submit()}>
      {busy ? 'Memeriksa penjelasan…' : 'Lihat penjelasan AI'}</button>}
    {request && !publicText && <div className="engine-public-ai__result" aria-live="polite">
      <p>{labels[request.status] ?? 'Status belum diketahui'}</p>
      {['ready', 'approved'].includes(request.status) && <p>Penjelasan tersimpan belum cocok dengan data yang tampil. Teks tidak ditampilkan.</p>}
      {request.status === 'rejected' && <p>Penjelasan tidak lagi ditampilkan untuk publik.</p>}
      {request.status === 'stale' && <p>Hasil lama disembunyikan karena snapshot data berubah.</p>}
      {['failed', 'unknown'].includes(request.status) && <p>Tidak ada pengiriman ulang otomatis. Perhitungan tetap bisa dibaca.</p>}
      <button className="engine-button" type="button" disabled={busy} onClick={() => void refresh()}>{busy ? 'Memeriksa…' : 'Periksa status tersimpan'}</button>
    </div>}
    {publicText && <div className="engine-public-ai__narrative" aria-live="polite">
      <h4>{expert ? 'Telah ditinjau ahli ekonomi' : 'Belum ditinjau ahli'}</h4><p>{publicText}</p>
      {expert && <><p className="engine-public-ai__status">Ditinjau oleh {expert.expertName} · {expert.reviewedOn}</p>
        <p className="engine-meta">Tinjauan dicatat oleh Admin untuk teks dan data versi ini. Penjelasan AI tetap dapat keliru.</p></>}
      <p className="engine-meta">Periode {request?.period} · Bukan statistik resmi atau pengganti angka sumber.</p>
      <button className="engine-button" type="button" disabled={busy} onClick={() => void refresh()}>{busy ? 'Memeriksa…' : 'Perbarui status tinjauan'}</button>
    </div>}
    {notice && <p className="engine-public-ai__notice" role="status">{notice}</p>}
    {error && <div className="engine-feedback" role="alert"><p>{error}</p>{request && <button className="engine-button" type="button" disabled={busy} onClick={() => void refresh()}>Periksa status sebelum tindakan lain</button>}</div>}
  </article>
}
