'use strict'
// Phone access: pairing, permissions, downloads (ranges, ZIP), resumable uploads.
const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const crypto = require('crypto')
const { EventEmitter } = require('events')
const { execFileSync } = require('child_process')
const { Library } = require('../src/engine/library')
const { PhoneServer, isLan, cleanFileName } = require('../src/phone/server')

const ok = m => console.log('  ✔ ' + m)
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const until = async (fn, what) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await sleep(50) } throw new Error('timeout: ' + what) }

;(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'koprik-phone-'))
  const disk = path.join(tmp, 'disk'); fs.mkdirSync(path.join(disk, 'Shoot', 'Day 1'), { recursive: true })
  const secret = path.join(tmp, 'secret.txt'); fs.writeFileSync(secret, 'private')
  const big = path.join(disk, 'Съёмка №1.mov'); fs.writeFileSync(big, crypto.randomBytes(5 * 1024 * 1024 + 3))
  fs.writeFileSync(path.join(disk, 'Shoot', 'a.txt'), 'aaa'); fs.writeFileSync(path.join(disk, 'Shoot', 'empty.txt'), ''); fs.writeFileSync(path.join(disk, 'Shoot', 'Day 1', 'рассвет.jpg'), crypto.randomBytes(70000))
  fs.writeFileSync(path.join(disk, 'page.html'), '<script>alert(1)</script>')
  try { fs.symlinkSync(secret, path.join(disk, 'Shoot', 'link.txt')) } catch {}

  const engine = new EventEmitter()
  engine.library = new Library({ data: { folders: [] }, save () {} }, () => engine.emit('state'))
  engine.settings = { data: { name: 'Studio PC', downloadDir: path.join(tmp, 'dl') } }
  engine.thumbs = { get: async () => null }
  const notes = []
  engine._notify = (k, t, b) => notes.push([t, b])
  const S = new PhoneServer({ file: path.join(tmp, 'phone.json'), engine })
  S.data.port = 0
  await S.start()
  const port = S.data.port
  const base = `http://127.0.0.1:${port}`

  const call = (method, p, { cookie, body, headers = {}, origin = base } = {}) => new Promise((resolve, reject) => {
    const r = http.request(base + p, { agent: false, method, headers: { ...(method === 'GET' ? {} : { origin }), ...(cookie ? { cookie } : {}), ...headers } }, res => {
      const c = []; res.on('data', d => c.push(d)); res.on('error', reject)
      res.on('end', () => { const buf = Buffer.concat(c); let json; try { json = JSON.parse(buf) } catch {} resolve({ status: res.statusCode, headers: res.headers, buf, json }) })
    })
    r.on('error', reject)
    r.end(body === undefined ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body))
  })
  const cookieOf = r => r.headers['set-cookie'][0].split(';')[0]

  console.log('Connecting')
  assert.ok(isLan('192.168.1.4') && isLan('10.0.0.1') && isLan('172.20.1.1') && isLan('::ffff:192.168.0.2'))
  assert.ok(!isLan('8.8.8.8') && !isLan('172.32.0.1') && !isLan('192.169.0.1') && !isLan('2a00::1') && !isLan(''))
  ok('only local network addresses are accepted')
  for (const p of ['/api/state', '/api/ls?src=o:x', '/api/file?src=o:x', '/api/zip?src=all', '/api/events']) assert.strictEqual((await call('GET', p)).status, 401, p)
  assert.strictEqual((await call('POST', '/api/upload', { body: { id: 'abcdefgh', size: 1, name: 'x' } })).status, 401)
  ok('nothing is readable or writable before a phone is connected')
  assert.strictEqual((await call('GET', '/', { headers: { host: 'evil.example:' + port } })).status, 403)
  const code = S.code
  assert.strictEqual((await call('POST', '/api/pair', { body: { code }, origin: 'http://evil.example' })).status, 403)
  assert.strictEqual((await call('POST', '/api/pair', { body: { code: 'wrong' } })).status, 403)
  ok('other websites and wrong codes are refused')
  const paired = await call('POST', '/api/pair', { body: { code, name: 'Pixel 9' } })
  assert.strictEqual(paired.status, 200)
  assert.match(paired.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/)
  const cookie = cookieOf(paired)
  assert.strictEqual((await call('POST', '/api/pair', { body: { code } })).status, 403)
  assert.ok(!fs.readFileSync(path.join(tmp, 'phone.json'), 'utf8').includes(cookie.split('=')[1]))
  ok('QR code works once, and the phone\'s key is stored only as a hash')
  const ask = (await call('POST', '/api/ask', { body: { name: 'iPhone' } })).json
  assert.strictEqual((await call('GET', '/api/ask?id=' + ask.id)).json.state, 'wait')
  const shown = (await S.state()).asks[0]
  assert.strictEqual(shown.number, ask.number)
  S.answerAsk(shown.id, true)
  const allowed = await call('GET', '/api/ask?id=' + ask.id)
  assert.strictEqual(allowed.json.state, 'ok')
  const cookie2 = cookieOf(allowed)
  const ask2 = (await call('POST', '/api/ask', { body: {} })).json
  S.answerAsk((await S.state()).asks[0].id, false)
  const denied = await call('GET', '/api/ask?id=' + ask2.id)
  assert.ok(denied.json.state === 'no' && !denied.headers['set-cookie'])
  ok('a phone can also ask, and gets in only after Allow on the computer')

  console.log('Computer to phone')
  assert.strictEqual(await S.addOffers([big, path.join(disk, 'Shoot'), path.join(disk, 'page.html'), big, '/nope']), 3)
  let st = (await call('GET', '/api/state', { cookie })).json
  assert.ok(st.offers.length === 3 && !JSON.stringify(st).includes(tmp.replace(/\\/g, '\\\\')) && !JSON.stringify(st).includes('disk'))
  ok('the phone sees offered files, never their paths on disk')
  const src = n => st.offers.find(o => o.name === n).src
  const f = await call('GET', '/api/file?src=' + src('Съёмка №1.mov'), { cookie })
  assert.ok(f.buf.equals(fs.readFileSync(big)) && f.headers['content-disposition'].includes("UTF-8''" + encodeURIComponent('Съёмка №1.mov')))
  const part = await call('GET', '/api/file?src=' + src('Съёмка №1.mov'), { cookie, headers: { range: 'bytes=1000000-1999999' } })
  assert.ok(part.status === 206 && part.buf.equals(fs.readFileSync(big).subarray(1000000, 2000000)))
  assert.strictEqual((await call('GET', '/api/file?src=' + src('Съёмка №1.mov'), { cookie, headers: { range: 'bytes=99999999-' } })).status, 416)
  assert.strictEqual((await call('GET', '/api/file?src=' + src('Съёмка №1.mov'), { cookie, headers: { range: 'bytes=5-9', 'if-range': '"old"' } })).status, 200)
  ok('files arrive intact, and interrupted downloads can continue')
  const html = await call('GET', '/api/file?view=1&src=' + src('page.html'), { cookie })
  assert.ok(html.headers['content-type'] === 'application/octet-stream' && html.headers['content-disposition'].startsWith('attachment'))
  ok('web pages and scripts are never opened inside the page')
  const dir = src('Shoot')
  const ls = (await call('GET', '/api/ls?src=' + dir, { cookie })).json.map(e => e.name).sort()
  assert.deepStrictEqual(ls, ['Day 1', 'a.txt', 'empty.txt'])
  for (const sub of ['../secret.txt', '..\\secret.txt', '/etc/passwd', 'Day 1/../../../secret.txt', 'link.txt', 'C:/x', 'a.txt/..']) {
    assert.strictEqual((await call('GET', `/api/file?src=${dir}&sub=${encodeURIComponent(sub)}`, { cookie })).status, 404, sub)
  }
  ok('a phone cannot climb out of an offered folder')
  const z = await call('GET', '/api/zip?src=all', { cookie })
  assert.strictEqual(z.buf.length, Number(z.headers['content-length']))
  const zf = path.join(tmp, 'all.zip'); fs.writeFileSync(zf, z.buf)
  let py = null
  for (const exe of ['python3', 'python']) { try { py = execFileSync(exe, ['-c', 'import zipfile,sys;z=zipfile.ZipFile(sys.argv[1]);assert z.testzip() is None;print(len(z.namelist()));print(ascii(sorted(z.namelist())))', zf]).toString(); break } catch (e) { if (e.code !== 'ENOENT') throw e } }
  if (py) assert.ok(py.startsWith('5') && py.includes('Shoot/Day 1/'), py)
  ok('a whole selection downloads as one valid ZIP')
  const fo = engine.library.createFolder('Client A'); const sub = engine.library.createFolder('Finals', fo.id)
  await engine.library.addItems(sub.id, [big])
  st = (await call('GET', '/api/state', { cookie })).json
  const item = 'l:' + engine.library.getFolder(sub.id).items[0].id
  assert.ok(st.folders.length === 0 && (await call('GET', '/api/file?src=' + item, { cookie })).status === 404 && (await call('GET', '/api/zip?src=f:' + fo.id, { cookie })).status === 404)
  S.setFolders(true)
  assert.strictEqual((await call('GET', '/api/state', { cookie })).json.folders.length, 2)
  assert.strictEqual((await call('GET', '/api/zip?src=f:' + fo.id, { cookie })).status, 200)
  ok('Koprik folders stay hidden until they are switched on')

  console.log('Phone to computer')
  const data = crypto.randomBytes(3 * 1024 * 1024)
  const up = (id, name, size, c = cookie) => call('POST', '/api/upload', { cookie: c, body: { id, name, size, mtime: 1700000000000 } })
  const put = (id, offset, body, c = cookie) => call('PUT', `/api/upload?id=${id}&offset=${offset}`, { cookie: c, body })
  assert.strictEqual((await up('photo-0001', 'IMG 1.jpg', data.length)).json.offset, 0)
  // Drop the connection in the middle.
  await new Promise(resolve => {
    const r = http.request(`${base}/api/upload?id=photo-0001&offset=0`, { method: 'PUT', headers: { cookie, origin: base, 'content-length': data.length } })
    r.on('error', resolve); r.write(data.subarray(0, 1200000), () => setTimeout(() => r.destroy(), 100))
  })
  const again = (await up('photo-0001', 'IMG 1.jpg', data.length)).json
  assert.ok(again.offset > 0 && again.offset <= 1200000 && !again.done, JSON.stringify(again))
  assert.strictEqual((await put('photo-0001', 0, data)).status, 409)
  assert.ok((await put('photo-0001', again.offset, data.subarray(again.offset))).json.done)
  const phoneDir = path.join(tmp, 'dl', 'Phone')
  assert.ok(fs.readFileSync(path.join(phoneDir, 'IMG 1.jpg')).equals(data))
  assert.strictEqual(Math.round(fs.statSync(path.join(phoneDir, 'IMG 1.jpg')).mtimeMs), 1700000000000)
  ok('an upload that lost its connection continues where it stopped')
  await up('photo-0002', 'IMG 1.jpg', 3); await put('photo-0002', 0, Buffer.from('two'))
  assert.ok(fs.readFileSync(path.join(phoneDir, 'IMG 1.jpg')).equals(data) && fs.readFileSync(path.join(phoneDir, 'IMG 1 (2).jpg'), 'utf8') === 'two')
  ok('a file with the same name never overwrites the first one')
  await up('photo-0003', '../../evil.exe', 2); await put('photo-0003', 0, Buffer.from('hi'))
  assert.ok(fs.existsSync(path.join(phoneDir, 'evil.exe')) && !fs.existsSync(path.join(tmp, 'evil.exe')))
  assert.strictEqual(cleanFileName('CON.txt'), '_CON.txt'); assert.strictEqual(cleanFileName('a\u202egpj.exe'), 'a_gpj.exe'); assert.strictEqual(cleanFileName('..'), 'file')
  ok('file names cannot point outside the Phone folder')
  await up('photo-0004', 'small.bin', 4)
  assert.strictEqual((await put('photo-0004', 0, Buffer.alloc(500000)).catch(() => ({ status: 400 }))).status, 400)
  assert.ok(!fs.existsSync(path.join(phoneDir, 'small.bin')))
  assert.strictEqual((await put('photo-0004', 0, Buffer.from('x'), cookie2)).status, 409)
  assert.strictEqual((await up('photo-0005', 'huge.bin', 9e15)).status, 507)
  assert.ok((await up('photo-0006', 'zero.txt', 0)).json.done && fs.statSync(path.join(phoneDir, 'zero.txt')).size === 0)
  ok('too much data, a full disk and other phones\' uploads are refused')
  await until(() => notes.some(n => n[0] === 'Received from Pixel 9' || n[0].startsWith('Received from')), 'notification')
  assert.strictEqual(notes.filter(n => n[0].startsWith('Received from')).length, 1)
  ok('several files make one notification')

  console.log('Leaving')
  const ev = http.get(`${base}/api/events`, { headers: { cookie } }); let closed = false
  ev.on('response', r => { r.on('close', () => { closed = true }); r.on('error', () => {}); r.resume() }); ev.on('error', () => {})
  await until(async () => (await S.state()).devices.find(d => d.name === 'Pixel 9').online, 'online')
  await S.removeDevice((await S.state()).devices.find(d => d.name === 'Pixel 9').id)
  await until(() => closed, 'stream closed')
  assert.strictEqual((await call('GET', '/api/state', { cookie })).status, 401)
  assert.strictEqual((await call('GET', '/api/state', { cookie: cookie2 })).status, 200)
  ok('a disconnected phone loses access at once, others stay')
  await S.stop(false)
  await assert.rejects(call('GET', '/'))
  const S2 = new PhoneServer({ file: path.join(tmp, 'phone.json'), engine })
  await S2.init()
  assert.ok(S2.server && S2.data.port === port && (await call('GET', '/api/state', { cookie: cookie2 })).status === 200)
  await S2.stop()
  const S3 = new PhoneServer({ file: path.join(tmp, 'phone.json'), engine }); await S3.init()
  assert.ok(!S3.server)
  assert.ok(!fs.readdirSync(phoneDir).some(n => n.endsWith('.koprik-part')))
  ok('it comes back after a restart, stays off once turned off, and leaves no partial files')

  fs.rmSync(tmp, { recursive: true, force: true })
  console.log('\nAll phone tests passed')
  process.exit(0)
})().catch(err => { console.error('\nFAILED:', err); process.exit(1) })
