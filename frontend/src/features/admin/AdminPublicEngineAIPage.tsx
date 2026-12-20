import { useEffect, useRef, useState } from 'react'
import { EngineReviewSubmissionError, fetchPublicEngineAIReview, fetchPublicEngineAIReviews, submitPublicEngineAIReview, validExpertReviewInput, type PublicEngineAIReview, type EngineReviewDecision, type ExpertReviewInput } from '../dashboard/publicEngineAIClient'
import { clearPendingReview, loadPendingReview, matchesStoredDecision, savePendingReview, type PendingEngineReview } from './engineReviewState'
import { EngineReviewContent } from './EngineReviewContent'
import '../dashboard/public-engine-ai.css'

export function AdminPublicEngineAIPage({ onUnsettledChange }: { onUnsettledChange?: (unsettled: boolean) => void }) {
  const [items, setItems] = useState<PublicEngineAIReview[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [notes, setNotes] = useState<Record<number, string>>({})
  const [experts, setExperts] = useState<Record<number, { expertName: string; reviewedOn: string; confirmed: boolean }>>({})
  const [reload, setReload] = useState(0)
  const [recovery, setRecovery] = useState<{pending: PendingEngineReview | null; error: string}>(() => {
    try { return { pending: loadPendingReview(window.sessionStorage), error: '' } }
    catch (error) { return { pending: null, error: error instanceof Error ? error.message : 'Penyimpanan sesi tidak tersedia.' } }
  })
  const lock = useRef(false), mounted = useRef(true)
  const blocked = busyId !== null || recovery.pending !== null || Boolean(recovery.error)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { onUnsettledChange?.(blocked) }, [blocked, onUnsettledChange])
  useEffect(() => () => onUnsettledChange?.(false), [onUnsettledChange])
  useEffect(() => {
    if (!blocked) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [blocked])

  useEffect(() => {
    let active = true
    setLoading(true)
    fetchPublicEngineAIReviews().then(result => { if (active) setItems(result) })
      .catch(reason => { if (active) { setItems([]); setError(reason instanceof Error ? reason.message : 'Daftar review gagal dimuat.') } })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [reload])

  function clear(marker: PendingEngineReview) {
    clearPendingReview(window.sessionStorage, marker)
    if (mounted.current) setRecovery({pending:null,error:''})
  }

  async function readDecision(marker: PendingEngineReview): Promise<boolean> {
    const row = await fetchPublicEngineAIReview(marker.id)
    if (!mounted.current) return false
    if (matchesStoredDecision(marker, row)) {
      clear(marker)
      setError('')
      const action = marker.decision === 'approved'
        ? marker.expertReview ? 'Tinjauan ahli tercatat' : 'Keputusan Admin historis tercatat (bukan bukti tinjauan ahli ekonomi)'
        : 'Penarikan penjelasan tercatat'
      setNotice(`${action} untuk ${marker.period}.${row.current ? '' : ' Data terkini berbeda; catatan ini hanya berlaku untuk versi yang ditinjau.'}`)
      setReload(value => value + 1)
      return true
    }
    if (row.contentDigest === marker.contentDigest && row.resultDigest === marker.resultDigest && row.review &&
        row.review.contentDigest === marker.contentDigest && row.review.resultDigest === marker.resultDigest) {
      clear(marker)
      setError('Keputusan atau identitas ahli yang tersimpan berbeda dari pengiriman ini. Tidak ada pengiriman ulang.')
      setReload(value => value + 1)
      return true
    }
    setError('Keputusan untuk konten ini belum dapat dipastikan. Tidak ada pengiriman ulang otomatis. Periksa keputusan lagi; daftar kosong atau status belum direview bukan bukti operasi sebelumnya selesai.')
    return false
  }

  async function recover() {
    if (lock.current || !recovery.pending) return
    lock.current = true; setBusyId(recovery.pending.id)
    try { await readDecision(recovery.pending) }
    catch (reason) { if (mounted.current) setError(reason instanceof Error ? reason.message : 'Keputusan belum dapat diperiksa.') }
    finally { lock.current = false; if (mounted.current) setBusyId(null) }
  }

  async function decide(item: PublicEngineAIReview, decision: EngineReviewDecision) {
    if (lock.current || blocked) return
    let expertReview: ExpertReviewInput | null = null
    if (decision === 'approved') {
      const fields = experts[item.id]
      const candidate = fields && { ...fields, expertName: fields.expertName.trim() }
      if (!validExpertReviewInput(candidate)) {
        setError('Isi nama ekonom, tanggal tinjauan, dan konfirmasi bahwa hasil tinjauan sudah diterima.'); return
      }
      expertReview = candidate
    }
    if (decision === 'rejected' && !window.confirm('Tarik penjelasan ini dari publik? Riwayat dan hasil tinjauan sebelumnya tetap disimpan.')) return
    lock.current = true
    setBusyId(item.id); setError(''); setNotice('')
    const marker: PendingEngineReview = {id:item.id,period:item.period,contentDigest:item.contentDigest,resultDigest:item.resultDigest,decision,
      ...(expertReview ? { expertReview } : {})}
    try {
      savePendingReview(window.sessionStorage, marker)
      setRecovery({pending:marker,error:''})
    } catch (reason) {
      setRecovery({pending:null,error:reason instanceof Error ? reason.message : 'Pengiriman diblokir karena penanda sesi tidak dapat disimpan.'})
      lock.current = false; setBusyId(null); return
    }
    try {
      await submitPublicEngineAIReview(item, decision, notes[item.id] ?? '', fetch, undefined, undefined, expertReview)
      await readDecision(marker)
    } catch (reason) {
      if (!mounted.current) return
      const message = reason instanceof Error ? reason.message : 'Review tidak dapat dipastikan.'
      try {
        const confirmed = await readDecision(marker)
        if (!confirmed && reason instanceof EngineReviewSubmissionError && reason.definiteFailure) {
          clear(marker); setError(message); setReload(value => value + 1)
        }
      } catch {
        if (!mounted.current) return
        if (reason instanceof EngineReviewSubmissionError && reason.definiteFailure) {
          try { clear(marker) } catch { /* Retain the recovery marker if its removal fails. */ }
        }
        setError(`${message} Periksa keputusan tersimpan sebelum mengirim ulang.`)
      }
    } finally { lock.current = false; if (mounted.current) setBusyId(null) }
  }

  function restoreStorage() {
    try { setRecovery({pending:loadPendingReview(window.sessionStorage),error:''}) }
    catch (error) { setError(error instanceof Error ? error.message : 'Penyimpanan sesi belum pulih.') }
  }

  return <section className="admin-engine-ai" aria-labelledby="admin-engine-ai-title">
    <header><p className="admin-analysis__eyebrow">TINJAUAN AHLI EKONOMI</p><h2 id="admin-engine-ai-title">Penjelasan Economic Engine</h2>
      <p>Penjelasan yang lolos pemeriksaan sistem sudah dapat dibaca publik dengan disclaimer. Admin mencatat tinjauan ekonom, bukan menyetujui publikasi awal.</p></header>

    {loading && <p role="status">Memuat penjelasan dan status tinjauan…</p>}
    {error && <div className="admin-engine-ai__error" role="alert"><p>{error}</p><button type="button" disabled={blocked} onClick={() => {setError('');setReload(value => value + 1)}}>Muat ulang daftar</button></div>}
    {recovery.error && <div className="admin-engine-ai__error" role="alert"><p>{recovery.error}</p><button type="button" onClick={restoreStorage}>Periksa penyimpanan sesi</button></div>}
    {recovery.pending && <div className="admin-engine-ai__error" role="status"><p>Menunggu kepastian keputusan #{recovery.pending.id} · {recovery.pending.period}. Pengiriman lain diblokir agar keputusan tidak terkirim ulang.</p>
      <button type="button" disabled={busyId !== null} onClick={() => void recover()}>{busyId !== null ? 'Memeriksa…' : 'Periksa keputusan lagi'}</button></div>}
    {notice && <p role="status">{notice}</p>}
    {!loading && !error && items.length === 0 && <p role="status">Tidak ada penjelasan yang sesuai data terkini untuk ditinjau.</p>}
    {!loading && items.map(item => <article className="admin-engine-ai__panel" key={item.id} aria-labelledby={`engine-ai-${item.id}`}>
      <header><p className="admin-analysis__eyebrow">PERIODE · {item.period}</p><h3 id={`engine-ai-${item.id}`}>Narasi Economic Engine</h3></header>
      <EngineReviewContent item={item} />
      {item.expertReview ? <p className="engine-warning">Telah ditinjau ahli ekonomi: {item.expertReview.expertName} · {item.expertReview.reviewedOn}. Identitas ini dicatat oleh Admin.</p>
        : <fieldset className="admin-engine-ai__controls" disabled={blocked}>
          <legend>Catat hasil tinjauan ekonom</legend>
          <label htmlFor={`engine-ai-expert-${item.id}`}>Nama ekonom (ditampilkan ke publik)</label>
          <input id={`engine-ai-expert-${item.id}`} type="text" maxLength={120} value={experts[item.id]?.expertName ?? ''}
            onChange={event => setExperts(value => ({ ...value, [item.id]: { ...(value[item.id] ?? { expertName: '', reviewedOn: '', confirmed: false }), expertName: event.target.value } }))} />
          <label htmlFor={`engine-ai-review-date-${item.id}`}>Tanggal ahli meninjau penjelasan</label>
          <input id={`engine-ai-review-date-${item.id}`} type="date" value={experts[item.id]?.reviewedOn ?? ''}
            onChange={event => setExperts(value => ({ ...value, [item.id]: { ...(value[item.id] ?? { expertName: '', reviewedOn: '', confirmed: false }), reviewedOn: event.target.value } }))} />
          <label htmlFor={`engine-ai-reviewed-${item.id}`}><input id={`engine-ai-reviewed-${item.id}`} type="checkbox" checked={experts[item.id]?.confirmed ?? false}
            onChange={event => setExperts(value => ({ ...value, [item.id]: { ...(value[item.id] ?? { expertName: '', reviewedOn: '', confirmed: false }), confirmed: event.target.checked } }))} /> Saya sudah menerima hasil tinjauan ekonom ini dan identitasnya boleh ditampilkan ke publik.</label>
        </fieldset>}
      <details className="admin-engine-ai__snapshot"><summary>Catatan review (opsional)</summary>
        <label htmlFor={`engine-ai-notes-${item.id}`}>Catatan (maksimum 500 karakter)</label>
        <textarea id={`engine-ai-notes-${item.id}`} disabled={blocked} maxLength={500} value={notes[item.id] ?? ''}
          onChange={event => setNotes(value => ({ ...value, [item.id]: event.target.value }))} /></details>
      <div className="admin-engine-ai__actions">
        {!item.expertReview && <button type="button" disabled={blocked} onClick={() => void decide(item, 'approved')}>{busyId === item.id ? 'Memeriksa…' : 'Catat tinjauan ahli'}</button>}
        <button type="button" disabled={blocked} onClick={() => void decide(item, 'rejected')}>{busyId === item.id ? 'Memeriksa…' : 'Tarik penjelasan dari publik'}</button>
      </div>
    </article>)}
  </section>
}
