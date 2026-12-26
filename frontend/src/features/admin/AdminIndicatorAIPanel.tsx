import { useEffect, useState } from 'react'
import { formatDecimal } from '../indicators/data'
import { names } from '../dashboard/model'
import { OverviewData } from '../dashboard/OverviewData'
import { getIndicatorAIQueue, getIndicatorAIDetail, recordIndicatorAIReview, validIndicatorExpert, IndicatorAIError, type IndicatorAdminItem, type IndicatorReviewInput } from '../dashboard/indicatorAIClient'
import { loadIndicatorReview, saveIndicatorReview, clearIndicatorReview, matchesIndicatorDecision, type IndicatorReviewMarker } from './indicatorReviewState'
import '../dashboard/indicator-ai.css'

function storage() { try { return window.sessionStorage } catch { return undefined } }
function IndicatorReviewForm({ row, disabled, onDecide }: { row: IndicatorAdminItem; disabled: boolean; onDecide: (row: IndicatorAdminItem, decision: 'approved' | 'rejected', expert: IndicatorReviewInput | null, notes: string) => Promise<void> }) {
  const [expertName, setExpertName] = useState(''), [reviewedOn, setReviewedOn] = useState(''), [confirmed, setConfirmed] = useState(false), [notes, setNotes] = useState('')
  return <fieldset disabled={disabled}>
    <legend>Catat tinjauan atau tarik penjelasan</legend>
    {!row.expertReview && <>
      <label>Nama ahli ekonomi (akan tampil publik)<input aria-label={`Nama ahli ekonomi ${row.id}`} maxLength={120} value={expertName} onChange={event => setExpertName(event.target.value)} /></label>
      <label>Tanggal tinjauan ahli<input aria-label={`Tanggal tinjauan ahli ${row.id}`} type="date" value={reviewedOn} onChange={event => setReviewedOn(event.target.value)} /></label>
      <label><input aria-label={`Konfirmasi tinjauan ahli ${row.id}`} type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} /> Saya mencatat tinjauan yang benar-benar diberikan ahli untuk teks dan data ini.</label>
    </>}
    <label>Catatan tinjauan<textarea aria-label={`Catatan tinjauan ${row.id}`} maxLength={500} value={notes} onChange={event => setNotes(event.target.value)} /></label>
    {!row.expertReview && <button type="button" disabled={!confirmed || !expertName.trim() || !reviewedOn} onClick={() => void onDecide(row, 'approved', { expertName: expertName.trim(), reviewedOn, confirmed: confirmed as true }, notes)}>Catat tinjauan ahli indikator</button>}
    <button type="button" onClick={() => void onDecide(row, 'rejected', null, notes)}>Tarik penjelasan indikator dari publik</button>
  </fieldset>
}
export function AdminIndicatorAIPanel({ onUnsettledChange }: { onUnsettledChange?: (value: boolean) => void }) {
  const [initial] = useState(() => loadIndicatorReview(storage()))
  const [pending, setPending] = useState(initial.pending), [storageError, setStorageError] = useState(initial.error)
  const [items, setItems] = useState<IndicatorAdminItem[]>([]), [loadError, setLoadError] = useState('')
  const [error, setError] = useState(''), [notice, setNotice] = useState(''), [busy, setBusy] = useState(false), [reload, setReload] = useState(0)
  const [different, setDifferent] = useState<IndicatorAdminItem | null>(null)
  const locked = pending !== null || !!storageError
  useEffect(() => { onUnsettledChange?.(locked) }, [locked, onUnsettledChange])
  useEffect(() => {
    const controller = new AbortController()
    getIndicatorAIQueue({ signal: controller.signal }).then(rows => { if (!controller.signal.aborted) { setItems(rows); setLoadError('') } })
      .catch(reason => { if (!controller.signal.aborted) setLoadError(reason instanceof Error ? reason.message : 'Antrean indikator belum dapat dibaca.') })
    return () => controller.abort()
  }, [reload])

  function clear(marker: IndicatorReviewMarker) {
    if (!clearIndicatorReview(storage(), marker)) { setStorageError('Keputusan sudah diperiksa, tetapi penanda sesi belum dapat dibersihkan.'); return false }
    setPending(null); setDifferent(null); return true
  }
  async function readDecision(marker: IndicatorReviewMarker) {
    const row = await getIndicatorAIDetail(marker.id)
    if (matchesIndicatorDecision(marker, row)) {
      if (clear(marker)) {
        setError(''); setNotice(`${marker.decision === 'approved' ? 'Tinjauan ahli tercatat' : 'Penarikan penjelasan tercatat'} untuk ${names[marker.indicatorCode]} · ${marker.period}.${row.current ? '' : ' Data terkini sudah berbeda; catatan hanya berlaku untuk versi yang ditinjau.'}`)
        setReload(value => value + 1)
      }
    } else {
      if (row.review && row.requestKey === marker.requestKey && row.indicatorCode === marker.indicatorCode) setDifferent(row)
      setError('Catatan keputusan belum cocok dengan operasi ini. Tidak ada POST ulang. Periksa catatan tersimpan sebelum tindakan lain.')
    }
  }
  async function decide(row: IndicatorAdminItem, decision: 'approved' | 'rejected', expert: IndicatorReviewInput | null, notes: string) {
    if (busy || locked || !row.contentDigest) return
    if (decision === 'approved' && !validIndicatorExpert(expert)) { setError('Lengkapi nama, tanggal, dan konfirmasi tinjauan ahli untuk penjelasan ini.'); return }
    if (decision === 'rejected' && !window.confirm('Tarik penjelasan ini dari publik? Riwayat tinjauan tetap disimpan.')) return
    const marker: IndicatorReviewMarker = { id: row.id, requestKey: row.requestKey, indicatorCode: row.indicatorCode, period: row.period,
      contentDigest: row.contentDigest, resultDigest: row.resultDigest, decision, expertReview: expert }
    if (!saveIndicatorReview(storage(), marker)) { setStorageError('Identitas ahli, tanggal, konfirmasi, atau penyimpanan sesi belum valid. Tinjauan belum dikirim.'); return }
    setPending(marker); setBusy(true); setError(''); setNotice(''); setDifferent(null)
    let sent = false
    try {
      await recordIndicatorAIReview(row.id, row.contentDigest, decision, notes, expert, { onDispatch: () => { sent = true } })
      await readDecision(marker)
    } catch (reason) {
      if (!sent || (reason instanceof IndicatorAIError && [400, 401, 403, 404, 413, 415].includes(reason.status))) clear(marker)
      setError(reason instanceof Error ? reason.message : 'Hasil keputusan belum dapat dipastikan. Periksa catatan, jangan kirim ulang.')
    } finally { setBusy(false) }
  }
  async function recover() {
    if (!pending || busy) return
    setBusy(true); setError('')
    try { await readDecision(pending) } catch (reason) { setError(reason instanceof Error ? reason.message : 'Catatan belum dapat dibaca. Tidak ada pengiriman ulang.') }
    finally { setBusy(false) }
  }
  function checkStorage() {
    const state = loadIndicatorReview(storage())
    setStorageError(state.error); setPending(state.pending)
  }
  return <section className="admin-engine-ai indicator-ai-admin" aria-labelledby="indicator-ai-admin-title">
    <h2 id="indicator-ai-admin-title">Tinjauan ahli — indikator dan rangkuman Indonesia</h2>
    <p>Penjelasan valid sudah dapat dibaca publik dengan disclaimer. Catat tinjauan yang benar-benar diberikan ahli; tindakan ini bukan syarat publikasi awal dan tidak mengubah angka.</p>
    {storageError && <div role="alert"><p>{storageError}</p><button type="button" onClick={checkStorage}>Periksa penyimpanan tinjauan indikator</button></div>}
    {pending && <div role="status"><p>Keputusan untuk {names[pending.indicatorCode]} · {pending.period} belum dipastikan. Jangan mengirim ulang.</p>
      <button type="button" disabled={busy} onClick={() => void recover()}>Periksa keputusan indikator lagi</button>
      {different?.review && <div><p>Catatan tersimpan berbeda: {different.review.decision} · {different.review.reviewedAt}. {different.review.expertReview ? `Ahli: ${different.review.expertReview.expertName}.` : 'Tidak ada metadata ahli pada catatan ini.'}</p>
        <button type="button" disabled={busy} onClick={() => { if (pending && clear(pending)) { setError(''); setNotice('Catatan berbeda sudah dibaca; operasi ini tidak dinyatakan berhasil.'); setReload(value => value + 1) } }}>Akui catatan keputusan yang berbeda</button>
      </div>}
    </div>}
    {notice && <p role="status">{notice}</p>}
    {error && <p role="alert">{error}</p>}
    {loadError && <p role="alert">{loadError}</p>}
    <button type="button" disabled={busy} onClick={() => setReload(value => value + 1)}>Muat ulang tinjauan indikator</button>
    {!loadError && !items.length && <p>Belum ada penjelasan indikator yang siap ditinjau.</p>}
    {items.map(row => <article key={row.id} className="admin-engine-ai__item">
      <h3>{names[row.indicatorCode]} · {row.period}</h3>
      {'value' in row.binding && <p>{formatDecimal(row.binding.value)} {row.binding.unit} · Sumber {row.binding.sourceId} · {row.binding.dataType} · {row.binding.frequency}</p>}
      <p>{row.expertReview ? `Tinjauan dicatat untuk ${row.expertReview.expertName} · ${row.expertReview.reviewedOn}.` : 'Belum ditinjau ahli ekonomi.'}</p>
      {row.overviewContext && <OverviewData context={row.overviewContext}/>}
      {'value' in row.binding && <details><summary>Konteks data dan sumber yang ditinjau</summary><dl>
        <dt>Tanggal observasi</dt><dd>{row.binding.observationDate}</dd><dt>Periode</dt><dd>{row.period}</dd>
        <dt>Tanggal rilis</dt><dd>{row.binding.publicationDate ?? 'Belum tersedia'}</dd><dt>Pengambilan sumber</dt><dd>{row.binding.retrievedAt ?? 'Belum tersedia'}</dd>
      </dl><p>Publikasi sumber bukan verifikasi independen. Tinjauan ini terikat identitas isi dan data yang tersimpan.</p></details>}
      {row.narrative && <div className="indicator-ai__text"><h4>Ringkasan</h4><p>{row.narrative.summary}</p><h4>Arti angka</h4><p>{row.narrative.meaning}</p><h4>Potensi dampak</h4><p>{row.narrative.impact}</p><h4>Batas kesimpulan</h4><p>{row.narrative.limitations}</p></div>}
      <IndicatorReviewForm key={`${row.id}:${row.contentDigest}`} row={row} disabled={busy || locked} onDecide={decide}/>
    </article>)}
  </section>
}
