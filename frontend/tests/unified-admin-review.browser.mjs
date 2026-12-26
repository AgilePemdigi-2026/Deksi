// Isolated browser test: synthetic authenticated session and review API only.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'
import { engineFixture } from './economic-engine-fixtures.mjs'

const scratch = process.env.HERMES_TEST_SCRATCH
const chromePath = process.env.CHROME_BIN || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
assert(scratch && path.isAbsolute(scratch) && existsSync(chromePath))
const root = fileURLToPath(new URL('../', import.meta.url))
const owned = await mkdtemp(path.join(scratch, 'deksi-unified-review-'))
const profile = path.join(owned, 'profile')
const expertInput = { expertName: 'Ekonom Uji Sintetis', reviewedOn: '2025-04-02', confirmed: true }
const item = {id: 17, period: 'Q1 2025', resultDigest: 'a'.repeat(64), contentDigest: 'b'.repeat(64),
  snapshot: {period:'Q1 2025',observationDate:'2025-03-31',availableMetrics:engineFixture().metrics},
  narrative:{summary:'SYNTHETIC NARRATIVE <img src=x onerror=alert(1)>',meaning:'Porsi terhadap PDB, bukan pertumbuhan.',comparison:null,limitations:'SYNTHETIC QA ONLY',factRefs:['metrics.pmtb_share']}}
const factPackage = {schemaVersion:'deksi.ai-facts.v1',methodVersion:'pdb-yoy-facts.v1',inputDigest:'b'.repeat(64),
  selection:{indicatorCode:'pdb',observationId:11,comparisonObservationId:null},derivedMetrics:[],
  facts:{current:{observationId:11,indicatorCode:'pdb',indicatorName:'PDB UJI SINTETIS',value:'0.000000',unit:'%',period:'Q1 2025',observationDate:'2025-03-31',frequency:'quarterly',dataType:'yoy',publicationDate:null,
    source:{sourceId:'BPS',sourceName:'BPS UJI SINTETIS',institution:'BPS UJI SINTETIS',primaryUrl:null},publicationStatus:'reviewed_published',officialVerification:'unassessed',
    evidence:{status:'integrity_ok',rawFileId:7,checksumSha256:'a'.repeat(64),fileSizeBytes:1,retrievedAt:'2025-04-02T00:00:00+00:00'},
    sourceTracePath:'/api/indicators/pdb/source-trace/?observationDate=2025-03-31&frequency=quarterly&dataType=yoy&sourceId=BPS'},comparison:null},comparisons:[],missingData:[],limitations:['SYNTHETIC ONLY']}
const initialDraft = {id:8,requestKey:'10000000-0000-4000-8000-000000000001',generationStatus:'ready',reviewStatus:'pending',factPackage,inputDigest:'b'.repeat(64),contentDigest:'c'.repeat(64),requestedModel:'synthetic',reportedModel:null,promptVersion:'p1',validatorVersion:'v1',
  narrative:{summary:'SYNTHETIC PDB <img src=x onerror=alert(1)>',meaning:'Makna',comparison:null,limitations:'Terbatas',factRefs:['current']},errorCode:null,errorMessage:null,createdAt:'2026-12-02',startedAt:null,finishedAt:null,parentId:null,active:true,reconciledAt:null,review:null}
let entries=[item],posts=0,legacyPosts=0,draft=structuredClone(initialDraft),legacyAllowed=false,engineAllowed=true,readFailure=false,postMode='ok',saved=null,chrome,ws,vite,send
const checks=[]
const page = items => ({items,page:1,pageSize:20,total:items.length,hasNext:false})
const errors = [], external = [], unexpected = []
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
try {
  vite = await createServer({root, configFile: false, plugins: [react(), {name: 'synthetic-api', configureServer(server) {
    server.middlewares.use(async (req, res, next) => {
      const route = req.url?.split('?')[0]
      const reply = (body, code = 200) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(body)) }
      if (route === '/api/admin/session/') return reply({authenticated: true})
      if (route === '/api/admin/ai-narratives/capabilities/') return reply({canRead:legacyAllowed,canReview:legacyAllowed,canGenerate:false,generationConfigured:false})
      if (route === '/api/admin/ai-narratives/observations/') return reply(page([{id:11,value:'0.000000',unit:'%',period:'Q1 2025',observationDate:'2025-03-31',publicationDate:null}]))
      if (route === '/api/admin/ai-narratives/') return reply(page([draft]))
      if (route === '/api/admin/ai-narratives/8/') return reply({draft})
      if (route === '/api/admin/ai-narratives/8/review/' && req.method === 'POST') {
        let raw='';for await(const chunk of req)raw+=chunk
        const body=JSON.parse(raw);assert.equal(body.contentDigest,draft.contentDigest);assert.equal(req.headers['x-csrftoken'],'synthetic-token')
        legacyPosts++;draft={...draft,reviewStatus:body.decision,review:{...body,reviewedAt:'2026-12-02T00:00:00Z'}};return reply({draft})
      }
      if (route === '/api/auth/csrf/') return reply({csrfToken: 'synthetic-token'})
      if (route === '/api/admin/indicator-ai/') return reply({code:'forbidden'},403)
      if (route === '/api/admin/public-engine-ai/' && req.method === 'GET') return engineAllowed ? reply({items:entries}) : reply({code:'forbidden'},403)
      if (route === '/api/admin/public-engine-ai/17/' && req.method === 'GET') return readFailure ? reply({code:'synthetic offline'},503) : reply({request:{id:17,period:item.period,status:saved?.decision??'ready',contentDigest:item.contentDigest,resultDigest:item.resultDigest,current:true,review:saved}})
      if (route === '/api/admin/public-engine-ai/17/review/' && req.method === 'POST') {
        let raw = ''; for await (const chunk of req) raw += chunk
        assert.equal(req.headers['x-csrftoken'], 'synthetic-token')
        const body=JSON.parse(raw);assert.equal(body.contentDigest,item.contentDigest);assert(['approved','rejected'].includes(body.decision));assert.equal(body.notes,'')
        assert.deepEqual(body.expertReview,body.decision==='approved'?expertInput:null)
        posts++
        if(postMode==='forbidden')return reply({code:'forbidden'},403)
        if(postMode==='unreviewed')return reply({id:17,status:body.decision,contentDigest:item.contentDigest})
        saved={decision:body.decision,contentDigest:item.contentDigest,resultDigest:item.resultDigest,notes:body.notes,reviewedAt:'2026-12-02T00:00:00Z',
          expertReview:body.decision==='approved'?{...expertInput,recordedAt:'2026-12-02T00:00:00Z',contentDigest:item.contentDigest,resultDigest:item.resultDigest}:null}
        entries=body.decision==='approved'?[{...item,status:'approved',expertReview:saved.expertReview}]:[]

        return reply({id:17,status:body.decision,contentDigest:body.decision==='approved'?item.contentDigest:''})
      }
      if (route?.startsWith('/api/')) { unexpected.push(route); return reply({error: 'unexpected synthetic route'}, 404) }
      next()
    })
  }}], cacheDir: path.join(owned, 'vite'), server: {host: '127.0.0.1', port: 0, proxy: undefined}})
  await vite.listen()
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`
  chrome = spawn(chromePath, ['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'], {stdio:'ignore'})
  let port
  for (let i=0;i<100;i++) { try { port = Number((await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]); if (port) break } catch {} await delay(100) }
  assert(port)
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  ws = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve,reject) => { ws.addEventListener('open',resolve,{once:true}); ws.addEventListener('error',reject,{once:true}) })
  let id=0; const pending=new Map()
  send=(method,params={})=>new Promise((resolve,reject)=>{const key=++id, timer=setTimeout(()=>{pending.delete(key);reject(Error('CDP timeout '+method))},10000);pending.set(key,{resolve,reject,timer});ws.send(JSON.stringify({id:key,method,params}))})
  ws.addEventListener('message', event => {
    const msg=JSON.parse(event.data)
    if(msg.method==='Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.text)
    if(msg.method==='Page.javascriptDialogOpening')void send('Page.handleJavaScriptDialog',{accept:true}).catch(()=>{})
    if(msg.method==='Fetch.requestPaused') {const r=msg.params,allowed=new URL(r.request.url).origin===origin,lost=r.responseStatusCode&&r.request.method==='POST'&&r.request.url.endsWith('/public-engine-ai/17/review/')&&['lost','unreviewed'].includes(postMode);if(!allowed)external.push(r.request.url);void send(allowed&&!lost?'Fetch.continueRequest':'Fetch.failRequest',{requestId:r.requestId,...(!allowed||lost?{errorReason:lost?'Failed':'BlockedByClient'}:{})}).catch(()=>{})}
    const p=pending.get(msg.id);if(!p)return;clearTimeout(p.timer);pending.delete(msg.id)
    if (msg.error) p.reject(Error(JSON.stringify(msg.error))); else p.resolve(msg.result)
  })
  const js=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(JSON.stringify(r.exceptionDetails));return r.result.value}
  const wait=async expr=>{for(let i=0;i<100;i++){if(await js(`Boolean(${expr})`))return;await delay(75)}throw Error('Timed out '+expr)}
  await send('Page.enable');await send('Runtime.enable');await send('Fetch.enable',{patterns:[{urlPattern:'http*',requestStage:'Request'},{urlPattern:'*api/admin/public-engine-ai/17/review/',requestStage:'Response'}]})
  const click=async text=>{
    await wait(`[...document.querySelectorAll('button')].some(x=>(x.textContent.trim()===${JSON.stringify(text)}||x.querySelector('strong')?.textContent===${JSON.stringify(text)})&&!x.disabled&&!x.closest('[inert]'))`)
    const point=await js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>(x.textContent.trim()===${JSON.stringify(text)}||x.querySelector('strong')?.textContent===${JSON.stringify(text)})&&!x.disabled&&!x.closest('[inert]'));if(!b)throw Error('No enabled action '+${JSON.stringify(text)});b.scrollIntoView({block:'center',behavior:'instant'});const r=b.getBoundingClientRect(),p={x:r.x+r.width/2,y:r.y+r.height/2};if(!b.contains(document.elementFromPoint(p.x,p.y)))throw Error('Action obscured '+${JSON.stringify(text)});return p})()`)
    await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point})
    await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point})
  }
  const navigate=async(route='/admin/analisis')=>{const old=await js('performance.timeOrigin');await send('Page.navigate',{url:origin+route});await wait(`performance.timeOrigin!==${old}&&document.readyState==='complete'`);await wait('document.querySelector("h1")?.textContent==="Peninjauan Analisis"')}
  const expectText=async text=>wait(`document.body.innerText.includes(${JSON.stringify(text)})`)
  const approve=async()=>{
    await js(`(()=>{for(const [id,value] of [['engine-ai-expert-17',${JSON.stringify(expertInput.expertName)}],['engine-ai-review-date-17',${JSON.stringify(expertInput.reviewedOn)}]]){const el=document.getElementById(id);Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))}const check=document.getElementById('engine-ai-reviewed-17');if(!check.checked)check.click()})()`)
    await click('Catat tinjauan ahli')
  }
  for (const route of ['/admin/analisis','/admin/public-engine-ai']) {
    await send('Page.navigate',{url:origin+route});await wait('document.body.innerText.includes("SYNTHETIC NARRATIVE")')
    const state=await js(`(() => ({heading:document.querySelector('h1').innerText, links:[...document.querySelectorAll('nav[aria-label="Navigasi admin"] a')].map(a=>({text:a.innerText,href:a.getAttribute('href'),current:a.getAttribute('aria-current')})),bg:getComputedStyle(document.querySelector('main.admin-analysis')).backgroundColor,color:getComputedStyle(document.querySelector('main.admin-analysis')).color}))()`)
    assert.equal(state.heading,'Peninjauan Analisis');assert.equal(state.links.filter(x=>x.text==='Peninjauan Analisis'&&x.current==='page').length,1)
    assert(await js('document.body.innerText.includes("Catat tinjauan ahli")'), 'Admin records an expert review instead of granting initial publication')
    assert(await js('document.querySelector("input[id=engine-ai-expert-17]") !== null'), 'Real economist identity must be entered before recording review')
    assert(await js('document.body.innerText.includes("Narasi AI — draft dan review")'), 'Old PDB draft review must remain on the unified page')
    assert(!state.links.some(x=>x.text==='Review Narasi AI'));assert.equal(state.bg,'rgb(218, 218, 218)');assert.equal(state.color,'rgb(17, 17, 17)')
  }
  checks.push('canonical and alias routes; one menu; legacy capabilities do not hide engine')
  assert(await js('document.body.innerText.includes("30.00 %")&&document.body.innerText.includes("synthetic.json")&&document.body.innerText.includes("Batas Kesimpulan")'))
  assert.equal(await js('document.querySelectorAll(".admin-engine-ai__narrative img").length'),0)
  for(const width of [390,720,1280]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:900,deviceScaleFactor:1,mobile:false})
    assert(await js('document.documentElement.scrollWidth<=innerWidth'),`horizontal overflow at ${width}`)
  }
  checks.push('structured stored facts and escaped narrative; no overflow at 390/720/1280')
  entries=[{...item,snapshot:{...item.snapshot,availableMetrics:{pmtb_share:item.snapshot.availableMetrics.pmtb_share}}}]
  await navigate();await expectText('SYNTHETIC NARRATIVE')
  assert.equal(await js('document.querySelectorAll(".admin-engine-ai__metric").length'),1)
  assert(await js(`(()=>{const labels=[...document.querySelectorAll('.admin-engine-ai dt')].filter(x=>x.textContent==='Tanggal rilis');return labels.length===2&&labels.every(x=>x.nextElementSibling.textContent==='Tidak tersedia')})()`))
  checks.push('partial metric snapshot stays partial; missing release remains unavailable')
  for(const decision of ['approved','rejected']){
    entries=[item];saved=null;await navigate();await expectText('SYNTHETIC NARRATIVE')
    if(decision==='approved')await approve();else await click('Tarik penjelasan dari publik')
    await expectText(`${decision==='approved'?'Tinjauan ahli tercatat':'Penarikan penjelasan tercatat'} untuk Q1 2025.`)
    if(decision==='approved')await expectText('Telah ditinjau ahli ekonomi:');else await expectText('Tidak ada penjelasan yang sesuai')
    assert.equal(await js('sessionStorage.length'),0)
  }
  checks.push('approval and rejection require exact GET audit readback; marker cleared only afterward')
  legacyAllowed=true
  for(const decision of ['approved','needs_revision','rejected']){
    draft=structuredClone(initialDraft);entries=[item];saved=null;await navigate();await expectText('Draft #8');await click('Draft #8')
    await expectText('SYNTHETIC PDB');assert.equal(await js('document.querySelectorAll(".ai-narratives__narrative img").length'),0)
    if(decision!=='approved')await js(`(()=>{const t=document.querySelector('.ai-narratives__detail textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'SYNTHETIC review');t.dispatchEvent(new Event('input',{bubbles:true}))})()`)
    const button=decision==='approved'?'Setujui draft — belum tampil publik':decision==='needs_revision'?'Perlu revisi':'Tolak draft'
    await click(button);await expectText('Keputusan tersimpan pada versi ini; draft belum tampil publik.')
    assert(await js('document.body.innerText.includes("SYNTHETIC NARRATIVE")'))
    await click('Gunakan ID fakta ini untuk revisi baru');await expectText('Draft lama tidak diubah.')
    assert.equal(draft.parentId,null)
  }
  checks.push('legacy history, exact facts, approve/revise/reject, and revision-parent selection retained')
  engineAllowed=false;draft=structuredClone(initialDraft);await navigate();await expectText('Akun tidak memiliki izin');await expectText('Draft #8');await click('Draft #8');await expectText('SYNTHETIC PDB')
  checks.push('engine permission failure leaves legacy review accessible')
  engineAllowed=true;entries=[item];saved=null;postMode='lost';readFailure=true;await navigate();await expectText('SYNTHETIC NARRATIVE')
  const beforeLost=posts;await approve();await expectText('Periksa keputusan lagi')
  assert.equal(posts,beforeLost+1);assert(await js('document.querySelector(".ai-narratives").closest("[inert]")!==null'))
  await navigate('/admin/public-engine-ai');await expectText('Periksa keputusan lagi')
  assert.equal(posts,beforeLost+1);readFailure=false;await click('Periksa keputusan lagi');await expectText('Tinjauan ahli tercatat untuk Q1 2025.')
  assert.equal(posts,beforeLost+1);assert.equal(await js('sessionStorage.length'),0)
  checks.push('lost POST response plus GET failure: lock, alias reload recovery, no second POST')
  postMode='unreviewed';entries=[item];saved=null;await navigate();await expectText('SYNTHETIC NARRATIVE');const beforeUnknown=posts
  await approve();await expectText('Periksa keputusan lagi');await click('Periksa keputusan lagi');await expectText('belum dapat dipastikan')
  assert.equal(posts,beforeUnknown+1);assert(await js(`[...document.querySelectorAll('button')].filter(x=>['Catat tinjauan ahli','Tarik penjelasan dari publik'].includes(x.textContent.trim())).every(x=>x.disabled)`))
  saved={decision:'rejected',contentDigest:item.contentDigest,resultDigest:item.resultDigest,notes:'other synthetic reviewer',reviewedAt:'2026-12-02T00:00:00Z'};entries=[]
  await click('Periksa keputusan lagi');await expectText('identitas ahli yang tersimpan berbeda');assert.equal(posts,beforeUnknown+1)
  checks.push('unreviewed GET does not unlock uncertain POST; differing stored decision never claims own approval')
  postMode='forbidden';entries=[item];saved=null;await navigate();await expectText('SYNTHETIC NARRATIVE');await approve();await expectText('Review ditolak:')
  await wait('sessionStorage.length===0');assert.equal(saved,null)
  checks.push('definite 403 is not reported as success')
  postMode='ok';await navigate();await expectText('SYNTHETIC NARRATIVE');const beforeStorage=posts
  await js(`window.originalSet=Storage.prototype.setItem;Storage.prototype.setItem=function(){throw Error('SYNTHETIC storage denied')}`)
  await approve();await expectText('Periksa penyimpanan sesi');assert.equal(posts,beforeStorage)
  await js('Storage.prototype.setItem=window.originalSet');await click('Periksa penyimpanan sesi');await wait('!document.body.innerText.includes("Periksa penyimpanan sesi")')
  checks.push('storage write failure blocks POST before transmission')
  entries=[{...item,status:'approved',expertReview:null}]
  saved={decision:'approved',contentDigest:item.contentDigest,resultDigest:item.resultDigest,notes:'historical Admin approval',reviewedAt:'2026-12-02T00:00:00Z',expertReview:null}
  const beforeLegacyRecovery=posts
  await js(`sessionStorage.setItem('deksi:engine-review:pending:v1',JSON.stringify(${JSON.stringify({id:item.id,period:item.period,contentDigest:item.contentDigest,resultDigest:item.resultDigest,decision:'approved'})}))`)
  await navigate();await expectText('Periksa keputusan lagi');await click('Periksa keputusan lagi')
  await expectText('Keputusan Admin historis tercatat')
  assert(!await js('document.body.innerText.includes("Tinjauan ahli tercatat untuk")'))
  assert.equal(posts,beforeLegacyRecovery);assert.equal(await js('sessionStorage.length'),0)
  checks.push('legacy pending Admin approval recovers without claiming economist review or posting again')
  await js("window.scrollTo({top:0,behavior:'instant'})")
  const screenshotPath=path.join(scratch,path.basename(owned)+'-desktop.png')
  const screenshot=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(screenshotPath,Buffer.from(screenshot.data,'base64'))
  assert.equal(legacyPosts,3);assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(unexpected,[])
  console.log(JSON.stringify({passed:true,synthetic:true,checks,checkCount:checks.length,posts,legacyPosts,providerCalls:0,screenshotPath}))
} finally {
  if(ws?.readyState===WebSocket.OPEN){try{await send('Browser.close')}catch{}ws.close()}
  if(chrome && chrome.exitCode===null){await Promise.race([new Promise(resolve=>chrome.once('exit',resolve)),delay(2000)]);if(chrome.exitCode===null)chrome.kill()}
  if(vite)await vite.close()
  await rm(owned,{recursive:true,force:true,maxRetries:5,retryDelay:250})
}
