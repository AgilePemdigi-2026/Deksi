import assert from 'node:assert/strict'
import test, { after } from 'node:test'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
const vite=await createServer({configFile:false,plugins:[react()],cacheDir:'.artifacts/overview-unit',server:{middlewareMode:true,hmr:false,ws:false},appType:'custom'})
after(()=>vite.close())
const api=await vite.ssrLoadModule('/src/features/dashboard/indicatorAIClient.ts')
const {IndonesiaOverview}=await vite.ssrLoadModule('/src/features/dashboard/IndonesiaOverview.tsx')
const {OverviewData}=await vite.ssrLoadModule('/src/features/dashboard/OverviewData.tsx')
const codes=['pdb','inflasi','fiskal','investasi','birate','tpt'], hash='a'.repeat(64), key='00000000-0000-4000-8000-000000000001'
const context={available:true,binding:{period:'Data publik terbaru (periode beragam)',selectionDigest:hash},
 entries:codes.map((code,i)=>({code,name:'SYNTHETIC '+code,available:true,value:i===0?'0':'5',unit:'%',period:i===0?'Q1 2025':'Maret 2025',sourceId:'BPS',reason:null})),
 metrics:['pmtb_share','household_consumption_share','goods_trade_balance','goods_export_import_ratio'].map((id,i)=>({id,name:id,available:i<2,value:i<2?'30':null,unit:i<2?'%':null,period:i<2?'Q1 2025':null,reason:i<2?null:'Belum memenuhi syarat.'}))}
const narrative={summary:'Gambaran dari data yang tersedia.',meaning:'Tiap indikator mengukur hal berbeda.',impact:'Dampak dapat berbeda bagi rumah tangga dan usaha.',limitations:'Periode berbeda dan bukan bukti penyebab.',factRefs:['facts.current']}
const result={requestKey:key,indicatorCode:'overview',binding:context.binding,period:context.binding.period,inputDigest:hash,resultDigest:hash,contentDigest:hash,status:'ready',narrative,expertReview:null}
const reply=body=>new Response(JSON.stringify(body),{headers:{'Content-Type':'application/json'}})

test('overview mount is click-only and declares scope, period limits and uncertainty',()=>{
 const html=renderToStaticMarkup(createElement(IndonesiaOverview))
 assert.match(html,/Penjelasan ekonomi Indonesia/);assert.match(html,/periode/i);assert.match(html,/bukan/i)
 assert.doesNotMatch(html,/Gambaran dari data yang tersedia/)
})
test('context read is GET only, all six entries and four method states are explicit; zero stays zero',async()=>{
 const calls=[];const actual=await api.getOverviewContext({fetcher:async(p,i)=>{calls.push({p,i});return reply(context)}})
 assert.equal(calls.length,1);assert.equal(calls[0].p,'/api/public-indicator-ai/overview/');assert(!calls[0].i.method||calls[0].i.method==='GET')
 assert.equal(actual.entries[0].value,'0');assert.equal(actual.metrics[2].available,false)
 const html=renderToStaticMarkup(createElement(OverviewData,{context:actual}));assert.match(html,/Belum memenuhi syarat/);assert.doesNotMatch(html,/>null</)
})
test('one explicit overview request posts only server binding, uses anonymous CSRF and refreshes read-only',async()=>{
 const calls=[],fetcher=async(p,i)=>{calls.push({p,i});return reply(p==='/api/auth/csrf/'?{csrfToken:'synthetic-csrf'}:{request:result})}
 const out=await api.createOverviewRequest(context.binding,key,{fetcher});assert(api.matchesOverview(out,context.binding))
 assert.deepEqual(JSON.parse(calls[1].i.body),{requestKey:key,indicatorCode:'overview',binding:context.binding})
 assert.equal(calls[1].i.credentials,'same-origin')
 calls.length=0;await api.getOverviewRequest(key,{fetcher});assert.equal(calls.length,1);assert(!calls[0].i.method||calls[0].i.method==='GET')
 assert(!api.matchesOverview(out,{...context.binding,selectionDigest:'b'.repeat(64)}))
})
test('missing, duplicate, unqualified numeric and forged overview contexts fail closed',async()=>{
 for(const altered of [{...context,entries:context.entries.slice(1)},{...context,entries:[context.entries[0],...context.entries.slice(0,5)]},{...context,available:false},{...context,binding:{...context.binding,selectionDigest:'bad'}},{...context,entries:context.entries.map((r,i)=>i===0?{...r,available:false,reason:'Unqualified'}:r)}])
  await assert.rejects(api.getOverviewContext({fetcher:async()=>reply(altered)}))
 await assert.rejects(api.getIndicatorAIRequest(key,{fetcher:async()=>reply({request:result})}),'Six-card decoder must not accept overview in another card')
})
test('Admin receives bound overview facts, not a scalar invented for the national economy',async()=>{
 const items=await api.getIndicatorAIQueue({fetcher:async()=>reply({items:[{...result,id:7,snapshot:{overviewContext:context},current:true}]})})
 assert.equal(items[0].indicatorCode,'overview');assert(!('value' in items[0].binding));assert.equal(items[0].overviewContext.entries.length,6)
 await assert.rejects(api.getIndicatorAIQueue({fetcher:async()=>reply({items:[{...result,id:7,snapshot:{overviewContext:{...context,binding:{...context.binding,selectionDigest:'c'.repeat(64)}}}}]})}))
})
