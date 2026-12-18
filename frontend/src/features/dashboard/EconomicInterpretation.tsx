import { useEffect, useState } from 'react'
import { useInterpretation } from './hooks'

function classificationBadge(classification: string): string {
  switch (classification) {
    case 'positive': return 'positif'
    case 'negative': return 'negatif'
    case 'neutral': return 'netral'
    case 'caution': return 'waspada'
    case 'data-belum-cukup': return 'data-belum-cukup'
    default: return 'tidak-diketahui'
  }
}

function classificationLabel(label: string | null | undefined): string {
  return label ?? 'Tidak diketahui'
}

export default function EconomicInterpretation({ code, year }: { code: string; year: string }) {
  const { data, loading, error, retry } = useInterpretation(code, year)
  const [retryCount, setRetryCount] = useState(0)

  useEffect(() => {
    if (error && retryCount < 3) {
      // no-op: retry triggered manually via button
    }
  }, [error, retryCount])

  if (loading) {
    return <section className="dash-ink dash-interpretation" aria-label="Interpretasi kondisi ekonomi">
      <div className="dash-container">
        <div className="dash-eyebrow"><span>03 / DERET WAKTU</span><span>INTERPRETASI KONDISI EKONOMI</span></div>
        <p className="dash-kicker">MEMUAT INTERPRETASI…</p>
        <p>Menunggu data dari API DEKSI.</p>
      </div>
    </section>
  }

  if (error || !data) {
    return <section className="dash-ink dash-interpretation" aria-label="Interpretasi kondisi ekonomi">
      <div className="dash-container">
        <div className="dash-eyebrow"><span>03 / DERET WAKTU</span><span>INTERPRETASI KONDISI EKONOMI</span></div>
        <p className="dash-kicker">INTERPRETASI TIDAK TERSEDIA</p>
        <p>{error ?? 'Data interpretasi tidak dapat dimuat.'}</p>
        <button type="button" className="dash-text-button" onClick={() => { setRetryCount(c => c + 1); retry() }}>Coba lagi</button>
      </div>
    </section>
  }

  if (!data.available) {
    return <section className="dash-ink dash-interpretation" aria-label="Interpretasi kondisi ekonomi">
      <div className="dash-container">
        <div className="dash-eyebrow"><span>03 / DERET WAKTU</span><span>INTERPRETASI KONDISI EKONOMI</span></div>
        <p className="dash-kicker">DATA TIDAK CUKUP</p>
        <p>{data.message ?? `Data ${data.indicatorName ?? code} belum mencukupi untuk interpretasi.`}</p>
      </div>
    </section>
  }

  return (
    <section className="dash-ink dash-interpretation" aria-label="Interpretasi kondisi ekonomi">
      <div className="dash-container">
        <div className="dash-eyebrow"><span>03 / DERET WAKTU</span><span>INTERPRETASI KONDISI EKONOMI</span></div>
        <div className="dash-interpretation-card">
          <h2 className="dash-section-title">Interpretasi Kondisi Ekonomi</h2>
          <div className="dash-interpretation-status">
            <span className={`dash-chip dash-interpretation-chip-${classificationBadge(data.classification)}`}>
              {classificationLabel(data.classificationLabel)}
            </span>
          </div>
          <p className="dash-interpretation-narrative">{data.narrative}</p>
          <div className="dash-interpretation-details">
            <div className="dash-interpretation-detail">
              <p className="dash-kicker">NILAI TERBARU</p>
              <strong>{data.latestValue ?? 'Belum tersedia'} {data.unit ?? ''}</strong>
              <p className="dash-interpretation-detail-period">{data.latestPeriod ?? 'Periode belum tersedia'}</p>
            </div>
            {data.qoqChange && <div className="dash-interpretation-detail">
              <p className="dash-kicker">PERUBAHAN QoQ</p>
              <strong>{data.qoqChange.startsWith('-') ? data.qoqChange : '+' + data.qoqChange} {data.unit ?? ''}</strong>
              <p className="dash-interpretation-detail-period">vs {data.previousPeriod ?? 'periode sebelumnya'}</p>
            </div>}
            {data.yoyChange && <div className="dash-interpretation-detail">
              <p className="dash-kicker">PERUBAHAN YoY</p>
              <strong>{data.yoyChange.startsWith('-') ? data.yoyChange : '+' + data.yoyChange} {data.unit ?? ''}</strong>
              <p className="dash-interpretation-detail-period">vs {data.yoyPeriod ?? 'periode tahun lalu'}</p>
            </div>}
            <div className="dash-interpretation-detail">
              <p className="dash-kicker">ARAH TREN</p>
              <strong>{data.trendLabel}</strong>
            </div>
          </div>
          <p className="dash-interpretation-note">
            Angka dan klasifikasi dihasilkan dari observasi terbaru yang dipublikasikan dan direview. Tidak ada narasi AI atau angka pengganti.
          </p>
        </div>
      </div>
    </section>
  )
}
