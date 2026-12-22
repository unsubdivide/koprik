'use strict'
// Koprik engine: identity, contacts, invites, chat, activity, stats and the
// request protocol. No Electron dependency, so it runs in plain Node too.

const { EventEmitter } = require('events')
const path = require('path')
const os = require('os')
const crypto = require('crypto')
const Hyperswarm = require('hyperswarm')
const DHT = require('hyperdht')
const b4a = require('b4a')
const z32 = require('z32')

const JsonStore = require('./store')
const { Library } = require('./library')
const { Downloads, Uploads, TokenBucket } = require('./transfers')
const { Thumbs, canThumb } = require('./thumbs')
const { encodeJson, encodeData, Decoder, writeSliced } = require('./protocol')

const PROTOCOL_VERSION = 2
const REQUEST_TIMEOUT = 60000
const GUEST_TIMEOUT = 90000
const MAX_GUESTS = 30
const MAX_EVENTS = 2000
const MAX_AVATAR = 80 * 1024
const EDIT_WINDOW = 5 * 60 * 1000 // edit / delete-for-everyone window

const newId = () => crypto.randomBytes(8).toString('hex')
const dayKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 10)

// --- keys & invite codes -------------------------------------------------------

function encodeKey (buf) { return z32.encode(buf) }

// Accepts the 52-char z-base-32 form (what the app shows) or 64-char hex.
function parseKey (input) {
  const s = String(input || '').trim().replace(/^koprik:/i, '').replace(/[\s-]+/g, '')
  let buf = null
  if (/^[0-9a-f]{64}$/i.test(s)) buf = b4a.from(s, 'hex')
  else { try { buf = z32.decode(s.toLowerCase()) } catch { buf = null } }
  if (!buf || buf.length !== 32) throw new Error('That does not look like a valid key')
  return encodeKey(buf)
}

// Invite code: koprik:<owner key>:<secret token>
function parseInvite (input) {
  const s = String(input || '').trim().replace(/\s+/g, '')
  const m = /^koprik:([a-z0-9]{52}):([a-z0-9]{8,64})$/i.exec(s)
  if (!m) throw new Error('That does not look like an invite code')
  return { key: parseKey(m[1]), token: m[2].toLowerCase() }
}

function sameToken (a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b))
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

// --- one live connection --------------------------------------------------------

class Peer extends EventEmitter {
  constructor (engine, socket, key, guest) {
    super()
    this.engine = engine
    this.socket = socket
    this.key = key
    this.guest = guest // connected, but not (yet) one of our contacts
    this.ready = false // both sides are contacts and said hello
    this.waiting = false // they treat US as a guest (haven't accepted yet)
    this.helloSeen = false
    this.name = null
    this.avatar = null
    this._id = 0
    this._pending = new Map()
    this._drainWaiters = []
    this._holds = new Set()
    this.decoder = new Decoder(
      msg => { try { this._onMessage(msg) } catch (err) { console.error('[peer] message error', err) } },
      (id, chunk) => { if (!this.guest) engine.downloads.onData(this, id, chunk) },
      err => { console.error('[peer] protocol error', err.message); socket.destroy() }
    )
    this.lastRx = Date.now()
    socket.on('data', d => { this.lastRx = Date.now(); this.decoder.push(d) })
    socket.on('drain', () => {
      const w = this._drainWaiters
      this._drainWaiters = []
      for (const fn of w) fn()
    })
  }

  nextId () { this._id = (this._id + 1) >>> 0 || 1; return this._id }
  send (obj) { if (!this.socket.destroyed) writeSliced(this.socket, encodeJson(obj)) }
  sendData (id, chunk) { return this.socket.destroyed ? true : this.socket.write(encodeData(id, chunk)) }
  onDrain (fn) { this._drainWaiters.push(fn) }

  // Pause incoming data while any reason holds (disk busy, speed limit).
  hold (reason) { this._holds.add(reason); this.socket.pause() }
  release (reason) { this._holds.delete(reason); if (!this._holds.size) this.socket.resume() }
  held (reason) { return this._holds.has(reason) }

  request (t, args = {}) {
    const id = this.nextId()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this._pending.delete(id); reject(new Error('Request timed out')) }, REQUEST_TIMEOUT)
      this._pending.set(id, { resolve, reject, timer })
      this.send({ ...args, t, id })
    })
  }

  _reply (id, fn) {
    Promise.resolve().then(fn).then(
      data => this.send({ t: 'res', id, ok: true, data }),
      err => this.send({ t: 'res', id, ok: false, error: err.message })
    )
  }

  _onMessage (msg) {
    const e = this.engine
    if (msg.t === 'hello') {
      this.name = String(msg.name || '').slice(0, 60)
      this.avatar = typeof msg.avatar === 'string' && msg.avatar.startsWith('data:image/') && msg.avatar.length < MAX_AVATAR * 1.4 ? msg.avatar : null
      this.helloSeen = true
      this.waiting = false
      if (!this.guest) { this.ready = true; e._onPeerReady(this) }
      return
    }
    if (msg.t === 'res') {
      const p = this._pending.get(msg.id)
      if (!p) return
      this._pending.delete(msg.id)
      clearTimeout(p.timer)
      msg.ok ? p.resolve(msg.data) : p.reject(new Error(msg.error))
      return
    }
    // Messages a stranger (guest) may send us:
    if (msg.t === 'request') return this.guest && e._onGuestRequest(this)
    if (msg.t === 'redeem') return this.guest && e._onRedeem(this, msg.token)
    // Replies about our own standing with them:
    if (msg.t === 'guest') { this.waiting = true; return e._onWaiting(this) }
    if (msg.t === 'redeem:ok') return e._onRedeemOk(this, msg)
    if (msg.t === 'redeem:err') return e._onRedeemErr(this, msg)

    if (this.guest) {
      if (msg.id) this.send({ t: 'res', id: msg.id, ok: false, error: 'Not a contact' })
      return
    }
    switch (msg.t) {
      case 'tree': this._reply(msg.id, () => e.library.treeFor(this.key)); break
      case 'ls': this._reply(msg.id, () => e.library.ls(this.key, msg.itemId, msg.sub)); break
      case 'walk': this._reply(msg.id, () => e.library.walk(this.key, msg.itemId, msg.sub)); break
      case 'thumb': this._reply(msg.id, () => e._thumbFor(this.key, msg.itemId, msg.sub)); break
      case 'get': e.uploads.start(this, msg); break
      case 'cancel': e.uploads.cancel(this, msg.id); break
      case 'get:start': e.downloads.onStart(this, msg); break
      case 'get:end': e.downloads.onEnd(this, msg); break
      case 'get:err': e.downloads.onError(this, msg); break
      case 'changed': e._refreshRemote(this.key); break
      case 'msg': e._onChat(this, msg); break
      case 'msg:ack': e._onChatAck(this, msg); break
      case 'receipt': e._onReceipt(this, msg); break
      case 'ping': break // keeps the connection (and NAT mapping) alive
      case 'op': e._onOp(this, msg); break
      case 'op:ack': e._onOpAck(this, msg); break
      default: break // unknown messages are ignored for forward compatibility
    }
  }

  close () {
    for (const p of this._pending.values()) { clearTimeout(p.timer); p.reject(new Error('Disconnected')) }
    this._pending.clear()
    this._drainWaiters = []
  }
}

// --- sent / received counters -------------------------------------------------

class Stats {
  constructor (store) { this.store = store } // data = { contacts: { key: { sent, received, days: { 'YYYY-MM-DD': [sent, recv] } } } }
  add (key, sent, recv) {
    const c = this.store.data.contacts[key] || (this.store.data.contacts[key] = { sent: 0, received: 0, days: {} })
    c.sent += sent; c.received += recv
    const d = dayKey()
    const day = c.days[d] || (c.days[d] = [0, 0])
    day[0] += sent; day[1] += recv
    this.store.save()
  }
  get (key) { return this.store.data.contacts[key] || { sent: 0, received: 0, days: {} } }
  all () { return this.store.data.contacts }
}

// --- the engine ----------------------------------------------------------------

class Engine extends EventEmitter {
  constructor (opts = {}) {
    super()
    this.dataDir = opts.dataDir || path.join(os.homedir(), '.koprik')
    this.bootstrap = opts.bootstrap // undefined = public Hyperswarm DHT
    this.defaultDownloadDir = opts.downloadDir || path.join(os.homedir(), 'Downloads', 'Koprik')
    this.osThumb = opts.osThumb || null
    this.peers = new Map() // key -> Peer (contacts and guests)
    this.requests = new Map() // key -> { key, name, avatar, at }
    this.dismissed = new Set()
    this.remote = new Map() // key -> last tree they showed us
    this.swarm = null
    this._timers = []
    this._emitTimer = null
  }

  async start () {
    const file = n => path.join(this.dataDir, n)
    this.identity = new JsonStore(file('identity.json'), { seed: null })
    if (!this.identity.data.seed) {
      this.identity.data.seed = crypto.randomBytes(32).toString('hex')
      this.identity.flush()
    }
    this.settings = new JsonStore(file('settings.json'), {
      name: (os.userInfo().username || 'Me'),
      avatar: null,
      downloadDir: this.defaultDownloadDir,
      concurrency: 3,
      upLimit: 0, // bytes per second, 0 = unlimited
      downLimit: 0,
      notify: true
    })
    this.contactsStore = new JsonStore(file('contacts.json'), { contacts: [] })
    this.invitesStore = new JsonStore(file('invites.json'), { invites: [] })
    this.activityStore = new JsonStore(file('activity.json'), { events: {}, known: {} })
    this.stats = new Stats(new JsonStore(file('stats.json'), { contacts: {} }))
    this.library = new Library(new JsonStore(file('library.json'), { folders: [] }), () => this._onLibraryChanged())
    this.downloads = new Downloads(this, new JsonStore(file('transfers.json'), { jobs: [] }))
    this.uploads = new Uploads(this)
    this.thumbs = new Thumbs(file('thumbs'), this.osThumb)
    this.upLimit = new TokenBucket(this.settings.data.upLimit)
    this.downLimit = new TokenBucket(this.settings.data.downLimit)

    // Remember what each contact last showed us, to show it while they're offline.
    for (const [k, t] of Object.entries(this.activityStore.data.known || {})) if (t && t.tree) this.remote.set(k, t.tree)

    this.keyPair = DHT.keyPair(b4a.from(this.identity.data.seed, 'hex'))
    this.key = encodeKey(this.keyPair.publicKey)

    // Everyone may open a connection; strangers are kept as "guests" that can
    // only ask to be added or redeem an invite.
    this.swarm = new Hyperswarm({ keyPair: this.keyPair, bootstrap: this.bootstrap })
    this.swarm.on('connection', socket => this._onConnection(socket))
    // Never block start-up on the network: the app must open even offline.
    this.listening = this.swarm.listen().catch(err => console.error('[koprik] listen failed:', err.message))
    for (const c of this.contacts) this._join(c.key)

    this._timers.push(setInterval(() => {
      for (const c of this.contacts) if (!this.peers.has(c.key)) this._join(c.key)
    }, 20000))
    this._timers.push(setInterval(() => {
      this.downloads.tickSpeeds()
      this.uploads.tickSpeeds()
      this._emitTransfers()
    }, 1000))
    this._timers.push(setInterval(() => this._expireShares(), 15000))
    // Connection health: ping contacts, and drop connections that went silent
    // (sleeping laptop, changed Wi-Fi) so they reconnect instead of looking stuck.
    this._timers.push(setInterval(() => {
      const now = Date.now()
      for (const p of this.peers.values()) {
        if (now - p.lastRx > 45000) { p.socket.destroy(); continue }
        if (p.ready) p.send({ t: 'ping' })
      }
    }, 15000))
    this._expireShares()
    return this
  }

  async stop () {
    for (const t of this._timers) clearInterval(t)
    clearTimeout(this._emitTimer)
    for (const c of this.contacts) if (this.peers.get(c.key)?.ready) c.lastSeen = Date.now()
    for (const s of [this.identity, this.settings, this.contactsStore, this.invitesStore, this.activityStore, this.stats.store, this.library.store, this.downloads.store]) s.flush()
    if (this.swarm) await this.swarm.destroy()
  }

  get contacts () { return this.contactsStore.data.contacts }
  contact (key) { return this.contacts.find(c => c.key === key) }

  contactName (key) {
    const c = this.contact(key)
    return (c && (c.name || c.peerName)) || (this.peers.get(key) && this.peers.get(key).name) || key.slice(0, 8)
  }

  _join (key) {
    const pub = z32.decode(key)
    const info = this.swarm.peers.get(b4a.toString(pub, 'hex'))
    if (info) { info.ban(false); info.attempts = 0 }
    this.swarm.joinPeer(pub)
  }

  // --- connections -------------------------------------------------------------

  _onConnection (socket) {
    const key = encodeKey(socket.remotePublicKey)
    socket.on('error', () => {})
    if (typeof socket.setKeepAlive === 'function') socket.setKeepAlive(5000)
    const isContact = !!this.contact(key)
    if (!isContact) {
      const guests = [...this.peers.values()].filter(p => p.guest).length
      if (guests >= MAX_GUESTS || this.dismissed.has(key)) { socket.destroy(); return }
    }
    const old = this.peers.get(key)
    if (old && old.socket !== socket) old.socket.destroy()

    const peer = new Peer(this, socket, key, !isContact)
    this.peers.set(key, peer)
    socket.on('close', () => {
      peer.close()
      if (this.peers.get(key) === peer) {
        this.peers.delete(key)
        const c = this.contact(key)
        if (c && peer.ready) { c.lastSeen = Date.now(); this.contactsStore.save() }
      }
      this.uploads.onPeerClosed(peer)
      this.downloads.onPeerClosed(peer)
      this._emitState()
    })
    if (isContact) {
      this._sendHello(peer)
    } else {
      // We don't know them: tell them they're waiting, and drop them if nothing happens.
      peer.send({ t: 'guest' })
      setTimeout(() => { if (peer.guest && !socket.destroyed) socket.destroy() }, GUEST_TIMEOUT)
    }
  }

  _sendHello (peer) {
    peer.send({ t: 'hello', v: PROTOCOL_VERSION, name: this.settings.data.name, avatar: this.settings.data.avatar || null })
  }

  // They don't have us as a contact yet: redeem our invite or ask to be added.
  _onWaiting (peer) {
    const c = this.contact(peer.key)
    if (c && c.inviteToken) peer.send({ t: 'redeem', token: c.inviteToken })
    else peer.send({ t: 'request' })
    this._emitState()
  }

  _onGuestRequest (peer) {
    if (this.dismissed.has(peer.key)) return
    const isNew = !this.requests.has(peer.key)
    this.requests.set(peer.key, { key: peer.key, name: peer.name, avatar: peer.avatar, at: Date.now() })
    if (isNew) this._notify(null, this.t('New contact request'), this.t('{name} wants to connect', { name: peer.name || this.t('Someone') }))
    this._emitState()
  }

  _onRedeem (peer, token) {
    const now = Date.now()
    const inv = this.invites.find(i => sameToken(i.token, token || ''))
    let error = null
    if (!inv || inv.revoked) error = 'This invite is no longer valid'
    else if (inv.expiresAt && inv.expiresAt <= now) error = 'This invite has expired'
    else if (inv.singleUse && inv.uses.length) error = 'This invite was already used'
    let folder = null
    if (!error) { try { folder = this.library.getFolder(inv.folderId) } catch { error = 'The shared folder no longer exists' } }
    if (error) {
      peer.send({ t: 'redeem:err', error })
      setTimeout(() => peer.socket.destroy(), 2000)
      return
    }
    // Welcome: add them, share the folder, and upgrade the connection.
    if (!this.contact(peer.key)) {
      this.contacts.push({ key: peer.key, name: '', peerName: peer.name || '', avatar: peer.avatar, addedAt: now, via: folder.name })
      this.contactsStore.save()
    }
    this.library.shareWith(folder.id, peer.key, inv.access ? now + inv.access : null)
    inv.uses.push({ key: peer.key, name: peer.name || '', at: now })
    this.invitesStore.save()
    this.requests.delete(peer.key)
    this._log(peer.key, { t: 'joined', folder: folder.name, mine: true })
    this._log(peer.key, { t: 'share-out', folderId: folder.id, name: folder.name })
    this._notify(peer.key, this.t('{name} joined', { name: peer.name || this.t('Someone') }), this.t('Used your invite to "{name}"', { name: folder.name }))
    peer.send({ t: 'redeem:ok', folder: folder.name })
    this._upgrade(peer)
  }

  _onRedeemOk (peer, msg) {
    const c = this.contact(peer.key)
    if (c) { delete c.inviteToken; delete c.inviteError; this.contactsStore.save() }
    this._log(peer.key, { t: 'joined', folder: String(msg.folder || ''), mine: false })
    this._emitState()
  }

  _onRedeemErr (peer, msg) {
    const c = this.contact(peer.key)
    if (c) { delete c.inviteToken; c.inviteError = String(msg.error || 'Invite refused'); this.contactsStore.save() }
    this._log(peer.key, { t: 'invite-failed', error: String(msg.error || '') })
    this._emitState()
  }

  // A guest became a contact while connected: say hello properly.
  _upgrade (peer) {
    peer.guest = false
    this._sendHello(peer)
    if (peer.helloSeen) { peer.ready = true; this._onPeerReady(peer) }
    this._emitState()
  }

  _onPeerReady (peer) {
    const c = this.contact(peer.key)
    if (c) {
      if (peer.name) c.peerName = peer.name
      c.avatar = peer.avatar
      this.contactsStore.save()
    }
    this._flushChat(peer)
    this._flushOps(peer)
    this._refreshRemote(peer.key)
    this._emitState()
    this.downloads.pump()
    this._runDeferred(peer.key)
  }

  // Downloads that were requested while this contact was offline.
  async _runDeferred (key) {
    for (const d of this.downloads.takeDeferred(key)) {
      try {
        if (d.kind === 'folder') await this.downloadFolder(key, d.folderId, d.ref)
        else if (d.kind === 'files') await this.downloadFiles(key, d.itemId, d.files, d.vpath, d.name, d.ref)
        else await this.download(key, d.entry, d.vpath, d.ref)
      } catch (err) {
        this._log(key, { t: 'dl-failed', name: d.name, error: err.message }, false)
      }
    }
  }

  _onLibraryChanged () {
    for (const p of this.peers.values()) if (p.ready) p.send({ t: 'changed' })
    this._emitState()
  }

  _peer (key) {
    const p = this.peers.get(key)
    if (!p || !p.ready) throw new Error(`${this.contactName(key)} is offline`)
    return p
  }

  // Fetch a contact's shared tree and turn differences into activity events.
  async _refreshRemote (key) {
    const p = this.peers.get(key)
    if (!p || !p.ready) return
    let tree
    try { tree = await p.request('tree') } catch { return }
    const known = this.activityStore.data.known[key] || { folders: {} }
    const firstTime = !this.activityStore.data.known[key]
    const now = {}
    for (const f of tree) {
      now[f.id] = { name: f.name, items: f.items.map(i => i.id), root: !f.parentId }
      const before = known.folders[f.id]
      if (!before && !f.parentId) {
        this._log(key, {
          t: 'share-in', folderId: f.id, name: f.name, note: f.note || '', sent: !!f.sent,
          items: f.items.slice(0, 20).map(i => ({ id: i.id, name: i.name, kind: i.kind, size: i.size }))
        }, !firstTime)
      } else if (before) {
        const added = f.items.filter(i => !before.items.includes(i.id)).length
        if (added) this._log(key, { t: 'files-in', folderId: f.id, name: f.name, count: added })
      }
    }
    for (const [id, f] of Object.entries(known.folders)) {
      if (!now[id] && f.root) this._log(key, { t: 'unshare-in', folderId: id, name: f.name })
    }
    this.activityStore.data.known[key] = { folders: now, tree }
    this.activityStore.save()
    this.remote.set(key, tree)
    this.emit('peer-changed', key)
    this._emitState()
  }

  // --- activity, chat, receipts ------------------------------------------------

  get invites () { return this.invitesStore.data.invites }

  events (key) { return this.activityStore.data.events[key] || [] }

  _log (key, ev, notify = true) {
    const list = this.activityStore.data.events[key] || (this.activityStore.data.events[key] = [])
    const e = { id: newId(), at: Date.now(), ...ev }
    list.push(e)
    if (list.length > MAX_EVENTS) list.splice(0, list.length - MAX_EVENTS)
    this.activityStore.save()
    this.emit('activity', { key, event: e })
    if (notify) {
      const who = this.contactName(key)
      if (e.t === 'share-in') this._notify(key, who, e.sent ? (e.note || this.t('Sent you {name}', { name: e.items && e.items.length === 1 ? e.items[0].name : e.name })) : this.t('Shared "{name}" with you', { name: e.name }))
      else if (e.t === 'files-in') this._notify(key, who, this.t('Added {items} to "{name}"', { items: this.tn(e.count, 'item'), name: e.name }))
      else if (e.t === 'dl-out') this._notify(key, who, this.t('Downloaded "{name}" ({files})', { name: e.name, files: this.tn(e.files, 'file') }))
      else if (e.t === 'dl-in') this._notify(key, this.t('Download finished'), this.t('"{name}" from {who}', { name: e.name, who }))
    }
    return e
  }

  // Every notification is kept in a history list (the Notifications page);
  // desktop pop-ups follow the setting.
  // Notification texts follow the app language (set by the main process).
  setTranslator (fn) { this._t = typeof fn === 'function' ? fn : null }
  t (s, vars) {
    if (this._t) return this._t(s, vars)
    return String(s).replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] != null ? vars[k] : m))
  }
  tn (n, word) {
    if (this._t && this._t.n) return this._t.n(n, word)
    return n + ' ' + word + (n === 1 ? '' : 's')
  }

  _notify (key, title, body, page = null) {
    const list = this.activityStore.data.notifications || (this.activityStore.data.notifications = [])
    list.push({ id: newId(), at: Date.now(), key, title: String(title).slice(0, 120), body: String(body).slice(0, 300), page: page || undefined, read: false })
    if (list.length > 300) list.splice(0, list.length - 300)
    this.activityStore.save()
    this.emit('notifications')
    if (this.settings.data.notify === false) return
    this.emit('notify', { key, title, body, page })
  }

  getNotifications () { return [...(this.activityStore.data.notifications || [])].reverse() }
  markNotificationsRead (key) {
    let changed = false
    for (const n of this.activityStore.data.notifications || []) if (!n.read && (!key || n.key === key)) { n.read = true; changed = true }
    if (changed) { this.activityStore.save(); this.emit('notifications') }
  }
  clearNotifications () { this.activityStore.data.notifications = []; this.activityStore.save(); this.emit('notifications') }

  // --- edits, deletes and key requests travel through an outbox --------------
  // Ops are kept until the other side confirms, so they also work when it's offline.

  _queueOp (key, op) {
    const box = this.activityStore.data.outbox || (this.activityStore.data.outbox = {})
    const list = box[key] || (box[key] = [])
    const o = { oid: newId(), ...op }
    list.push(o)
    this.activityStore.save()
    const p = this.peers.get(key)
    if (p && p.ready) p.send({ t: 'op', ...o })
  }

  _flushOps (peer) {
    const list = (this.activityStore.data.outbox || {})[peer.key] || []
    for (const o of list) peer.send({ t: 'op', ...o })
  }

  _onOpAck (peer, msg) {
    const box = this.activityStore.data.outbox || {}
    if (!box[peer.key]) return
    box[peer.key] = box[peer.key].filter(o => o.oid !== msg.oid)
    this.activityStore.save()
  }

  _onOp (peer, msg) {
    const key = peer.key
    const list = this.events(key)
    const within = (e, at) => e && Number(at) - (e.sentAt || e.at) <= EDIT_WINDOW + 30000
    if (msg.op === 'edit') {
      const e = list.find(x => x.id === msg.id && x.t === 'msg' && !x.me)
      if (within(e, msg.editedAt)) { e.text = String(msg.text || '').slice(0, 4000); e.edited = Date.now(); this.emit('activity', { key, event: e }) }
    } else if (msg.op === 'del') {
      const i = list.findIndex(x => x.id === msg.id && x.t === 'msg' && !x.me)
      if (i >= 0 && within(list[i], msg.deletedAt)) { list.splice(i, 1); this.emit('activity', { key, event: null }) }
    } else if (msg.op === 'key:req') {
      this._log(key, { t: 'key-req', mine: false, answered: null })
      this._notify(key, this.contactName(key), this.t('Asks for your key'))
    } else if (msg.op === 'key:share') {
      const c = this.contact(key)
      if (c) { c.keyShared = true; this.contactsStore.save() }
      this._log(key, { t: 'key-shared', mine: false })
      this._notify(key, this.contactName(key), this.t('Shared their key with you'))
    } else if (msg.op === 'key:decline') {
      this._log(key, { t: 'key-declined', mine: false })
    }
    this.activityStore.save()
    peer.send({ t: 'op:ack', oid: msg.oid })
    this._emitState()
  }

  editMessage (key, id, text) {
    text = String(text || '').trim().slice(0, 4000)
    if (!text) throw new Error('Message is empty')
    const e = this.events(key).find(x => x.id === id && x.t === 'msg' && x.me)
    if (!e) throw new Error('Message not found')
    if (Date.now() - e.at > EDIT_WINDOW) throw new Error('Messages can only be edited within 5 minutes')
    e.text = text
    e.edited = Date.now()
    this.activityStore.save()
    if (e.status === 'pending') { this._emitState(); return } // not delivered yet: it goes out with the new text
    this._queueOp(key, { op: 'edit', id, text, editedAt: e.edited })
    this._emitState()
  }

  // forEveryone: only your own messages, within 5 minutes. Otherwise it's hidden only for you.
  deleteMessage (key, id, forEveryone = false) {
    const list = this.events(key)
    const i = list.findIndex(x => x.id === id)
    if (i < 0) return
    const e = list[i]
    if (forEveryone) {
      if (!(e.t === 'msg' && e.me)) throw new Error('You can only delete your own messages for everyone')
      if (Date.now() - e.at > EDIT_WINDOW) throw new Error('After 5 minutes a message can only be deleted for you')
      if (e.status !== 'pending') this._queueOp(key, { op: 'del', id, deletedAt: Date.now() })
    }
    list.splice(i, 1)
    this.activityStore.save()
    this._emitState()
    this.emit('activity', { key, event: null })
  }

  // Stop sending a file/folder to this contact: abort running uploads and unshare it.
  stopSending (key, folderId) {
    const f = this.library.getFolder(folderId)
    const ids = [f, ...this.library.descendants(f.id)].flatMap(x => x.items.map(i => i.id))
    this.uploads.abortItems(key, ids, 'The sender stopped sending this file')
    if (f.shares.includes(key)) this.unshareFolder(folderId, key)
  }

  // Keys are shown only after the person agrees to share theirs.
  requestKey (key) {
    if (!this.contact(key)) throw new Error('Unknown contact')
    this._log(key, { t: 'key-req', mine: true }, false)
    this._queueOp(key, { op: 'key:req' })
  }

  answerKeyRequest (key, eventId, accept) {
    const e = this.events(key).find(x => x.id === eventId && x.t === 'key-req' && !x.mine)
    if (e) { e.answered = accept ? 'shared' : 'declined'; this.activityStore.save() }
    this._queueOp(key, { op: accept ? 'key:share' : 'key:decline' })
    this._emitState()
    this.emit('activity', { key, event: e || null })
  }

  sendMessage (key, text) {
    text = String(text || '').trim().slice(0, 4000)
    if (!text) throw new Error('Empty message')
    if (!this.contact(key)) throw new Error('Unknown contact')
    const e = this._log(key, { t: 'msg', me: true, text, status: 'pending' }, false)
    const p = this.peers.get(key)
    if (p && p.ready) { p.send({ t: 'msg', id: e.id, text, at: e.at }); e.status = 'sent'; this.activityStore.save() }
    this._emitState()
    return e.id
  }

  _flushChat (peer) {
    for (const e of this.events(peer.key)) {
      if (e.t === 'msg' && e.me && e.status !== 'delivered') {
        peer.send({ t: 'msg', id: e.id, text: e.text, at: e.at })
        e.status = 'sent'
      }
    }
    this.activityStore.save()
  }

  _onChat (peer, msg) {
    const id = String(msg.id || '').slice(0, 32)
    if (!id) return
    const list = this.events(peer.key)
    if (!list.some(e => e.id === id && !e.me)) {
      const text = String(msg.text || '').slice(0, 4000)
      const e = { id, at: Date.now(), sentAt: Number(msg.at) || Date.now(), t: 'msg', me: false, text }
      ;(this.activityStore.data.events[peer.key] = list).push(e)
      this.activityStore.save()
      this.emit('activity', { key: peer.key, event: e })
      this._notify(peer.key, this.contactName(peer.key), text)
      this._emitState()
    }
    peer.send({ t: 'msg:ack', id })
  }

  _onChatAck (peer, msg) {
    const e = this.events(peer.key).find(x => x.id === msg.id && x.me)
    if (e && e.status !== 'delivered') { e.status = 'delivered'; this.activityStore.save(); this._emitState() }
  }

  // A download group finished: log it and tell the owner (delivery receipt).
  _onGroupDone (g) {
    this._log(g.peer, { t: 'dl-in', name: g.name, files: g.files, bytes: g.bytes, dest: g.dest })
    const p = this.peers.get(g.peer)
    if (p && p.ready) p.send({ t: 'receipt', name: g.name, files: g.files, bytes: g.bytes })
    this._emitState()
  }

  _onReceipt (peer, msg) {
    this._log(peer.key, { t: 'dl-out', name: String(msg.name || '').slice(0, 200), files: Number(msg.files) || 0, bytes: Number(msg.bytes) || 0 })
    this._emitState()
  }

  _expireShares () {
    for (const { folder, key } of this.library.expireShares()) {
      this._log(key, { t: 'expired', folderId: folder.id, name: folder.name }, false)
    }
  }

  async _thumbFor (key, itemId, sub) {
    const { abs, item } = this.library.resolveFor(key, itemId, sub)
    const { assertInside } = require('./library')
    if (sub) await assertInside(item.path, abs)
    const buf = await this.thumbs.get(abs)
    return buf ? 'data:image/jpeg;base64,' + buf.toString('base64') : null
  }

  // --- events to the UI ----------------------------------------------------------

  _emitState () { this.emit('state') }

  _emitTransfers () {
    if (this._emitTimer) return
    this._emitTimer = setTimeout(() => {
      this._emitTimer = null
      this.emit('transfers', this.transfers())
    }, 200)
  }

  // --- public API (used by the UI over IPC) -----------------------------------

  contactView (c) {
    const p = this.peers.get(c.key)
    const ev = this.events(c.key)
    const unread = ev.filter(e => e.at > (c.lastRead || 0) && !e.me && ['msg', 'share-in', 'files-in', 'dl-out', 'joined', 'key-req', 'key-shared'].includes(e.t)).length
    const last = ev[ev.length - 1] || null
    const st = this.stats.get(c.key)
    return {
      key: c.key,
      name: c.name || c.peerName || '',
      customName: c.name || '',
      peerName: c.peerName || '',
      avatar: c.avatar || null,
      addedAt: c.addedAt,
      lastSeen: c.lastSeen || null,
      online: !!(p && p.ready),
      waiting: !!(p && p.waiting),
      inviteError: c.inviteError || null,
      keyShared: !!c.keyShared,
      unread,
      last,
      sent: st.sent,
      received: st.received
    }
  }

  async getState () {
    const now = Date.now()
    return {
      me: { key: this.key, name: this.settings.data.name, avatar: this.settings.data.avatar || null },
      settings: { ...this.settings.data, avatar: undefined },
      contacts: this.contacts.map(c => this.contactView(c)),
      requests: [...this.requests.values()],
      invites: this.invites.filter(i => !i.revoked).map(i => ({
        id: i.id, code: `koprik:${this.key}:${i.token}`, folderId: i.folderId, createdAt: i.createdAt,
        expiresAt: i.expiresAt, singleUse: i.singleUse, access: i.access, uses: i.uses,
        active: !(i.expiresAt && i.expiresAt <= now) && !(i.singleUse && i.uses.length)
      })),
      library: await this.library.localTree()
    }
  }

  transfers () {
    const groups = this.downloads.groups()
    const uploads = this.uploads.list()
    return { groups, uploads, down: groups.reduce((s, g) => s + g.speed, 0), up: uploads.reduce((s, u) => s + u.speed, 0) }
  }

  // Chat panel: messages + activity for one contact, plus their shared folders.
  getChat (key, limit = 300) {
    const c = this.contact(key)
    if (!c) throw new Error('Unknown contact')
    return { events: this.events(key).slice(-limit), tree: this.remote.get(key) || [], stats: this.stats.get(key) }
  }

  markRead (key) {
    const c = this.contact(key)
    if (!c) return
    const had = this.contactView(c).unread > 0
    c.lastRead = Date.now()
    this.contactsStore.save()
    if (had) this._emitState()
  }

  getStats () {
    const out = []
    for (const c of this.contacts) out.push({ key: c.key, name: c.name || c.peerName || '', avatar: c.avatar || null, ...this.stats.get(c.key) })
    return out
  }

  setName (name) {
    this.settings.data.name = String(name || '').trim().slice(0, 60) || this.settings.data.name
    this.settings.save()
    for (const p of this.peers.values()) if (!p.guest) this._sendHello(p)
    this._emitState()
  }

  setAvatar (dataUrl) {
    if (dataUrl && (typeof dataUrl !== 'string' || !/^data:image\/(jpeg|png|webp);base64,/.test(dataUrl) || dataUrl.length > MAX_AVATAR * 1.4)) throw new Error('Image too large')
    this.settings.data.avatar = dataUrl || null
    this.settings.save()
    for (const p of this.peers.values()) if (!p.guest) this._sendHello(p)
    this._emitState()
  }

  setSettings (patch = {}) {
    const s = this.settings.data
    if (typeof patch.downloadDir === 'string' && patch.downloadDir) s.downloadDir = patch.downloadDir
    if (patch.concurrency) s.concurrency = Math.min(16, Math.max(1, Math.round(patch.concurrency)))
    if (patch.upLimit != null) { s.upLimit = Math.max(0, Number(patch.upLimit) || 0); this.upLimit.setRate(s.upLimit) }
    if (patch.downLimit != null) { s.downLimit = Math.max(0, Number(patch.downLimit) || 0); this.downLimit.setRate(s.downLimit) }
    if (typeof patch.notify === 'boolean') s.notify = patch.notify
    this.settings.save()
    if (typeof patch.name === 'string') this.setName(patch.name)
    this.downloads.pump()
    this._emitState()
  }

  addContact (keyInput, name) {
    const key = parseKey(keyInput)
    if (key === this.key) throw new Error("That's your own key")
    let c = this.contact(key)
    const req = this.requests.get(key)
    if (!c) {
      c = { key, name: String(name || '').trim().slice(0, 60), peerName: (req && req.name) || '', avatar: (req && req.avatar) || null, addedAt: Date.now(), keyShared: !req }
      this.contacts.push(c)
      this._log(key, { t: 'added' }, false)
    } else if (name) c.name = String(name).trim().slice(0, 60)
    this.contactsStore.save()
    this.requests.delete(key)
    this.dismissed.delete(key)
    const p = this.peers.get(key)
    if (p && p.guest) this._upgrade(p) // they're connected right now, waiting for us
    else this._join(key)
    this._emitState()
    return c.key
  }

  // Paste an invite code: connect to the owner and redeem it.
  joinInvite (code, name) {
    const { key, token } = parseInvite(code)
    if (key === this.key) throw new Error("That's your own invite")
    let c = this.contact(key)
    if (!c) {
      c = { key, name: String(name || '').trim().slice(0, 60), peerName: '', avatar: null, addedAt: Date.now() }
      this.contacts.push(c)
    }
    c.inviteToken = token
    delete c.inviteError
    this.contactsStore.save()
    const p = this.peers.get(key)
    if (p && p.waiting) p.send({ t: 'redeem', token })
    else if (p && p.ready) { delete c.inviteToken; this.contactsStore.save() } // already connected as contacts
    else this._join(key)
    this._emitState()
    return key
  }

  renameContact (key, name) {
    const c = this.contact(key)
    if (!c) throw new Error('Unknown contact')
    c.name = String(name || '').trim().slice(0, 60)
    this.contactsStore.save()
    this._emitState()
  }

  removeContact (key) {
    this.contactsStore.data.contacts = this.contacts.filter(c => c.key !== key)
    this.contactsStore.save()
    this.swarm.leavePeer(z32.decode(key))
    const p = this.peers.get(key)
    if (p) p.socket.destroy()
    this.library.removeContactEverywhere(key)
    this.dismissed.add(key)
    this._emitState()
  }

  dismissRequest (key) {
    this.requests.delete(key)
    this.dismissed.add(key)
    const p = this.peers.get(key)
    if (p && p.guest) p.socket.destroy()
    this._emitState()
  }

  // Invites --------------------------------------------------------------------
  // opts: { validFor: ms|null (how long the code works), singleUse, access: ms|null (how long access lasts) }
  createInvite (folderId, opts = {}) {
    const folder = this.library.getFolder(folderId)
    const inv = {
      id: newId(),
      token: z32.encode(crypto.randomBytes(10)),
      folderId: folder.id,
      createdAt: Date.now(),
      expiresAt: opts.validFor ? Date.now() + Number(opts.validFor) : null,
      singleUse: opts.singleUse !== false,
      access: opts.access ? Number(opts.access) : null,
      uses: [],
      revoked: false
    }
    this.invites.push(inv)
    this.invitesStore.save()
    this._emitState()
    return `koprik:${this.key}:${inv.token}`
  }

  revokeInvite (id) {
    const inv = this.invites.find(i => i.id === id)
    if (inv) { inv.revoked = true; this.invitesStore.save(); this._emitState() }
  }

  // Folders --------------------------------------------------------------------
  createFolder (name, parentId) { return this.library.createFolder(name, parentId).id }
  renameFolder (id, name) { this.library.renameFolder(id, name) }
  deleteFolder (id) { this.library.deleteFolder(id) }
  moveFolder (id, parentId) { this.library.moveFolder(id, parentId) }
  async addItems (folderId, paths) { return (await this.library.addItems(folderId, paths)).length }
  removeItem (folderId, itemId) { this.library.removeItem(folderId, itemId) }
  setNote (folderId, note) { this.library.setNote(folderId, note) }

  setShares (folderId, keys) {
    const f = this.library.getFolder(folderId)
    const before = new Set(f.shares)
    this.library.setShares(folderId, keys)
    for (const k of keys) if (!before.has(k)) this._log(k, { t: 'share-out', folderId, name: f.name }, false)
    for (const k of before) if (!keys.includes(k)) this._log(k, { t: 'unshare-out', folderId, name: f.name }, false)
  }

  shareFolder (folderId, key, expires = null) {
    const f = this.library.getFolder(folderId)
    const had = f.shares.includes(key)
    this.library.shareWith(folderId, key, expires)
    if (!had) this._log(key, { t: 'share-out', folderId, name: f.name, sent: !!f.sent }, false)
  }

  unshareFolder (folderId, key) {
    const f = this.library.getFolder(folderId)
    this.library.unshareWith(folderId, key)
    this._log(key, { t: 'unshare-out', folderId, name: f.name }, false)
  }

  setShareExpiry (folderId, key, expires) { this.library.setShareExpiry(folderId, key, expires) }

  // Drop files onto a chat: make a folder for them and share it with that person.
  async sendToContact (key, paths, name, note) {
    if (!this.contact(key)) throw new Error('Unknown contact')
    const first = String(paths[0] || '').split(/[\\/]/).filter(Boolean).pop() || 'Files'
    const id = this.library.createFolder(name || (paths.length === 1 ? first : `${first} +${paths.length - 1}`), null, { sent: true }).id
    const added = await this.library.addItems(id, paths)
    if (!added.length) { this.library.deleteFolder(id); throw new Error('Those files could not be found') }
    if (note) this.library.setNote(id, note)
    this.shareFolder(id, key, null)
    return id
  }

  // Browsing a contact's shared folders
  async peerTree (key) {
    const p = this.peers.get(key)
    if (p && p.ready) { await this._refreshRemote(key) }
    return this.remote.get(key) || []
  }

  peerLs (key, itemId, sub) { return this._peer(key).request('ls', { itemId, sub }) }
  peerThumb (key, itemId, sub) { return this._peer(key).request('thumb', { itemId, sub }) }

  async localThumb (p) {
    if (!this.library.ownsPath(p)) return null
    const buf = await this.thumbs.get(path.resolve(p))
    return buf ? 'data:image/jpeg;base64,' + buf.toString('base64') : null
  }

  _online (key) { const p = this.peers.get(key); return p && p.ready ? p : null }

  // entry = { itemId, sub, name, kind, size, mtime }, vpath = virtual folder names.
  // If the contact is offline the download is queued and starts when they're back.
  async download (key, entry, vpath = [], ref = null) {
    const peer = this._online(key)
    if (!peer) return this.downloads.defer({ peer: key, kind: 'item', entry, vpath, ref, name: entry.name, size: entry.size || 0 })
    const root = this._destRoot(key, vpath)
    const jobs = await this._jobsFor(peer, entry, root)
    if (!jobs.length) throw new Error('Nothing to download (folder is empty)')
    return this.downloads.enqueue(key, entry.name, entry.kind === 'dir' ? path.join(root, safeName(entry.name)) : root, jobs, ref)
  }

  async downloadFiles (key, itemId, files, vpath = [], groupName, ref = null) {
    if (!Array.isArray(files) || !files.length) throw new Error('Nothing selected')
    if (!this._online(key)) return this.downloads.defer({ peer: key, kind: 'files', itemId, files, vpath, ref, name: groupName || files[0].name, size: files.reduce((s, f) => s + (f.size || 0), 0) })
    const root = this._destRoot(key, vpath)
    const jobs = files.map(f => ({ itemId, sub: f.sub, name: f.name, dest: path.join(root, safeName(f.name)), size: f.size, mtime: f.mtime }))
    return this.downloads.enqueue(key, groupName || files[0].name, root, jobs, ref)
  }

  async downloadFolder (key, folderId, ref = null) {
    const peer = this._online(key)
    if (!peer) {
      const f = (this.remote.get(key) || []).find(x => x.id === folderId)
      return this.downloads.defer({ peer: key, kind: 'folder', folderId, ref: ref || folderId, name: f ? f.name : 'Folder', size: f ? f.items.reduce((s, i) => s + (i.size || 0), 0) : 0 })
    }
    const tree = await peer.request('tree')
    const byId = new Map(tree.map(f => [f.id, f]))
    const top = byId.get(folderId)
    if (!top) throw new Error('Folder not found')
    const vpathOf = f => { const out = []; let x = f; while (x) { out.unshift(x.name); x = x.parentId ? byId.get(x.parentId) : null } return out }
    // Files sent from a chat land straight in the contact's folder, not in a sub-folder.
    const base = f => top.sent ? vpathOf(f).slice(1) : vpathOf(f)
    const folders = [top]
    for (let i = 0; i < folders.length; i++) for (const f of tree) if (f.parentId === folders[i].id) folders.push(f)
    const jobs = []
    for (const f of folders) {
      const root = this._destRoot(key, base(f))
      for (const item of f.items) {
        if (item.missing) continue
        jobs.push(...await this._jobsFor(peer, { itemId: item.id, sub: '', name: item.name, kind: item.kind, size: item.size, mtime: item.mtime }, root))
      }
    }
    if (!jobs.length) throw new Error('Nothing to download (folder is empty)')
    return this.downloads.enqueue(key, top.sent && top.items.length === 1 ? top.items[0].name : top.name, this._destRoot(key, base(top)), jobs, ref || folderId)
  }

  async _jobsFor (peer, entry, root) {
    if (entry.kind !== 'dir') {
      return [{ itemId: entry.itemId, sub: entry.sub || '', name: entry.name, dest: path.join(root, safeName(entry.name)), size: entry.size, mtime: entry.mtime }]
    }
    const files = await peer.request('walk', { itemId: entry.itemId, sub: entry.sub || '' })
    const base = path.join(root, safeName(entry.name))
    return files.map(f => ({
      itemId: entry.itemId,
      sub: entry.sub ? entry.sub + '/' + f.rel : f.rel,
      name: f.rel.split('/').pop(),
      dest: path.join(base, ...f.rel.split('/').map(safeName)),
      size: f.size,
      mtime: f.mtime
    }))
  }

  // Each contact gets a download folder whose name is fixed the first time,
  // so renaming a contact never makes a resumed download start over elsewhere.
  _destRoot (key, vpath) {
    const c = this.contact(key)
    let dir = c && c.dirName
    if (!dir) {
      dir = safeName(this.contactName(key))
      if (c) { c.dirName = dir; this.contactsStore.save() }
    }
    return path.join(this.settings.data.downloadDir, dir, ...vpath.map(safeName))
  }

  pauseGroup (id) { this.downloads.pauseGroup(id) }
  resumeGroup (id) { this.downloads.resumeGroup(id) }
  cancelGroup (id) { this.downloads.removeGroup(id, false) }
  removeGroup (id, deleteData) { this.downloads.removeGroup(id, !!deleteData) }
  clearFinished () { this.downloads.clearFinished() }
}

// Make a name safe on Windows, macOS and Linux.
function safeName (name) {
  let s = String(name).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '')
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s)) s = '_' + s
  return s || '_'
}

// Methods the UI is allowed to call.
Engine.API = [
  'getState', 'transfers', 'getChat', 'markRead', 'getStats', 'setName', 'setAvatar', 'setSettings',
  'addContact', 'joinInvite', 'renameContact', 'removeContact', 'dismissRequest',
  'createInvite', 'revokeInvite', 'sendMessage',
  'createFolder', 'renameFolder', 'deleteFolder', 'moveFolder', 'addItems', 'removeItem', 'setNote',
  'setShares', 'shareFolder', 'unshareFolder', 'setShareExpiry', 'sendToContact',
  'peerTree', 'peerLs', 'peerThumb', 'localThumb', 'download', 'downloadFiles', 'downloadFolder',
  'pauseGroup', 'resumeGroup', 'cancelGroup', 'removeGroup', 'clearFinished',
  'editMessage', 'deleteMessage', 'stopSending', 'requestKey', 'answerKeyRequest',
  'getNotifications', 'markNotificationsRead', 'clearNotifications'
]

module.exports = { Engine, parseKey, parseInvite, safeName, canThumb }
