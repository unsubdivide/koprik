'use strict'
// End-to-end test: two (and a third, unknown) peers on a private local DHT.
//   node test/e2e.js
const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const os = require('os')
const crypto = require('crypto')
const assert = require('assert')
const createTestnet = require('hyperdht/testnet')
const { Engine } = require('../src/engine')

const sleep = ms => new Promise(r => setTimeout(r, ms))
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
async function until (fn, ms = 30000, label = 'condition') {
  const t = Date.now()
  while (Date.now() - t < ms) { if (await fn()) return; await sleep(100) }
  throw new Error('Timed out waiting for ' + label)
}
const ok = msg => console.log('  ✓ ' + msg)

;(async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'koprik-'))
  const testnet = await createTestnet(5)
  const mk = name => new Engine({ dataDir: path.join(tmp, name, 'data'), downloadDir: path.join(tmp, name, 'downloads'), bootstrap: testnet.bootstrap }).start()

  // Real files on A's disk, in their own place.
  const src = path.join(tmp, 'A-disk')
  await fsp.mkdir(path.join(src, 'shot010', 'exr'), { recursive: true })
  const big = path.join(src, 'plate.mov')
  fs.writeFileSync(big, crypto.randomBytes(48 * 1024 * 1024))
  for (let i = 1; i <= 40; i++) fs.writeFileSync(path.join(src, 'shot010', 'exr', `frame_${String(i).padStart(4, '0')}.exr`), crypto.randomBytes(20000 + i * 1000))
  fs.writeFileSync(path.join(src, 'shot010', 'notes.txt'), 'hello from A')
  fs.writeFileSync(path.join(src, 'shot010', 'empty.bin'), '')
  fs.writeFileSync(path.join(src, 'secret.txt'), 'not shared')

  const A = await mk('A'); A.setName('Aziz')
  const B = await mk('B'); B.setName('Bek')
  const C = await mk('C')

  console.log('Contacts')
  A.addContact(B.key)
  await until(() => B.requests.has(A.key), 30000, 'B to see request from A')
  ok('B sees an incoming request from A (A typed B\'s key only)')
  B.addContact(A.key, 'Aziz')
  await until(() => A.peers.get(B.key)?.ready && B.peers.get(A.key)?.ready, 30000, 'connection')
  ok('connected after B accepted')
  assert.strictEqual(A.contactName(B.key), 'Bek'); ok('A learned B\'s display name automatically')

  C.addContact(A.key)
  await until(() => A.requests.has(C.key), 30000, 'A to see C')
  assert.ok(!A.peers.get(C.key)?.ready)
  await assert.rejects(async () => C.peerLs(A.key, 'x', ''), /offline/)
  ok('stranger C can only ask to connect; gets nothing else')

  console.log('Library & sharing')
  const renders = A.createFolder('Renders')
  const sub = A.createFolder('Shot 010', renders)
  const priv = A.createFolder('Private')
  assert.strictEqual(await A.addItems(renders, [big]), 1)
  assert.strictEqual(await A.addItems(sub, [path.join(src, 'shot010')]), 1)
  await A.addItems(priv, [path.join(src, 'secret.txt')])
  assert.ok(fs.existsSync(big)); ok('files stay where they are (only referenced)')

  let tree = await B.peerTree(A.key)
  assert.strictEqual(tree.length, 0); ok('nothing visible before sharing')
  A.setShares(renders, [B.key])
  tree = await B.peerTree(A.key)
  assert.deepStrictEqual(tree.map(f => f.name).sort(), ['Renders', 'Shot 010'])
  ok('shared folder + its sub-folder visible; Private hidden')
  assert.ok(!JSON.stringify(tree).includes(src)); ok('real disk paths are never sent')

  const shotItem = tree.find(f => f.name === 'Shot 010').items[0]
  const ls = await B.peerLs(A.key, shotItem.id, 'exr')
  assert.strictEqual(ls.length, 40); ok('browse inside a real folder (40 frames)')

  console.log('Security')
  const privItemId = A.library.getFolder(priv).items[0].id
  await assert.rejects(B.peerLs(A.key, shotItem.id, '../'), /Invalid path/); ok('"../" escape rejected')
  await assert.rejects(B.peerLs(A.key, shotItem.id, '..\\..'), /Invalid path/); ok('"..\\" escape rejected')
  await assert.rejects(B.peerLs(A.key, privItemId, ''), /not shared/); ok('unshared item rejected')

  console.log('Downloads')
  const t0 = Date.now()
  const g = await B.downloadFolder(A.key, renders)
  await until(() => B.downloads.groups().find(x => x.id === g)?.status === 'done', 60000, 'folder download')
  const secs = (Date.now() - t0) / 1000
  const dl = path.join(B.settings.data.downloadDir, 'Aziz', 'Renders')
  assert.strictEqual(sha(path.join(dl, 'plate.mov')), sha(big))
  for (let i = 1; i <= 40; i++) {
    const n = `frame_${String(i).padStart(4, '0')}.exr`
    assert.strictEqual(sha(path.join(dl, 'Shot 010', 'shot010', 'exr', n)), sha(path.join(src, 'shot010', 'exr', n)))
  }
  assert.strictEqual(fs.statSync(path.join(dl, 'Shot 010', 'shot010', 'empty.bin')).size, 0)
  ok(`folder (43 files, ~50 MB) downloaded, all hashes match (${secs.toFixed(1)}s)`)
  assert.ok(Math.abs(fs.statSync(path.join(dl, 'plate.mov')).mtimeMs - fs.statSync(big).mtimeMs) < 2000); ok('timestamps preserved')

  // Re-download: unchanged files are skipped, a changed one is fetched.
  fs.writeFileSync(path.join(src, 'shot010', 'exr', 'frame_0007.exr'), crypto.randomBytes(5000))
  fs.writeFileSync(path.join(src, 'shot010', 'exr', 'frame_0041.exr'), crypto.randomBytes(5000))
  const g2 = await B.downloadFolder(A.key, renders)
  await until(() => B.downloads.groups().find(x => x.id === g2)?.status === 'done', 60000, 're-download')
  const grp2 = B.downloads.groups().find(x => x.id === g2)
  assert.strictEqual(grp2.skipped, 42)
  assert.strictEqual(sha(path.join(dl, 'Shot 010', 'shot010', 'exr', 'frame_0007.exr')), sha(path.join(src, 'shot010', 'exr', 'frame_0007.exr')))
  ok('second download only fetched the 2 new/changed files (42 skipped)')

  console.log('Pause / resume')
  const huge = path.join(src, 'huge.bin')
  fs.writeFileSync(huge, crypto.randomBytes(160 * 1024 * 1024))
  const hugeFolder = A.createFolder('Big')
  await A.addItems(hugeFolder, [huge])
  A.setShares(hugeFolder, [B.key])
  const t2 = await B.peerTree(A.key)
  const hi = t2.find(f => f.name === 'Big').items[0]
  const g3 = await B.download(A.key, { itemId: hi.id, sub: '', name: hi.name, kind: 'file', size: hi.size, mtime: hi.mtime }, ['Big'])
  await until(() => { const x = B.downloads.groups().find(x => x.id === g3); return x && x.received > 20 * 1024 * 1024 }, 60000, 'partial')
  B.pauseGroup(g3)
  await sleep(500)
  const part = path.join(B.settings.data.downloadDir, 'Aziz', 'Big', 'huge.bin.koprik-part')
  const partSize = fs.statSync(part).size
  assert.ok(partSize > 0 && partSize < 160 * 1024 * 1024)
  ok(`paused with ${(partSize / 1048576).toFixed(0)} MB on disk`)
  B.resumeGroup(g3)
  await until(() => B.downloads.groups().find(x => x.id === g3)?.status === 'done', 90000, 'resume')
  assert.strictEqual(sha(path.join(B.settings.data.downloadDir, 'Aziz', 'Big', 'huge.bin')), sha(huge))
  ok('resumed from where it stopped; hash matches')

  console.log('Disconnect & auto-resume')
  fs.writeFileSync(huge, crypto.randomBytes(160 * 1024 * 1024)) // new content
  const later = new Date(Date.now() + 60000); fs.utimesSync(huge, later, later) // clearly newer
  const t3 = await B.peerTree(A.key)
  const hi3 = t3.find(f => f.name === 'Big').items[0]
  // Cut the connection from inside the data path once ~20 MB have arrived.
  let interrupted = false
  let cutAt = 0
  const origData = B.downloads.onData.bind(B.downloads)
  B.downloads.onData = (peer, id, chunk) => {
    origData(peer, id, chunk)
    const job = B.downloads.active.get(peer.key + ':' + id)
    if (!interrupted && job && job.received > 20 * 1024 * 1024) {
      interrupted = true
      cutAt = job.received
      peer.socket.destroy() // simulate network drop
    }
  }
  const g4 = await B.download(A.key, { itemId: hi3.id, sub: '', name: hi3.name, kind: 'file', size: hi3.size, mtime: hi3.mtime }, ['Big'])
  await until(() => interrupted, 30000, 'interruption')
  ok(`connection dropped at ${(cutAt / 1048576).toFixed(0)} MB while downloading`)
  await until(() => B.downloads.groups().find(x => x.id === g4)?.status === 'done', 120000, 'auto-resume')
  assert.strictEqual(sha(path.join(B.settings.data.downloadDir, 'Aziz', 'Big', 'huge.bin')), sha(huge))
  ok('reconnected automatically and finished; hash matches')

  console.log('Restart persistence')
  await B.stop()
  const B2 = await new Engine({ dataDir: path.join(tmp, 'B', 'data'), bootstrap: testnet.bootstrap }).start()
  assert.strictEqual(B2.key, B.key); assert.strictEqual(B2.contacts.length, 1)
  assert.ok(B2.downloads.groups().length >= 4)
  ok('identity, contacts and transfer history survive restart')

  await Promise.all([A.stop(), B2.stop(), C.stop()])
  await testnet.destroy()
  await fsp.rm(tmp, { recursive: true, force: true })
  console.log('\nAll tests passed')
  process.exit(0)
})().catch(err => { console.error('\nFAILED:', err); process.exit(1) })
