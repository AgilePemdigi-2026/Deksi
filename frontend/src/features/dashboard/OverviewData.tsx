import { formatDecimal } from '../indicators/data'
import type { OverviewContext } from './indicatorAIClient'

export function OverviewData({ context }: { context: OverviewContext }) {
  return <details className="indicator-overview-data"><summary>Data dan periode yang digunakan</summary>
    <p>Data terbaru yang tersimpan, bukan seluruh kondisi hari ini. Setiap indikator memiliki satuan dan periode sendiri; nilainya tidak dijumlahkan.</p>
    <h4>Indikator dashboard</h4><ul>{context.entries.map(row => <li key={row.code}>
      <strong>{row.name}</strong>: {row.available ? <>{formatDecimal(row.value)} {row.unit} · {row.period} · {row.sourceId}</> : <>Belum layak dipakai: {row.reason}</>}
    </li>)}</ul>
    <h4>Perhitungan Economic Engine</h4><ul>{context.metrics.map(row => <li key={row.id}>
      <strong>{row.name}</strong>: {row.available ? <>{formatDecimal(row.value)} {row.unit} · {row.period} · perhitungan DEKSI</> : <>Belum memenuhi syarat: {row.reason}</>}
    </li>)}</ul>
    <p>Data yang belum layak tidak dianggap nol. Sumber dan checksum bukan verifikasi independen; detail tiap angka tetap dapat ditelusuri melalui kartu dan Economic Engine.</p>
  </details>
}
