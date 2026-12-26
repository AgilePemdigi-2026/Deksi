import { useEffect, useRef, useState } from 'react'
import type { DashboardCard } from './client'
import { formatDecimal } from '../indicators/data'
import { createIndicatorAIRequest, getIndicatorAIRequest, indicatorBinding, matchesIndicatorCard, type IndicatorAIResult } from './indicatorAIClient'
import './indicator-ai.css'

const labels: Record<IndicatorAIResult['status'], string> = {
  queued: 'Menunggu antrean AI.', running: 'Penjelasan sedang dibuat.', ready: 'Penjelasan tersedia.', approved: 'Penjelasan tersedia.',
  failed: 'Penjelasan belum berhasil dibuat. Tidak dikirim ulang otomatis.', unknown: 'Hasil proses belum pasti. Jangan membuat permintaan ulang.',
  rejected: 'Penjelasan ditarik dari publik.', stale: 'Data berubah. Penjelasan lama tidak ditampilkan.',
}
export function IndicatorAIExplanation({ card }: { card: DashboardCard }) {
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false)
  const [result, setResult] = useState<IndicatorAIResult | null>(null), [error, setError] = useState('')
  const [dispatched, setDispatched] = useState(false)
  const key = useRef<string | null>(null), active = useRef<AbortController | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false; active.current?.abort() } }, [])
  let eligible = false
  try { indicatorBinding(card); eligible = true } catch { /* Missing data is not a zero or an excuse to send a request. */ }
  const panelId = `indicator-ai-${card.id}`
  const matched = result !== null && matchesIndicatorCard(result, card)
  const narrative = matched && (result.status === 'ready' || result.status === 'approved') ? result.narrative : null
  const expert = narrative ? result?.expertReview : null

  async function check() {
    if (busy || active.current || !eligible) return
    setOpen(true); setBusy(true); setError('')
    const controller = new AbortController(); active.current = controller
    try {
      const options = { signal: controller.signal, onDispatch: () => { setDispatched(true) } }
      if (!key.current) key.current = crypto.randomUUID()
      const next = result ? await getIndicatorAIRequest(result.requestKey, options)
        : dispatched ? await getIndicatorAIRequest(key.current, options)
          : await createIndicatorAIRequest(card, key.current, options)
      if (controller.signal.aborted || !alive.current) return
      if (!matchesIndicatorCard(next, card)) {
        setResult(null); setError('Konteks hasil berbeda dari kartu ini. Teks disembunyikan; muat ulang data.')
      } else {
        key.current = next.requestKey
        setResult(next)
      }
    } catch (reason) {
      if (!controller.signal.aborted && alive.current) setError(reason instanceof Error ? reason.message : 'Penjelasan belum dapat dibaca.')
    } finally {
      if (alive.current && active.current === controller) { active.current = null; setBusy(false) }
    }
  }
  function close() { active.current?.abort(); active.current = null; setBusy(false); setOpen(false) }

  return <section className="indicator-ai" aria-label={`Penjelasan AI ${card.name}`}>
    <button type="button" className="dash-text-button" disabled={!eligible || busy} aria-expanded={open} aria-controls={panelId} onClick={() => void check()}>
      {busy ? 'Memeriksa penjelasan…' : 'Penjelasan AI sederhana'}
    </button>
    {!eligible && <p className="indicator-ai__note">Penjelasan belum tersedia karena data kartu belum lengkap.</p>}
    {open && <div id={panelId} className="indicator-ai__panel" aria-busy={busy}>
      <div className="indicator-ai__heading"><h4>Penjelasan {card.name}</h4><button type="button" className="dash-text-button" onClick={close} aria-label={`Tutup penjelasan ${card.name}`}>Tutup</button></div>
      <p className="indicator-ai__facts">{formatDecimal(card.value)} {card.unit} · {card.period} · {card.source ?? 'Sumber belum tersedia'}</p>
      <p className="indicator-ai__note">{expert ? 'Tinjauan ahli hanya berlaku untuk teks dan data versi ini.' : 'Penjelasan dibuat dengan AI dan belum ditinjau ahli ekonomi. Isinya dapat keliru.'}</p>
      {busy && <p role="status">Memeriksa penjelasan untuk angka dan periode yang dipilih…</p>}
      {error && <p role="alert">{error}</p>}
      {result && <p role="status">{labels[result.status]}</p>}
      {narrative && <div className="indicator-ai__text">
        <h5>Ringkasan</h5><p>{narrative.summary}</p>
        <h5>Apa arti angka ini?</h5><p>{narrative.meaning}</p>
        <h5>Potensi dampak bagi Indonesia</h5><p className="indicator-ai__note">Kemungkinan umum, bukan bukti bahwa dampak tersebut sudah terjadi.</p><p>{narrative.impact}</p>
        <h5>Yang belum bisa disimpulkan</h5><p>{narrative.limitations}</p>
        {expert && <p className="indicator-ai__note">Ditinjau oleh {expert.expertName} · {expert.reviewedOn}. Tinjauan dicatat Admin; penjelasan AI tetap dapat keliru.</p>}
      </div>}
      <button type="button" className="dash-text-button" disabled={busy} onClick={() => void check()}>{narrative ? 'Perbarui status tinjauan' : result || dispatched ? 'Periksa status tersimpan' : 'Coba meminta penjelasan'}</button>
    </div>}
  </section>
}
