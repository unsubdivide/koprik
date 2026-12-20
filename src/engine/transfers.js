'use strict'
// Download queue (resumable) and upload handling.

const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const crypto = require('crypto')
const { assertInside } = require('./library')

const CHUNK = 64 * 1024
const PART = '.koprik-part'
const MTIME_SLACK = 2000 // ms; FAT/exFAT and network drives round timestamps

const newId = () => crypto.randomBytes(6).toString('hex')

// Simple token bucket for speed limits. rate = bytes per second, 0 = unlimited.
class TokenBucket {
  constructor (rate = 0) { this.setRate(rate) }
  setRate (rate) { this.rate = Math.max(0, Number(rate) || 0); this.tokens = this.rate; this.last = Date.now() }
  // Spend n bytes; returns how many ms to wait before sending more.
  take (n) {
    if (!this.rate) return 0
    const now = Date.now()
    this.tokens = Math.min(this.rate, this.tokens + (now - this.last) / 1000 * this.rate)
    this.last = now
    this.tokens -= n
    return this.tokens >= 0 ? 0 : Math.ceil(-this.tokens / this.rate * 1000)
  }
}

class Downloads {
  constructor (engine, store) {
    this.engine = engine
    this.store = store // store.data = { jobs: [] }
    this.active = new Map() // `${peerKey}:${reqId}` -> job
    this.runtime = new Map() // job.id -> { ws, reqId, peer, lastBytes, lastTime }
    this.closing = new Map() // job.id -> promise that resolves when its .part file is fully written
    this.groupRates = new Map() // group id -> { bytes, at, speed }
    if (!this.store.data.deferred) this.store.data.deferred = []
    // After a restart nothing is actually running.
    for (const j of this.jobs) if (j.status === 'active') j.status = 'queued'
  }

  get jobs () { return this.store.data.jobs }
  get concurrency () { return this.engine.settings.data.concurrency || 3 }

  get deferred () { return this.store.data.deferred }

  // A download asked for while the contact is offline: run it when they're back.
  defer (entry) {
    const d = { id: newId(), at: Date.now(), ...entry }
    this.deferred.push(d)
    this._save(); this._emit()
    return 'd:' + d.id
  }

  takeDeferred (peerKey) {
    const mine = this.deferred.filter(d => d.peer === peerKey)
    this.store.data.deferred = this.deferred.filter(d => d.peer !== peerKey)
    if (mine.length) this._save()
    return mine
  }

  // jobs: [{ itemId, sub, name, dest, size, mtime }]; ref links the group to a chat item
  enqueue (peerKey, groupName, destRoot, jobs, ref = null) {
    const group = newId()
    for (const j of jobs) {
      this.jobs.push({
        id: newId(), group, groupName, destRoot, peer: peerKey, ref,
        itemId: j.itemId, sub: j.sub || '', name: j.name, dest: j.dest,
        size: j.size || 0, mtime: j.mtime || 0, received: 0,
        status: 'queued', error: null, speed: 0, addedAt: Date.now()
      })
    }
    this._save()
    this.pump()
    return group
  }

  pump () {
    let running = 0
    for (const job of this.jobs) if (job.status === 'active') running++
    for (const job of this.jobs) {
      if (running >= this.concurrency) break
      if (job.status !== 'queued' && job.status !== 'waiting') continue
      const peer = this.engine.peers.get(job.peer)
      if (!peer || !peer.ready) { job.status = 'waiting'; continue }
      running++
      this._start(job, peer).catch(err => this._fail(job, err))
    }
    this._emit()
  }

  async _start (job, peer) {
    job.status = 'active'
    job.error = null
    // If this file was just interrupted, let the old writer finish flushing
    // first; otherwise we'd measure a too-short .part file and corrupt it.
    const closing = this.closing.get(job.id)
    if (closing) await closing
    await fsp.mkdir(path.dirname(job.dest), { recursive: true })

    // Already have it? (same size and timestamp) -> skip. This makes
    // re-downloading a folder only fetch new or changed files.
    try {
      const st = await fsp.stat(job.dest)
      if (st.isFile() && st.size === job.size && Math.abs(st.mtimeMs - job.mtime) < MTIME_SLACK) {
        job.received = job.size
        job.status = 'skipped'
        this._checkGroup(job.group)
        this._save(); this.pump()
        return
      }
    } catch {}

    let offset = 0
    try { offset = (await fsp.stat(job.dest + PART)).size } catch {}
    if (offset > job.size) offset = 0
    job.received = offset

    if (job.status !== 'active') return // paused/cancelled meanwhile
    const reqId = peer.nextId()
    this.active.set(peer.key + ':' + reqId, job)
    this.runtime.set(job.id, { reqId, peer, ws: null, lastBytes: offset, lastTime: Date.now() })
    peer.send({ t: 'get', id: reqId, itemId: job.itemId, sub: job.sub, offset, expectSize: job.size, expectMtime: job.mtime })
  }

  // --- messages from the sender -------------------------------------------

  onStart (peer, msg) {
    const job = this.active.get(peer.key + ':' + msg.id)
    if (!job) return
    const rt = this.runtime.get(job.id)
    const restart = msg.offset === 0 && job.received > 0
    job.size = msg.size
    job.mtime = msg.mtime
    job.received = msg.offset
    rt.lastBytes = msg.offset
    rt.ws = fs.createWriteStream(job.dest + PART, { flags: restart || msg.offset === 0 ? 'w' : 'a' })
    rt.ws.on('error', err => this._fail(job, err))
    this._emit()
  }

  onData (peer, reqId, chunk) {
    const job = this.active.get(peer.key + ':' + reqId)
    if (!job) return
    const rt = this.runtime.get(job.id)
    if (!rt || !rt.ws) return
    job.received += chunk.length
    this.engine.stats.add(peer.key, 0, chunk.length)
    if (!rt.ws.write(chunk)) {
      // Disk is slower than the network: pause the connection until it catches up.
      peer.hold('disk')
      rt.ws.once('drain', () => peer.release('disk'))
    }
    const wait = this.engine.downLimit.take(chunk.length)
    if (wait > 0 && !peer.held('limit')) {
      peer.hold('limit')
      setTimeout(() => peer.release('limit'), wait)
    }
  }

  onEnd (peer, msg) {
    const job = this.active.get(peer.key + ':' + msg.id)
    if (!job) return
    const rt = this.runtime.get(job.id)
    this.active.delete(peer.key + ':' + msg.id)
    const finish = async () => {
      try {
        await fsp.rename(job.dest + PART, job.dest)
        const t = new Date(job.mtime || Date.now())
        await fsp.utimes(job.dest, t, t).catch(() => {})
        job.received = job.size
        job.status = 'done'
        job.speed = 0
        job.finishedAt = Date.now()
      } catch (err) {
        job.status = 'error'; job.error = err.message
      }
      this.runtime.delete(job.id)
      this._checkGroup(job.group)
      this._save(); this.pump()
    }
    if (rt && rt.ws) rt.ws.end(finish)
    else fsp.writeFile(job.dest + PART, Buffer.alloc(0)).then(finish, finish) // empty file
  }

  onError (peer, msg) {
    const job = this.active.get(peer.key + ':' + msg.id)
    if (!job) return
    this._fail(job, new Error(msg.error || 'Remote error'))
  }

  // A specific connection closed. Stop whatever was running over it; the
  // queue picks it up again over the next connection (resuming the .part file).
  onPeerClosed (peer) {
    for (const job of this.jobs) {
      if (job.status !== 'active') continue
      const rt = this.runtime.get(job.id)
      if (rt && rt.peer === peer) { this._stop(job); job.status = 'queued' }
    }
    this._save(); this.pump()
  }

  // --- user actions --------------------------------------------------------

  pauseGroup (group) {
    for (const job of this.jobs) {
      if (job.group !== group) continue
      if (job.status === 'active') this._stop(job, true)
      if (['active', 'queued', 'waiting'].includes(job.status)) { job.status = 'paused'; job.speed = 0 }
    }
    this._save(); this.pump()
  }

  resumeGroup (group) {
    for (const job of this.jobs) {
      if (job.group === group && (job.status === 'paused' || job.status === 'error')) job.status = 'queued'
    }
    this._save(); this.pump()
  }

  // Remove a download from the list. Partial data is KEPT by default, so
  // downloading the same thing again continues where it stopped (like torrents).
  removeGroup (group, deleteData = false) {
    if (String(group).startsWith('d:')) {
      this.store.data.deferred = this.deferred.filter(d => 'd:' + d.id !== group)
      this._save(); this._emit()
      return
    }
    for (const job of this.jobs) {
      if (job.group !== group) continue
      const wasActive = job.status === 'active'
      const closed = wasActive ? this._stop(job, true) : Promise.resolve()
      if (job.status !== 'done' && job.status !== 'skipped') {
        job.status = 'cancelled'
        if (deleteData) closed.then(() => fsp.unlink(job.dest + PART).catch(() => {}))
      }
    }
    this.store.data.jobs = this.jobs.filter(j => j.group !== group)
    this._save(); this.pump()
  }

  cancelGroup (group) { this.removeGroup(group, false) }

  clearFinished () {
    const groups = this.groups()
    const finished = new Set(groups.filter(g => g.status === 'done').map(g => g.id))
    this.store.data.jobs = this.jobs.filter(j => !finished.has(j.group))
    this._save(); this._emit()
  }

  // --- internals -----------------------------------------------------------

  _stop (job, tellPeer) {
    const rt = this.runtime.get(job.id)
    if (!rt) return Promise.resolve()
    this.active.delete(rt.peer.key + ':' + rt.reqId)
    if (tellPeer) rt.peer.send({ t: 'cancel', id: rt.reqId })
    rt.peer.release('disk')
    this.runtime.delete(job.id)
    job.speed = 0
    if (!rt.ws) return Promise.resolve()
    const p = new Promise(resolve => {
      if (rt.ws.closed || rt.ws.destroyed) return resolve()
      rt.ws.once('close', resolve)
      rt.ws.once('error', resolve)
      rt.ws.end()
    }).then(() => { if (this.closing.get(job.id) === p) this.closing.delete(job.id) })
    this.closing.set(job.id, p)
    return p
  }

  _fail (job, err) {
    if (this.runtime.has(job.id)) this._stop(job, true)
    job.status = 'error'
    job.error = err.message
    this._save(); this.pump()
  }

  // When every file of a download group is in, tell the engine once (for the
  // activity log and the delivery receipt sent to the owner).
  _checkGroup (group) {
    const jobs = this.jobs.filter(j => j.group === group)
    if (!jobs.length || !jobs.every(j => j.status === 'done' || j.status === 'skipped')) return
    const reported = this.store.data.reported || (this.store.data.reported = [])
    if (reported.includes(group)) return
    reported.push(group)
    if (reported.length > 500) reported.splice(0, reported.length - 500)
    const fetched = jobs.filter(j => j.status === 'done')
    this.engine._onGroupDone({
      peer: jobs[0].peer, name: jobs[0].groupName, dest: jobs[0].destRoot,
      files: jobs.length, fetched: fetched.length, bytes: fetched.reduce((s, j) => s + j.size, 0)
    })
  }

  tickSpeeds () {
    const now = Date.now()
    for (const job of this.jobs) {
      if (job.status !== 'active') continue
      const rt = this.runtime.get(job.id)
      if (!rt) continue
      const dt = (now - rt.lastTime) / 1000
      if (dt <= 0) continue
      const inst = (job.received - rt.lastBytes) / dt
      job.speed = job.speed ? job.speed * 0.6 + inst * 0.4 : inst
      rt.lastBytes = job.received
      rt.lastTime = now
    }
  }

  groups () {
    const map = new Map()
    for (const j of this.jobs) {
      let g = map.get(j.group)
      if (!g) {
        g = { id: j.group, name: j.groupName, peer: j.peer, ref: j.ref || null, dest: j.destRoot, file: j.dest, files: 0, done: 0, skipped: 0, errors: 0, bytes: 0, received: 0, speed: 0, counts: {}, current: null, error: null, addedAt: j.addedAt, finishedAt: 0 }
        map.set(j.group, g)
      }
      g.files++
      g.bytes += j.size
      g.received += (j.status === 'done' || j.status === 'skipped') ? j.size : j.received
      g.speed += j.status === 'active' ? j.speed : 0
      g.counts[j.status] = (g.counts[j.status] || 0) + 1
      if (j.status === 'done') g.done++
      if (j.status === 'skipped') { g.done++; g.skipped++ }
      if (j.status === 'error') { g.errors++; g.error = g.error || `${j.name}: ${j.error}` }
      if (j.status === 'active' && !g.current) g.current = j.name
      if (j.finishedAt > g.finishedAt) g.finishedAt = j.finishedAt
    }
    for (const g of map.values()) {
      const c = g.counts
      g.status = c.active ? 'active' : c.queued ? 'queued' : c.waiting ? 'waiting' : c.paused ? 'paused' : c.error ? 'error' : 'done'
      g.peerName = this.engine.contactName(g.peer)
      if (g.files !== 1) g.file = null
      delete g.counts
      // Speed of the whole group, measured on its total bytes. Summing per-file speeds dips to
      // 0 every time the next file of a folder starts, so smooth over the group instead.
      const r = this.groupRates.get(g.id)
      const now = Date.now()
      if (g.status !== 'active') this.groupRates.delete(g.id)
      else if (!r) this.groupRates.set(g.id, { bytes: g.received, at: now, speed: g.speed })
      else {
        const dt = (now - r.at) / 1000
        if (dt >= 0.8) {
          const inst = Math.max(0, (g.received - r.bytes) / dt)
          r.speed = r.speed ? r.speed * 0.6 + inst * 0.4 : inst
          r.bytes = g.received; r.at = now
        }
        g.speed = r.speed || g.speed
      }
    }
    for (const d of this.deferred) {
      map.set('d:' + d.id, {
        id: 'd:' + d.id, name: d.name, peer: d.peer, ref: d.ref || null, dest: null, file: null, files: 0, done: 0, skipped: 0, errors: 0,
        bytes: d.size || 0, received: 0, speed: 0, current: null, error: null, addedAt: d.at, finishedAt: 0,
        status: 'waiting', deferred: true, peerName: this.engine.contactName(d.peer)
      })
    }
    return [...map.values()].sort((a, b) => b.addedAt - a.addedAt)
  }

  _save () { this.store.save() }
  _emit () { this.engine._emitTransfers() }
}

class Uploads {
  constructor (engine) {
    this.engine = engine
    this.active = new Map() // `${peerKey}:${reqId}` -> upload
  }

  async start (peer, msg) {
    const key = peer.key + ':' + msg.id
    try {
      const { abs, item } = this.engine.library.resolveFor(peer.key, msg.itemId, msg.sub)
      if (msg.sub) await assertInside(item.path, abs)
      const st = await fsp.stat(abs)
      if (!st.isFile()) throw new Error('Not a file')
      let offset = Math.max(0, Number(msg.offset) || 0)
      // File changed since the receiver saw it? Start over.
      if (offset > 0 && (st.size !== msg.expectSize || Math.abs(st.mtimeMs - msg.expectMtime) >= MTIME_SLACK)) offset = 0
      if (offset > st.size) offset = 0

      const folder = this.engine.library.folders.find(f => f.items.some(i => i.id === item.id))
      const up = { peer, reqId: msg.id, itemId: item.id, folderId: folder ? folder.id : null, name: path.basename(abs), size: st.size, sent: offset, speed: 0, lastBytes: offset, lastTime: Date.now(), rs: null }
      this.active.set(key, up)
      peer.send({ t: 'get:start', id: msg.id, size: st.size, mtime: st.mtimeMs, offset })

      if (offset >= st.size) {
        this.active.delete(key)
        peer.send({ t: 'get:end', id: msg.id })
        return
      }

      const rs = fs.createReadStream(abs, { start: offset, highWaterMark: CHUNK })
      up.rs = rs
      // The stream may be paused for two reasons at once: socket full, or speed limit.
      let waitDrain = false
      let waitLimit = false
      const maybeResume = () => { if (!waitDrain && !waitLimit && !rs.destroyed) rs.resume() }
      rs.on('data', chunk => {
        up.sent += chunk.length
        this.engine.stats.add(peer.key, chunk.length, 0)
        if (!peer.sendData(msg.id, chunk)) {
          waitDrain = true
          rs.pause()
          peer.onDrain(() => { waitDrain = false; maybeResume() })
        }
        const wait = this.engine.upLimit.take(chunk.length)
        if (wait > 0) {
          waitLimit = true
          rs.pause()
          setTimeout(() => { waitLimit = false; maybeResume() }, wait)
        }
      })
      rs.on('end', () => {
        this.active.delete(key)
        peer.send({ t: 'get:end', id: msg.id })
        this.engine._emitTransfers()
      })
      rs.on('error', err => {
        this.active.delete(key)
        peer.send({ t: 'get:err', id: msg.id, error: err.message })
      })
      this.engine._emitTransfers()
    } catch (err) {
      this.active.delete(key)
      peer.send({ t: 'get:err', id: msg.id, error: err.message })
    }
  }

  // The owner stopped sending: abort these items' uploads to one contact and tell them why.
  abortItems (peerKey, itemIds, reason) {
    const ids = new Set(itemIds)
    for (const [key, up] of this.active) {
      if (up.peer.key !== peerKey || !ids.has(up.itemId)) continue
      if (up.rs) up.rs.destroy()
      this.active.delete(key)
      up.peer.send({ t: 'get:err', id: up.reqId, error: reason })
    }
    this.engine._emitTransfers()
  }

  cancel (peer, id) {
    const key = peer.key + ':' + id
    const up = this.active.get(key)
    if (up && up.rs) up.rs.destroy()
    this.active.delete(key)
    this.engine._emitTransfers()
  }

  onPeerClosed (peer) {
    for (const [key, up] of this.active) {
      if (up.peer === peer) { if (up.rs) up.rs.destroy(); this.active.delete(key) }
    }
  }

  tickSpeeds () {
    const now = Date.now()
    for (const up of this.active.values()) {
      const dt = (now - up.lastTime) / 1000
      if (dt <= 0) continue
      const inst = (up.sent - up.lastBytes) / dt
      up.speed = up.speed ? up.speed * 0.6 + inst * 0.4 : inst
      up.lastBytes = up.sent
      up.lastTime = now
    }
  }

  list () {
    return [...this.active.values()].map(u => ({
      peer: u.peer.key, peerName: this.engine.contactName(u.peer.key), name: u.name, size: u.size, sent: u.sent, speed: u.speed, itemId: u.itemId, folderId: u.folderId
    }))
  }
}

module.exports = { Downloads, Uploads, TokenBucket, PART }
