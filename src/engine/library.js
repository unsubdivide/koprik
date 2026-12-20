'use strict'
// Virtual folders. A virtual folder only stores *references* to real files
// and folders on disk; nothing is copied or moved.

const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const crypto = require('crypto')

const IGNORE = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '.localized'])
const WALK_LIMIT = 250000

const newId = () => crypto.randomBytes(6).toString('hex')

class Library {
  constructor (store, onChange) {
    this.store = store // store.data = { folders: [] }
    this.onChange = onChange
  }

  get folders () { return this.store.data.folders }

  _changed () { this.store.save(); this.onChange() }

  getFolder (id) {
    const f = this.folders.find(f => f.id === id)
    if (!f) throw new Error('Folder not found')
    return f
  }

  createFolder (name, parentId = null, opts = {}) {
    name = cleanName(name) || 'New folder'
    if (parentId) this.getFolder(parentId)
    const folder = { id: newId(), name, parentId, shares: [], shareInfo: {}, note: '', items: [], createdAt: Date.now() }
    if (opts.sent) folder.sent = true // files sent from a chat (shown as messages, not as a folder)
    this.folders.push(folder)
    this._changed()
    return folder
  }

  renameFolder (id, name) {
    const f = this.getFolder(id)
    f.name = cleanName(name) || f.name
    this._changed()
  }

  deleteFolder (id) {
    const doomed = new Set([id, ...this.descendants(id).map(f => f.id)])
    this.store.data.folders = this.folders.filter(f => !doomed.has(f.id))
    this._changed()
  }

  moveFolder (id, parentId) {
    const f = this.getFolder(id)
    if (parentId) {
      if (parentId === id || this.descendants(id).some(d => d.id === parentId)) throw new Error('Cannot move a folder inside itself')
      this.getFolder(parentId)
    }
    f.parentId = parentId || null
    this._changed()
  }

  descendants (id) {
    const out = []
    const walk = pid => {
      for (const f of this.folders) if (f.parentId === pid) { out.push(f); walk(f.id) }
    }
    walk(id)
    return out
  }

  async addItems (folderId, paths) {
    const folder = this.getFolder(folderId)
    const added = []
    for (const p of paths) {
      const abs = path.resolve(p)
      if (folder.items.some(i => i.path === abs)) continue
      let st
      try { st = await fsp.stat(abs) } catch { continue }
      const item = { id: newId(), name: path.basename(abs) || abs, path: abs, kind: st.isDirectory() ? 'dir' : 'file', addedAt: Date.now() }
      folder.items.push(item)
      added.push(item)
    }
    if (added.length) this._changed()
    return added
  }

  removeItem (folderId, itemId) {
    const folder = this.getFolder(folderId)
    folder.items = folder.items.filter(i => i.id !== itemId)
    this._changed()
  }

  setShares (folderId, keys) {
    const folder = this.getFolder(folderId)
    const want = new Set(keys)
    for (const k of folder.shares) if (!want.has(k)) this.unshareWith(folderId, k, true)
    for (const k of want) if (!folder.shares.includes(k)) this.shareWith(folderId, k, null, true)
    this._changed()
  }

  // Share a folder with one contact. expires: timestamp (ms) or null = forever.
  shareWith (folderId, key, expires = null, quiet = false) {
    const folder = this.getFolder(folderId)
    folder.shareInfo = folder.shareInfo || {}
    if (!folder.shares.includes(key)) folder.shares.push(key)
    folder.shareInfo[key] = { at: Date.now(), expires: expires || null }
    if (!quiet) this._changed()
  }

  unshareWith (folderId, key, quiet = false) {
    const folder = this.getFolder(folderId)
    folder.shares = folder.shares.filter(k => k !== key)
    if (folder.shareInfo) delete folder.shareInfo[key]
    if (!quiet) this._changed()
  }

  setShareExpiry (folderId, key, expires) {
    const folder = this.getFolder(folderId)
    if (!folder.shares.includes(key)) throw new Error('Not shared with this contact')
    folder.shareInfo = folder.shareInfo || {}
    folder.shareInfo[key] = { ...(folder.shareInfo[key] || { at: Date.now() }), expires: expires || null }
    this._changed()
  }

  removeContactEverywhere (key) {
    let touched = false
    for (const f of this.folders) {
      if (f.shares.includes(key)) { this.unshareWith(f.id, key, true); touched = true }
    }
    if (touched) this._changed()
  }

  setNote (folderId, note) {
    const folder = this.getFolder(folderId)
    folder.note = String(note || '').slice(0, 2000)
    this._changed()
  }

  shareOf (folder, key) {
    if (!folder.shares.includes(key)) return null
    return (folder.shareInfo && folder.shareInfo[key]) || { at: folder.createdAt, expires: null }
  }

  isActiveShare (folder, key, now = Date.now()) {
    const s = this.shareOf(folder, key)
    return !!s && !(s.expires && s.expires <= now)
  }

  // Remove shares whose time is up. Returns [{ folder, key }].
  expireShares (now = Date.now()) {
    const out = []
    for (const f of this.folders) {
      for (const k of [...f.shares]) {
        const s = this.shareOf(f, k)
        if (s && s.expires && s.expires <= now) { this.unshareWith(f.id, k, true); out.push({ folder: f, key: k }) }
      }
    }
    if (out.length) this._changed()
    return out
  }

  // A folder is visible to a peer if it, or any ancestor, is shared with them.
  isVisibleTo (folder, key) {
    let f = folder
    const seen = new Set()
    while (f && !seen.has(f.id)) {
      seen.add(f.id)
      if (this.isActiveShare(f, key)) return true
      f = f.parentId ? this.folders.find(x => x.id === f.parentId) : null
    }
    return false
  }

  // Everything the UI needs about my own library, with live file stats.
  async localTree () {
    return Promise.all(this.folders.map(async f => ({
      id: f.id,
      name: f.name,
      parentId: f.parentId,
      shares: f.shares,
      shareInfo: f.shareInfo || {},
      note: f.note || '',
      sent: !!f.sent,
      createdAt: f.createdAt,
      items: await Promise.all(f.items.map(statItem))
    })))
  }

  // What a given peer is allowed to see. Real disk paths are never sent.
  async treeFor (key) {
    const visible = this.folders.filter(f => this.isVisibleTo(f, key))
    const ids = new Set(visible.map(f => f.id))
    return Promise.all(visible.map(async f => {
      const share = this.shareOf(f, key)
      return {
        id: f.id,
        name: f.name,
        parentId: f.parentId && ids.has(f.parentId) ? f.parentId : null,
        note: f.note || '',
        sent: !!f.sent,
        sharedAt: share ? share.at : null,
        expires: share ? share.expires : null,
        items: (await Promise.all(f.items.map(statItem))).map(({ path, ...rest }) => rest)
      }
    }))
  }

  // Find an item and check the peer may access it. Returns the real path.
  resolveFor (key, itemId, sub) {
    for (const f of this.folders) {
      const item = f.items.find(i => i.id === itemId)
      if (!item) continue
      if (!this.isVisibleTo(f, key)) break
      if (!sub) return { item, abs: item.path }
      if (item.kind !== 'dir') throw new Error('Not a folder')
      return { item, abs: safeJoin(item.path, sub) }
    }
    throw new Error('Not found or not shared with you')
  }

  async ls (key, itemId, sub) {
    const { abs, item } = this.resolveFor(key, itemId, sub)
    await assertInside(item.path, abs)
    const entries = await fsp.readdir(abs, { withFileTypes: true })
    const out = []
    for (const e of entries) {
      if (IGNORE.has(e.name) || e.isSymbolicLink()) continue
      if (!e.isFile() && !e.isDirectory()) continue
      const full = path.join(abs, e.name)
      try {
        const st = await fsp.stat(full)
        out.push({ name: e.name, kind: e.isDirectory() ? 'dir' : 'file', size: e.isDirectory() ? null : st.size, mtime: st.mtimeMs })
      } catch {}
    }
    return out
  }

  // Is this path one of my library items (or inside a shared real folder)?
  ownsPath (p) {
    const abs = path.resolve(p)
    for (const f of this.folders) {
      for (const i of f.items) {
        if (i.path === abs) return true
        const rel = path.relative(i.path, abs)
        if (i.kind === 'dir' && rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return true
      }
    }
    return false
  }

  // Flat recursive list of files under a shared folder, for "download all".
  async walk (key, itemId, sub) {
    const { abs, item } = this.resolveFor(key, itemId, sub)
    await assertInside(item.path, abs)
    const out = []
    const visit = async (dir, rel) => {
      let entries
      try { entries = await fsp.readdir(dir, { withFileTypes: true }) } catch { return }
      for (const e of entries) {
        if (out.length >= WALK_LIMIT) return
        if (IGNORE.has(e.name) || e.isSymbolicLink()) continue
        const full = path.join(dir, e.name)
        const r = rel ? rel + '/' + e.name : e.name
        if (e.isDirectory()) await visit(full, r)
        else if (e.isFile()) {
          try { const st = await fsp.stat(full); out.push({ rel: r, size: st.size, mtime: st.mtimeMs }) } catch {}
        }
      }
    }
    await visit(abs, '')
    return out
  }
}

async function statItem (item) {
  try {
    const st = await fsp.stat(item.path)
    return { ...item, size: st.isDirectory() ? null : st.size, mtime: st.mtimeMs, missing: false }
  } catch {
    return { ...item, size: null, mtime: null, missing: true }
  }
}

// Join a remote-supplied relative path onto a base, refusing anything that
// tries to climb out ("..", absolute paths, drive letters).
function safeJoin (base, sub) {
  const parts = String(sub).split(/[\\/]+/).filter(Boolean)
  for (const p of parts) {
    if (p === '..' || p === '.' || p.includes(':') || p.includes('\0')) throw new Error('Invalid path')
  }
  const abs = path.resolve(base, ...parts)
  const rel = path.relative(base, abs)
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Invalid path')
  return abs
}

// Follow symlinks and make sure we are still inside the shared folder.
async function assertInside (base, abs) {
  if (base === abs) return
  const [rb, ra] = await Promise.all([fsp.realpath(base), fsp.realpath(abs)])
  const rel = path.relative(rb, ra)
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Invalid path')
}

function cleanName (name) {
  return String(name || '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 120)
}

module.exports = { Library, safeJoin, assertInside }
