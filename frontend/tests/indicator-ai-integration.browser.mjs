// Actual Dashboard -> Django -> disposable SQLite/RAW. Fake provider only, never production.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import react from '@vitejs/plugin-react'

const scratch = process.env.HERMES_TEST_SCRATCH, python = process.env.DEKSI_TEST_PYTHON
const chromePath = process.env.CHROME_BIN || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
assert(scratch && path.isAbsolute(scratch) && python && existsSync(python) && existsSync(chromePath))
const frontend = fileURLToPath(new URL('../', import.meta.url)), project = path.dirname(frontend)
const overviewMode = process.argv.includes('--overview')
const owned = await mkdtemp(path.join(scratch, overviewMode?'deksi-overview-integrated-':'deksi-six-integrated-')), profile = path.join(owned, 'profile')
const password = randomBytes(32).toString('hex'), codes = ['pdb','inflasi','fiskal','investasi','birate','tpt']
const checks = [], errors = [], external = [], apiFailures = []
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
let backend, chrome, vite, ws, send, counts, passed = false, dropReview = false, reviewPosts = 0, diagnostics = ''
try {
  backend = spawn(python, ['-B', path.join(project, 'backend/indicators/tests/indicator_ai_browser_server.py'), '--scratch', scratch, '--state-dir', owned, ...(overviewMode?['--overview-test']:[])], {
    cwd: project, env: { ...process.env, DEKSI_INDICATOR_BROWSER_PASSWORD: password }, stdio: ['ignore','pipe','pipe'],
  })
  backend.stdout.on('data', d => { diagnostics += d.toString() }); backend.stderr.on('data', d => { diagnostics += d.toString() })
  let backendOrigin
  for (let i=0; i<200; i++) {
    assert(backend.exitCode === null, 'Disposable backend exited before readiness: ' + diagnostics.replaceAll(password, '[REDACTED]'))
    try { backendOrigin = `http://127.0.0.1:${JSON.parse(await readFile(path.join(owned,'backend.json'),'utf8')).port}`; break } catch {}
    await delay(100)
  }
  assert(backendOrigin, 'Backend did not become ready')
  const fixture = async (route, method='GET') => { const r=await fetch(backendOrigin+route,{method}); assert(r.ok, `Synthetic control ${route}: ${r.status}`); return r.json() }
  vite = await createServer({ root:frontend, envDir:owned, configFile:false, cacheDir:path.join(owned,'vite'), plugins:[react(), {
    name:'six-indicator-real-entry',
    resolveId(id) { if(id.startsWith('virtual:six-'))return '\0'+id },
    load(id) {
      if(id==='\0virtual:six-public')return `import React from 'react';import{createRoot}from'react-dom/client';import '/src/index.css';import '/src/styles/features.css';import '/src/styles/admin-feedback.css';import Dashboard from '/src/features/dashboard/Dashboard.tsx';createRoot(document.getElementById('root')).render(React.createElement(Dashboard));`
      if(id==='\0virtual:six-admin')return `import React from 'react';import{createRoot}from'react-dom/client';import '/src/index.css';import '/src/styles/features.css';import '/src/styles/admin-feedback.css';import{AdminIndicatorAIPanel}from'/src/features/admin/AdminIndicatorAIPanel.tsx';createRoot(document.getElementById('root')).render(React.createElement(AdminIndicatorAIPanel));`
    },
    configureServer(server) { server.middlewares.use(async(req,res,next)=>{
      if(!['/__qa','/__qa/admin'].includes(req.url))return next()
      res.setHeader('Content-Type','text/html');res.end(await server.transformIndexHtml(req.url,`<!doctype html><html><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:six-${req.url.endsWith('admin')?'admin':'public'}"></script></body></html>`))
    }) },
  }], server:{host:'127.0.0.1',port:0,hmr:false,ws:false,proxy:{'/api/':{target:backendOrigin,changeOrigin:false}}} })
  await vite.listen(); const origin=`http://127.0.0.1:${vite.httpServer.address().port}`
  chrome=spawn(chromePath,['--headless=new','--disable-gpu','--no-first-run','--disable-background-networking','--remote-debugging-port=0',`--user-data-dir=${profile}`,'about:blank'],{stdio:'ignore'})
  let port
  for(let i=0;i<100;i++){try{port=Number((await readFile(path.join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]);if(port)break}catch{}await delay(100)}
  assert(port); const tabs=await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  ws=new WebSocket(tabs.find(t=>t.type==='page').webSocketDebuggerUrl)
  await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true})})
  let sequence=0;const pending=new Map()
  send=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP deadline '+method))},15000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}))})
  ws.addEventListener('message',event=>{
    const msg=JSON.parse(event.data)
    if(msg.method==='Runtime.exceptionThrown')errors.push(msg.params.exceptionDetails.text)
    if(msg.method==='Network.responseReceived'&&new URL(msg.params.response.url).pathname.startsWith('/api/')&&msg.params.response.status>=500)apiFailures.push(msg.params.response.status)
    if(msg.method==='Page.javascriptDialogOpening')void send('Page.handleJavaScriptDialog',{accept:true}).catch(()=>{})
    if(msg.method==='Fetch.requestPaused'){
      const r=msg.params,url=new URL(r.request.url),review=/\/api\/admin\/indicator-ai\/\d+\/review\/$/.test(url.pathname)
      const lost=dropReview&&review&&r.responseStatusCode
      if(review&&r.request.method==='POST'&&!r.responseStatusCode)reviewPosts++
      const write=r.request.method==='POST'&&(/^\/api\/(auth\/login\/|public-indicator-ai\/requests\/|admin\/indicator-ai\/\d+\/review\/)$/.test(url.pathname))
      const allowed=url.origin===origin&&(['GET','HEAD'].includes(r.request.method)||write)
      if(!allowed)external.push({path:url.pathname,method:r.request.method})
      void send(allowed&&!lost?'Fetch.continueRequest':'Fetch.failRequest',{requestId:r.requestId,...(!allowed||lost?{errorReason:lost?'Failed':'BlockedByClient'}:{})}).catch(()=>{})
    }
    const task=pending.get(msg.id);if(!task)return;clearTimeout(task.timer);pending.delete(msg.id)
    if(msg.error)task.reject(Error(JSON.stringify(msg.error)));else task.resolve(msg.result)
  })
  const js=async expression=>{const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error('Browser evaluation failed: '+r.exceptionDetails.text);return r.result.value}
  const wait=async expression=>{for(let i=0;i<200;i++){if(await js(`Boolean(${expression})`))return;await delay(75)}throw Error('UI condition not met: '+expression+'; text='+await js('document.body.innerText.slice(-1800)'))}
  const click=async(selector,text)=>{
    const point=await js(`(()=>{const b=[...document.querySelectorAll(${JSON.stringify(selector)})].find(x=>!x.disabled&&(${JSON.stringify(text??null)}===null||x.textContent.trim()===${JSON.stringify(text??null)}));if(!b)throw Error('Button unavailable');b.scrollIntoView({block:'center',behavior:'instant'});const r=b.getBoundingClientRect();return{x:r.x+r.width/2,y:r.y+r.height/2}})()`)
    await send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...point});await send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...point})
  }
  const cardSelector=code=>`article[data-indicator="${code}"] .indicator-ai button`
  const textFor=code=>`document.querySelector('article[data-indicator="${code}"]').innerText`
  await send('Page.enable');await send('Runtime.enable');await send('Network.enable')
  await send('Page.bringToFront');await send('Emulation.setFocusEmulationEnabled',{enabled:true})
  await send('Fetch.enable',{patterns:[{urlPattern:'http*',requestStage:'Request'},{urlPattern:'*/api/admin/indicator-ai/*/review/',requestStage:'Response'}]})
  await send('Page.navigate',{url:origin+'/__qa'})
  await wait(`document.querySelectorAll('article[data-indicator] .indicator-ai button').length===6`)
  assert.equal((await fixture('/__indicator_qa/state')).requests,0)
  checks.push('Actual Dashboard mounts six accessible buttons without requests, quota reservation or inference')
  if(!overviewMode){
  for(const code of codes){
    if(code==='pdb'){
      await js(`(()=>{const b=document.querySelector('article[data-indicator="pdb"] .indicator-ai button');b.scrollIntoView({block:'center',behavior:'instant'});b.focus();if(document.activeElement!==b||!document.hasFocus())throw Error('Keyboard target lacks focus')})()`)
      await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',text:'\r',unmodifiedText:'\r',windowsVirtualKeyCode:13})
      await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13})
    }else await click(cardSelector(code),'Penjelasan AI sederhana')
    try{await wait(`${textFor(code)}.includes('Menunggu antrean')`)}catch(reason){throw Error(String(reason)+'; selected card='+await js(textFor(code)))}
    assert.equal((await fixture('/__indicator_qa/process','POST')).status,'ready')
    await click(cardSelector(code),'Periksa status tersimpan');await wait(`${textFor(code)}.includes('SYNTHETIC QA:')`)
    assert(await js(`${textFor(code)}.includes('Potensi dampak bagi Indonesia')`))
    assert(await js(`${textFor(code)}.includes('belum ditinjau ahli ekonomi')`))
  }
  counts=await fixture('/__indicator_qa/state')
  assert.equal(counts.requests,6);assert.equal(counts.providerPosts,6);assert.equal(counts.quotaReservations,6)
  assert(counts.observationsUnchanged&&counts.originalRawUnchanged)
  assert.deepEqual(counts.requestStates.map(r=>r.indicator_code).sort(),[...codes].sort())
  checks.push('All six distinct card contexts traverse real CSRF/POST/worker/SQLite/RAW/GET with fake completion and unchanged figures')
  await fixture('/__indicator_qa/change','POST');await click(cardSelector('pdb'),'Perbarui status tinjauan')
  await wait(`${textFor('pdb')}.includes('Penjelasan lama tidak ditampilkan')`)
  assert(!await js(`${textFor('pdb')}.includes('SYNTHETIC QA:')`));await fixture('/__indicator_qa/restore','POST')
  checks.push('Changing a real bound input hides stale prose without replay or changing other cards')
  const year=async value=>{
    await js(`(()=>{const s=[...document.querySelectorAll('select')].find(x=>[...x.options].some(o=>o.value==='2024'));if(!s)throw Error('Year filter missing');s.value=${JSON.stringify(value)};s.dispatchEvent(new Event('change',{bubbles:true}))})()`)
    await wait(`document.querySelectorAll('article[data-indicator] .indicator-ai button').length===6`)
  }
  await year('2024');await wait(`${textFor('pdb')}.includes('Q1 2024')`)
  assert.equal(await js(`document.querySelectorAll('.indicator-ai__panel').length`),0)
  await click(cardSelector('pdb'),'Penjelasan AI sederhana');await wait(`${textFor('pdb')}.includes('Menunggu antrean')`)
  counts=await fixture('/__indicator_qa/state');assert.equal(counts.requests,7);assert(counts.requestStates.at(-1).period.includes('2024'))
  assert.equal((await fixture('/__indicator_qa/process','POST')).status,'ready')
  checks.push('Year change clears old panels; historical request binds the selected year rather than silently choosing latest')
  await year('2026');await wait(`${textFor('pdb')}.includes('Data belum tersedia') || document.querySelector('article[data-indicator="pdb"] .indicator-ai button').disabled`)
  assert.equal(await js(`document.querySelectorAll('article[data-indicator] .indicator-ai button:disabled').length`),6)
  assert.equal((await fixture('/__indicator_qa/state')).requests,7)
  await year('');await wait(`${textFor('pdb')}.includes('Q1 2025')`)
  for(const width of [390,720,1280]){
    await send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});await delay(100)
    const overflow=await js(`(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,elements:[...document.querySelectorAll('body *')].filter(e=>e.getBoundingClientRect().right>innerWidth+1).slice(0,6).map(e=>({tag:e.tagName,css:String(e.className),right:e.getBoundingClientRect().right}))}))()`)
    assert(overflow.scroll<=width+1,JSON.stringify(overflow))
  }
  checks.push('Empty year disables all six buttons without requests; full dashboard has no horizontal overflow at three widths')
  await send('Page.navigate',{url:origin+'/__qa/admin'})
  await wait('document.body.innerText.includes("Tinjauan ahli — indikator dan rangkuman Indonesia")')
  assert.equal(await js(`(async()=>{const c=await(await fetch('/api/auth/csrf/')).json();return(await fetch('/api/auth/login/',{method:'POST',headers:{'Content-Type':'application/json','X-CSRFToken':c.csrfToken},body:JSON.stringify({identifier:'six-synthetic-reviewer',password:${JSON.stringify(password)}})})).status})()`),200)
  await send('Page.reload');await wait(`document.querySelectorAll('input[type="checkbox"]').length>=6`)
  const fill=async(label,value)=>js(`(()=>{const e=document.querySelector(${JSON.stringify('input[aria-label='+JSON.stringify(label)+']')});if(!e)throw Error('Input absent');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`)
  counts=await fixture('/__indicator_qa/state');const pdb=counts.requestStates.find(r=>r.indicator_code==='pdb'&&r.period==='Q1 2025')
  await fill(`Nama ahli ekonomi ${pdb.id}`,'Ekonom Sintetis QA');await fill(`Tanggal tinjauan ahli ${pdb.id}`,'2025-04-02')
  await click(`input[aria-label="Konfirmasi tinjauan ahli ${pdb.id}"]`)
  assert.equal(await js(`(()=>{const x=document.querySelector('input[aria-label="Nama ahli ekonomi ${pdb.id}"]');return[...x.closest('article').querySelectorAll('button')].find(b=>b.textContent==='Catat tinjauan ahli indikator').disabled})()`),false)
  dropReview=true
  const approveSelector=await js(`(()=>{const x=document.querySelector('input[aria-label="Nama ahli ekonomi ${pdb.id}"]');x.closest('article').setAttribute('data-qa-selected','pdb');return 'article[data-qa-selected="pdb"] button'})()`)
  await click(approveSelector,'Catat tinjauan ahli indikator');await wait('document.body.innerText.includes("belum dipastikan")')
  await wait(`document.querySelector('button') && ![...document.querySelectorAll('button')].find(x=>x.textContent==='Periksa keputusan indikator lagi').disabled`)
  assert.equal(reviewPosts,1);assert(await js(`sessionStorage.getItem('deksi:indicator-review:pending:v1')!==null`))
  dropReview=false;await click('button','Periksa keputusan indikator lagi');await wait('document.body.innerText.includes("Tinjauan ahli tercatat")')
  assert.equal(reviewPosts,1);assert.equal(await js(`sessionStorage.getItem('deksi:indicator-review:pending:v1')`),null)
  checks.push('Real review commit with lost HTTP response recovers by exact GET/audit/expert identity, without another POST')
  await send('Page.navigate',{url:origin+'/__qa'});await wait(`document.querySelectorAll('article[data-indicator] .indicator-ai button').length===6`)
  await click(cardSelector('pdb'),'Penjelasan AI sederhana');await wait(`${textFor('pdb')}.includes('Ekonom Sintetis QA')`)
  counts=await fixture('/__indicator_qa/state');assert.equal(counts.providerPosts,7);assert.equal(counts.quotaReservations,7)
  checks.push('A second reader reuses saved text and sees only the bound synthetic expert record without inference')
  await send('Page.navigate',{url:origin+'/__qa/admin'});await wait('document.body.innerText.includes("Ekonom Sintetis QA")')
  await js(`(()=>{const a=[...document.querySelectorAll('article')].find(x=>x.innerText.includes('Ekonom Sintetis QA'));if(!a)throw Error('Reviewed row absent');a.dataset.qaWithdraw='pdb'})()`)
  await click('article[data-qa-withdraw="pdb"] button','Tarik penjelasan indikator dari publik')
  await wait('document.body.innerText.includes("Penarikan penjelasan tercatat")')
  await send('Page.navigate',{url:origin+'/__qa'});await wait(`document.querySelectorAll('article[data-indicator] .indicator-ai button').length===6`)
  await click(cardSelector('pdb'),'Penjelasan AI sederhana');await wait(`${textFor('pdb')}.includes('Penjelasan ditarik dari publik')`)
  assert(!await js(`${textFor('pdb')}.includes('SYNTHETIC QA:')`));assert(!await js(`${textFor('pdb')}.includes('Ekonom Sintetis QA')`))
  counts=await fixture('/__indicator_qa/state');assert.equal(counts.reviews,2);assert.equal(counts.providerPosts,7);assert.equal(counts.quotaReservations,7)
  checks.push('Withdrawal hides prose and expert badge, retains both audit entries, and never generates again')
  }else{
    const overallText=`document.getElementById('indonesia-overview').innerText`
    const context=await js(`fetch('/api/public-indicator-ai/overview/').then(r=>r.json())`)
    assert(context.available);assert.equal(context.entries.filter(x=>x.available).length,6)
    assert.equal(context.metrics.filter(x=>x.available).length,2)
    assert.equal(Number(context.metrics.find(x=>x.id==='pmtb_share').value),30)
    assert.equal(Number(context.metrics.find(x=>x.id==='household_consumption_share').value),50)
    assert(context.metrics.filter(x=>x.id.startsWith('goods_')).every(x=>!x.available&&x.value===null))
    assert.equal((await fixture('/__indicator_qa/state')).quotaReservations,0)
    checks.push('Read-only overview context includes six qualified measurements and two deterministic GDP shares, omitting provisional trade values')
    await fixture('/__indicator_qa/change-engine','POST')
    const conflict=await js(`(async()=>{const c=await(await fetch('/api/auth/csrf/')).json();return(await fetch('/api/public-indicator-ai/requests/',{method:'POST',headers:{'Content-Type':'application/json','X-CSRFToken':c.csrfToken},body:JSON.stringify({requestKey:crypto.randomUUID(),indicatorCode:'overview',binding:${JSON.stringify(context.binding)}})})).status})()`)
    assert.equal(conflict,409);assert.equal((await fixture('/__indicator_qa/state')).quotaReservations,0)
    await fixture('/__indicator_qa/restore-engine','POST')
    checks.push('Changing one qualified engine input rejects an old aggregate binding before quota or generation')
    await click('#indonesia-overview button','Jelaskan ekonomi Indonesia');await wait(`${overallText}.includes('Rangkuman menunggu antrean')`)
    counts=await fixture('/__indicator_qa/state');assert.equal(counts.requests,1);assert.equal(counts.providerPosts,0)
    assert.equal((await fixture('/__indicator_qa/process','POST')).status,'ready')
    await click('#indonesia-overview button','Periksa status rangkuman');await wait(`${overallText}.includes('SYNTHETIC QA:')`)
    assert(await js(`${overallText}.includes('belum ditinjau ahli ekonomi')`))
    await click('#indonesia-overview summary','Data dan periode yang digunakan')
    assert(await js(`${overallText}.includes('Q1 2025')&&${overallText}.includes('Maret 2025')&&${overallText}.includes('Februari 2025')`))
    counts=await fixture('/__indicator_qa/state');assert.deepEqual(counts.providerKinds,['overview']);assert.equal(counts.quotaReservations,1)
    checks.push('One click produces one aggregate request/completion, not six calls; ready prose and mixed-period evidence are public before review')
    for(const width of [390,720,1280]){await send('Emulation.setDeviceMetricsOverride',{width,height:1000,deviceScaleFactor:1,mobile:false});await delay(100);assert(await js('document.documentElement.scrollWidth<=innerWidth+1'),`overview overflow ${width}`)}
    await fixture('/__indicator_qa/change-engine','POST');await click('#indonesia-overview button','Periksa status rangkuman')
    await wait(`${overallText}.includes('Rangkuman lama disembunyikan')`);assert(!await js(`${overallText}.includes('SYNTHETIC QA:')`))
    await fixture('/__indicator_qa/restore-engine','POST');await click('#indonesia-overview button','Periksa status rangkuman');await wait(`${overallText}.includes('SYNTHETIC QA:')`)
    checks.push('Bound derived-input changes hide stale summary without regeneration; expanded evidence is responsive at three widths')
    await fixture('/__indicator_qa/pending-fiskal','POST');await click('#indonesia-overview button','Muat ulang data rangkuman')
    const partial=await js(`fetch('/api/public-indicator-ai/overview/').then(r=>r.json())`)
    assert.equal(partial.entries.find(x=>x.code==='fiskal').available,false);assert.equal(partial.entries.find(x=>x.code==='fiskal').value,null)
    await click('#indonesia-overview button','Buat atau baca rangkuman data ini');await wait(`${overallText}.includes('Rangkuman menunggu antrean')`)
    assert.equal((await fixture('/__indicator_qa/process','POST')).status,'ready')
    await click('#indonesia-overview button','Periksa status rangkuman');await wait(`${overallText}.includes('SYNTHETIC QA:')`)
    await fixture('/__indicator_qa/pending-all','POST');await click('#indonesia-overview button','Muat ulang data rangkuman')
    await wait(`!document.querySelector('#indonesia-overview > button').disabled`)
    await click('#indonesia-overview button','Jelaskan ekonomi Indonesia');await wait(`${overallText}.includes('Belum ada data yang memenuhi syarat')`)
    counts=await fixture('/__indicator_qa/state');assert.equal(counts.requests,2);assert.equal(counts.providerPosts,2);assert.equal(counts.quotaReservations,2)
    checks.push('Partial data stays explicit and generates only for the available subset; completely empty data cannot reserve or generate')
    await fixture('/__indicator_qa/restore-all','POST')
    await send('Page.navigate',{url:origin+'/__qa/admin'});await wait('document.body.innerText.includes("Tinjauan ahli — indikator dan rangkuman Indonesia")')
    assert.equal(await js(`(async()=>{const c=await(await fetch('/api/auth/csrf/')).json();return(await fetch('/api/auth/login/',{method:'POST',headers:{'Content-Type':'application/json','X-CSRFToken':c.csrfToken},body:JSON.stringify({identifier:'six-synthetic-reviewer',password:${JSON.stringify(password)}})})).status})()`),200)
    await send('Page.reload');await wait('document.body.innerText.includes("Ekonomi Indonesia")&&document.querySelector("input[type=checkbox]")')
    const fill=async(prefix,value)=>js(`(()=>{const e=[...document.querySelectorAll('input')].find(x=>x.getAttribute('aria-label')?.startsWith(${JSON.stringify(prefix)}));if(!e)throw Error('Input absent');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)});e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}))})()`)
    await fill('Nama ahli ekonomi','Ekonom Sintetis Overview');await fill('Tanggal tinjauan ahli','2025-04-02');await click('input[type=checkbox]')
    await click('button','Catat tinjauan ahli indikator');await wait('document.body.innerText.includes("Tinjauan ahli tercatat untuk Ekonomi Indonesia")')
    await send('Page.navigate',{url:origin+'/__qa'});await wait('document.getElementById("indonesia-overview")')
    await click('#indonesia-overview button','Jelaskan ekonomi Indonesia');await wait(`${overallText}.includes('Ekonom Sintetis Overview')`)
    counts=await fixture('/__indicator_qa/state');assert.equal(counts.requests,2);assert.equal(counts.reviews,1);assert.equal(counts.quotaReservations,2)
    checks.push('Aggregate review retains exact expert/text/data binding; another reader reuses the saved result without another completion')
    await send('Page.navigate',{url:origin+'/__qa/admin'});await wait('document.body.innerText.includes("Ekonom Sintetis Overview")')
    await click('button','Tarik penjelasan indikator dari publik');await wait('document.body.innerText.includes("Penarikan penjelasan tercatat")')
    await send('Page.navigate',{url:origin+'/__qa'});await wait('document.getElementById("indonesia-overview")')
    await click('#indonesia-overview button','Jelaskan ekonomi Indonesia');await wait(`${overallText}.includes('Rangkuman ditarik dari publik')`)
    assert(!await js(`${overallText}.includes('SYNTHETIC QA:')`));assert(!await js(`${overallText}.includes('Ekonom Sintetis Overview')`))
    counts=await fixture('/__indicator_qa/state');assert.equal(counts.reviews,2);assert.equal(counts.providerPosts,2);assert.equal(counts.requests,2)
    checks.push('Withdrawing national summary hides prose/badge and preserves both audits without inference replay')
  }
  assert.deepEqual(errors,[]);assert.deepEqual(external,[]);assert.deepEqual(apiFailures,[])
  assert(counts.observationsUnchanged&&counts.originalRawUnchanged);passed=true
  console.log(JSON.stringify({passed,checks,checkCount:checks.length,counts,realProviderCalls:0}))
} finally {
  if(ws?.readyState===WebSocket.OPEN){try{await send('Browser.close')}catch{}ws.close()}
  if(chrome&&chrome.exitCode===null){await Promise.race([new Promise(r=>chrome.once('exit',r)),delay(2000)]);if(chrome.exitCode===null)chrome.kill()}
  if(vite)await vite.close();await writeFile(path.join(owned,'stop'),'')
  if(backend&&backend.exitCode===null){await Promise.race([new Promise(r=>backend.once('exit',r)),delay(6000)]);if(backend.exitCode===null)backend.kill()}
  const cleanup=existsSync(path.join(owned,'backend-cleanup.json'))?JSON.parse(await readFile(path.join(owned,'backend-cleanup.json'),'utf8')):null
  if(passed)assert(cleanup?.ownedDirectoryRemoved,'Disposable DB/RAW must be cleaned')
  await writeFile(path.join(owned,'receipt.json'),JSON.stringify({passed,checks,counts,errors,external,apiFailures,cleanup,realProviderCalls:0,diagnostics:passed?null:diagnostics.replaceAll(password,'[REDACTED]')},null,2))
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:250});console.log('Integration receipt: '+path.join(owned,'receipt.json'))
}
