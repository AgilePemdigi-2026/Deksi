import type { PublicEngineAIReview } from '../dashboard/publicEngineAIClient'
import { decimalPattern, safeExternalUrl } from '../indicators/data'

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}
function text(value: unknown, fallback = 'Tidak tersedia'): string {
  return typeof value === 'string' && value.trim() ? value : fallback
}
function numberText(value: unknown): string {
  return typeof value === 'string' && decimalPattern.test(value) ? value : 'Tidak tersedia'
}
function sourceUrl(value: unknown): string | null {
  return typeof value === 'string' ? safeExternalUrl(value) : null
}
function raw(value: unknown): string {
  try { return JSON.stringify(value, null, 2) ?? 'Tidak tersedia' } catch { return 'Konten tidak dapat ditampilkan.' }
}
const names: Record<string, string> = { pmtb_nominal: 'PMTB nominal', pdb_nominal: 'PDB nominal', konsumsi_rumah_tangga: 'Konsumsi rumah tangga nominal' }

export function EngineReviewContent({ item }: { item: PublicEngineAIReview }) {
  const snapshot = record(item.snapshot), metrics = record(snapshot.availableMetrics), narrative = record(item.narrative)
  return <>
    <section aria-label="Snapshot angka"><h4>Snapshot perhitungan</h4>
      <p>Periode tersimpan: <strong>{text(snapshot.period)}</strong> · Tanggal observasi: {text(snapshot.observationDate)}</p>
      <p>Hasil turunan DEKSI, bukan statistik resmi baru dari BPS. Tampilan ini tidak menghitung ulang angka.</p>
      {Object.keys(metrics).length === 0 && <p>Snapshot tidak memuat metrik yang dapat ditampilkan. Periksa detail teknis.</p>}
      {Object.entries(metrics).map(([id, value]) => {
        const metric = record(value), inputs = record(metric.inputs)
        return <div className="admin-engine-ai__metric" key={id}>
          <h5>{text(metric.name, id)}</h5>
          <p className="admin-engine-ai__value">{metric.available === true ? `${numberText(metric.value)} ${text(metric.unit, '')}` : 'Tidak tersedia'}</p>
          <dl><div><dt>Periode</dt><dd>{text(metric.period)}</dd></div>
            <div><dt>Rumus tersimpan</dt><dd><code>{text(metric.formula)}</code></dd></div>
            <div><dt>Basis harga</dt><dd>{metric.priceBasis === 'current_prices' ? 'Harga berlaku' : text(metric.priceBasis)}</dd></div>
            <div><dt>Catatan hasil</dt><dd>{text(metric.note)}</dd></div>
            <div><dt>Revisi</dt><dd>{text(metric.revisionNote, 'Status revisi belum diketahui.')}</dd></div></dl>
          <h5>Input dan sumber tersimpan</h5>
          {Object.entries(inputs).map(([code, value]) => {
            const input = record(value), trace = record(input.trace), source = record(trace.source), rawFile = record(trace.rawFile)
            const href = sourceUrl(rawFile.sourceUrl) ?? sourceUrl(source.primaryUrl)
            return <div className="admin-engine-ai__input" key={code}>
              <strong>{names[code] ?? code}</strong>: {numberText(input.value)} {text(input.unit, '')}
              <dl><div><dt>Periode input</dt><dd>{text(input.period)} · {text(input.observationDate)}</dd></div>
                <div><dt>Sumber</dt><dd>{text(source.sourceName, text(input.sourceId))} · {text(source.institution)}</dd></div>
                <div><dt>Dokumen / metadata sumber</dt><dd>{text(rawFile.documentName)}{href && <> · <a href={href} target="_blank" rel="noopener noreferrer">Buka sumber</a></>}. URL sumber bukan bukti verifikasi angka.</dd></div>
                <div><dt>Tanggal rilis</dt><dd>{text(input.publicationDate)}</dd></div>
                <div><dt>Bukti input</dt><dd>{text(input.bindingStatus)} · integritas: {text(input.evidenceStatus)}</dd></div>
                <div><dt>Berkas RAW</dt><dd>{text(rawFile.documentName)}</dd></div></dl>
            </div>
          })}
        </div>
      })}
    </section>
    <section aria-label="Narasi yang dihasilkan"><h4>Penjelasan AI</h4>
      {([['summary','Ringkasan'],['meaning','Makna'],['comparison','Perbandingan'],['limitations','Batas Kesimpulan']] as const).map(([key,label]) =>
        <div className="admin-engine-ai__narrative" key={key}><h5>{label}</h5><p>{text(narrative[key], key === 'comparison' ? 'Tidak ada perbandingan yang disediakan.' : 'Tidak tersedia dalam narasi tersimpan.')}</p></div>)}
    </section>
    <details className="admin-engine-ai__snapshot"><summary>Detail teknis dan snapshot asli</summary>
      <p className="admin-engine-ai__digest"><strong>ID request:</strong> {item.id}<br/><strong>Digest hasil:</strong> {item.resultDigest}<br/><strong>Digest konten review:</strong> {item.contentDigest}</p>
      <h5>Snapshot</h5><pre className="admin-engine-ai__detail">{raw(item.snapshot)}</pre>
      <h5>Narasi asli</h5><pre className="admin-engine-ai__detail">{raw(item.narrative)}</pre>
    </details>
  </>
}
