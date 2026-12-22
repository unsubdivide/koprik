'use strict'
// Dev harness: runs two real engines (profiles "a" and "b") on a private local
// DHT and serves the renderer over HTTP so the UI can be tested in a normal
// browser without Electron.   node dev/bridge.js  ->  http://localhost:5199/?p=a
const http = require('http')
const fs = require('fs')
const path = require('path')
const os = require('os')
const createTestnet = require('hyperdht/testnet')
const { Engine } = require('../src/engine')
const { PhoneServer } = require('../src/phone/server')
const jpeg = require('jpeg-js')
const { execFileSync } = require('child_process')

// Stand-in for the OS thumbnailer: decode JPEG, shrink, re-encode.
async function osThumb (file, size) {
  if (!/\.jpe?g$/i.test(file)) return null
  const img = jpeg.decode(fs.readFileSync(file), { useTArray: true })
  const k = Math.min(1, size / Math.max(img.width, img.height))
  const w = Math.round(img.width * k); const h = Math.round(img.height * k)
  const out = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const si = (Math.floor(y / k) * img.width + Math.floor(x / k)) * 4; const di = (y * w + x) * 4
    out[di] = img.data[si]; out[di + 1] = img.data[si + 1]; out[di + 2] = img.data[si + 2]; out[di + 3] = 255
  }
  return jpeg.encode({ data: out, width: w, height: h }, 82).data
}

const PORT = Number(process.env.PORT || 5199)
const ROOT = path.join(__dirname, '..', 'src', 'renderer')
const TMP = process.env.KOPRIK_DEV_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'koprik-dev-'))

const shim = `
window.koprik = (() => {
  const p = new URLSearchParams(location.search).get('p') || 'a'
  const handlers = {}
  const es = new EventSource('/events?p=' + p)
  ;['state', 'transfers', 'peer-changed', 'activity', 'toast', 'open-chat', 'notifications', 'phone', 'phone-progress'].forEach(ch => es.addEventListener(ch, e => (handlers[ch] || []).forEach(fn => fn(JSON.parse(e.data)))))
  const post = async (url, body) => {
    const r = await fetch(url + '?p=' + p, { method: 'POST', body: JSON.stringify(body) })
    const j = await r.json()
    if (!j.ok) throw new Error(j.error)
    return j.data
  }
  return {
    call: (method, ...args) => post('/call', { method, args }),
    phone: (method, ...args) => post('/phone', { method, args }),
    pick: kind => post('/pick', { kind }),
    reveal: p => post('/reveal', { p }),
    open: p => post('/reveal', { p }),
    copy: text => { window.__copied = text; return navigator.clipboard?.writeText(text).catch(() => {}) },
    pathForFile: f => f.path || (f.name && f.name.startsWith('/') ? f.name : ''),
    win: () => {},
    pickAvatar: () => post('/avatar', {}),
    setTitlebar: () => {},
    prefs: async () => ({ ...JSON.parse(localStorage.getItem('koprik.prefs.' + p) || '{"lang":"en","closeToTray":true,"startAtLogin":false,"autoUpdate":true}'), platform: 'win32', packaged: true, update: window.__update || { status: 'idle', current: '0.6.0', auto: true } }),
    setPrefs: async patch => { const cur = JSON.parse(localStorage.getItem('koprik.prefs.' + p) || '{"lang":"en","closeToTray":true,"startAtLogin":false,"autoUpdate":true}'); const next = { ...cur, ...patch }; localStorage.setItem('koprik.prefs.' + p, JSON.stringify(next)); return next },
    checkUpdate: async () => { const st = { status: 'ready', current: '0.6.0', version: '0.6.1', auto: true, notes: 'Faster resume' }; window.__update = st; (handlers.update || []).forEach(fn => fn(st)); return st },
    installUpdate: async () => true,
    openUrl: () => {},
    savePaste: async (name, bytes) => { let bin = ''; for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)); return post('/paste', { name, b64: btoa(bin) }) },
    platform: 'win32',
    on: (ch, fn) => { (handlers[ch] = handlers[ch] || []).push(fn); return () => {} }
  }
})()`

;(async () => {
  const testnet = await createTestnet(4)
  const engines = {}
  const picks = {}
  for (const p of ['a', 'b']) {
    const dir = path.join(TMP, p)
    engines[p] = await new Engine({ dataDir: path.join(dir, 'data'), downloadDir: path.join(dir, 'downloads'), bootstrap: testnet.bootstrap, osThumb }).start()
    // Sample "disk" content to pick from.
    const disk = path.join(dir, 'disk')
    fs.mkdirSync(path.join(disk, 'SH010_comp', 'exr'), { recursive: true })
    const frame0 = path.join(disk, 'frame0.exr')
    execFileSync(process.execPath, [path.join(__dirname, '..', 'test', 'make-exr.mjs'), frame0, '960', '540', '0.1'])
    for (let i = 1001; i <= 1048; i++) {
      const f = path.join(disk, 'SH010_comp', 'exr', `SH010_comp_v003.${i}.exr`)
      if (i <= 1003) execFileSync(process.execPath, [path.join(__dirname, '..', 'test', 'make-exr.mjs'), f, '960', '540', String((i - 1001) / 3)])
      else fs.copyFileSync(frame0, f)
    }
    fs.unlinkSync(frame0)
    for (const j of (process.env.KOPRIK_JPGS || '').split(',').filter(Boolean)) fs.copyFileSync(j, path.join(disk, path.basename(j)))
    fs.writeFileSync(path.join(disk, 'SH010_comp', 'notes.txt'), 'Final comp, approved by client')
    fs.writeFileSync(path.join(disk, 'plate_A001_C004.mov'), Buffer.alloc(64 * 1024 * 1024, 7))
    fs.writeFileSync(path.join(disk, 'grade_LUT.cube'), 'LUT_3D_SIZE 33\n')
    const jpgs = fs.readdirSync(disk).filter(n => /\.jpe?g$/i.test(n)).map(n => path.join(disk, n))
    picks[p] = { files: [path.join(disk, 'plate_A001_C004.mov'), path.join(disk, 'grade_LUT.cube'), ...jpgs, path.join(disk, 'SH010_comp', 'exr', 'SH010_comp_v003.1002.exr')], folders: [path.join(disk, 'SH010_comp')], downloadDir: [path.join(dir, 'downloads2')], image: [] }
  }
  engines.a.setName('Aziz'); engines.b.setName('Bek')
  // KOPRIK_PEERS="Timur,Kamila" adds extra scripted contacts (for demos and screenshots), driven through /__peer.
  const extra = []
  for (const name of (process.env.KOPRIK_PEERS || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const dir = path.join(TMP, 'x' + extra.length)
    const e = await new Engine({ dataDir: path.join(dir, 'data'), downloadDir: path.join(dir, 'downloads'), bootstrap: testnet.bootstrap, osThumb }).start()
    e.setName(name)
    extra.push(e)
  }

  const phones = {}
  const clients = { a: new Set(), b: new Set() }
  const sse = (p, ev, data) => { for (const res of clients[p]) res.write(`event: ${ev}\ndata: ${JSON.stringify(data ?? null)}\n\n`) }
  for (const p of ['a', 'b']) {
    engines[p].on('state', () => sse(p, 'state'))
    engines[p].on('transfers', t => sse(p, 'transfers', t))
    engines[p].on('peer-changed', k => sse(p, 'peer-changed', k))
    engines[p].on('activity', a => sse(p, 'activity', a))
    engines[p].on('notify', n => sse(p, 'toast', n))
    engines[p].on('notifications', () => sse(p, 'notifications'))
    phones[p] = new PhoneServer({ file: path.join(TMP, p, 'phone.json'), engine: engines[p] })
    phones[p].on('changed', () => sse(p, 'phone'))
    phones[p].on('progress', x => sse(p, 'phone-progress', x))
  }

  const body = req => new Promise(r => { let s = ''; req.on('data', d => (s += d)); req.on('end', () => r(s ? JSON.parse(s) : {})) })
  http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x')
    const p = url.searchParams.get('p') === 'b' ? 'b' : 'a'
    try {
      if (url.pathname === '/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
        res.write(':ok\n\n')
        clients[p].add(res)
        req.on('close', () => clients[p].delete(res))
        return
      }
      if (url.pathname === '/__avatar') { const b = await body(req); await engines[p].setAvatar(b.url); res.writeHead(200); return res.end('{}') }
      if (req.method === 'POST') {
        const b = await body(req)
        let data
        if (url.pathname === '/__peer') {
          if (!Engine.API.includes(b.method)) throw new Error('bad method')
          data = await extra[b.i][b.method](...(b.args || []))
        } else if (url.pathname === '/call') {
          if (!Engine.API.includes(b.method)) throw new Error('bad method')
          data = await engines[p][b.method](...(b.args || []))
        } else if (url.pathname === '/phone') {
          if (!PhoneServer.API.includes(b.method)) throw new Error('bad method')
          data = await phones[p][b.method](...(b.args || []))
        } else if (url.pathname === '/pick') data = picks[p][b.kind] || []
        else if (url.pathname === '/reveal') data = null
        else if (url.pathname === '/avatar') data = null
        else if (url.pathname === '/paste') { const f = path.join(TMP, p, 'pasted-' + Date.now() + '-' + String(b.name).replace(/[^\w. -]/g, '_')); fs.writeFileSync(f, Buffer.from(b.b64, 'base64')); data = f }
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ ok: true, data }))
      }
      if (url.pathname === '/shim.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(shim) }
      if (url.pathname === '/__keys') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ a: engines.a.key, b: engines.b.key, extra: extra.map(e => e.key), tmp: TMP })) }
      const file = path.join(ROOT, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname).replace(/^([/\\])+/, ''))
      if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end() }
      let content = fs.readFileSync(file)
      if (file.endsWith('index.html')) content = content.toString().replace('<script src="app.js">', '<script src="/shim.js"></script><script src="app.js">')
      const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' }
      res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' })
      res.end(content)
    } catch (err) {
      res.writeHead(req.method === 'POST' ? 200 : 404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: false, error: err.message }))
    }
  }).listen(PORT, () => console.log(`Koprik dev bridge: http://localhost:${PORT}/?p=a  and  ?p=b   (data in ${TMP})`))
})()
