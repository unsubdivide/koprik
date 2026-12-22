'use strict'
// Phone access: a small web server for the local network only. A phone on the same
// Wi-Fi opens a page in its browser and exchanges files with this computer.
//
// - Off until the user turns it on. Only private (LAN) addresses are answered.
// - A phone gets in by scanning a one-time QR code shown on this computer, or by
//   asking, in which case someone has to press Allow here.
// - A phone sees only the files put on the Phone page (and, if switched on, the
//   user's Koprik folders). Real disk paths are never sent.
// - Uploads go to "<downloads>/Phone" and never overwrite anything.

const http = require('http')
const fs = require('fs')
const fsp = fs.promises
const net = require('net')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { EventEmitter } = require('events')
const { Transform } = require('stream')
const { pipeline } = require('stream/promises')
const qrcode = require('qrcode-generator')
const { safeJoin, assertInside } = require('../engine/library')
const { ZipPlan } = require('./zip')

const DEFAULT_PORT = 8390
const CODE_TTL = 10 * 60 * 1000
const ASK_TTL = 2 * 60 * 1000
const UPLOAD_TTL = 60 * 60 * 1000
const MAX_FILES = 50000
const IGNORE = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '.localized'])
const PART = '.koprik-part'

// Types a browser may show inside the page. Nothing here can run scripts.
const INLINE = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic', avif: 'image/avif', bmp: 'image/bmp',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav', ogg: 'audio/ogg', flac: 'audio/flac', pdf: 'application/pdf'
}
const WEB = path.join(__dirname, 'web')
const RENDERER = path.join(__dirname, '..', 'renderer')
const STATIC = {
  '/': [path.join(WEB, 'index.html'), 'text/html; charset=utf-8'],
  '/phone.js': [path.join(WEB, 'phone.js'), 'text/javascript; charset=utf-8'],
  '/phone.css': [path.join(WEB, 'phone.css'), 'text/css; charset=utf-8'],
  '/i18n.js': [path.join(RENDERER, 'i18n.js'), 'text/javascript; charset=utf-8'],
  '/icons.js': [path.join(RENDERER, 'icons.js'), 'text/javascript; charset=utf-8'],
  '/icon.png': [path.join(__dirname, '..', 'assets', 'icon.png'), 'image/png'],
  '/font-latin.woff2': [path.join(RENDERER, 'fonts', 'inter-latin-wght-normal.woff2'), 'font/woff2'],
  '/font-latin-ext.woff2': [path.join(RENDERER, 'fonts', 'inter-latin-ext-wght-normal.woff2'), 'font/woff2'],
  '/font-cyrillic.woff2': [path.join(RENDERER, 'fonts', 'inter-cyrillic-wght-normal.woff2'), 'font/woff2']
}

const token = (n = 18) => crypto.randomBytes(n).toString('base64url')
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex')
const extOf = name => path.extname(name).slice(1).toLowerCase()

function same (a, b) {
  const x = Buffer.from(sha(a)); const y = Buffer.from(sha(b))
  return crypto.timingSafeEqual(x, y)
}

function isLan (addr) {
  const a = String(addr || '').replace(/^::ffff:/, '')
  if (!net.isIPv4(a)) return a === '::1'
  const [p, q] = a.split('.').map(Number)
  return p === 127 || p === 10 || (p === 192 && q === 168) || (p === 172 && q >= 16 && q <= 31) || (p === 169 && q === 254)
}

const VIRTUAL = /vethernet|virtual|vmware|vbox|hyper-v|wsl|docker|^br-|^veth|virbr|tailscale|zerotier|hamachi|radmin|vpn|^tun|^tap|^utun|^wg|wireguard|loopback|bluetooth/i
function lanAddresses () {
  const out = []
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const i of list || []) {
      if (i.internal || !(i.family === 'IPv4' || i.family === 4) || !isLan(i.address)) continue
      const rank = (VIRTUAL.test(name) ? 10 : 0) + (i.address.startsWith('169.254.') ? 5 : 0) + (i.address.startsWith('192.168.') ? 0 : 1)
      out.push({ name, address: i.address, rank })
    }
  }
  return out.sort((a, b) => a.rank - b.rank)
}

function cleanFileName (name) {
  let n = String(name || '').split(/[\\/]/).pop().replace(/[<>:"|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_').replace(/[. ]+$/, '').replace(/^ +/, '')
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(n)) n = '_' + n
  if (n.length > 180) { const e = path.extname(n).slice(0, 20); n = n.slice(0, 180 - e.length) + e }
  return n || 'file'
}

function fail (status, message) { const e = new Error(message); e.status = status; return e }

function qrOf (text) {
  const q = qrcode(0, 'M')
  q.addData(text); q.make()
  const size = q.getModuleCount()
  let d = ''
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (q.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`
  return { size, d }
}

class PhoneServer extends EventEmitter {
  // engine: library, thumbs, settings, _notify(); t: translator getter
  constructor ({ file, engine, t }) {
    super()
    this.file = file
    this.engine = engine
    this.t = t || (() => s => s)
    let saved = {}
    try { saved = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {}
    this.data = { on: false, port: DEFAULT_PORT, folders: false, devices: [], offers: [], ...saved }
    this.server = null
    this.code = null
    this.asks = new Map()
    this.uploads = new Map()
    this.active = new Map()
    this.recent = []
    this.live = new Map() // device id -> Set of open responses
    this.error = ''
    this._seq = 0
    this._onLibrary = () => { if (this.data.folders) this._poke() }
  }

  _save () {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 2), { mode: 0o600 })
      fs.renameSync(this.file + '.tmp', this.file)
    } catch {}
  }

  _changed () { this.emit('changed') }

  // Tell open phone pages to reload their list.
  _poke () {
    clearTimeout(this._pokeTimer)
    this._pokeTimer = setTimeout(() => {
      for (const set of this.live.values()) for (const res of set) if (res.sse) res.write('event: changed\ndata: 1\n\n')
    }, 150)
  }

  get dir () { return path.join(this.engine.settings.data.downloadDir, 'Phone') }

  // ---------- on / off ----------------------------------------------------------

  async init () { if (this.data.on) await this.start().catch(() => {}) }

  async start () {
    if (this.server) return
    const server = http.createServer((req, res) => {
      this._handle(req, res).catch(err => {
        if (res.headersSent) return res.destroy()
        const status = err.status || (err.code === 'ENOENT' ? 404 : 500)
        this._json(res, status, { error: err.status ? err.message : status === 404 ? 'Not found' : 'Something went wrong' })
        if (!req.complete) req.resume()
      })
    })
    server.requestTimeout = 0 // a huge upload may take hours; Node's default would cut it at 5 minutes
    server.keepAliveTimeout = 30000
    server.on('clientError', (e, s) => s.destroy())
    const listen = port => new Promise((resolve, reject) => {
      const bad = e => { server.removeListener('listening', good); reject(e) }
      const good = () => { server.removeListener('error', bad); resolve() }
      server.once('error', bad); server.once('listening', good)
      server.listen(port, '0.0.0.0')
    })
    let ok = false; let last
    for (const port of [this.data.port, DEFAULT_PORT, DEFAULT_PORT + 1, DEFAULT_PORT + 2, 0]) {
      try { await listen(port); ok = true; break } catch (e) { last = e }
    }
    if (!ok) { this.error = String(last && last.message); this._changed(); throw last }
    server.on('error', () => {})
    this.server = server
    this.error = ''
    this.data.port = server.address().port
    this.data.on = true
    this._save()
    this._newCode()
    this._nets = JSON.stringify(lanAddresses())
    this._timers = [
      setInterval(() => { this._newCode(); this._changed() }, CODE_TTL),
      setInterval(() => this._tick(), 5000),
      setInterval(() => { for (const set of this.live.values()) for (const r of set) if (r.sse) r.write(':\n\n') }, 20000)
    ]
    this.engine.on('state', this._onLibrary)
    this._cleanParts()
    this._changed()
  }

  // remember=false is used when Koprik quits, so it comes back on next launch.
  async stop (remember = true) {
    if (remember) { this.data.on = false; this._save() }
    const s = this.server
    this.server = null
    for (const t of this._timers || []) clearInterval(t)
    clearTimeout(this._progressTimer); this._progressTimer = null
    this.engine.removeListener('state', this._onLibrary)
    this.asks.clear(); this.code = null
    if (s) await new Promise(resolve => { s.close(resolve); s.closeAllConnections() })
    await Promise.all([...this.uploads.values()].map(u => this._dropUpload(u)))
    this.live.clear(); this.active.clear()
    this._changed()
  }

  _newCode () { this.code = token(12) }

  _tick () {
    const now = Date.now()
    let dirty = false
    for (const [id, a] of this.asks) if (now - a.at > ASK_TTL) { this.asks.delete(id); dirty = true }
    for (const u of this.uploads.values()) if (!u.running && now - u.at > UPLOAD_TTL) this._dropUpload(u)
    const nets = JSON.stringify(lanAddresses())
    if (nets !== this._nets) { this._nets = nets; dirty = true }
    if (dirty) this._changed()
  }

  async _cleanParts () {
    try { for (const n of await fsp.readdir(this.dir)) if (n.startsWith('.') && n.endsWith(PART)) await fsp.rm(path.join(this.dir, n), { force: true }) } catch {}
  }

  // ---------- used by the Koprik window -------------------------------------------

  async state () {
    const on = !!this.server
    const urls = on
      ? lanAddresses().map(a => {
        const base = `http://${a.address}:${this.data.port}`
        return { name: a.name, address: a.address, url: base, qr: qrOf(`${base}/#${this.code}`) }
      })
      : []
    return {
      on,
      error: this.error,
      urls,
      folders: this.data.folders,
      dir: this.dir,
      devices: this.data.devices.map(d => ({ id: d.id, name: d.name, addedAt: d.addedAt, lastSeen: d.lastSeen, online: [...(this.live.get(d.id) || [])].some(r => r.sse) })),
      asks: [...this.asks.values()].filter(a => a.state === 'wait').map(a => ({ id: a.id, name: a.name, number: a.number })),
      offers: await Promise.all(this.data.offers.map(async o => {
        try { const st = await fsp.stat(o.path); return { ...o, size: st.isDirectory() ? null : st.size, missing: false } } catch { return { ...o, size: null, missing: true } }
      })),
      recent: this.recent,
      active: this.progress()
    }
  }

  progress () {
    return [...this.active.values()].map(a => {
      const secs = Math.max(0.5, (Date.now() - a.at) / 1000)
      return { id: a.id, name: a.name, device: a.device, dir: a.dir, size: a.size, done: a.done, speed: (a.done - a.from) / secs }
    })
  }

  async addOffers (paths) {
    let n = 0
    for (const p of Array.isArray(paths) ? paths : []) {
      const abs = path.resolve(String(p))
      if (this.data.offers.some(o => o.path === abs)) continue
      let st
      try { st = await fsp.stat(abs) } catch { continue }
      this.data.offers.unshift({ id: token(8), path: abs, name: path.basename(abs) || abs, kind: st.isDirectory() ? 'dir' : 'file', at: Date.now() })
      n++
    }
    if (n) { this._save(); this._poke(); this._changed() }
    return n
  }

  removeOffer (id) { this.data.offers = this.data.offers.filter(o => o.id !== id); this._save(); this._poke(); this._changed() }
  clearOffers () { this.data.offers = []; this._save(); this._poke(); this._changed() }
  setFolders (on) { this.data.folders = !!on; this._save(); this._poke(); this._changed() }

  answerAsk (id, yes) {
    const a = this.asks.get(id)
    if (!a || a.state !== 'wait') return
    a.state = yes ? 'ok' : 'no'
    a.at = Date.now()
    this._changed()
  }

  async removeDevice (id) {
    this.data.devices = this.data.devices.filter(d => d.id !== id)
    this._save()
    for (const r of this.live.get(id) || []) r.destroy()
    this.live.delete(id)
    await Promise.all([...this.uploads.values()].filter(u => u.device === id).map(u => this._dropUpload(u)))
    this._changed()
  }

  // ---------- requests -------------------------------------------------------------

  _json (res, status, body, headers = {}) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers })
    res.end(JSON.stringify(body))
  }

  async _body (req) {
    const parts = []; let n = 0
    for await (const c of req) { n += c.length; if (n > 16384) throw fail(413, 'Too large'); parts.push(c) }
    try { const v = JSON.parse(Buffer.concat(parts).toString() || '{}'); return v && typeof v === 'object' ? v : {} } catch { throw fail(400, 'Bad request') }
  }

  _device (req) {
    const m = /(?:^|;\s*)koprik_phone=([\w-]{20,64})/.exec(req.headers.cookie || '')
    if (!m) return null
    const h = sha(m[1])
    return this.data.devices.find(d => d.hash === h) || null
  }

  _admit (name) {
    const secret = token(32)
    const d = { id: token(6), name: String(name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40) || 'Phone', hash: sha(secret), addedAt: Date.now(), lastSeen: Date.now() }
    this.data.devices.push(d)
    this._save(); this._changed()
    const t = this.t()
    this.engine._notify(null, t('Phone connected'), t('{name} can now exchange files with this computer.', { name: d.name }), 'phone')
    return { 'set-cookie': `koprik_phone=${secret}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000` }
  }

  async _handle (req, res) {
    if (!isLan(req.socket.remoteAddress)) return req.socket.destroy()
    // Only answer to a bare IP address, so no website can reach us through a domain name it controls.
    const host = String(req.headers.host || '')
    if (!/^(\d{1,3}(\.\d{1,3}){3}|localhost)(:\d+)?$/.test(host)) throw fail(403, 'Forbidden')
    const url = new URL(req.url, 'http://phone')
    const p = url.pathname
    const q = k => url.searchParams.get(k) || ''

    if (req.method === 'GET' && STATIC[p]) {
      const [file, type] = STATIC[p]
      const buf = await fsp.readFile(file)
      res.writeHead(200, {
        'content-type': type,
        'cache-control': type.startsWith('font') ? 'max-age=604800' : 'no-cache',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
      })
      return res.end(buf)
    }
    if (!p.startsWith('/api/')) throw fail(404, 'Not found')
    if (req.method !== 'GET') {
      if (req.method !== 'POST' && req.method !== 'PUT') throw fail(405, 'Not allowed')
      if (req.headers.origin !== 'http://' + host) throw fail(403, 'Forbidden')
    }

    if (p === '/api/pair' && req.method === 'POST') {
      const b = await this._body(req)
      if (!this.code || !b.code || !same(b.code, this.code)) throw fail(403, 'This code was already used or has expired')
      this._newCode() // one phone per code
      return this._json(res, 200, { ok: true }, this._admit(b.name))
    }
    if (p === '/api/ask' && req.method === 'POST') {
      const b = await this._body(req)
      const ip = req.socket.remoteAddress
      for (const [id, a] of this.asks) if (a.ip === ip) this.asks.delete(id)
      if (this.asks.size >= 3) throw fail(429, 'Too many requests. Try again in a minute')
      const a = { id: token(), ip, name: String(b.name || 'Phone').replace(/[\u0000-\u001f]/g, '').slice(0, 40), number: String(crypto.randomInt(1000, 10000)), at: Date.now(), state: 'wait' }
      this.asks.set(a.id, a)
      const t = this.t()
      this.engine._notify(null, t('A phone wants to connect'), t('{name} · number {n}. Open the Phone page to allow it.', { name: a.name, n: a.number }), 'phone')
      this._changed()
      return this._json(res, 200, { id: a.id, number: a.number })
    }
    if (p === '/api/ask') {
      const a = this.asks.get(q('id'))
      if (!a) return this._json(res, 200, { state: 'gone' })
      if (a.state === 'wait') return this._json(res, 200, { state: 'wait' })
      this.asks.delete(a.id)
      return a.state === 'ok' ? this._json(res, 200, { state: 'ok' }, this._admit(a.name)) : this._json(res, 200, { state: 'no' })
    }

    const dev = this._device(req)
    if (!dev) throw fail(401, 'Not connected')
    dev.lastSeen = Date.now()
    if (!this.live.has(dev.id)) this.live.set(dev.id, new Set())
    const open = this.live.get(dev.id)
    open.add(res)
    res.on('close', () => { open.delete(res); if (res.sse) { this._save(); this._changed() } })

    if (req.method === 'GET') {
      if (p === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' })
        res.sse = true
        res.write('retry: 2000\n\n')
        return this._changed()
      }
      if (p === '/api/state') return this._json(res, 200, await this._phoneState())
      if (p === '/api/ls') return this._json(res, 200, await this._ls(q('src'), q('sub')))
      if (p === '/api/thumb') return this._thumb(res, q('src'), q('sub'))
      if (p === '/api/file') return this._sendFile(req, res, dev, q('src'), q('sub'), q('view') === '1')
      if (p === '/api/zip') return this._sendZip(req, res, dev, q('src'), q('sub'))
    }
    if (p === '/api/upload' && req.method === 'POST') return this._json(res, 200, await this._startUpload(dev, await this._body(req)))
    if (p === '/api/upload' && req.method === 'PUT') return this._json(res, 200, await this._takeUpload(req, dev, q('id'), Number(q('offset'))))
    throw fail(404, 'Not found')
  }

  // ---------- computer -> phone ------------------------------------------------------

  _folders () { return this.data.folders ? this.engine.library.folders.filter(f => !f.sent) : [] }

  async _phoneState () {
    const view = async (src, i) => {
      try { const st = await fsp.stat(i.path); return { src, name: i.name, kind: st.isDirectory() ? 'dir' : 'file', size: st.isDirectory() ? null : st.size, mtime: st.mtimeMs } } catch { return null }
    }
    const list = async (prefix, items) => (await Promise.all(items.map(i => view(prefix + i.id, i)))).filter(Boolean)
    const folders = this._folders()
    const ids = new Set(folders.map(f => f.id))
    return {
      name: this.engine.settings.data.name || os.hostname(),
      offers: await list('o:', this.data.offers),
      folders: await Promise.all(folders.map(async f => ({ id: f.id, name: f.name, parentId: ids.has(f.parentId) ? f.parentId : null, items: await list('l:', f.items) })))
    }
  }

  // Turn an id from the phone into a real path, if the phone may see it.
  async _resolve (src, sub) {
    let item = null
    if (src.startsWith('o:')) item = this.data.offers.find(o => o.id === src.slice(2))
    else if (src.startsWith('l:')) for (const f of this._folders()) item = item || f.items.find(i => i.id === src.slice(2))
    if (!item) throw fail(404, 'This file is no longer shared')
    if (!sub) return item.path
    let abs
    try { abs = safeJoin(item.path, sub); await assertInside(item.path, abs) } catch (e) { throw fail(404, 'Not found') }
    return abs
  }

  async _ls (src, sub) {
    const abs = await this._resolve(src, sub)
    const out = []
    for (const e of await fsp.readdir(abs, { withFileTypes: true })) {
      if (IGNORE.has(e.name) || e.isSymbolicLink() || !(e.isFile() || e.isDirectory())) continue
      try {
        const st = await fsp.stat(path.join(abs, e.name))
        out.push({ src, sub: sub ? sub + '/' + e.name : e.name, name: e.name, kind: e.isDirectory() ? 'dir' : 'file', size: e.isDirectory() ? null : st.size, mtime: st.mtimeMs })
      } catch {}
    }
    return out
  }

  async _thumb (res, src, sub) {
    const buf = await this.engine.thumbs.get(await this._resolve(src, sub))
    if (!buf) throw fail(404, 'No preview')
    res.writeHead(200, { 'content-type': 'image/jpeg', 'content-length': buf.length, 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' })
    res.end(buf)
  }

  _disposition (kind, name) {
    const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
    const utf8 = encodeURIComponent(name).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())
    return `${kind}; filename="${ascii}"; filename*=UTF-8''${utf8}`
  }

  _track (dev, dir, name, size, from = 0) {
    const a = { id: ++this._seq, device: dev.name, dir, name, size, from, done: from, at: Date.now() }
    this.active.set(a.id, a)
    this._progress()
    return a
  }

  _untrack (a) { this.active.delete(a.id); this._progress() }

  _progress () {
    if (this._progressTimer) return
    this._progressTimer = setTimeout(() => {
      this._progressTimer = null
      this.emit('progress', this.progress())
      if (this.active.size) this._progress()
    }, 500)
  }

  _meter (a, limit = Infinity) {
    return new Transform({
      highWaterMark: 1 << 20,
      transform (c, enc, cb) {
        a.done += c.length
        if (a.done > limit) return cb(new Error('Too much data'))
        cb(null, c)
      }
    })
  }

  async _sendFile (req, res, dev, src, sub, view) {
    const abs = await this._resolve(src, sub)
    const st = await fsp.stat(abs)
    if (!st.isFile()) throw fail(400, 'Not a file')
    const name = path.basename(abs)
    const inline = view && INLINE[extOf(name)]
    const etag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`
    const head = {
      'content-type': inline || 'application/octet-stream',
      'content-disposition': this._disposition(inline ? 'inline' : 'attachment', name),
      'accept-ranges': 'bytes',
      etag,
      'last-modified': new Date(st.mtimeMs).toUTCString(),
      'cache-control': 'private, no-cache',
      'x-content-type-options': 'nosniff'
    }
    let start = 0; let end = st.size - 1; let status = 200
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '')
    const fresh = !req.headers['if-range'] || req.headers['if-range'] === etag || req.headers['if-range'] === head['last-modified']
    if (m && fresh && (m[1] || m[2])) {
      if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])) } else start = Math.max(0, st.size - Number(m[2]))
      if (start > end) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end() }
      status = 206
      head['content-range'] = `bytes ${start}-${end}/${st.size}`
    }
    head['content-length'] = Math.max(0, end - start + 1)
    res.writeHead(status, head)
    if (!st.size) return res.end()
    const a = inline ? { done: 0 } : this._track(dev, 'out', name, st.size, start)
    try {
      await pipeline(fs.createReadStream(abs, { start, end, highWaterMark: 1 << 20 }), this._meter(a), res)
    } catch {} finally { if (!inline) this._untrack(a) }
  }

  // src: an item, "f:<koprik folder>" (with its sub-folders), or "all" (everything offered).
  async _sendZip (req, res, dev, src, sub) {
    const roots = []
    let name
    if (src === 'all') {
      name = 'Koprik'
      for (const o of this.data.offers) roots.push([o.path, o.name])
    } else if (src.startsWith('f:')) {
      const all = this._folders()
      const top = all.find(f => f.id === src.slice(2))
      if (!top) throw fail(404, 'This file is no longer shared')
      name = top.name
      const add = (f, rel) => {
        for (const i of f.items) roots.push([i.path, rel + i.name])
        for (const c of all) if (c.parentId === f.id) add(c, rel + cleanFileName(c.name) + '/')
      }
      add(top, '')
    } else {
      const abs = await this._resolve(src, sub)
      name = path.basename(abs)
      roots.push([abs, name])
    }
    const files = []; const used = new Set()
    const put = (abs, rel, st) => {
      const e = path.posix.extname(rel); let r = rel
      for (let i = 2; used.has(r.toLowerCase()); i++) r = `${rel.slice(0, rel.length - e.length)} (${i})${e}`
      used.add(r.toLowerCase())
      files.push({ abs, rel: r, size: st.size, mtime: st.mtimeMs })
      if (files.length > MAX_FILES) throw fail(413, 'Too many files for one ZIP')
    }
    const visit = async (abs, rel) => {
      for (const e of await fsp.readdir(abs, { withFileTypes: true }).catch(() => [])) {
        if (IGNORE.has(e.name) || e.isSymbolicLink()) continue
        const full = path.join(abs, e.name)
        if (e.isDirectory()) await visit(full, rel + '/' + e.name)
        else if (e.isFile()) { const st = await fsp.stat(full).catch(() => null); if (st) put(full, rel + '/' + e.name, st) }
      }
    }
    for (const [abs, rel] of roots) {
      const st = await fsp.stat(abs).catch(() => null)
      if (!st) continue
      if (st.isDirectory()) await visit(abs, rel)
      else if (st.isFile()) put(abs, rel, st)
    }
    if (!files.length) throw fail(404, 'Nothing to download (folder is empty)')
    const zip = new ZipPlan(files)
    const file = cleanFileName(name) + '.zip'
    res.writeHead(200, { 'content-type': 'application/zip', 'content-length': zip.size, 'content-disposition': this._disposition('attachment', file), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
    const a = this._track(dev, 'out', file, zip.size)
    try { await pipeline(zip.stream(), this._meter(a), res) } catch {} finally { this._untrack(a) }
  }

  // ---------- phone -> computer --------------------------------------------------------
  // The phone announces a file and gets back how much of it we already have, then
  // sends the rest. After a dropped connection it asks again and continues.

  async _startUpload (dev, b) {
    const size = Number(b.size)
    if (!/^[\w-]{8,64}$/.test(String(b.id)) || !Number.isSafeInteger(size) || size < 0) throw fail(400, 'Bad request')
    const key = dev.id + ':' + b.id
    let u = this.uploads.get(key)
    if (u && u.size !== size) throw fail(400, 'Bad request')
    if (u && u.saved) return { offset: size, done: true }
    if (!u) {
      if ([...this.uploads.values()].filter(x => x.device === dev.id && !x.saved).length >= 50) throw fail(429, 'Too many uploads at once')
      await fsp.mkdir(this.dir, { recursive: true })
      const fsinfo = await fsp.statfs(this.dir).catch(() => null)
      if (fsinfo && fsinfo.bavail * fsinfo.bsize < size + 50e6) throw fail(507, 'Not enough free space on the computer')
      u = { key, device: dev.id, size, name: cleanFileName(b.name), mtime: Number(b.mtime) || 0, part: path.join(this.dir, '.' + token(9) + PART), at: Date.now() }
      this.uploads.set(key, u)
      await fsp.writeFile(u.part, '')
    } else if (u.running) {
      // The previous connection died without us noticing: close it before continuing.
      u.req.destroy()
      await u.running
    }
    const have = (await fsp.stat(u.part)).size
    if (have === size) { await this._finishUpload(dev, u); return { offset: size, done: true } }
    return { offset: have, done: false }
  }

  async _takeUpload (req, dev, id, offset) {
    const u = this.uploads.get(dev.id + ':' + id)
    if (!u || u.saved || u.running) throw fail(409, 'Start again')
    if (Number(req.headers['content-length'] || 0) > u.size - offset) throw fail(400, 'Bad request')
    let release
    u.running = new Promise(resolve => { release = resolve })
    u.req = req
    const a = this._track(dev, 'in', u.name, u.size, offset)
    try {
      if ((await fsp.stat(u.part)).size !== offset) throw fail(409, 'Start again')
      await pipeline(req, this._meter(a, u.size), fs.createWriteStream(u.part, { flags: 'a', highWaterMark: 1 << 20 }))
    } catch (e) {
      throw e.status ? e : fail(e.code === 'ENOSPC' ? 507 : 400, e.code === 'ENOSPC' ? 'Not enough free space on the computer' : 'Upload interrupted')
    } finally {
      u.at = Date.now(); u.running = null; u.req = null
      this._untrack(a); release()
    }
    const have = (await fsp.stat(u.part)).size
    if (have !== u.size) return { offset: have, done: false }
    await this._finishUpload(dev, u)
    return { offset: have, done: true }
  }

  async _finishUpload (dev, u) {
    if (u.saved) return
    u.saved = true
    const ext = path.extname(u.name); const stem = u.name.slice(0, u.name.length - ext.length)
    let dest
    for (let i = 1; ; i++) {
      dest = path.join(this.dir, i === 1 ? u.name : `${stem} (${i})${ext}`)
      // Reserve the name first, so two uploads can't pick the same one and nothing is overwritten.
      try { await (await fsp.open(dest, 'wx')).close(); break } catch (e) { if (e.code !== 'EEXIST') { u.saved = false; throw e } }
    }
    try { await fsp.rename(u.part, dest) } catch (e) { u.saved = false; await fsp.rm(dest, { force: true }); throw e }
    if (u.mtime > 0) await fsp.utimes(dest, new Date(), new Date(u.mtime)).catch(() => {})
    this.recent.unshift({ id: token(6), name: path.basename(dest), path: dest, size: u.size, device: dev.name, at: Date.now() })
    this.recent.length = Math.min(this.recent.length, 100)
    this._announce(dev, u.name)
    this._changed()
  }

  // One notification per batch, not one per photo.
  _announce (dev, name) {
    this._batch = this._batch || { n: 0 }
    this._batch.n++; this._batch.name = name; this._batch.dev = dev.name
    clearTimeout(this._batchTimer)
    this._batchTimer = setTimeout(() => {
      const b = this._batch; this._batch = null
      const t = this.t()
      this.engine._notify(null, t('Received from {name}', { name: b.dev }), b.n === 1 ? b.name : (t.n ? t.n(b.n, 'file') : b.n + ' files'), 'phone')
    }, 1500)
  }

  async _dropUpload (u) {
    this.uploads.delete(u.key)
    if (u.saved) return
    if (u.running) { u.req.destroy(); await u.running }
    await fsp.rm(u.part, { force: true }).catch(() => {})
  }
}

// What the Koprik window may call.
PhoneServer.API = ['state', 'start', 'stop', 'addOffers', 'removeOffer', 'clearOffers', 'setFolders', 'answerAsk', 'removeDevice']

module.exports = { PhoneServer, isLan, cleanFileName }
