import { useEffect, useRef, useState } from 'react'
import { createOverviewRequest, getOverviewContext, getOverviewRequest, matchesOverview, type OverviewContext, type OverviewResult } from './indicatorAIClient'
import { OverviewData } from './OverviewData'
import './indicator-ai.css'

const statuses: Record<OverviewResult['status'], string> = {
  queued:'Rangkuman menunggu antrean AI.', running:'Rangkuman sedang dibuat.', ready:'Rangkuman tersedia.', approved:'Rangkuman tersedia.',
  failed:'Rangkuman belum berhasil dibuat. Tidak dikirim ulang otomatis.', unknown:'Hasil proses belum pasti; jangan membuat permintaan ulang.',
  rejected:'Rangkuman ditarik dari publik.', stale:'Data berubah. Rangkuman lama disembunyikan.',
}
export function IndonesiaOverview() {
  const [open,setOpen]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const [context,setContext]=useState<OverviewContext|null>(null),[result,setResult]=useState<OverviewResult|null>(null),[dispatched,setDispatched]=useState(false)
  const active=useRef<AbortController|null>(null),key=useRef<string|null>(null),alive=useRef(true)
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;active.current?.abort()}},[])
  const matched=result!==null&&context!==null&&matchesOverview(result,context.binding)
  const narrative=matched&&(result.status==='ready'||result.status==='approved')?result.narrative:null
  const expert=narrative?result?.expertReview:null
  const unresolved=dispatched&&(!result||['queued','running','unknown'].includes(result.status))
  async function explain() {
    if(busy||active.current)return
    const controller=new AbortController();active.current=controller;setBusy(true);setOpen(true);setError('')
    try {
      const options={signal:controller.signal,onDispatch:()=>setDispatched(true)}
      let bound=context,next:OverviewResult
      if(result||dispatched) {
        if(!key.current)throw Error('Identitas permintaan belum tersedia. Jangan mengirim ulang.')
        next=await getOverviewRequest(key.current,options)
      }else{
        bound=await getOverviewContext(options)
        if(controller.signal.aborted||!alive.current)return
        setContext(bound)
        if(!bound.available){setError('Belum ada data yang memenuhi syarat untuk rangkuman AI. Data yang belum tersedia bukan nol.');return}
        if(!key.current)key.current=crypto.randomUUID()
        next=await createOverviewRequest(bound.binding,key.current,options)
      }
      if(controller.signal.aborted||!alive.current)return
      if(!bound||!matchesOverview(next,bound.binding))throw Error('Hasil berbeda dari kumpulan data yang dipilih. Teks tidak ditampilkan.')
      key.current=next.requestKey;setResult(next)
    }catch(reason){if(!controller.signal.aborted&&alive.current)setError(reason instanceof Error?reason.message:'Rangkuman belum dapat diperiksa.')}
    finally{if(alive.current&&active.current===controller){active.current=null;setBusy(false)}}
  }
  async function refreshData() {
    if(busy||active.current||unresolved)return
    const controller=new AbortController();active.current=controller;setBusy(true);setError('')
    try{
      const next=await getOverviewContext({signal:controller.signal})
      if(controller.signal.aborted||!alive.current)return
      if(context?.binding.selectionDigest!==next.binding.selectionDigest){setResult(null);setDispatched(false);key.current=null}
      setContext(next)
    }catch(reason){if(!controller.signal.aborted&&alive.current)setError(reason instanceof Error?reason.message:'Data belum dapat diperbarui.')}
    finally{if(alive.current&&active.current===controller){active.current=null;setBusy(false)}}
  }
  function close(){active.current?.abort();active.current=null;setBusy(false);setOpen(false)}
  return <section className="indicator-ai indicator-overview" id="indonesia-overview" aria-labelledby="indonesia-overview-title">
    <h3 id="indonesia-overview-title">Penjelasan ekonomi Indonesia</h3>
    <p>Gabungkan gambaran kegiatan ekonomi, harga, anggaran, investasi, suku bunga, dan pekerjaan dalam bahasa sederhana.</p>
    <p className="indicator-ai__note">Memakai data publik terbaru yang tersimpan dari semua kategori, bukan hanya filter kartu. Periode tiap data bisa berbeda. Ini gambaran terbatas, bukan penilaian lengkap ekonomi hari ini.</p>
    <button type="button" className="dash-text-button" aria-expanded={open} aria-controls="indonesia-overview-result" disabled={busy} onClick={()=>void explain()}>{busy?'Memeriksa rangkuman…':'Jelaskan ekonomi Indonesia'}</button>
    {open&&<div id="indonesia-overview-result" className="indicator-ai__panel" aria-busy={busy}>
      <button type="button" className="dash-text-button" onClick={close}>Tutup rangkuman</button>
      <p className="indicator-ai__note">{expert?'Tinjauan ahli hanya berlaku untuk teks dan kumpulan data versi ini.':'Penjelasan dibuat dengan AI dan belum ditinjau ahli ekonomi. Isinya dapat keliru.'}</p>
      {busy&&<p role="status">Memeriksa kumpulan data dan rangkuman tersimpan…</p>}
      {error&&<p role="alert">{error}</p>}{result&&<p role="status">{statuses[result.status]}</p>}
      {context&&<OverviewData context={context}/>}
      {narrative&&<div className="indicator-ai__text"><h4>Gambaran singkat</h4><p>{narrative.summary}</p><h4>Hubungan antarindikator</h4><p>{narrative.meaning}</p>
        <h4>Potensi pengaruh bagi masyarakat dan usaha</h4><p className="indicator-ai__note">Kemungkinan umum, bukan bukti bahwa satu angka menyebabkan kondisi lainnya.</p><p>{narrative.impact}</p>
        <h4>Batas kesimpulan</h4><p>{narrative.limitations}</p>{expert&&<p>Ditinjau oleh {expert.expertName} · {expert.reviewedOn}. Dicatat Admin; penjelasan AI tetap dapat keliru.</p>}
      </div>}
      {(result||dispatched)&&<button type="button" className="dash-text-button" disabled={busy} onClick={()=>void explain()}>Periksa status rangkuman</button>}
      <button type="button" className="dash-text-button" disabled={busy||unresolved} onClick={()=>void refreshData()}>Muat ulang data rangkuman</button>
      {!result&&!dispatched&&context?.available&&<button type="button" className="dash-text-button" disabled={busy} onClick={()=>void explain()}>Buat atau baca rangkuman data ini</button>}
    </div>}
  </section>
}
