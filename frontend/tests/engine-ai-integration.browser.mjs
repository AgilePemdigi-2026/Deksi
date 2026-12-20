// Real React -> Django -> disposable SQLite/RAW. All provider replies are synthetic.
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
assert(scratch && path.isAbsolute(scratch) && python && existsSync(python) && existsSync(chromePath), 'Existing interpreter, Chrome and permitted scratch required')
const frontend = fileURLToPath(new URL('../', import.meta.url)), project = path.dirname(frontend)
const owned = await mkdtemp(path.join(scratch, 'deksi-ai-integrated-'))
const profile = path.join(owned, 'profile'), password = randomBytes(32).toString('hex')
const checks = [], errors = [], external = [], apiFailures = []
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
let backend, chrome, vite, ws, send, passed = false, counts, backendOrigin
try {
  backend = spawn(python, ['-B', path.join(project, 'backend/indicators/tests/economic_engine_browser_server.py'), '--scratch', scratch, '--state-dir', owned, '--ai-review-test'], {
    cwd: project, env: { ...process.env, DEKSI_AI_BROWSER_PASSWORD: password }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  let diagnostics = ''
  backend.stdout.on('data', data => { diagnostics += data.toString() })
  backend.stderr.on('data', data => { diagnostics += data.toString() })
  for (let i = 0; i < 150; i++) {
    assert(backend.exitCode === null, 'Disposable backend exited before readiness')
    try { backendOrigin = `http://127.0.0.1:${JSON.parse(await readFile(path.join(owned, 'backend.json'), 'utf8')).port}`; break } catch {}
    await delay(100)
  }
  assert(backendOrigin, 'Disposable backend failed to publish readiness')
  const fixture = async (route, method = 'GET') => {
    const result = await fetch(backendOrigin + route, { method })
    assert(result.ok, `Synthetic control failed: ${result.status}`)
    return result.json()
  }
  const initial = await fixture('/__engine_qa/ai-state')
  assert.equal(initial.providerPosts, 0)
  vite = await createServer({ root: frontend, envDir: owned, configFile: false, cacheDir: path.join(owned, 'vite'), plugins: [react(), {
    name: 'real-engine-review-entry',
    resolveId(id) { if (id.startsWith('virtual:expert-')) return '\0' + id },
    load(id) {
      if (!id.startsWith('\0virtual:expert-')) return
      const admin = id === '\0virtual:expert-admin'
      // Keep testing the preserved live component explicitly while the dashboard uses saved copy.
      if (!admin) return `import React from 'react';import {createRoot} from 'react-dom/client';import {PublicEngineAIRequest} from '/src/features/dashboard/PublicEngineAIRequest.tsx';import {fetchGdp} from '/src/features/dashboard/economicEngineClient.ts';const data=await fetchGdp();createRoot(document.getElementById('root')).render(React.createElement(PublicEngineAIRequest,{data}));`
      return `import React from 'react';import {createRoot} from 'react-dom/client';import {AdminPublicEngineAIPage} from '/src/features/admin/AdminPublicEngineAIPage.tsx';createRoot(document.getElementById('root')).render(React.createElement(AdminPublicEngineAIPage));`
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (!['/__qa', '/__qa/admin'].includes(req.url)) return next()
        const entry = req.url === '/__qa/admin' ? 'admin' : 'public'
        res.setHeader('Content-Type', 'text/html')
        res.end(await server.transformIndexHtml(req.url, `<!doctype html><html><body><div id="root"></div><script type="module" src="/@id/__x00__virtual:expert-${entry}"></script></body></html>`))
      })
    },
  }], server: { host: '127.0.0.1', port: 0, hmr: false, ws: false, proxy: { '/api/': { target: backendOrigin, changeOrigin: false } } } })
  await vite.listen()
  const origin = `http://127.0.0.1:${vite.httpServer.address().port}`
  chrome = spawn(chromePath, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' })
  let port
  for (let i = 0; i < 100; i++) { try { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); if (port) break } catch {} await delay(100) }
  assert(port, 'Disposable Chrome not ready')
  const tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  ws = new WebSocket(tabs.find(tab => tab.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }) })
  let id = 0
  const pending = new Map()
  send = (method, params = {}) => new Promise((resolve, reject) => {
    const key = ++id, timer = setTimeout(() => { pending.delete(key); reject(Error('CDP timeout: ' + method)) }, 15000)
    pending.set(key, { resolve, reject, timer }); ws.send(JSON.stringify({ id: key, method, params }))
  })
  ws.addEventListener('message', event => {
    const msg = JSON.parse(event.data)
    if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.text)
    if (msg.method === 'Network.responseReceived' && new URL(msg.params.response.url).pathname.startsWith('/api/') && msg.params.response.status >= 500) apiFailures.push(msg.params.response.status)
    if (msg.method === 'Page.javascriptDialogOpening') void send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {})
    if (msg.method === 'Fetch.requestPaused') {
      const { requestId, request } = msg.params, url = new URL(request.url)
      const write = request.method === 'POST' && (/^\/api\/(auth\/login\/|public-engine-ai\/requests\/|admin\/public-engine-ai\/\d+\/review\/)$/.test(url.pathname))
      const allowed = url.origin === origin && (['GET', 'HEAD'].includes(request.method) || write)
      if (!allowed) external.push({ path: url.pathname, method: request.method })
      void send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', { requestId, ...(!allowed ? { errorReason: 'BlockedByClient' } : {}) }).catch(() => {})
    }
    const task = pending.get(msg.id)
    if (!task) return
    clearTimeout(task.timer); pending.delete(msg.id)
    if (msg.error) task.reject(Error(JSON.stringify(msg.error))); else task.resolve(msg.result)
  })
  const js = async expression => {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) throw Error('Browser evaluation failed')
    return result.result.value
  }
  const wait = async expression => { for (let i = 0; i < 160; i++) { if (await js(`Boolean(${expression})`)) return; await delay(75) } throw Error('UI condition not met: ' + expression) }
  const click = async text => {
    const point = await js(`(()=>{const b=[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===${JSON.stringify(text)}&&!x.disabled);if(!b)throw Error('Button unavailable');b.scrollIntoView({block:'center',behavior:'instant'});const r=b.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`)
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point })
  }
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable'); await send('Fetch.enable', { patterns: [{ urlPattern: 'http*' }] })
  await send('Page.navigate', { url: origin + '/__qa' })
  await wait('document.body.innerText.includes("Lihat penjelasan AI")')
  assert.equal((await fixture('/__engine_qa/ai-state')).requests, 0)
  checks.push('Public mount reads real deterministic fixture API without queueing or inference')
  await click('Lihat penjelasan AI'); await wait('document.body.innerText.includes("Menunggu antrean")')
  counts = await fixture('/__engine_qa/ai-state')
  assert.equal(counts.requests, 1); assert.equal(counts.providerPosts, 0)
  assert.equal((await fixture('/__engine_qa/process-ai', 'POST')).status, 'ready')
  await click('Periksa status tersimpan'); await wait('document.body.innerText.includes("SYNTHETIC QA:")')
  assert(await js('document.body.innerText.includes("Belum ditinjau ahli")'))
  checks.push('Real public POST -> worker with fake Gemini transport -> ready text readable before Admin review')
  const loggedIn = await js(`(async()=>{const t=(await(await fetch('/api/auth/csrf/')).json()).csrfToken;const r=await fetch('/api/auth/login/',{method:'POST',headers:{'Content-Type':'application/json','X-CSRFToken':t},body:JSON.stringify({identifier:'reviewer-sintetis',password:${JSON.stringify(password)}})});return r.ok})()`)
  assert(loggedIn, 'Disposable real Django session login must succeed')
  await send('Page.navigate', { url: origin + '/__qa/admin' })
  await wait('document.body.innerText.includes("Catat tinjauan ahli")')
  await js(`(()=>{for(const [prefix,value] of [['engine-ai-expert-','Ekonom Uji Integrasi'],['engine-ai-review-date-','2025-04-02']]){const el=document.querySelector('input[id^="'+prefix+'"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,value);el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))}document.querySelector('input[id^="engine-ai-reviewed-"]').click()})()`)
  await click('Catat tinjauan ahli'); await wait('document.body.innerText.includes("Tinjauan ahli tercatat untuk")')
  assert.equal((await fixture('/__engine_qa/ai-state')).reviews, 1)
  checks.push('Real authenticated CSRF-protected economist-review POST and exact audit readback')
  await send('Page.navigate', { url: origin + '/__qa' }); await wait('document.body.innerText.includes("Lihat penjelasan AI")')
  await click('Lihat penjelasan AI'); await wait('document.body.innerText.includes("Telah ditinjau ahli ekonomi")')
  assert(await js('document.body.innerText.includes("Ekonom Uji Integrasi")'))
  checks.push('Real public result carries version-bound expert identity, not invented from Admin approval')
  await send('Page.navigate', { url: origin + '/__qa/admin' }); await wait('document.body.innerText.includes("Tarik penjelasan dari publik")')
  await click('Tarik penjelasan dari publik'); await wait('document.body.innerText.includes("Penarikan penjelasan tercatat untuk")')
  await send('Page.navigate', { url: origin + '/__qa' }); await wait('document.body.innerText.includes("Lihat penjelasan AI")')
  await click('Lihat penjelasan AI'); await wait('document.body.innerText.includes("Penjelasan ditarik dari publik")')
  assert(!await js('document.body.innerText.includes("SYNTHETIC QA:")'))
  counts = await fixture('/__engine_qa/ai-state')
  assert.equal(counts.providerPosts, 1); assert.equal(counts.requests, 1); assert.equal(counts.quotaReservations, 1); assert.equal(counts.reviews, 2)
  assert.deepEqual(counts.values, initial.values)
  checks.push('Withdrawal hides public narrative, preserves both audit records and numbers, with no inference replay')
  assert.deepEqual(errors, []); assert.deepEqual(external, []); assert.deepEqual(apiFailures, [])
  passed = true
  console.log(JSON.stringify({ passed, checks, checkCount: checks.length, counts, realProviderCalls: 0, database: 'disposable in-memory SQLite' }))
} finally {
  if (ws?.readyState === WebSocket.OPEN) { try { await send('Browser.close') } catch {} ws.close() }
  if (chrome && chrome.exitCode === null) { await Promise.race([new Promise(resolve => chrome.once('exit', resolve)), delay(2000)]); if (chrome.exitCode === null) chrome.kill() }
  if (vite) await vite.close()
  await writeFile(path.join(owned, 'stop'), '')
  if (backend && backend.exitCode === null) {
    await Promise.race([new Promise(resolve => backend.once('exit', resolve)), delay(6000)])
    if (backend.exitCode === null) { backend.kill(); throw Error('Disposable backend did not stop cleanly') }
  }
  const cleanup = existsSync(path.join(owned, 'backend-cleanup.json')) ? JSON.parse(await readFile(path.join(owned, 'backend-cleanup.json'), 'utf8')) : null
  if (passed) assert(cleanup?.ownedDirectoryRemoved, 'Disposable DB/RAW cleanup must be confirmed')
  await writeFile(path.join(owned, 'receipt.json'), JSON.stringify({ passed, checks, counts, errors, external, apiFailures, cleanup, realProviderCalls: 0 }, null, 2))
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  console.log('Integration receipt: ' + path.join(owned, 'receipt.json'))
}
