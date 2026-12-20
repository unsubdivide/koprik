'use strict'
// Tests for invites, share expiry, chat, receipts, stats, notes, previews and speed limits.
//   node test/features.js
const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const os = require('os')
const crypto = require('crypto')
const assert = require('assert')
const createTestnet = require('hyperdht/testnet')
const { Engine } = require('../src/engine')

const sleep = ms => new Promise(r => setTimeout(r, ms))
async function until (fn, ms = 30000, label = 'condition') {
  const t = Date.now()
  while (Date.now() - t < ms) { if (await fn()) return; await sleep(100) }
  throw new Error('Timed out waiting for ' + label)
}
const ok = msg => console.log('  ✓ ' + msg)
const ready = (X, Y) => X.peers.get(Y.key)?.ready && Y.peers.get(X.key)?.ready

;(async () => {
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'koprik-f-'))
  const testnet = await createTestnet(5)
  const mk = async (name, display) => {
    const e = await new Engine({ dataDir: path.join(tmp, name, 'data'), downloadDir: path.join(tmp, name, 'dl'), bootstrap: testnet.bootstrap }).start()
    e.setName(display)
    return e
  }
  const A = await mk('A', 'Studio') // owner
  const B = await mk('B', 'Client One')
  const C = await mk('C', 'Client Two')
  const D = await mk('D', 'Stranger')
  const notes = []
  A.on('notify', n => notes.push(n))

  // Owner's files
  const disk = path.join(tmp, 'disk')
  await fsp.mkdir(disk, { recursive: true })
  const plate = path.join(disk, 'plate.mov'); fs.writeFileSync(plate, crypto.randomBytes(6 * 1024 * 1024))
  const exr = path.join(disk, 'beauty.1001.exr')
  require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'make-exr.mjs'), exr])
  const sh010 = A.createFolder('SH010')
  await A.addItems(sh010, [plate, exr])
  A.setNote(sh010, 'Final comp v3, approved')

  console.log('Invites')
  const code = A.createInvite(sh010, { singleUse: true })
  assert.match(code, /^koprik:[a-z0-9]{52}:[a-z0-9]+$/)
  B.joinInvite(code)
  await until(() => ready(A, B), 30000, 'B connected through invite')
  ok('client joined with one code: no key swap, no accept click')
  const treeB = await B.peerTree(A.key)
  assert.deepStrictEqual(treeB.map(f => f.name), ['SH010'])
  assert.strictEqual(treeB[0].note, 'Final comp v3, approved')
  ok('client sees exactly the invited folder, with its note')
  assert.strictEqual(A.invites[0].uses.length, 1)
  assert.strictEqual(A.invites[0].uses[0].name, 'Client One')
  assert.ok(A.events(B.key).some(e => e.t === 'joined'))
  assert.ok(notes.some(n => /joined/.test(n.title)))
  ok('owner sees who used the code (+ notification)')

  C.joinInvite(code)
  await until(() => C.contact(A.key).inviteError, 30000, 'C refused')
  assert.match(C.contact(A.key).inviteError, /already used/)
  assert.ok(!ready(A, C))
  ok('single-use code refused the second time')

  const shortCode = A.createInvite(sh010, { validFor: 1, singleUse: false })
  await sleep(20)
  D.joinInvite(shortCode)
  await until(() => D.contact(A.key).inviteError, 30000, 'D refused (expired)')
  assert.match(D.contact(A.key).inviteError, /expired/)
  ok('expired code refused')

  const revoked = A.createInvite(sh010, { singleUse: false })
  A.revokeInvite(A.invites[A.invites.length - 1].id)
  D.removeContact(A.key); A.dismissed.delete(D.key)
  D.joinInvite(revoked)
  await until(() => D.contact(A.key).inviteError, 30000, 'D refused (revoked)')
  assert.match(D.contact(A.key).inviteError, /no longer valid/)
  ok('revoked code refused')

  console.log('Share expiry')
  const timed = A.createInvite(sh010, { singleUse: true, access: 1500 })
  C.removeContact(A.key); A.dismissed.delete(C.key); C.dismissed.delete(A.key)
  C.joinInvite(timed)
  await until(() => ready(A, C), 30000, 'C connected')
  assert.strictEqual((await C.peerTree(A.key)).length, 1)
  const exp = (await C.peerTree(A.key))[0].expires
  assert.ok(exp && exp > Date.now())
  ok('client got access with an end time')
  await sleep(1700)
  A._expireShares()
  await until(async () => (await C.peerTree(A.key)).length === 0, 10000, 'access to end')
  assert.ok(A.events(C.key).some(e => e.t === 'expired'))
  assert.ok(C.events(A.key).some(e => e.t === 'unshare-in'))
  ok('access ended on time; both sides see it in the activity')

  console.log('Chat')
  B.sendMessage(A.key, 'Hi! Got the link, downloading now')
  await until(() => A.events(B.key).some(e => e.t === 'msg' && !e.me), 10000, 'message')
  await until(() => B.events(A.key).find(e => e.t === 'msg').status === 'delivered', 10000, 'delivered tick')
  ok('message delivered, sender sees "delivered"')

  // Offline: send while disconnected, delivered after reconnect, exactly once.
  A.peers.get(B.key).socket.destroy()
  await until(() => !A.peers.get(B.key)?.ready, 5000, 'disconnect')
  A.sendMessage(B.key, 'Sent while you were offline')
  assert.notStrictEqual(A.events(B.key).at(-1).status, 'delivered')
  await until(() => ready(A, B), 60000, 'reconnect')
  await until(() => A.events(B.key).at(-1).status === 'delivered', 15000, 'queued delivery')
  assert.strictEqual(B.events(A.key).filter(e => e.text === 'Sent while you were offline').length, 1)
  ok('message written while offline was delivered once after reconnecting')
  assert.ok(A.contactView(A.contact(B.key)).unread >= 1)
  A.markRead(B.key)
  assert.strictEqual(A.contactView(A.contact(B.key)).unread, 0)
  ok('unread count and mark-as-read')

  console.log('Previews')
  const items = (await B.peerTree(A.key))[0].items
  const exrItem = items.find(i => i.name.endsWith('.exr'))
  const t0 = Date.now()
  const thumb = await B.peerThumb(A.key, exrItem.id, '')
  assert.match(thumb, /^data:image\/jpeg;base64,/)
  const kb = Buffer.from(thumb.split(',')[1], 'base64').length / 1024
  ok(`EXR preview: ${(fs.statSync(exr).size / 1048576).toFixed(0)} MB file -> ${kb.toFixed(1)} KB preview in ${Date.now() - t0} ms`)
  const t1 = Date.now(); await B.peerThumb(A.key, exrItem.id, ''); ok(`second time from cache: ${Date.now() - t1} ms`)

  console.log('Receipts & stats')
  const g = await B.downloadFolder(A.key, sh010)
  await until(() => B.downloads.groups().find(x => x.id === g)?.status === 'done', 60000, 'download')
  await until(() => A.events(B.key).some(e => e.t === 'dl-out'), 10000, 'receipt')
  const rcpt = A.events(B.key).find(e => e.t === 'dl-out')
  assert.strictEqual(rcpt.files, 2)
  assert.ok(notes.some(n => /Downloaded "SH010"/.test(n.body)))
  ok(`owner got a delivery receipt: "${rcpt.name}", ${rcpt.files} files, ${(rcpt.bytes / 1048576).toFixed(1)} MB`)
  const total = fs.statSync(plate).size + fs.statSync(exr).size
  assert.ok(A.stats.get(B.key).sent >= total && B.stats.get(A.key).received >= total)
  assert.ok(Object.keys(A.stats.get(B.key).days).length === 1)
  ok(`stats: owner sent ${(A.stats.get(B.key).sent / 1048576).toFixed(1)} MB to Client One, counted per day`)

  console.log('Drop-to-send & notes')
  const extra = path.join(disk, 'ref.png'); fs.writeFileSync(extra, crypto.randomBytes(1000))
  await A.sendToContact(B.key, [extra], null, 'Reference for the next shot')
  await until(() => B.events(A.key).some(e => e.t === 'share-in' && e.name === 'ref.png'), 10000, 'share-in')
  ok('dropping files on a chat creates a folder shared only with that person')

  console.log('Offline download & torrent-like resume')
  // 1) Click Download while the owner is offline: it waits, then runs by itself.
  const res = path.join(disk, 'render_final.mov'); fs.writeFileSync(res, crypto.randomBytes(16 * 1024 * 1024))
  const sentId = await A.sendToContact(B.key, [res], null, 'Final render')
  await until(async () => (await B.peerTree(A.key)).some(f => f.id === sentId), 10000, 'sent file visible')
  const inEv = B.events(A.key).find(e => e.t === 'share-in' && e.folderId === sentId)
  assert.ok(inEv.sent && inEv.items.length === 1 && inEv.items[0].name === 'render_final.mov')
  ok('files sent from a chat arrive as a file message (name + size), not a folder')
  A.setSettings({ upLimit: 4 * 1024 * 1024 }) // slow enough to interrupt mid-way
  A.peers.get(B.key).socket.destroy()
  await until(() => !B.peers.get(A.key)?.ready, 5000, 'offline')
  const gid = await B.downloadFolder(A.key, sentId)
  assert.ok(String(gid).startsWith('d:'))
  assert.strictEqual(B.downloads.groups().find(g => g.id === gid).status, 'waiting')
  ok('Download works while they are offline: queued as "waiting"')
  await until(() => B.downloads.groups().some(g => g.ref === sentId && !g.deferred && g.received > 6 * 1024 * 1024), 60000, 'started after reconnect')
  ok('started by itself when they came back online')
  // 2) Remove it half-way (keep data), rename the contact, download again -> continues.
  const g1 = B.downloads.groups().find(g => g.ref === sentId && !g.deferred)
  const before = B.stats.get(A.key).received
  B.removeGroup(g1.id, false)
  await sleep(400)
  const partPath = g1.file + '.koprik-part'
  const partSize = fs.statSync(partPath).size
  assert.ok(partSize > 6 * 1024 * 1024)
  B.renameContact(A.key, 'The Studio (renamed)')
  const gAgain = await B.downloadFolder(A.key, sentId)
  await until(() => B.downloads.groups().find(x => x.id === gAgain)?.status === "done", 60000, "second attempt")
  const fetched = B.stats.get(A.key).received - before
  assert.strictEqual(crypto.createHash('sha256').update(fs.readFileSync(g1.file)).digest('hex'), crypto.createHash('sha256').update(fs.readFileSync(res)).digest('hex'))
  assert.ok(fetched < 16 * 1024 * 1024 - partSize + 2 * 1024 * 1024, 'refetched ' + fetched)
  ok(`removed at ${(partSize / 1048576).toFixed(1)} MB, contact renamed, downloaded again: only ${(fetched / 1048576).toFixed(1)} MB more fetched, file identical`)
  // 3) "Remove and delete data" really deletes the partial file.
  fs.writeFileSync(res, crypto.randomBytes(16 * 1024 * 1024)); fs.utimesSync(res, new Date(Date.now() + 9e4), new Date(Date.now() + 9e4))
  const g3 = await B.downloadFolder(A.key, sentId)
  await until(() => (B.downloads.groups().find(x => x.id === g3)?.received || 0) > 2 * 1024 * 1024, 30000, 'third attempt started')
  B.removeGroup(g3, true)
  await sleep(600)
  assert.ok(!fs.existsSync(partPath))
  ok('"Remove and delete data" deletes the partial file')
  A.setSettings({ upLimit: 0 })

  console.log('Edit / delete messages')
  const mid = B.sendMessage(A.key, 'Typo in this mesage')
  await until(() => A.events(B.key).some(e => e.id === mid), 10000, 'msg arrives')
  B.editMessage(A.key, mid, 'Typo fixed in this message')
  await until(() => A.events(B.key).find(e => e.id === mid)?.text === 'Typo fixed in this message', 10000, 'edit arrives')
  assert.ok(A.events(B.key).find(e => e.id === mid).edited)
  ok('edit within 5 minutes shows up on the other side, marked edited')
  const mid2 = B.sendMessage(A.key, 'oops, wrong chat')
  await until(() => A.events(B.key).some(e => e.id === mid2), 10000, 'msg2')
  B.deleteMessage(A.key, mid2, true)
  await until(() => !A.events(B.key).some(e => e.id === mid2), 10000, 'delete arrives')
  ok('delete for everyone removes it on both sides')
  // Offline: edit while disconnected, applied after reconnect.
  const mid3 = B.sendMessage(A.key, 'draft v1')
  await until(() => A.events(B.key).some(e => e.id === mid3), 10000, 'msg3')
  A.peers.get(B.key).socket.destroy()
  await until(() => !B.peers.get(A.key)?.ready, 5000, 'offline')
  B.editMessage(A.key, mid3, 'draft v2 (edited offline)')
  await until(() => ready(A, B), 60000, 'reconnect')
  await until(() => A.events(B.key).find(e => e.id === mid3)?.text === 'draft v2 (edited offline)', 15000, 'queued edit')
  ok('an edit made while offline is delivered after reconnecting')
  // After 5 minutes: no edit, no delete-for-everyone; delete-for-me still works.
  const old = B.events(A.key).find(e => e.id === mid3); old.at -= 6 * 60 * 1000
  assert.throws(() => B.editMessage(A.key, mid3, 'too late'), /5 minutes/)
  assert.throws(() => B.deleteMessage(A.key, mid3, true), /only be deleted for you/)
  B.deleteMessage(A.key, mid3, false)
  assert.ok(!B.events(A.key).some(e => e.id === mid3) && A.events(B.key).some(e => e.id === mid3))
  ok('after 5 minutes: edit refused, delete only for me (other side keeps it)')
  // A forged late edit is ignored by the receiver too.
  const late = B.sendMessage(A.key, 'original')
  await until(() => A.events(B.key).some(e => e.id === late), 10000, 'late msg')
  const le = A.events(B.key).find(e => e.id === late)
  B.peers.get(A.key).send({ t: 'op', oid: 'x1', op: 'edit', id: late, text: 'sneaky', editedAt: le.sentAt + 10 * 60 * 1000 })
  await sleep(500)
  assert.strictEqual(A.events(B.key).find(e => e.id === late).text, 'original')
  ok('receiver also enforces the 5-minute rule')

  console.log('Stop sending')
  A.setSettings({ upLimit: 2 * 1024 * 1024 })
  const wrong = path.join(disk, 'WRONG_version.mov'); fs.writeFileSync(wrong, crypto.randomBytes(12 * 1024 * 1024))
  const wf = await A.sendToContact(B.key, [wrong], null, '')
  await until(async () => (await B.peerTree(A.key)).some(f => f.id === wf), 10000, 'visible')
  const wg = await B.downloadFolder(A.key, wf)
  await until(() => A.uploads.list().some(u => u.folderId === wf && u.sent > 1024 * 1024), 20000, 'upload running')
  A.stopSending(B.key, wf)
  await until(() => B.downloads.groups().find(g => g.id === wg)?.status === 'error', 10000, 'receiver error')
  assert.match(B.downloads.groups().find(g => g.id === wg).error, /stopped sending/)
  await until(async () => !(await B.peerTree(A.key)).some(f => f.id === wf), 10000, 'unshared')
  await assert.rejects(async () => { await B.downloads.resumeGroup(wg); await sleep(800); if (B.downloads.groups().find(g => g.id === wg).status !== 'error') throw new Error('restarted'); throw new Error('stays stopped') }, /stays stopped/)
  ok('owner stopped a wrong file mid-download: their download stops and it is no longer shared')
  A.setSettings({ upLimit: 0 })

  console.log('Key requests & notifications')
  assert.ok(!A.contactView(A.contact(B.key)).keyShared) // B joined by invite
  const before2 = A.getNotifications().length
  A.requestKey(B.key)
  await until(() => B.events(A.key).some(e => e.t === 'key-req' && !e.mine), 10000, 'request arrives')
  const rq = B.events(A.key).find(e => e.t === 'key-req' && !e.mine)
  B.answerKeyRequest(A.key, rq.id, true)
  await until(() => A.contactView(A.contact(B.key)).keyShared, 10000, 'key shared')
  ok('key is only revealed after the other person agrees')
  assert.ok(A.getNotifications().length > before2 && A.getNotifications()[0].body.includes('key'))
  A.markNotificationsRead()
  assert.ok(A.getNotifications().every(n => n.read))
  ok('notifications are kept in a history and can be marked read')

  console.log('Speed limit')
  A.setSettings({ upLimit: 2 * 1024 * 1024 })
  const big = path.join(disk, 'big.bin'); fs.writeFileSync(big, crypto.randomBytes(8 * 1024 * 1024))
  const fb = A.createFolder('Limited'); await A.addItems(fb, [big]); A.shareFolder(fb, B.key)
  await until(async () => (await B.peerTree(A.key)).some(f => f.name === 'Limited'), 10000, 'tree')
  const s0 = Date.now()
  const g2 = await B.downloadFolder(A.key, fb)
  await until(() => B.downloads.groups().find(x => x.id === g2)?.status === 'done', 60000, 'limited download')
  const secs = (Date.now() - s0) / 1000
  assert.ok(secs > 2.8 && secs < 7, 'took ' + secs)
  ok(`8 MB at a 2 MB/s upload limit took ${secs.toFixed(1)}s`)

  await Promise.all([A.stop(), B.stop(), C.stop(), D.stop()])
  await testnet.destroy()
  await fsp.rm(tmp, { recursive: true, force: true })
  console.log('\nAll feature tests passed')
  process.exit(0)
})().catch(err => { console.error('\nFAILED:', err); process.exit(1) })
