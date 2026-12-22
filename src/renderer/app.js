'use strict'
/* Koprik UI: plain JS, no framework. Talks to the engine through window.koprik. */
/* global LU */

const api = window.koprik

// ---------- language ----------------------------------------------------------
/* global I18N */
let LANG = 'en'
let tr = I18N.make('en')
const tn = (n, word) => tr.n(n, word)
const tErr = msg => I18N.err(tr, msg)
const LOCALE = () => I18N.locale(LANG)
function setLang (lang) {
  LANG = I18N.LANGS.includes(lang) ? lang : 'en'
  tr = I18N.make(LANG)
  document.documentElement.lang = LANG
}

// ---------- helpers ----------------------------------------------------------

const $ = (sel, el = document) => el.querySelector(sel)
const $$ = (sel, el = document) => [...el.querySelectorAll(sel)]
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
const DAY = 86400000

// Line icons (Lucide, ISC licence).
function icon (n, cls = '') {
  return `<svg class="ico lu ${cls}" viewBox="0 0 24 24" aria-hidden="true">${LU[n] || ''}</svg>`
}

function fmtBytes (n) {
  if (n == null) return ''
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return (i === 0 ? n : n.toFixed(n < 10 ? 1 : 0)) + ' ' + u[i]
}
const fmtSpeed = n => fmtBytes(Math.max(0, n || 0)) + '/s'
function fmtEta (s) {
  if (!isFinite(s) || s <= 0) return ''
  if (s < 60) return tr('{n}s left', { n: Math.ceil(s) })
  if (s < 3600) return tr('{n}m left', { n: Math.ceil(s / 60) })
  return tr('{h}h {m}m left', { h: Math.floor(s / 3600), m: Math.ceil((s % 3600) / 60) })
}
const hm = t => new Date(t).toLocaleTimeString(LOCALE(), { hour: '2-digit', minute: '2-digit' })
function fmtWhen (t) {
  if (!t) return ''
  const d = new Date(t); const now = new Date()
  if (d.toDateString() === now.toDateString()) return hm(t)
  if (now - d < 2 * DAY && new Date(now - DAY).toDateString() === d.toDateString()) return tr('Yesterday')
  if (now - d < 6 * DAY) return d.toLocaleDateString(LOCALE(), { weekday: 'short' })
  return d.toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short' })
}
function fmtDay (t) {
  const d = new Date(t); const now = new Date()
  if (d.toDateString() === now.toDateString()) return tr('Today')
  if (new Date(now - DAY).toDateString() === d.toDateString()) return tr('Yesterday')
  return d.toLocaleDateString(LOCALE(), { day: 'numeric', month: 'long', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' })
}
function fmtAgo (t) {
  const s = (Date.now() - t) / 1000
  if (s < 60) return tr('just now')
  if (s < 3600) return tr('{n} min ago', { n: Math.floor(s / 60) })
  if (s < DAY / 1000) return tr('{n} h ago', { n: Math.floor(s / 3600) })
  return fmtWhen(t)
}
const fmtDate = t => new Date(t).toLocaleString(LOCALE(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
const shortKey = k => k ? k.slice(0, 6) + '…' + k.slice(-6) : ''
const cleanErr = e => tErr(String((e && e.message) || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
const THUMBABLE = /\.(exr|jpe?g|png|webp|gif|bmp|tiff?|mp4|mov|m4v|avi|mkv|webm|heic)$/i

// File names in chat: name in semibold, extension as a coloured tag by type.
const TYPES = [
  [/^(mp4|mov|mkv|avi|webm|m4v|mxf|prores|r3d|braw)$/i, '#b49cff'],
  [/^(jpe?g|png|webp|gif|bmp|tiff?|heic|psd|tga)$/i, '#5fe0a8'],
  [/^(exr|hdr|dpx|cin)$/i, '#ffa15c'],
  [/^(wav|mp3|flac|aac|ogg|m4a|aif+)$/i, '#ff8ac6'],
  [/^(zip|rar|7z|tar|gz|bz2|xz)$/i, '#ffd35c'],
  [/^(blend|fbx|obj|abc|usdz?|c4d|ma|mb|hip|hiplc|max|glb|gltf|nk|aep|prproj|drp)$/i, '#7ab8ff'],
  [/^(pdf|txt|md|docx?|rtf|xlsx?|csv|json|cube|lut)$/i, '#d9dde2']
]
const extOf = name => { const m = /\.([A-Za-z0-9]{1,8})$/.exec(name || ''); return m ? m[1] : '' }
const typeColor = name => { const e = extOf(name); for (const [re, c] of TYPES) if (re.test(e)) return c; return '#9aa6b2' }
// Keep the end of long names visible: "CLAN OCHAMIZMI ROB RUN…f400"
function shortName (name, max = 46) {
  const e = extOf(name); const stem = e ? name.slice(0, -(e.length + 1)) : name
  if (stem.length <= max) return stem
  return stem.slice(0, max - 12).trimEnd() + '…' + stem.slice(-10).trimStart()
}
function fileName (name, kind = 'file') {
  if (kind === 'dir') return `<span class="fname" title="${esc(name)}"><span class="stem">${esc(name)}</span></span>`
  const e = extOf(name)
  const c = typeColor(name)
  return `<span class="fname" title="${esc(name)}"><span class="stem">${esc(shortName(name))}</span>${e ? `<span class="ext" style="--c:${c}">${esc(e)}</span>` : ''}</span>`
}
// Square file icon: preview if we have one, else the type colour with its extension.
function ficon (name, kind, tk) {
  if (kind === 'dir') return `<div class="ficon folder">${icon('folder')}</div>`
  const c = typeColor(name)
  const e = extOf(name).slice(0, 4).toUpperCase() || 'FILE'
  const img = tk && THUMBABLE.test(name) ? `<img data-tk="${esc(tk)}" data-act="preview" data-name="${esc(name)}" alt="">` : ''
  return `<div class="ficon" style="background:${c}">${e}${img}</div>`
}

function toast (msg, kind = '', onClick) {
  const el = document.createElement('div')
  el.className = 'toast ' + kind + (onClick ? ' click' : '')
  if (typeof msg === 'string') el.textContent = tr(msg)
  else el.innerHTML = msg.html
  if (onClick) el.onclick = () => { onClick(); el.remove() }
  $('#toasts').appendChild(el)
  setTimeout(() => el.remove(), kind === 'error' ? 6000 : 4000)
}

async function run (method, ...args) {
  try { return await api.call(method, ...args) } catch (e) { toast(cleanErr(e), 'error'); throw e }
}
async function copy (text, what = 'Copied') { await api.copy(text); toast(tr(what), 'ok') }

// Avatar: their photo, or initials on a colour from their key.
function hueOf (key) { let h = 0; for (const ch of String(key)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return h }
function avatar (who, size = 40, online = false) {
  const name = who.name || who.peerName || ''
  const initials = (name.match(/\b\p{L}/gu) || [name[0] || '?']).slice(0, 2).join('').toUpperCase()
  const h = hueOf(who.key || name)
  const a = h % 360; const b = (a + 60 + (h >> 9) % 80) % 360
  const inner = who.avatar
    ? `<img src="${esc(who.avatar)}" alt="">`
    : `<div class="fill" style="background:linear-gradient(135deg,hsl(${a} 70% 62%),hsl(${b} 60% 42%));font-size:${Math.round(size * 0.38)}px">${esc(initials)}</div>`
  return `<div class="av" style="width:${size}px;height:${size}px">${inner}${online ? '<span class="on"></span>' : ''}</div>`
}

// ---------- state ------------------------------------------------------------

const UI_DEFAULTS = { motion: true, bg: null, bgMode: 'solid', solid: '#0e0e0e' }
const APP_VERSION = '0.7.0'
const UI = (() => {
  try { return { ...UI_DEFAULTS, ...JSON.parse(localStorage.getItem('koprik.ui') || '{}') } } catch { return { ...UI_DEFAULTS } }
})()
if (UI.bg && !localStorage.getItem('koprik.ui.v3')) { UI.bgMode = 'image' }
try { localStorage.setItem('koprik.ui.v3', '1') } catch {}
const saveUI = () => { try { localStorage.setItem('koprik.ui', JSON.stringify(UI)) } catch {} }

const S = {
  st: null,
  xf: { groups: [], uploads: [], down: 0, up: 0 },
  list: 'chats', // or 'folders'
  view: { mode: 'home' },
  chat: null, // { key, events, tree, stats }
  ls: null,
  search: '',
  open: new Set(),
  seqOpen: new Set(),
  side: 'shared', // shared | transfers | downloads
  dlFilter: 'all',
  dlTab: 'list',
  editing: null,
  notifs: [],
  notifUnread: 0,
  dlSearch: '',
  thumbs: new Map(),
  stats: null,
  ringSig: '',
  prefs: null,
  update: null
}

const contact = key => S.st.contacts.find(c => c.key === key)
const contactName = key => { const c = contact(key); return (c && c.name) || shortKey(key) }
const localFolder = id => S.st.library.find(f => f.id === id)

function chain (list, id) {
  const out = []
  let f = list.find(x => x.id === id)
  const seen = new Set()
  while (f && !seen.has(f.id)) { seen.add(f.id); out.unshift(f); f = f.parentId ? list.find(x => x.id === f.parentId) : null }
  return out
}

async function refresh () {
  S.st = await api.call('getState')
  const v = S.view
  if (v.mode === 'local' && !localFolder(v.folderId)) S.view = { mode: 'home' }
  if (v.mode === 'chat' && !contact(v.key)) S.view = { mode: 'home' }
  render()
  if (S.view.mode === 'chat') markReadIfNeeded(S.view.key)
}
let refreshTimer = null
const scheduleRefresh = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 60) }

async function loadChat (key, scrollDown = false) {
  try {
    const data = await api.call('getChat', key)
    if (S.view.mode !== 'chat' || S.view.key !== key) return
    S.chat = { key, ...data }
    renderChatParts(scrollDown)
    if (S.side === 'shared') renderSide()
    if (S.view.sub) renderMain()
    markReadIfNeeded(key)
  } catch {}
}
function markReadIfNeeded (key) {
  const c = contact(key)
  if (c && c.unread > 0 && document.hasFocus()) { c.unread = 0; api.call('markRead', key).catch(() => {}) }
}
let chatTimer = null
const scheduleChat = (key, down) => { clearTimeout(chatTimer); chatTimer = setTimeout(() => loadChat(key, down), 80) }

async function loadLs (key, itemId, sub) {
  S.ls = { key, itemId, sub, loading: true }
  renderMain()
  try {
    const data = await api.call('peerLs', key, itemId, sub)
    if (S.ls && S.ls.key === key && S.ls.itemId === itemId && S.ls.sub === sub) S.ls = { key, itemId, sub, data }
  } catch (e) {
    S.ls = { key, itemId, sub, error: cleanErr(e) }
  }
  renderMain()
}

function go (view) {
  S.view = view
  if (view.mode === 'chat') S.lastChat = view.key
  if (view.mode === 'chat') {
    if (!S.chat || S.chat.key !== view.key) { S.chat = null; loadChat(view.key, true) }
    if (view.sub && view.sub.kind === 'in' && view.sub.item) loadLs(view.key, view.sub.item.id, view.sub.path || '')
  }
  if (view.mode === 'downloads') loadStats()
  if (view.mode === 'notifications') loadNotifs()
  if (view.mode === 'chat') api.call('markNotificationsRead', view.key).catch(() => {})
  render()
}

// ---------- thumbnails --------------------------------------------------------
// <img class="th" data-tk="peer|key|itemId|sub" or "local|path">

const thumbQueue = []
let thumbRunning = 0
function hydrateThumbs (root = document) {
  for (const img of $$('img[data-tk]', root)) {
    const k = img.dataset.tk
    const v = S.thumbs.get(k)
    if (typeof v === 'string') { if (img.getAttribute('src') !== v) img.src = v; continue }
    if (v === null) { img.remove(); continue }
    if (v === 'pending') continue
    S.thumbs.set(k, 'pending')
    thumbQueue.push(k)
  }
  pumpThumbs()
}
function pumpThumbs () {
  while (thumbRunning < 3 && thumbQueue.length) {
    const k = thumbQueue.shift()
    thumbRunning++
    const [kind, a, b, c] = k.split('|')
    const p = kind === 'local' ? api.call('localThumb', a) : api.call('peerThumb', a, b, c || '')
    p.then(url => {
      S.thumbs.set(k, url || null)
      $$(`img[data-tk="${CSS.escape(k)}"]`).forEach(i => { if (url) i.src = url; else i.remove() })
    })
      .catch(() => S.thumbs.delete(k))
      .finally(() => { thumbRunning--; pumpThumbs() })
  }
}
const tkPeer = (key, itemId, sub = '') => `peer|${key}|${itemId}|${sub}`
const tkLocal = p => `local|${p}`
function thumbCell (tk, kind, name) {
  if (!tk || kind === 'dir' || !THUMBABLE.test(name)) return `<span class="th-wrap">${icon(kind === 'dir' ? 'folder' : 'file', kind === 'dir' ? 'folder' : 'file')}</span>`
  return `<span class="th-wrap"><img class="th" data-tk="${esc(tk)}" data-act="preview" data-name="${esc(name)}" alt="">${icon('file', 'file')}</span>`
}

// ---------- render: top bar & rail ------------------------------------------

function renderTop () {
  const me = S.st.me
  $('#topbar').innerHTML = `
    <span class="title"><img src="logo.png" alt="">${tr('Koprik')}</span>
    <div class="spacer"></div>
    <button class="chip" data-act="copy-key" title="${tr('Click to copy your key')}">
      <span>${esc(me.name)}</span><span class="key">${esc(shortKey(me.key))}</span>${icon('copy')}
    </button>`
}

function renderRail () {
  const unread = S.st.contacts.reduce((s, c) => s + c.unread, 0) + S.st.requests.length
  const active = S.xf.groups.filter(g => ['active', 'queued'].includes(g.status)).length + S.xf.uploads.length
  const v = S.view
  const page = ['downloads', 'settings', 'notifications', 'phone'].includes(v.mode)
  $('#rail').innerHTML = `
    <div class="rail-me" data-act="home" title="${tr('Home')} · ${esc(S.st.me.name)}">${avatar({ ...S.st.me }, 40)}</div>
    <button class="rail-btn ${S.list === 'chats' && !page ? 'on' : ''}" data-act="list-chats" title="${tr('Chats')}">${icon('chat')}${unread ? `<span class="badge">${unread}</span>` : ''}</button>
    <button class="rail-btn ${S.list === 'folders' && !page ? 'on' : ''}" data-act="list-folders" title="${tr('My folders')}">${icon('folder')}</button>
    <div class="spacer"></div>
    <button class="rail-btn ${v.mode === 'phone' ? 'on' : ''}" data-act="phone-page" title="${tr('Phone')}">${icon('phone')}${S.phone && S.phone.asks.length ? `<span class="badge">${S.phone.asks.length}</span>` : S.phone && S.phone.on ? '<span class="live-dot"></span>' : ''}</button>
    <button class="rail-btn ${v.mode === 'notifications' ? 'on' : ''}" data-act="notifications-page" title="${tr('Notifications')}">${icon('bell')}${S.notifUnread ? `<span class="badge">${S.notifUnread}</span>` : ''}</button>
    <button class="rail-btn ${v.mode === 'downloads' ? 'on' : ''}" data-act="downloads-page" title="${tr('Downloads & analytics')}">${icon('download')}${active ? `<span class="badge">${active}</span>` : ''}</button>
    <button class="rail-btn ${v.mode === 'settings' ? 'on' : ''}" data-act="settings" title="${tr('Settings')}">${icon('gear')}</button>`
}

function openPlusMenu (anchor) {
  closeMenu()
  const v = S.view
  const inFolder = v.mode === 'local'
  const inChat = v.mode === 'chat'
  const m = document.createElement('div')
  m.className = 'menu'
  m.id = 'menu'
  m.innerHTML = `
    ${inChat ? `<button data-act="send-files">${icon('send')}${tr('Send files to {name}', { name: esc(contactName(v.key)) })}</button><hr>` : ''}
    <button data-act="new-folder">${icon('folderPlus')}${tr('New folder')}</button>
    <button data-act="add-files" ${inFolder ? '' : 'disabled'}>${icon('filePlus')}${tr('Add files')}</button>
    <button data-act="add-dirs" ${inFolder ? '' : 'disabled'}>${icon('folder')}${tr('Add a folder from disk')}</button>
    <hr>
    <button data-act="add-contact">${icon('userPlus')}${tr('Add contact by key')}</button>
    <button data-act="join-invite">${icon('ticket')}${tr('Join with invite code')}</button>
    <button data-act="copy-key">${icon('key')}${tr('Copy my key')}</button>`
  document.body.appendChild(m)
  const r = anchor.getBoundingClientRect()
  m.style.left = Math.max(12, Math.min(window.innerWidth - 270, r.left)) + 'px'
  m.style.top = (r.bottom + 8) + 'px'
}
function closeMenu () { const m = $('#menu'); if (m) m.remove() }

// ---------- render: list panel (chats or folders) ---------------------------

function renderListHead () {
  const head = $('#list-head')
  const mode = S.list
  if (head.dataset.mode === mode) return // keep the search box (and its focus) alive
  head.dataset.mode = mode
  if (mode === 'chats') {
    head.innerHTML = `
      <div class="search-row"><div class="search">${icon('search')}<input id="search" placeholder="${tr('Search contacts')}" value="${esc(S.search)}" spellcheck="false"></div>
        <button class="round compose" data-act="plus-menu" title="${tr('New…')}">${icon('plus')}</button></div>
      <div class="list-actions">
        <button class="btn sm" data-act="add-contact">${icon('userPlus')}${tr('Add by key')}</button>
        <button class="btn sm" data-act="join-invite">${icon('ticket')}${tr('Join invite')}</button>
      </div>`
    $('#search').oninput = e => { S.search = e.target.value; renderListBody() }
  } else {
    head.innerHTML = `<div class="side-head" style="padding-top:4px">${tr('My folders')} <button class="btn icon sm ghost" data-act="new-folder" title="${tr('New folder')}">${icon('plus')}</button></div>`
  }
}

function previewOf (c) {
  if (c.inviteError) return { text: tr('Invite: {err}', { err: tErr(c.inviteError) }), cls: 'err' }
  if (c.waiting) return { text: tr('Waiting for them to accept…'), cls: 'warn' }
  const e = c.last
  if (!e) return { text: c.online ? tr('Online') : tr('Offline'), cls: '' }
  const n = { name: e.name }
  const text = {
    msg: (e.me ? tr('You: ') : '') + e.text,
    'share-in': e.sent ? (e.note || '📎 ' + (e.items && e.items.length === 1 ? e.items[0].name : e.name)) : tr('Shared "{name}" with you', n),
    'share-out': e.sent ? tr('You: ') + '📎 ' + e.name : tr('You shared "{name}"', n),
    'files-in': tr('Added {items} to "{name}"', { items: tn(e.count, 'item'), name: e.name }),
    'dl-out': tr('Downloaded "{name}"', n),
    'dl-in': tr('You downloaded "{name}"', n),
    joined: e.mine ? tr('Joined with your invite') : tr('You joined with an invite'),
    expired: tr('Access to "{name}" ended', n),
    'unshare-in': tr('Stopped sharing "{name}"', n),
    'unshare-out': tr('You stopped sharing "{name}"', n),
    added: tr('Contact added'),
    'invite-failed': tr('Invite refused'),
    'dl-failed': tr('Download failed: {name}', n),
    'key-req': e.mine ? tr('You asked for their key') : tr('Asks for your key'),
    'key-shared': tr('Shared their key with you'),
    'key-declined': tr('Declined to share their key')
  }[e.t] || ''
  return { text, cls: '' }
}

function renderListBody () {
  const body = $('#list-body')
  const v = S.view
  if (S.list === 'folders') { body.innerHTML = folderTree(); return }

  const q = S.search.trim().toLowerCase()
  const reqs = S.st.requests.map(r => `
    <div class="req-card">
      ${avatar(r, 40)}
      <div class="mid"><b>${esc(r.name || tr('Someone'))}</b>${tr('wants to connect with you')}
        <div class="acts"><button class="btn sm primary" data-act="accept" data-key="${r.key}">${tr('Accept')}</button><button class="btn sm ghost" data-act="dismiss" data-key="${r.key}">${tr('Ignore')}</button></div></div>
    </div>`).join('')
  const list = [...S.st.contacts]
    .filter(c => !q || (c.name || '').toLowerCase().includes(q))
    .sort((a, b) => ((b.last?.at || b.addedAt || 0) - (a.last?.at || a.addedAt || 0)))
  const rows = list.map(c => {
    const p = previewOf(c)
    const sel = v.mode === 'chat' && v.key === c.key
    return `
      <div class="chat-row ${sel ? 'sel' : ''}" data-act="open-chat" data-key="${c.key}" data-dropkey="${c.key}">
        ${avatar(c, 46, c.online)}
        <div class="mid">
          <div class="top"><span class="nm">${esc(c.name || shortKey(c.key))}</span><span class="tm">${esc(fmtWhen(c.last?.at))}</span></div>
          <div class="bot"><span class="pv ${p.cls}">${esc(p.text)}</span>${c.unread && !sel ? `<span class="unread">${c.unread}</span>` : ''}</div>
        </div>
      </div>`
  }).join('')
  body.innerHTML = reqs + (rows || (q ? `<div class="side-empty">${tr('No matches.')}</div>` : `<div class="side-empty" style="padding-top:10px">${tr('No contacts yet. Add someone by their key, or paste an invite code you received.')}</div>`))
}

function folderTree () {
  const lib = S.st.library
  const v = S.view
  const kids = pid => lib.filter(f => (f.parentId || null) === pid && !f.sent).sort(byName)
  const rows = (pid, depth) => kids(pid).map(f => {
    const hasKids = lib.some(x => x.parentId === f.id)
    const isOpen = S.open.has(f.id)
    const sel = v.mode === 'local' && v.folderId === f.id
    return `
      <div class="row ${sel ? 'sel' : ''}" data-act="open-local" data-id="${f.id}" data-drop="${f.id}" style="padding-left:${10 + depth * 14}px">
        <span class="twist ${isOpen ? 'open' : ''}" ${hasKids ? `data-act="toggle" data-id="${f.id}"` : ''}>${hasKids ? icon('chevron') : ''}</span>
        ${icon('vfolder', 'vfolder')}<span class="name">${esc(f.name)}</span>
        ${f.shares.length ? `<span class="badge" title="${tr('Shared with {n}', { n: f.shares.length })}">${icon('users')}${f.shares.length}</span>` : ''}
      </div>
      ${hasKids && isOpen ? rows(f.id, depth + 1) : ''}`
  }).join('')
  const sent = lib.filter(f => f.sent).sort((a, b) => b.createdAt - a.createdAt)
  const sentRows = sent.length ? `<div class="side-head" style="margin-top:12px">${tr('Sent in chats')}</div>` + sent.map(f => `
      <div class="row ${v.mode === 'local' && v.folderId === f.id ? 'sel' : ''}" data-act="open-local" data-id="${f.id}">
        <span class="twist"></span>${icon('send')}<span class="name">${esc(f.name)}</span>
        <span class="badge">${esc(f.shares.map(contactName).join(', '))}</span>
      </div>`).join('') : ''
  return (lib.some(f => !f.sent) ? rows(null, 0) : `<div class="side-empty">${tr('No folders yet. Create one and drop files into it, or just drop files into a chat.')}</div>`) + sentRows
}

// ---------- render: main -----------------------------------------------------

function render () {
  if (!S.st) return
  renderTop(); renderRail(); renderListHead(); renderListBody(); renderMain(); renderSide()
}

function renderMain () {
  const main = $('#main')
  const v = S.view
  if (v.mode === 'chat' && contact(v.key) && !v.sub) {
    main.dataset.page = ''
    if (main.dataset.chat !== v.key) buildChatShell(v.key)
    renderChatParts(false)
    return
  }
  main.dataset.chat = ''
  main.classList.remove('chatmode')
  if (main.dataset.page && main.dataset.page !== v.mode) main.dataset.page = ''
  let html
  if (v.mode === 'chat' && contact(v.key)) {
    const sub = v.sub
    html = sub.kind === 'out' && localFolder(sub.folderId) ? viewLocal(localFolder(sub.folderId), true) : sub.item ? viewBrowse() : viewPeerFolder()
  } else if (v.mode === 'local' && localFolder(v.folderId)) html = viewLocal(localFolder(v.folderId), false)
  else if (v.mode === 'downloads') { renderDownloadsPage(); return }
  else if (v.mode === 'notifications') { renderNotifications(); return }
  else if (v.mode === 'phone') { renderPhonePage(); return }
  else if (v.mode === 'settings') { renderSettingsPage(); return }
  else html = viewHome()
  main.dataset.page = ''
  main.innerHTML = `<div class="dropzone">${tr('Drop to add to this folder')}</div><div class="page">${html}</div>`
  hydrateThumbs(main)
}

function viewHome () {
  const me = S.st.me
  const hasFolder = S.st.library.length > 0
  const ics = { 1: 'folderPlus', 2: 'ticket', 3: 'key' }
  const step = (n, title, text, btn) => `
    <div class="step"><div class="n">${icon(ics[n])}</div><h4>${tr(title)}</h4><p>${tr(text)}</p>${btn}</div>`
  return `
    <div class="welcome">
      <span class="hello">${icon('sparkle')}${tr('Hi {name}', { name: esc(me.name) })}</span>
      <h1>${tr('Send big files straight')}<br>${tr('to each other')}</h1>
      <p class="lead">${tr('No cloud drive, no size limit, no waiting for an upload before the download starts. Files stay where they are on your disk. Each client gets their own chat, with the files and folders you share.')}</p>
      <div class="steps">
        ${step(1, 'Make a folder', 'Drop files or whole folders in. Nothing is copied; Koprik only points at them.', `<button class="btn sm" data-act="new-folder">${icon('folderPlus')}${tr('New folder')}</button>`)}
        ${step(2, 'Invite a client', 'Create an invite code on a folder and send it. They paste it and see only that folder.', `<button class="btn sm" data-act="${hasFolder ? 'list-folders' : 'new-folder'}">${icon('ticket')}${tr('Create invite')}</button>`)}
        ${step(3, 'Or swap keys', 'For colleagues: add each other by key once, then send files right in the chat.', `<button class="btn sm" data-act="copy-key">${icon('copy')}${tr('Copy my key')}</button>`)}
      </div>
    </div>`
}

function crumbs (parts) {
  return `<div class="crumbs">${parts.map((p, i) => (i ? '<span class="sep">/</span>' : '') + (p.act ? `<a ${p.act}>${esc(tr(p.label))}</a>` : `<span>${esc(tr(p.label))}</span>`)).join('')}</div>`
}

const durations = [
  { value: '', label: 'No end date' },
  { value: String(DAY), label: '1 day' },
  { value: String(3 * DAY), label: '3 days' },
  { value: String(7 * DAY), label: '1 week' },
  { value: String(30 * DAY), label: '30 days' },
  { value: String(90 * DAY), label: '90 days' }
]
function expChip (expires, act = '') {
  if (!expires) return `<span class="exp none" ${act}>${icon('clock')}${tr('No end date')}</span>`
  const left = expires - Date.now()
  const txt = left < DAY ? tr('Ends in {n} h', { n: Math.max(1, Math.round(left / 3600000)) }) : tr('Until {date}', { date: new Date(expires).toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short' }) })
  return `<span class="exp" ${act} title="${tr('Access ends {date}', { date: esc(fmtDate(expires)) })}">${icon('clock')}${txt}</span>`
}

// My folder. inChat = shown inside a contact's page (with a back button).
function viewLocal (f, inChat) {
  const lib = S.st.library
  const path = chain(lib, f.id)
  const inherited = new Set(path.slice(0, -1).flatMap(x => x.shares))
  const subs = lib.filter(x => x.parentId === f.id).sort(byName)
  const items = [...f.items].sort((a, b) => (a.kind === b.kind ? byName(a, b) : a.kind === 'dir' ? -1 : 1))
  const invites = S.st.invites.filter(i => i.folderId === f.id)

  const sharePills = f.shares.map(k => {
    const c = contact(k); if (!c) return ''
    const info = f.shareInfo[k] || {}
    return `<span class="pill on" data-act="edit-share" data-folder="${f.id}" data-key="${k}" title="${tr('Change access')}">${avatar(c, 18, false)}${esc(c.name || shortKey(k))}${info.expires ? ` · <span style="color:var(--yellow)">${tr('until {date}', { date: esc(new Date(info.expires).toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short' })) })}</span>` : ''}</span>`
  }).join('') + [...inherited].filter(k => !f.shares.includes(k)).map(k => `<span class="pill inherited" title="${tr('Shared through a parent folder')}">${esc(contactName(k))}</span>`).join('')

  const rows = [
    ...subs.map(s => `
      <tr class="click" data-act="${inChat ? 'chat-open-out' : 'open-local'}" data-id="${s.id}">
        <td class="name"><div class="cell">${icon('vfolder', 'vfolder')}<span>${esc(s.name)}</span></div></td>
        <td class="num">${tn(s.items.length, 'item')}</td><td class="path">${tr('Koprik folder')}</td><td class="acts"></td>
      </tr>`),
    ...items.map(it => `
      <tr>
        <td class="name"><div class="cell">${thumbCell(tkLocal(it.path), it.kind, it.name)}<span>${esc(it.name)}</span>${it.missing ? `<span class="missing">${tr('missing on disk')}</span>` : ''}</div></td>
        <td class="num">${it.kind === 'dir' ? tr('Folder') : fmtBytes(it.size)}</td>
        <td class="path" title="${esc(it.path)}"><a data-act="reveal" data-path="${esc(it.path)}">${esc(it.path)}</a></td>
        <td class="acts"><button class="btn icon sm ghost danger" data-act="remove-item" data-folder="${f.id}" data-id="${it.id}" title="${tr('Remove from folder (file stays on disk)')}">${icon('x')}</button></td>
      </tr>`)
  ].join('')

  const invRows = invites.map(i => `
    <div class="inv">
      ${icon('ticket')}
      <div class="mid"><code>${esc(i.code.slice(-10))}</code> · ${i.singleUse ? tr('one person') : tr('anyone with the code')}
        · ${i.expiresAt ? (i.active ? tr('works until {date}', { date: esc(fmtDate(i.expiresAt)) }) : tr('expired')) : (i.active ? tr('no expiry') : tr('used'))}
        ${i.access ? ` · ${tr('access {days}', { days: tn(Math.round(i.access / DAY), 'day') })}` : ''}
        ${i.uses.length ? ` · ${tr('used by {names}', { names: i.uses.map(u => esc(u.name || tr('someone'))).join(', ') })}` : ''}</div>
      ${i.active ? `<button class="btn sm" data-act="copy" data-text="${esc(i.code)}">${icon('copy')}${tr('Copy')}</button>` : ''}
      <button class="btn sm ghost danger" data-act="revoke-invite" data-id="${i.id}">${tr('Delete')}</button>
    </div>`).join('')

  const backBtn = inChat ? `<button class="btn sm ghost back" data-act="chat-back">${icon('arrowLeft')}${tr('Back to {name}', { name: esc(contactName(S.view.key)) })}</button>` : ''
  return `
    ${backBtn}
    ${inChat ? '' : crumbs([{ label: 'My folders' }, ...path.slice(0, -1).map(p => ({ label: p.name, act: `data-act="open-local" data-id="${p.id}"` }))])}
    <div class="page-head">
      <h1>${esc(f.name)}</h1>
      <div class="toolbar">
        <button class="btn primary" data-act="add-files" data-folder="${f.id}">${icon('filePlus')}${tr('Add files')}</button>
        <button class="btn" data-act="add-dirs" data-folder="${f.id}">${icon('folderPlus')}${tr('Add folder')}</button>
        ${inChat ? '' : `<button class="btn" data-act="new-sub">${icon('plus')}${tr('Sub-folder')}</button>`}
        <button class="btn icon" data-act="edit-note" data-folder="${f.id}" title="${tr('Note')}">${icon('note')}</button>
        <button class="btn icon" data-act="rename-folder" data-folder="${f.id}" title="${tr('Rename')}">${icon('edit')}</button>
        ${inChat ? '' : `<button class="btn icon danger" data-act="delete-folder" data-folder="${f.id}" title="${tr('Delete folder')}">${icon('trash')}</button>`}
      </div>
    </div>
    ${f.note ? `<div class="note-box">${icon('note')}<div>${esc(f.note)}</div></div>` : ''}
    <div class="panel">
      <h4>${icon('users')}${tr('Shared with')}<span class="spacer"></span>
        <button class="btn sm" data-act="share-folder" data-folder="${f.id}">${icon('userPlus')}${tr('Share with contact')}</button>
        <button class="btn sm primary" data-act="create-invite" data-folder="${f.id}">${icon('ticket')}${tr('Create invite')}</button></h4>
      <div class="people" style="display:flex;gap:6px;flex-wrap:wrap">${sharePills || `<span style="color:var(--muted)">${tr('Nobody yet. Create an invite code for a client, or share with a contact.')}</span>`}</div>
      ${invRows ? `<div style="margin-top:10px">${invRows}</div>` : ''}
    </div>
    ${rows
      ? `<table class="list"><thead><tr><th>${tr('Name')}</th><th style="text-align:right">${tr('Size')}</th><th>${tr('Location on disk')}</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
      : `<div class="empty">${icon('drop', 'big')}<h3>${tr('Drop files or folders here')}</h3>${tr('They stay where they are on your disk. This folder only keeps a link to them.')}
         <div class="acts"><button class="btn primary" data-act="add-files" data-folder="${f.id}">${icon('filePlus')}${tr('Add files')}</button><button class="btn" data-act="add-dirs" data-folder="${f.id}">${icon('folderPlus')}${tr('Add folder')}</button></div></div>`}`
}

// ---------- chat view ---------------------------------------------------------

function buildChatShell (key) {
  const main = $('#main')
  main.dataset.chat = key
  main.classList.add('chatmode')
  main.innerHTML = `
    <div class="chat-top" id="chat-top"></div>
    <div class="chat-scroll" id="chat-scroll"><div class="chat-col" id="chat-log"></div></div>
    <div class="composer-wrap">
      <div class="edit-bar" id="edit-bar" hidden>${icon('edit')}<div><b>${tr('Editing message')}</b><span id="edit-preview"></span></div><button class="btn icon sm ghost" data-act="cancel-edit" title="${tr('Cancel')}">${icon('x')}</button></div>
      <div class="composer">
        <button class="round attach" data-act="send-files" title="${tr('Attach files')}">${icon('paperclip')}</button>
        <div class="input"><textarea id="composer" rows="1" placeholder="${tr('Write a message…')}" spellcheck="true"></textarea></div>
        <button class="round send" data-act="send-msg" title="${tr('Send')}">${icon('send')}</button>
      </div>
    </div>
    <div class="drop-overlay"><div class="box"><div>${icon('drop')}<b>${tr('Drop files here to send them')}</b><small id="drop-to"></small></div></div></div>`
  const ta = $('#composer')
  ta.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMsg() }
    if (e.key === 'Escape' && S.editing) { e.preventDefault(); cancelEdit() }
    if (e.key === 'ArrowUp' && !ta.value && !S.editing) { // ↑ in an empty box edits your last message
      const last = [...((S.chat && S.chat.events) || [])].reverse().find(x => x.t === 'msg' && x.me && Date.now() - x.at < EDIT_WINDOW)
      if (last) { e.preventDefault(); startEdit(last) }
    }
  })
  ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(160, ta.scrollHeight) + 'px' })
  setTimeout(() => ta.focus(), 30)
}

function renderChatParts (scrollDown) {
  if (S.view.mode !== 'chat' || S.view.sub || $('#main').dataset.chat !== S.view.key) return
  renderChatTop()
  renderChatLog(scrollDown)
}

function renderChatTop () {
  const c = contact(S.view.key)
  if (!c) return
  const status = c.online ? `<small class="online">${tr('online')}</small>`
    : c.waiting ? `<small style="color:var(--yellow)">${tr('waiting for them to accept you')}</small>`
      : `<small>${c.lastSeen ? tr('last seen {when}', { when: esc(fmtAgo(c.lastSeen)) }) : tr('offline')}</small>`
  $('#chat-top').innerHTML = `
    ${avatar(c, 42, c.online)}
    <div class="who" data-act="side-tab" data-tab="shared"><b>${esc(c.name || shortKey(c.key))}</b>${status}</div>
    <button class="btn" data-act="side-tab" data-tab="shared">${icon('folder')}${tr('Shared')}</button>
    <button class="btn icon" data-act="contact-menu" title="${tr('More')}">${icon('more')}</button>`
  $('#drop-to').textContent = tr('to {name} · files stay where they are on your disk', { name: c.name || tr('this contact') })
}

function folderSize (f) { return f.items.reduce((s, i) => s + (i.size || 0), 0) }

// --- download status for an item in the chat: none, waiting, active (with %), done, error
// A file's download: its own, or the "Download all" of the message it's in.
function groupFor (ref) {
  const own = S.xf.groups.find(g => g.ref === ref && g.peer === S.view.key)
  if (own || !String(ref).includes(':')) return own || null
  const parent = S.xf.groups.find(g => g.ref === ref.split(':')[0] && g.peer === S.view.key)
  return parent ? { ...parent, viaParent: true } : null
}
function filePathIn (dir, name) { return dir + (dir.includes('\\') ? '\\' : '/') + name }
function ringSvg (pct) {
  const r = 17; const c = 2 * Math.PI * r
  return `<svg class="prog" viewBox="0 0 40 40"><circle class="bgc" cx="20" cy="20" r="${r}"/><circle class="fg" cx="20" cy="20" r="${r}" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${(c * (1 - pct)).toFixed(1)}"/></svg>`
}
// The round action button on an incoming file/folder: Download -> progress ring -> Open.
function fileAction (ref, dlAct, extra = '', name = '') {
  const g = groupFor(ref)
  if (!g) return `<button class="ring" data-act="${dlAct}" ${extra} title="${tr('Download')}">${icon('download')}</button>`
  if (g.status === 'done') {
    if (g.viaParent && name && g.dest) return `<button class="ring done" data-act="open-file" data-path="${esc(filePathIn(g.dest, name))}" title="${tr('Open')}">${icon('check')}</button>`
    return g.file
      ? `<button class="ring done" data-act="open-file" data-path="${esc(g.file)}" title="${tr('Open')}">${icon('check')}</button>`
      : `<button class="ring done" data-act="reveal" data-path="${esc(g.dest)}" title="${tr('Show in folder')}">${icon('check')}</button>`
  }
  if (g.status === 'error') return `<button class="ring err" data-act="resume" data-id="${g.id}" title="${esc(g.error ? tErr(g.error) : tr('Retry'))}">${icon('retry')}</button>`
  if (g.status === 'paused') return `<button class="ring" data-act="resume" data-id="${g.id}" title="${tr('Resume')}">${ringSvg(g.bytes ? g.received / g.bytes : 0)}${icon('play')}</button>`
  if (g.status === 'waiting' || g.deferred) return `<button class="ring" data-act="cancel" data-id="${g.id}" title="${tr('Waiting for them to come online. Click to cancel')}">${icon('clock')}</button>`
  return `<button class="ring" data-act="pause" data-id="${g.id}" data-ref="${esc(g.viaParent ? g.ref : ref)}" title="${tr('Pause')}">${ringSvg(g.bytes ? g.received / g.bytes : 0)}${icon('pause')}</button>`
}
function statusLine (ref, size) {
  const g = groupFor(ref)
  if (!g) return `<span>${fmtBytes(size)}</span>`
  if (g.status === 'done') return `<span class="ok">${tr('✓ Downloaded')}</span><span>${fmtBytes(g.viaParent ? size : g.bytes)}</span>`
  if (g.status === 'waiting' || g.deferred) return `<span>${tr('Waiting for them to come online')}</span>`
  if (g.status === 'error') return `<span style="color:var(--red)">${tr('Failed, click to retry')}</span>`
  const pct = g.bytes ? Math.floor(g.received / g.bytes * 100) : 0
  const r = esc(g.viaParent ? g.ref : ref)
  const state = { queued: tr('Queued'), paused: tr('Paused') }[g.status] || ''
  return `<span data-pct="${r}">${fmtBytes(g.received)} / ${fmtBytes(g.bytes)} · ${pct}%</span>${g.status === 'active' ? `<span data-speed="${r}">${fmtSpeed(g.speed)}</span>` : `<span>${esc(state)}</span>`}`
}

function peerTree () { return (S.chat && S.chat.key === S.view.key && S.chat.tree) || [] }

function viewPeerFolder () {
  const v = S.view
  const c = contact(v.key)
  const tree = peerTree()
  const f = tree.find(x => x.id === v.sub.folderId)
  const back = `<button class="btn sm ghost back" data-act="chat-back">${icon('arrowLeft')}${tr('Back to {name}', { name: esc(c.name || tr('contact')) })}</button>`
  if (!f) return back + `<div class="offline-note">${tr('This folder is no longer shared with you.')}</div>`
  const path = chain(tree, f.id)
  const subs = tree.filter(x => x.parentId === f.id).sort(byName)
  const items = [...f.items].sort((a, b) => (a.kind === b.kind ? byName(a, b) : a.kind === 'dir' ? -1 : 1))
  const on = c.online
  const rows = [
    ...subs.map(s => `
      <tr class="click" data-act="chat-open-in" data-id="${s.id}">
        <td class="name"><div class="cell">${icon('vfolder', 'vfolder')}<span>${esc(s.name)}</span></div></td>
        <td class="num">${tn(s.items.length, 'item')}</td>
        <td class="acts"><button class="btn sm keep" data-act="dl-folder" data-id="${s.id}" ${on ? '' : 'disabled'}>${icon('download')}${tr('Download')}</button></td>
      </tr>`),
    ...items.map(it => `
      <tr class="${it.kind === 'dir' && !it.missing && on ? 'click' : ''}" ${it.kind === 'dir' && !it.missing && on ? `data-act="browse" data-item="${it.id}"` : ''}>
        <td class="name"><div class="cell">${thumbCell(on ? tkPeer(c.key, it.id, '') : null, it.kind, it.name)}<span>${esc(it.name)}</span>${it.missing ? `<span class="missing">${tr('unavailable')}</span>` : ''}</div></td>
        <td class="num">${it.kind === 'dir' ? tr('Folder') : fmtBytes(it.size)}</td>
        <td class="acts">${it.missing ? '' : `<button class="btn sm keep" data-act="dl-item" data-item="${it.id}" ${on ? '' : 'disabled'}>${icon('download')}${tr('Download')}</button>`}</td>
      </tr>`)
  ].join('')
  return `${back}
    ${crumbs(path.slice(0, -1).map(p => ({ label: p.name, act: `data-act="chat-open-in" data-id="${p.id}"` })))}
    <div class="page-head"><h1>${esc(f.name)}</h1><div class="toolbar">
      ${f.expires ? expChip(f.expires) : ''}
      <button class="btn primary" data-act="dl-folder" data-id="${f.id}" ${on ? '' : 'disabled'}>${icon('download')}${tr('Download all')}</button></div></div>
    ${f.note ? `<div class="note-box">${icon('note')}<div>${esc(f.note)}</div></div>` : ''}
    ${on ? '' : `<div class="offline-note" style="margin-bottom:14px">${tr('They are offline. You can look, and download when they are back online.')}</div>`}
    ${rows ? `<table class="list"><thead><tr><th>${tr('Name')}</th><th style="text-align:right">${tr('Size')}</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<div class="empty">${tr('This folder is empty.')}</div>`}`
}

// Group numbered files (render.1001.exr, render.1002.exr, ...) into sequences.
function groupSequences (entries) {
  const groups = new Map()
  const rest = []
  for (const e of entries) {
    const m = e.kind === 'file' && /^(.*?)(\d+)(\.[A-Za-z0-9]+)$/.exec(e.name)
    if (!m) { rest.push(e); continue }
    const key = m[1] + '\u0000' + m[2].length + '\u0000' + m[3]
    if (!groups.has(key)) groups.set(key, { prefix: m[1], pad: m[2].length, ext: m[3], frames: [] })
    groups.get(key).frames.push({ ...e, frame: parseInt(m[2], 10) })
  }
  const seqs = []
  for (const g of groups.values()) {
    if (g.frames.length < 3) { rest.push(...g.frames); continue }
    g.frames.sort((a, b) => a.frame - b.frame)
    const first = g.frames[0].frame
    const last = g.frames[g.frames.length - 1].frame
    seqs.push({
      id: g.prefix + '#' + g.pad + g.ext,
      name: g.prefix + '[' + String(first).padStart(g.pad, '0') + '-' + String(last).padStart(g.pad, '0') + ']' + g.ext,
      prefix: g.prefix, ext: g.ext, first, last,
      gaps: last - first + 1 - g.frames.length,
      size: g.frames.reduce((s, f) => s + (f.size || 0), 0),
      frames: g.frames
    })
  }
  return { seqs: seqs.sort(byName), rest }
}

function viewBrowse () {
  const v = S.view
  const c = contact(v.key)
  const tree = peerTree()
  const vpath = chain(tree, v.sub.folderId)
  const subParts = (v.sub.path || '').split('/').filter(Boolean)
  const title = subParts.length ? subParts[subParts.length - 1] : v.sub.item.name
  const cr = [
    ...vpath.map(p => ({ label: p.name, act: `data-act="chat-open-in" data-id="${p.id}"` })),
    ...(subParts.length ? [{ label: v.sub.item.name, act: 'data-act="browse-sub" data-sub=""' }] : []),
    ...subParts.slice(0, -1).map((p, i) => ({ label: p, act: `data-act="browse-sub" data-sub="${esc(subParts.slice(0, i + 1).join('/'))}"` }))
  ]
  const head = `<button class="btn sm ghost back" data-act="chat-back">${icon('arrowLeft')}${tr('Back to {name}', { name: esc(c.name || tr('contact')) })}</button>
    ${crumbs(cr)}
    <div class="page-head"><h1>${icon('folder', 'folder')}${esc(title)}</h1><div class="toolbar"><button class="btn primary" data-act="dl-here">${icon('download')}${tr('Download this folder')}</button></div></div>`
  const ls = S.ls
  if (!ls || ls.loading) return head + `<div class="loading">${tr('Loading…')}</div>`
  if (ls.error) return head + `<div class="offline-note">${esc(ls.error)}</div>`
  const all = [...ls.data].sort((a, b) => (a.kind === b.kind ? byName(a, b) : a.kind === 'dir' ? -1 : 1))
  if (!all.length) return head + `<div class="empty">${tr('Empty folder.')}</div>`
  const { seqs, rest } = groupSequences(all)
  const dirs = rest.filter(e => e.kind === 'dir')
  const files = rest.filter(e => e.kind !== 'dir')
  const subOf = name => [...subParts, name].join('/')
  const fileRow = (e, cls = '') => `
    <tr class="${cls}">
      <td class="name"><div class="cell">${thumbCell(tkPeer(c.key, v.sub.item.id, subOf(e.name)), 'file', e.name)}<span>${esc(e.name)}</span></div></td>
      <td class="num">${fmtBytes(e.size)}</td>
      <td class="acts"><button class="btn sm ${cls ? '' : 'keep'}" data-act="dl-entry" data-name="${esc(e.name)}">${icon('download')}${tr('Download')}</button></td>
    </tr>`
  const rows = [
    ...dirs.map(e => `
      <tr class="click" data-act="browse-sub" data-sub="${esc(subOf(e.name))}">
        <td class="name"><div class="cell">${icon('folder', 'folder')}<span>${esc(e.name)}</span></div></td>
        <td class="num"></td>
        <td class="acts"><button class="btn sm keep" data-act="dl-entry" data-name="${esc(e.name)}">${icon('download')}${tr('Download')}</button></td>
      </tr>`),
    ...seqs.map(q => {
      const open = S.seqOpen.has(q.id)
      return `
      <tr class="click" data-act="toggle-seq" data-id="${esc(q.id)}">
        <td class="name"><div class="cell"><span class="twist ${open ? 'open' : ''}" style="display:grid">${icon('chevron')}</span>${thumbCell(tkPeer(c.key, v.sub.item.id, subOf(q.frames[0].name)), 'file', q.frames[0].name)}
          <span>${esc(q.prefix)}<span class="seq-range">[${q.first}-${q.last}]</span>${esc(q.ext)}</span>
          <span class="seq-meta">${tn(q.frames.length, 'frame')}</span>${q.gaps ? `<span class="gap">${tr('{n} missing', { n: q.gaps })}</span>` : ''}</div></td>
        <td class="num">${fmtBytes(q.size)}</td>
        <td class="acts"><button class="btn sm keep" data-act="dl-seq" data-id="${esc(q.id)}">${icon('download')}${tr('Download')}</button></td>
      </tr>
      ${open ? q.frames.map(f => fileRow(f, 'frame')).join('') : ''}`
    }),
    ...files.map(e => fileRow(e))
  ].join('')
  return head + `<table class="list"><thead><tr><th>${tr('Name')}</th><th style="text-align:right">${tr('Size')}</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
}

function renderChatLog (scrollDown) {
  const log = $('#chat-log'); if (!log) return
  const scroller = $('#chat-scroll')
  const c = contact(S.view.key)
  const evs = (S.chat && S.chat.key === S.view.key) ? S.chat.events : null
  const atBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80
  if (!evs) { log.innerHTML = `<div class="chat-empty">${tr('Loading…')}</div>`; return }
  const name = esc(c.name || tr('They'))
  const tree = S.chat.tree || []
  const receipts = evs.filter(e => e.t === 'dl-out')
  let lastDay = ''
  const parts = []
  for (const e of evs) {
    const day = new Date(e.at).toDateString()
    if (day !== lastDay) { parts.push(`<div class="day-sep">${esc(fmtDay(e.at))}</div>`); lastDay = day }
    const tm = `<span class="tm">${hm(e.at)}</span>`
    switch (e.t) {
      case 'msg': {
        const tick = !e.me ? '' : e.status === 'delivered' ? icon('checkCheck', 'done') : e.status === 'sent' ? icon('check') : icon('clock')
        parts.push(`<div class="bub ${e.me ? 'me' : 'them'}" data-eid="${e.id}">${esc(e.text)}<div class="meta">${e.edited ? `<span class="edited">${tr('edited')}</span>` : ''}${hm(e.at)}${tick}</div></div>`)
        break
      }
      case 'share-in': parts.push(incomingShare(e, tree, c).replace('<div class="bub', `<div data-eid="${e.id}" class="bub`)); break
      case 'share-out': parts.push(outgoingShare(e, c, receipts).replace('<div class="bub', `<div data-eid="${e.id}" class="bub`)); break
      case 'key-req':
        if (e.mine) parts.push(`<div class="sys" data-eid="${e.id}">${icon('key')}<span>${tr('You asked {name} for their key', { name })}</span>${tm}</div>`)
        else if (e.answered) parts.push(`<div class="sys" data-eid="${e.id}">${icon('key')}<span>${e.answered === 'shared' ? tr('{name} asked for your key · you shared it', { name }) : tr('{name} asked for your key · you declined', { name })}</span>${tm}</div>`)
        else parts.push(`<div class="sys ask" data-eid="${e.id}">${icon('key')}<span>${tr('{name} asks for your key', { name })}</span><button class="btn sm primary" data-act="key-answer" data-id="${e.id}" data-yes="1">${tr('Share')}</button><button class="btn sm ghost" data-act="key-answer" data-id="${e.id}" data-yes="0">${tr('Decline')}</button></div>`)
        break
      case 'key-shared': parts.push(`<div class="sys good" data-eid="${e.id}">${icon('key')}<span>${tr('{name} shared their key with you', { name })}</span><a data-act="copy" data-text="${esc(c.key)}">${tr('Copy')}</a>${tm}</div>`); break
      case 'key-declined': parts.push(`<div class="sys" data-eid="${e.id}">${icon('ban')}<span>${tr('{name} declined to share their key', { name })}</span>${tm}</div>`); break
      case 'files-in': parts.push(`<div class="sys" data-eid="${e.id}">${icon('filePlus')}<span>${tr('{name} added {items} to {folder}', { name, items: tn(e.count, 'item'), folder: `<a data-act="chat-open-in" data-id="${esc(e.folderId)}">${esc(e.name)}</a>` })}</span>${tm}</div>`); break
      case 'dl-out': parts.push(`<div class="sys good" data-eid="${e.id}">${icon('checkCheck')}<span>${tr('{name} downloaded {file}', { name, file: `<b>${esc(shortName(e.name, 40))}</b>` })} · ${fmtBytes(e.bytes)}</span>${tm}</div>`); break
      case 'dl-in': break // shown on the file itself (✓ Downloaded)
      case 'dl-failed': parts.push(`<div class="sys bad" data-eid="${e.id}">${icon('x')}<span>${tr('Couldn\'t download {file}', { file: `<b>${esc(e.name)}</b>` })}: ${esc(tErr(e.error))}</span>${tm}</div>`); break
      case 'joined': parts.push(`<div class="sys good" data-eid="${e.id}">${icon('ticket')}<span>${e.mine ? tr('{name} joined with your invite to {folder}', { name, folder: `<b>${esc(e.folder)}</b>` }) : tr('You joined with an invite to {folder}', { folder: `<b>${esc(e.folder)}</b>` })}</span>${tm}</div>`); break
      case 'expired': parts.push(`<div class="sys" data-eid="${e.id}">${icon('clock')}<span>${tr('Access to {folder} ended', { folder: `<b>${esc(e.name)}</b>` })}</span>${tm}</div>`); break
      case 'unshare-in': parts.push(`<div class="sys" data-eid="${e.id}">${icon('x')}<span>${tr('{name} stopped sharing {folder}', { name, folder: `<b>${esc(e.name)}</b>` })}</span>${tm}</div>`); break
      case 'unshare-out': parts.push(`<div class="sys" data-eid="${e.id}">${icon('x')}<span>${tr('You stopped sharing {folder}', { folder: `<b>${esc(e.name)}</b>` })}</span>${tm}</div>`); break
      case 'added': parts.push(`<div class="sys" data-eid="${e.id}">${icon('userPlus')}<span>${tr('Contact added')}</span>${tm}</div>`); break
      case 'invite-failed': parts.push(`<div class="sys bad" data-eid="${e.id}">${icon('x')}<span>Invite refused: ${esc(e.error)}</span>${tm}</div>`); break
      default: break
    }
  }
  log.innerHTML = parts.join('') || `<div class="chat-empty">${icon('chat')}<br>${tr('No messages yet.')}<br>${tr('Say hi, or drop files here to send them.')}</div>`
  S.ringSig = ringSignature()
  hydrateThumbs(log)
  if (scrollDown || atBottom) scroller.scrollTop = scroller.scrollHeight
}

// Right-click on a message: copy / edit / delete / stop sending.
function messageMenu (el, x, y) {
  const key = S.view.key
  const e = (S.chat && S.chat.events || []).find(v => v.id === el.dataset.eid)
  if (!e) return
  const fresh = Date.now() - e.at < EDIT_WINDOW
  const items = []
  if (e.t === 'msg') {
    items.push(`<button data-act="msg-copy" data-id="${e.id}">${icon('copy')}${tr('Copy text')}</button>`)
    if (e.me && fresh) items.push(`<button data-act="msg-edit" data-id="${e.id}">${icon('edit')}${tr('Edit')}</button>`)
    if (e.me && fresh) items.push(`<button data-act="msg-del" data-id="${e.id}" data-all="1">${icon('trash')}${tr('Delete for everyone')}</button>`)
    items.push(`<button data-act="msg-del" data-id="${e.id}" data-all="0">${icon('trash')}${tr('Delete for me')}</button>`)
    if (e.me && !fresh) items.push(`<div class="menu-note">${tr('Edit and delete-for-everyone are available for 5 minutes after sending.')}</div>`)
  } else if (e.t === 'share-out') {
    const f = localFolder(e.folderId)
    if (f && f.shares.includes(key)) items.push(`<button data-act="stop-sending" data-key="${key}" data-folder="${f.id}" class="danger">${icon('stop')}${tr('Stop sending')}</button>`)
    if (f && f.items[0]) items.push(`<button data-act="reveal" data-path="${esc(f.items[0].path)}">${icon('open')}${tr('Show in folder')}</button>`)
    items.push(`<button data-act="msg-del" data-id="${e.id}" data-all="0">${icon('trash')}${tr('Delete for me')}</button>`)
  } else if (e.t === 'share-in') {
    const g = groupFor(e.folderId)
    if (g && g.status === 'done') items.push(`<button data-act="${g.file ? 'open-file' : 'reveal'}" data-path="${esc(g.file || g.dest)}">${icon('external')}${tr('Open')}</button>`)
    else if (peerTree().some(f => f.id === e.folderId)) items.push(`<button data-act="msg-dl" data-folder="${e.folderId}">${icon('download')}${tr('Download')}</button>`)
    items.push(`<button data-act="msg-del" data-id="${e.id}" data-all="0">${icon('trash')}${tr('Delete for me')}</button>`)
  } else {
    items.push(`<button data-act="msg-del" data-id="${e.id}" data-all="0">${icon('trash')}${tr('Delete for me')}</button>`)
  }
  closeMenu()
  const m = document.createElement('div')
  m.className = 'menu ctx'; m.id = 'menu'
  m.innerHTML = items.join('')
  document.body.appendChild(m)
  const r = m.getBoundingClientRect()
  m.style.left = Math.min(x, window.innerWidth - r.width - 8) + 'px'
  m.style.top = Math.min(y, window.innerHeight - r.height - 8) + 'px'
}
document.addEventListener('contextmenu', ev => {
  const el = ev.target.closest('#chat-log [data-eid]')
  if (!el) return
  ev.preventDefault()
  messageMenu(el, ev.clientX, ev.clientY)
})

// Incoming: files sent from a chat show as file rows; shared folders as a folder row.
function incomingShare (e, tree, c) {
  const live = tree.find(f => f.id === e.folderId)
  const on = c.online
  if (!live) {
    return `<div class="bub them files"><div class="file-row">${ficon(e.name, e.sent && e.items && e.items.length === 1 ? 'file' : 'dir')}<div class="fmid">${fileName(e.sent && e.items && e.items.length === 1 ? e.items[0].name : e.name, e.sent && e.items && e.items.length === 1 ? 'file' : 'dir')}<div class="fsub"><span>${tr('No longer shared')}</span></div></div></div><div class="meta">${hm(e.at)}</div></div>`
  }
  let rows
  if (live.sent) {
    const items = live.items
    rows = items.map(it => {
      const one = items.length === 1
      const ref = one ? live.id : live.id + ':' + it.id
      const act = one ? `data-act="msg-dl" data-folder="${live.id}"` : `data-act="msg-dl-item" data-folder="${live.id}" data-item="${it.id}"`
      const open = it.kind === 'dir' ? `data-act="chat-open-in" data-id="${live.id}"` : ''
      return `<div class="file-row ${open ? 'click' : ''}" ${open}>
        ${ficon(it.name, it.kind, on ? tkPeer(c.key, it.id, '') : null)}
        <div class="fmid">${fileName(it.name, it.kind)}<div class="fsub">${statusLine(ref, it.size)}</div></div>
        <div class="fact">${it.missing ? '' : fileAction(ref, one ? 'msg-dl' : 'msg-dl-item', `data-folder="${live.id}" data-item="${it.id}"`, it.name)}</div></div>`
    }).join('')
    if (items.length > 1) rows += `<div class="acts"><button class="btn sm" data-act="msg-dl" data-folder="${live.id}">${icon('download')}${tr('Download all {n}', { n: items.length })}</button></div>`
  } else {
    const size = folderSize(live)
    rows = `<div class="file-row click" data-act="chat-open-in" data-id="${live.id}">
      ${ficon(live.name, 'dir')}
      <div class="fmid">${fileName(live.name, 'dir')}<div class="fsub"><span>${tn(live.items.length, 'item')}${size ? ' · ' + fmtBytes(size) + '+' : ''}</span>${live.expires ? `<span style="color:var(--yellow)">${tr('until {date}', { date: esc(new Date(live.expires).toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short' })) })}</span>` : ''}</div></div>
      <div class="fact">${fileAction(live.id, 'msg-dl', `data-folder="${live.id}"`)}</div></div>`
  }
  const note = live.note || e.note
  return `<div class="bub them files">${rows}${note ? `<div class="caption">${esc(note)}</div>` : ''}<div class="meta">${hm(e.at)}</div></div>`
}

function outgoingShare (e, c, receipts) {
  const f = localFolder(e.folderId)
  const still = f && f.shares.includes(c.key)
  if (!f) return `<div class="bub me files"><div class="file-row">${ficon(e.name, 'dir')}<div class="fmid">${fileName(e.name, 'dir')}<div class="fsub"><span>${tr('Deleted')}</span></div></div></div><div class="meta">${hm(e.at)}</div></div>`
  // A receipt names either the whole folder or one file in it.
  const after = receipts.filter(r => r.at > e.at)
  const gotAll = after.some(r => r.name === f.name)
  const gotItem = it => gotAll || after.some(r => r.name === it.name)
  const got = gotAll || f.items.some(gotItem)
  let rows
  if (f.sent) {
    rows = f.items.map(it => `<div class="file-row">
      ${ficon(it.name, it.kind, tkLocal(it.path))}
      <div class="fmid">${fileName(it.name, it.kind)}<div class="fsub"><span>${it.kind === 'dir' ? tr('Folder') : fmtBytes(it.size)}</span>${gotItem(it) ? `<span class="ok">${tr('✓✓ Downloaded')}</span>` : ''}</div></div></div>`).join('')
  } else {
    rows = `<div class="file-row click" data-act="chat-open-out" data-id="${f.id}">${ficon(f.name, 'dir')}<div class="fmid">${fileName(f.name, 'dir')}<div class="fsub"><span>${tn(f.items.length, 'item')} · ${tr('shared folder')}</span>${got ? `<span class="ok">${tr('✓✓ Downloaded')}</span>` : ''}</div></div></div>`
  }
  return `<div class="bub me files">${rows}${f.note ? `<div class="caption">${esc(f.note)}</div>` : ''}<div class="meta">${still ? '' : tr('no longer shared') + ' · '}${hm(e.at)}</div></div>`
}

// Re-render the chat only when a download changes state; otherwise just move the rings.
function ringSignature () {
  if (!S.chat) return ''
  return S.xf.groups.filter(g => g.peer === S.view.key && g.ref).map(g => g.id + g.status).join('|')
}
function updateRings () {
  if (S.view.mode !== 'chat' || S.view.sub || !$('#chat-log')) return
  if (ringSignature() !== S.ringSig) { renderChatLog(false); return }
  for (const g of S.xf.groups) {
    if (g.peer !== S.view.key || !g.ref || g.status !== 'active') continue
    const pct = g.bytes ? g.received / g.bytes : 0
    $$(`[data-ref="${CSS.escape(g.ref)}"] .fg`).forEach(el => { const c = 2 * Math.PI * 17; el.setAttribute('stroke-dashoffset', (c * (1 - pct)).toFixed(1)) })
    $$(`[data-pct="${CSS.escape(g.ref)}"]`).forEach(el => { el.textContent = `${fmtBytes(g.received)} / ${fmtBytes(g.bytes)} · ${Math.floor(pct * 100)}%` })
    $$(`[data-speed="${CSS.escape(g.ref)}"]`).forEach(el => { el.textContent = fmtSpeed(g.speed) })
  }
}

const EDIT_WINDOW = 5 * 60 * 1000
async function sendMsg () {
  const ta = $('#composer')
  const text = ta.value.trim()
  if (!text) return
  ta.value = ''; ta.style.height = 'auto'
  try {
    if (S.editing) { const id = S.editing.id; cancelEdit(); await api.call('editMessage', S.view.key, id, text) } else await api.call('sendMessage', S.view.key, text)
    loadChat(S.view.key, !S.editing)
  } catch (e) { toast(cleanErr(e), 'error'); ta.value = text }
}
function startEdit (e) {
  S.editing = { id: e.id }
  const ta = $('#composer'); const bar = $('#edit-bar')
  bar.hidden = false; $('#edit-preview').textContent = e.text
  ta.value = e.text; ta.focus(); ta.dispatchEvent(new Event('input'))
}
function cancelEdit () {
  S.editing = null
  const bar = $('#edit-bar'); if (bar) bar.hidden = true
  const ta = $('#composer'); if (ta) { ta.value = ''; ta.style.height = 'auto' }
}

// ---------- analytics -----------------------------------------------------------

const C_SENT = '#e76624'
const C_RECV = '#338ced'

async function loadStats () {
  try { S.stats = await api.call('getStats'); if (S.view.mode === 'downloads') renderDownloadsBody() } catch {}
}

function viewAnalytics () {
  const st = S.stats
  if (!st) return `<div class="loading">${tr('Loading…')}</div>`
  const sum = (k) => st.reduce((s, c) => s + (c[k] || 0), 0)
  const monthKey = new Date().toISOString().slice(0, 7)
  let mSent = 0; let mRecv = 0
  for (const c of st) for (const [d, v] of Object.entries(c.days || {})) if (d.startsWith(monthKey)) { mSent += v[0]; mRecv += v[1] }
  const max = Math.max(1, ...st.map(c => Math.max(c.sent || 0, c.received || 0)))
  const rows = [...st].sort((a, b) => ((b.sent || 0) + (b.received || 0)) - ((a.sent || 0) + (a.received || 0))).map(c => `
    <tr class="click" data-act="open-chat" data-key="${c.key}">
      <td class="name"><div class="cell">${avatar(c, 28)}<span>${esc(c.name || shortKey(c.key))}</span></div></td>
      <td><div class="pbars">
        <div class="pbar" style="width:${c.sent ? Math.max(2, c.sent / max * 100) : 0}%;background:${C_SENT}" title="Sent ${fmtBytes(c.sent || 0)}"></div>
        <div class="pbar" style="width:${c.received ? Math.max(2, c.received / max * 100) : 0}%;background:${C_RECV}" title="Received ${fmtBytes(c.received || 0)}"></div></div></td>
      <td class="num">↑ ${fmtBytes(c.sent || 0)}</td>
      <td class="num">↓ ${fmtBytes(c.received || 0)}</td>
    </tr>`).join('')
  return `
    <div class="tiles">
      <div class="tile"><small><span class="sw" style="background:${C_SENT}"></span>${tr('Sent, all time')}</small><b>${fmtBytes(sum('sent'))}</b></div>
      <div class="tile"><small><span class="sw" style="background:${C_RECV}"></span>${tr('Received, all time')}</small><b>${fmtBytes(sum('received'))}</b></div>
      <div class="tile"><small>${tr('This month')}</small><b>${fmtBytes(mSent + mRecv)}</b></div>
      <div class="tile"><small>${tr('Contacts')}</small><b>${st.length}</b></div>
    </div>
    <div class="chart-card">
      <h4>${tr('Last 30 days')} <span class="legend"><span><i style="background:${C_SENT}"></i>${tr('Sent')}</span><span><i style="background:${C_RECV}"></i>${tr('Received')}</span></span></h4>
      <div class="chart" id="chart"></div>
    </div>
    <div class="chart-card">
      <h4>${tr('By contact')}</h4>
      ${rows ? `<table class="list"><thead><tr><th>${tr('Contact')}</th><th style="width:40%"></th><th style="text-align:right">${tr('Sent')}</th><th style="text-align:right">${tr('Received')}</th></tr></thead><tbody>${rows}</tbody></table>` : `<div style="color:var(--muted);padding:8px 0">${tr('No transfers yet.')}</div>`}
    </div>`
}

function drawChart () {
  const el = $('#chart'); if (!el || !S.stats) return
  const days = []
  for (let i = 29; i >= 0; i--) days.push(new Date(Date.now() - i * DAY).toISOString().slice(0, 10))
  const data = days.map(d => {
    let s = 0; let r = 0
    for (const c of S.stats) { const v = (c.days || {})[d]; if (v) { s += v[0]; r += v[1] } }
    return { d, s, r }
  })
  const W = Math.max(400, el.clientWidth || 700); const H = 200; const padL = 56; const padB = 22; const padT = 8
  const max = Math.max(1, ...data.map(x => Math.max(x.s, x.r)))
  // A round top value in the right unit (e.g. 250 MB, 2 GB).
  const unit = Math.pow(1024, Math.max(0, Math.floor(Math.log(max) / Math.log(1024))))
  const v = max / unit
  const mag = Math.pow(10, Math.floor(Math.log10(v)))
  const top = ([1, 2, 2.5, 5, 10].find(n => n * mag >= v) || 10) * mag * unit
  const cw = (W - padL) / data.length
  const bw = Math.max(2, Math.min(10, (cw - 6) / 2))
  const y = v => padT + (H - padT - padB) * (1 - v / top)
  const bar = (x, v, color) => {
    if (!v) return ''
    const h = Math.max(2, (H - padB) - y(v)); const r = Math.min(4, bw / 2, h)
    const yy = H - padB - h
    return `<path d="M${x},${H - padB}V${yy + r}Q${x},${yy} ${x + r},${yy}H${x + bw - r}Q${x + bw},${yy} ${x + bw},${yy + r}V${H - padB}Z" fill="${color}"/>`
  }
  let svg = ''
  for (let i = 0; i <= 2; i++) {
    const v = top * i / 2; const yy = y(v)
    svg += `<line class="grid" x1="${padL}" x2="${W}" y1="${yy}" y2="${yy}"/><text class="axis" x="${padL - 8}" y="${yy + 3}" text-anchor="end">${fmtBytes(v)}</text>`
  }
  data.forEach((p, i) => {
    const x0 = padL + i * cw + (cw - (bw * 2 + 2)) / 2
    svg += bar(x0, p.s, C_SENT) + bar(x0 + bw + 2, p.r, C_RECV)
    if (i % 5 === 4 || i === data.length - 1) svg += `<text class="axis" x="${padL + i * cw + cw / 2}" y="${H - 6}" text-anchor="middle">${new Date(p.d).toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short' })}</text>`
    svg += `<rect class="hit" x="${padL + i * cw}" y="0" width="${cw}" height="${H - padB}" data-i="${i}"/>`
  })
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${tr('Bytes sent and received per day, last 30 days')}">${svg}</svg>`
  const tip = $('#tooltip')
  $$('.hit', el).forEach(r => {
    r.addEventListener('mousemove', ev => {
      const p = data[+r.dataset.i]
      tip.innerHTML = `<b>${new Date(p.d).toLocaleDateString(LOCALE(), { weekday: 'short', day: 'numeric', month: 'short' })}</b><br><i style="background:${C_SENT}"></i>${tr('Sent')} ${fmtBytes(p.s)}<br><i style="background:${C_RECV}"></i>${tr('Received')} ${fmtBytes(p.r)}`
      tip.style.display = 'block'
      tip.style.left = Math.min(window.innerWidth - 170, ev.clientX + 14) + 'px'
      tip.style.top = (ev.clientY + 14) + 'px'
    })
    r.addEventListener('mouseleave', () => { tip.style.display = 'none' })
  })
}

// ---------- side panel: Shared / Transfers / Downloads ---------------------------

function renderSide () {
  const side = $('#side'); if (!side || !S.st) return
  const x = S.xf
  const nActive = x.groups.filter(g => ['active', 'queued', 'waiting', 'paused'].includes(g.status)).length + x.uploads.length
  const tab = (id, label, ic, n) => `<button class="${S.side === id ? 'on' : ''}" data-act="side-tab" data-tab="${id}" title="${tr(label)}">${icon(ic)}<span class="lbl">${tr(label)}</span>${n ? `<span class="n">${n}</span>` : ''}</button>`
  const keepScroll = $('.side-body', side) ? $('.side-body', side).scrollTop : 0
  side.innerHTML = `
    <div class="tabbar">${tab('shared', 'Shared', 'folder')}${tab('transfers', 'Transfers', 'swap', nActive)}${tab('downloads', 'Downloads', 'download')}</div>
    <div class="side-body">${S.side === 'transfers' ? sideTransfers() : S.side === 'downloads' ? sideDownloads() : sideShared()}</div>`
  $('.side-body', side).scrollTop = keepScroll
  hydrateThumbs(side)
}

function sideShared () {
  const v = S.view
  const c = v.mode === 'chat' ? contact(v.key) : null
  if (!c) return `<div class="side-empty2">${tr('Open a chat to see the files and folders you share with that person.')}</div>`
  const tree = (S.chat && S.chat.key === c.key && S.chat.tree) || []
  const roots = tree.filter(f => !f.parentId).sort((a, b) => (b.sharedAt || 0) - (a.sharedAt || 0))
  const mine = S.st.library.filter(f => f.shares.includes(c.key)).sort((a, b) => b.createdAt - a.createdAt)
  const inRows = roots.flatMap(f => f.sent
    ? f.items.map(it => {
      const one = f.items.length === 1
      const ref = one ? f.id : f.id + ':' + it.id
      return `<div class="side-row">${ficon(it.name, it.kind, c.online ? tkPeer(c.key, it.id, '') : null)}
        <div class="fmid" style="flex:1;min-width:0">${fileName(it.name, it.kind)}<div class="fsub">${statusLine(ref, it.size)}</div></div>
        ${fileAction(ref, one ? 'msg-dl' : 'msg-dl-item', `data-folder="${f.id}" data-item="${it.id}"`, it.name)}</div>`
    })
    : [`<div class="side-row click" data-act="chat-open-in" data-id="${f.id}">${ficon(f.name, 'dir')}
        <div class="fmid" style="flex:1;min-width:0">${fileName(f.name, 'dir')}<div class="fsub"><span>${tn(f.items.length, 'item')}</span>${f.expires ? `<span style="color:var(--yellow)">${tr('until {date}', { date: esc(new Date(f.expires).toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short' })) })}</span>` : ''}</div></div>
        ${fileAction(f.id, 'msg-dl', `data-folder="${f.id}"`)}</div>`]).join('')
  const outRows = mine.map(f => {
    const info = f.shareInfo[c.key] || {}
    const one = f.sent && f.items.length === 1 ? f.items[0] : null
    return `<div class="side-row click" data-act="chat-open-out" data-id="${f.id}">${one ? ficon(one.name, one.kind, tkLocal(one.path)) : ficon(f.name, 'dir')}
      <div class="fmid" style="flex:1;min-width:0">${fileName(one ? one.name : f.name, one ? one.kind : 'dir')}<div class="fsub"><span>${one ? fmtBytes(one.size) : tn(f.items.length, 'item')}</span>${info.expires ? `<span style="color:var(--yellow)">${tr('until {date}', { date: esc(new Date(info.expires).toLocaleDateString(LOCALE(), { day: 'numeric', month: 'short' })) })}</span>` : ''}</div></div>
      <div class="mini-acts"><button class="btn icon sm ghost" data-act="edit-share" data-folder="${f.id}" data-key="${c.key}" title="${tr('Access')}">${icon('clock')}</button></div></div>`
  }).join('')
  return `
    <div class="side-stats">
      <div><i style="background:#e76624"></i>${tr('Sent to {name}', { name: esc(c.name || tr('them')) })}<b>${fmtBytes(c.sent)}</b></div>
      <div><i style="background:#338ced"></i>${tr('Received')}<b>${fmtBytes(c.received)}</b></div>
    </div>
    <div class="side-sec"><h5>${tr('From {name}', { name: esc(c.name || tr('them')) })}${c.online ? '' : ' · ' + tr('offline')}</h5>${inRows || `<div class="side-empty2">${tr('Nothing shared with you yet.')}</div>`}</div>
    <div class="side-sec"><h5>${tr('You share')}<span class="spacer"></span><button class="btn sm" data-act="share-to-contact">${icon('plus')}${tr('Folder')}</button></h5>${outRows || `<div class="side-empty2">${tr('Drop files into the chat, or share one of your folders.')}</div>`}</div>`
}

function dlRow (g, withSpeed) {
  const pct = g.bytes ? g.received / g.bytes * 100 : (g.status === 'done' ? 100 : 0)
  const left = fmtEta((g.bytes - g.received) / g.speed)
  const label = { active: `${fmtSpeed(g.speed)}${left ? ' · ' + left : ''}`, queued: tr('Queued'), waiting: tr('Waiting for {name}', { name: esc(g.peerName) }), paused: tr('Paused'), error: tr('Failed'), done: g.skipped === g.files && g.files ? tr('Already had it') : tr('Done') }[g.status]
  const nm = g.files > 1 ? g.name : (g.file ? g.file.split(/[\\/]/).pop() : g.name)
  return `<div class="side-row" title="${esc(g.error || '')}">
    ${g.files > 1 ? ficon(nm, 'dir') : ficon(nm, 'file')}
    <div style="flex:1;min-width:0">
      ${fileName(nm, g.files > 1 ? 'dir' : 'file')}
      <div class="fsub"><span>${esc(g.peerName)}</span><span>${g.status === 'done' ? fmtBytes(g.bytes) : `${fmtBytes(g.received)} / ${fmtBytes(g.bytes)}`}</span>${g.files > 1 ? `<span>${g.done}/${g.files}</span>` : ''}</div>
      ${g.status !== 'done' ? `<div class="bar ${g.status === 'error' ? 'err' : g.status}"><i style="width:${pct.toFixed(1)}%"></i></div>` : ''}
      <div class="fsub" style="margin-top:4px"><span class="${g.status === 'done' ? 'ok' : ''}" style="${g.status === 'error' ? 'color:var(--red)' : g.status === 'waiting' ? 'color:var(--yellow)' : ''}">${label}</span>${g.status === 'done' && g.finishedAt ? `<span>${esc(fmtWhen(g.finishedAt))}</span>` : ''}</div>
    </div>
    <div class="mini-acts">
      ${['active', 'queued'].includes(g.status) ? `<button class="btn icon sm ghost" data-act="pause" data-id="${g.id}" title="${tr('Pause')}">${icon('pause')}</button>` : ''}
      ${g.status === 'paused' ? `<button class="btn icon sm ghost" data-act="resume" data-id="${g.id}" title="${tr('Resume')}">${icon('play')}</button>` : ''}
      ${g.status === 'error' ? `<button class="btn icon sm ghost" data-act="resume" data-id="${g.id}" title="${tr('Retry')}">${icon('retry')}</button>` : ''}
      ${g.status === 'done' && g.file ? `<button class="btn icon sm ghost" data-act="open-file" data-path="${esc(g.file)}" title="${tr('Open')}">${icon('external')}</button>` : ''}
      ${g.dest ? `<button class="btn icon sm ghost" data-act="reveal" data-path="${esc(g.file || g.dest)}" title="${tr('Show in folder')}">${icon('open')}</button>` : ''}
      <button class="btn icon sm ghost" data-act="dl-menu" data-id="${g.id}" data-done="${g.status === 'done' ? 1 : 0}" title="${tr('Remove')}">${icon('x')}</button>
    </div></div>`
}

function sideTransfers () {
  const x = S.xf
  const live = x.groups.filter(g => g.status !== 'done')
  const ups = x.uploads.map(u => `
    <div class="side-row">${ficon(u.name, 'file')}
      <div style="flex:1;min-width:0">${fileName(u.name)}
        <div class="fsub"><span>${tr('to {name}', { name: esc(u.peerName) })}</span><span>${fmtBytes(u.sent)} / ${fmtBytes(u.size)}</span></div>
        <div class="bar"><i style="width:${u.size ? (u.sent / u.size * 100).toFixed(1) : 100}%"></i></div>
        <div class="fsub" style="margin-top:4px"><span>${fmtSpeed(u.speed)}</span></div></div>
        ${u.folderId ? `<div class="mini-acts"><button class="btn icon sm ghost danger" data-act="stop-sending" data-key="${u.peer}" data-folder="${u.folderId}" title="${tr('Stop sending')}">${icon('stop')}</button></div>` : ''}</div>`).join('')
  const lim = S.st.settings.upLimit || S.st.settings.downLimit
  return `
    <div class="side-stats">
      <div><i style="background:#338ced"></i>${tr('Download')}<b>${fmtSpeed(x.down)}</b></div>
      <div><i style="background:#e76624"></i>${tr('Upload')}<b>${fmtSpeed(x.up)}</b></div>
    </div>
    ${lim ? `<div class="fsub" style="margin:0 6px 8px">${icon('gauge')}${tr('Speed limit is on (Settings)')}</div>` : ''}
    <div class="side-sec"><h5>${tr('Sending')}</h5>${ups || `<div class="side-empty2">${tr('Nothing is being sent right now.')}</div>`}</div>
    <div class="side-sec"><h5>${tr('Receiving')}</h5>${live.map(g => dlRow(g, true)).join('') || `<div class="side-empty2">${tr('Nothing is downloading.')}</div>`}</div>`
}

function sideDownloads () {
  const f = S.dlFilter
  const all = S.xf.groups
  const list = all.filter(g => f === 'all' || (f === 'active' ? g.status !== 'done' && g.status !== 'error' : f === 'done' ? g.status === 'done' : g.status === 'error'))
  const flt = (id, label) => `<button class="${f === id ? 'on' : ''}" data-act="dl-filter" data-f="${id}">${tr(label)}</button>`
  return `
    <div class="dl-tools"><div class="dl-filter">${flt('all', 'All')}${flt('active', 'Active')}${flt('done', 'Done')}${flt('failed', 'Failed')}</div>
      ${all.some(g => g.status === 'done') ? `<button class="btn sm ghost" data-act="clear-finished">${tr('Clear done')}</button>` : ''}</div>
    ${list.map(g => dlRow(g, false)).join('') || `<div class="side-empty2">${tr('No downloads here yet.')}</div>`}
    <div class="side-empty2" style="text-align:left;padding:10px 6px">${tr('Removing a download keeps its partial data, so downloading it again continues where it stopped.')}</div>`
}

// ---------- Downloads page (manager + analytics) -------------------------------

function renderDownloadsPage () {
  const main = $('#main')
  if (main.dataset.page !== 'downloads') {
    main.dataset.page = 'downloads'
    main.innerHTML = `
      <div class="page wide">
        <div class="page-head"><h1>${tr('Downloads')}</h1>
          <div class="seg big" id="dl-tabs">
            <button data-act="dl-tab" data-tab="list">${icon('download')}${tr('Downloads')}</button>
            <button data-act="dl-tab" data-tab="analytics">${icon('chart')}${tr('Analytics')}</button>
          </div>
        </div>
        <div id="dl-tools"></div>
        <div id="dl-body"></div>
      </div>`
  }
  $$('#dl-tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.dlTab))
  const tools = $('#dl-tools')
  if (S.dlTab === 'list') {
    if (!tools.dataset.on) {
      tools.dataset.on = '1'
      tools.innerHTML = `<div class="dl-tools big"><div class="dl-filter" id="dl-filters"></div>
        <div class="search" style="width:240px">${icon('search')}<input id="dl-search" placeholder="${tr('Search downloads')}" value="${esc(S.dlSearch)}" spellcheck="false"></div>
        <button class="btn sm ghost" data-act="clear-finished">${tr('Clear done')}</button></div>`
      $('#dl-search').oninput = e => { S.dlSearch = e.target.value; renderDownloadsBody() }
    }
  } else { tools.dataset.on = ''; tools.innerHTML = '' }
  renderDownloadsBody()
}

function renderDownloadsBody () {
  if (S.view.mode !== 'downloads') return
  const body = $('#dl-body'); if (!body) return
  if (S.dlTab === 'analytics') { body.innerHTML = viewAnalytics(); drawChart(); return }
  const f = S.dlFilter
  const q = (S.dlSearch || '').trim().toLowerCase()
  const all = S.xf.groups
  const count = k => all.filter(g => k === 'all' || (k === 'active' ? !['done', 'error'].includes(g.status) : k === 'done' ? g.status === 'done' : g.status === 'error')).length
  const flt = (id, label) => `<button class="${f === id ? 'on' : ''}" data-act="dl-filter" data-f="${id}">${tr(label)} <span style="opacity:.6">${count(id)}</span></button>`
  const fl = $('#dl-filters'); if (fl) fl.innerHTML = flt('all', 'All') + flt('active', 'Active') + flt('done', 'Done') + flt('failed', 'Failed')
  const list = all.filter(g => (f === 'all' || (f === 'active' ? !['done', 'error'].includes(g.status) : f === 'done' ? g.status === 'done' : g.status === 'error')) &&
    (!q || (g.name || '').toLowerCase().includes(q) || (g.peerName || '').toLowerCase().includes(q)))
  const up = S.xf.uploads
  const totals = all.reduce((t, g) => { t.bytes += g.status === 'done' ? g.bytes : 0; return t }, { bytes: 0 })
  body.innerHTML = `
    <div class="tiles auto">
      <div class="tile"><small><span class="sw" style="background:#338ced"></span>${tr('Downloading now')}</small><b>${fmtSpeed(S.xf.down)}</b></div>
      <div class="tile"><small><span class="sw" style="background:#e76624"></span>${tr('Uploading now')}</small><b>${fmtSpeed(S.xf.up)}</b></div>
      <div class="tile"><small>${tr('Finished')}</small><b>${fmtBytes(totals.bytes)}</b></div>
    </div>
    ${up.length ? `<div class="chart-card"><h4>${tr('Sending')}</h4>${up.map(u => `<div class="side-row">${ficon(u.name, 'file')}<div style="flex:1;min-width:0">${fileName(u.name)}<div class="fsub"><span>${tr('to {name}', { name: esc(u.peerName) })}</span><span>${fmtBytes(u.sent)} / ${fmtBytes(u.size)}</span><span>${fmtSpeed(u.speed)}</span></div><div class="bar"><i style="width:${u.size ? (u.sent / u.size * 100).toFixed(1) : 100}%"></i></div></div>${u.folderId ? `<button class="btn sm ghost danger" data-act="stop-sending" data-key="${u.peer}" data-folder="${u.folderId}">${icon('stop')}${tr('Stop')}</button>` : ''}</div>`).join('')}</div>` : ''}
    <div class="chart-card">${list.length ? list.map(g => dlRow(g, true)).join('') : `<div class="side-empty2">${tr('Nothing here.')}</div>`}
      <div class="side-empty2" style="text-align:left;padding:10px 6px 0">${tr('Removing a download keeps its partial data, so downloading it again continues where it stopped.')}</div></div>`
}

// ---------- Notifications page ---------------------------------------------------

async function loadNotifs () {
  try {
    S.notifs = await api.call('getNotifications')
    S.notifUnread = S.notifs.filter(n => !n.read).length
    if (S.st) renderRail()
    if (S.view.mode === 'notifications') renderNotifications()
  } catch {}
}

function renderNotifications () {
  const main = $('#main')
  main.dataset.page = 'notifications'
  const list = S.notifs || []
  let lastDay = ''
  const rows = list.map(n => {
    const c = n.key && contact(n.key)
    const day = new Date(n.at).toDateString()
    const sep = day !== lastDay ? `<div class="notif-day">${esc(fmtDay(n.at))}</div>` : ''
    lastDay = day
    return `${sep}<div class="side-row click notif ${n.read ? '' : 'unread-row'}" data-act="notif-open" data-key="${esc(n.key || '')}" data-page="${esc(n.page || '')}">
      ${c ? avatar(c, 36) : `<div class="ficon" style="background:#2a2c2f;color:#fff">${icon('bell')}</div>`}
      <div style="flex:1;min-width:0"><b>${esc(n.title)}</b><div class="fsub" style="font-family:inherit;white-space:normal">${esc(n.body)}</div></div>
      <span class="tm">${esc(hm(n.at))}</span></div>`
  }).join('')
  main.innerHTML = `<div class="page wide">
    <div class="page-head"><h1>${tr('Notifications')}</h1>${list.length ? `<button class="btn sm ghost" data-act="notif-clear">${tr('Clear all')}</button>` : ''}</div>
    <div class="chart-card">${rows || `<div class="side-empty2">${tr('No notifications yet. New messages, files and finished downloads show up here.')}</div>`}</div></div>`
  if (S.notifUnread) api.call('markNotificationsRead').then(loadNotifs).catch(() => {})
}

// ---------- Phone page: exchange files with a phone on the same Wi-Fi ----------------

async function loadPhone () {
  try { S.phone = await api.phone('state') } catch { return }
  S.phoneActive = S.phone.active
  if (S.st) renderRail()
  if (S.view.mode === 'phone') renderPhonePage()
}
async function phoneCall (method, ...args) {
  try { return await api.phone(method, ...args) } catch (e) { toast(cleanErr(e), 'error') } finally { loadPhone() }
}
async function phoneAdd (paths) {
  if (!paths.length) return
  const n = await phoneCall('addOffers', paths)
  if (n === 0) toast('Already on the list')
}

function renderPhonePage () {
  const main = $('#main')
  const P = S.phone
  const scroll = main.dataset.page === 'phone' && $('.page', main) ? $('.page', main).scrollTop : 0
  main.dataset.page = 'phone'
  const drop = `<div class="dropzone">${tr('Drop to put on the phone')}</div>`
  if (!P) { main.innerHTML = ''; return }
  if (!P.on) {
    main.innerHTML = `<div class="page wide"><div class="page-head"><h1>${tr('Phone')}</h1></div>
      <div class="chart-card phone-off">
        <p>${tr('Send files between this computer and a phone over your Wi-Fi. The phone needs no app: it scans a QR code and uses its browser. Files stay inside your network.')}</p>
        <button class="btn primary" data-act="phone-on">${icon('phone')}${tr('Turn on phone access')}</button>
        ${P.error ? `<div class="hint" style="color:var(--red)">${esc(P.error)}</div>` : ''}
        <div class="hint">${tr('Use it on a network you trust. Inside the Wi-Fi these transfers are not encrypted, unlike transfers between Koprik contacts.')}</div>
      </div></div>`
    return
  }
  const u = P.urls.find(x => x.address === S.phoneAddr) || P.urls[0]
  const asks = P.asks.map(a => `<div class="request phone-ask"><div><b>${tr('{name} wants to connect', { name: esc(a.name) })}</b><span>${tr('Allow only if the phone shows the number {n}', { n: `<strong>${esc(a.number)}</strong>` })}</span></div>
      <button class="btn sm primary" data-act="phone-answer" data-id="${esc(a.id)}" data-yes="1">${tr('Allow')}</button><button class="btn sm ghost" data-act="phone-answer" data-id="${esc(a.id)}" data-yes="0">${tr('Decline')}</button></div>`).join('')
  const offers = P.offers.map(o => `<div class="side-row">${ficon(o.name, o.kind)}
      <div style="flex:1;min-width:0">${fileName(o.name, o.kind)}<div class="fsub">${o.missing ? `<span class="missing">${tr('missing on disk')}</span>` : o.kind === 'dir' ? tr('Folder') : fmtBytes(o.size)}</div></div>
      <button class="btn icon sm ghost" data-act="phone-remove" data-id="${esc(o.id)}" title="${tr('Remove from the phone (file stays on disk)')}">${icon('x')}</button></div>`).join('')
  const recent = P.recent.map(r => `<div class="side-row click" data-act="open-file" data-path="${esc(r.path)}">${ficon(r.name, 'file')}
      <div style="flex:1;min-width:0">${fileName(r.name)}<div class="fsub">${fmtBytes(r.size)} · ${esc(r.device)} · ${esc(hm(r.at))}</div></div>
      <button class="btn icon sm ghost" data-act="reveal" data-path="${esc(r.path)}" title="${tr('Show in folder')}">${icon('open')}</button></div>`).join('')
  const devices = P.devices.map(d => `<div class="side-row"><div class="ficon" style="background:#2a2c2f;color:#fff">${icon('phone')}</div>
      <div style="flex:1;min-width:0"><b>${esc(d.name)}</b><div class="fsub">${d.online ? tr('Connected') : tr('last seen {when}', { when: esc(fmtAgo(d.lastSeen)) })}</div></div>
      <button class="btn sm ghost" data-act="phone-forget" data-id="${esc(d.id)}">${tr('Disconnect')}</button></div>`).join('')
  main.innerHTML = `${drop}<div class="page wide phone-page">
    <div class="page-head"><h1>${tr('Phone')}</h1><button class="btn sm ghost" data-act="phone-off">${tr('Turn off')}</button></div>
    ${asks}
    <div class="chart-card phone-connect">
      ${u ? `<div class="qr"><svg viewBox="-3 -3 ${u.qr.size + 6} ${u.qr.size + 6}" role="img" aria-label="QR"><path d="${u.qr.d}"/></svg></div>
      <div class="phone-how"><b>${tr('Scan with the phone camera')}</b>
        <p>${tr('The phone must be on the same Wi-Fi or router as this computer. Each code connects one phone.')}</p>
        <button class="phone-url" data-act="copy" data-text="${esc(u.url)}" title="${tr('Copy')}">${esc(u.url.replace('http://', ''))}${icon('copy')}</button>
        ${P.urls.length > 1 ? `<label class="phone-net">${tr('Network')}<select class="select" id="phone-net">${P.urls.map(x => `<option value="${esc(x.address)}" ${x === u ? 'selected' : ''}>${esc(x.name)} · ${esc(x.address)}</option>`).join('')}</select></label>` : ''}
        <details><summary>${tr('The page does not open?')}</summary><p>${tr('Allow Koprik in the Windows Firewall for private and public networks, turn off any VPN, and avoid guest Wi-Fi: it often keeps devices apart. If several networks are listed here, try another one.')}</p></details>
      </div>` : `<p>${tr('This computer is not connected to a local network.')}</p>`}
    </div>
    <div id="phone-active"></div>
    <div class="chart-card"><div class="card-head"><h4>${tr('On the phone')}</h4>
        <button class="btn sm" data-act="phone-files">${icon('filePlus')}${tr('Add files')}</button><button class="btn sm" data-act="phone-dirs">${icon('folder')}${tr('Add folder')}</button>${P.offers.length ? `<button class="btn sm ghost" data-act="phone-clear">${tr('Clear all')}</button>` : ''}</div>
      ${offers || `<div class="side-empty2">${tr('Drop files here and they appear on the phone. Nothing is copied or uploaded.')}</div>`}
      <label class="check-row"><input type="checkbox" id="phone-folders" ${P.folders ? 'checked' : ''}>${tr('Also show my Koprik folders on the phone')}</label></div>
    <div class="chart-card"><div class="card-head"><h4>${tr('Received from the phone')}</h4><button class="btn sm ghost" data-act="reveal" data-path="${esc(P.dir)}">${icon('open')}${tr('Open folder')}</button></div>
      ${recent || `<div class="side-empty2">${tr('Files sent from the phone are saved in the Phone folder inside your Koprik downloads.')}</div>`}</div>
    ${devices ? `<div class="chart-card"><div class="card-head"><h4>${tr('Connected phones')}</h4></div>${devices}</div>` : ''}
  </div>`
  $('.page', main).scrollTop = scroll
  $('#phone-folders').onchange = e => phoneCall('setFolders', e.target.checked)
  if ($('#phone-net')) $('#phone-net').onchange = e => { S.phoneAddr = e.target.value; renderPhonePage() }
  renderPhoneActive()
}

function renderPhoneActive () {
  const el = $('#phone-active')
  if (!el) return
  const list = S.phoneActive || []
  el.innerHTML = list.length ? `<div class="chart-card">${list.map(a => `<div class="side-row">${ficon(a.name, 'file')}
    <div style="flex:1;min-width:0">${fileName(a.name)}<div class="fsub"><span>${a.dir === 'in' ? tr('From {name}', { name: esc(a.device) }) : tr('to {name}', { name: esc(a.device) })} · ${fmtBytes(a.done)} / ${fmtBytes(a.size)} · ${fmtSpeed(a.speed)}</span></div>
    <div class="bar"><i style="width:${a.size ? (a.done / a.size * 100).toFixed(1) : 100}%"></i></div></div></div>`).join('')}</div>` : ''
}

// ---------- Settings page -------------------------------------------------------

function renderSettingsPage () {
  const main = $('#main')
  if (main.dataset.page === 'settings') return // don't wipe fields while typing
  main.dataset.page = 'settings'
  const s = S.st.settings
  const P = S.prefs || {}
  const mb = v => v ? +(v / 1048576).toFixed(2) : 0
  main.innerHTML = `
    <div class="page settings">
      <div class="page-head"><h1>${tr('Settings')}</h1></div>
      <section class="set-card">
        <h4>${tr('Language')}</h4>
        <div class="seg lang-seg">${I18N.LANGS.map(l => `<button data-lang="${l}" class="${l === LANG ? 'on' : ''}">${esc(I18N.NAMES[l])}</button>`).join('')}</div>
      </section>
      <section class="set-card">
        <h4>${tr('Profile')}</h4>
        <div class="me-av"><span id="me-av">${avatar(S.st.me, 72)}</span>
          <div style="flex:1;min-width:0"><label class="field" style="margin:0"><span>${tr('Your name (what contacts see)')}</span><input id="set-name" value="${esc(s.name)}" spellcheck="false"></label></div>
          <button class="btn" data-set="avatar">${icon('camera')}${tr('Photo…')}</button></div>
        <span class="label">${tr('Your key (share it with people you work with)')}</span>
        <div class="keybox"><code>${esc(S.st.me.key)}</code><button class="btn sm" data-act="copy-key">${icon('copy')}${tr('Copy')}</button></div>
      </section>
      <section class="set-card">
        <h4>${tr('Downloads')}</h4>
        <label class="field"><span>${tr('Save downloads to')}</span><div class="inline"><input id="set-dir" value="${esc(s.downloadDir)}" spellcheck="false"><button class="btn" data-set="browse">${tr('Browse…')}</button></div>
          <div class="hint">${tr('Each contact gets their own sub-folder; folder structure is kept.')}</div></label>
        <div class="grid3">
          <label class="field"><span>${tr('Files at the same time')}</span><input id="set-conc" type="number" min="1" max="16" value="${s.concurrency}"></label>
          <label class="field"><span>${tr('Upload limit, MB/s')}</span><input id="set-up" type="number" min="0" step="0.5" value="${mb(s.upLimit)}"></label>
          <label class="field"><span>${tr('Download limit, MB/s')}</span><input id="set-down" type="number" min="0" step="0.5" value="${mb(s.downLimit)}"></label>
        </div>
        <div class="hint">${tr('0 means no limit.')}</div>
      </section>
      <section class="set-card">
        <h4>${tr('Notifications')}</h4>
        <label class="check-row"><input type="checkbox" id="set-notify" ${s.notify !== false ? 'checked' : ''}>${tr('Desktop notifications for messages, new files and finished downloads')}</label>
      </section>
      <section class="set-card">
        <h4>${tr('Appearance')}</h4>
        <div class="field"><span>${tr('Background')}</span><div class="inline" style="flex-wrap:wrap;gap:10px">
          <div class="seg"><button data-bgmode="solid">${tr('Solid')}</button><button data-bgmode="sky">${tr('Pixel sky')}</button><button data-bgmode="image">${tr('My image…')}</button></div>
          <input type="color" id="solid-color" value="${esc(UI.solid || '#0e0e0e')}" title="${tr('Solid colour')}" class="color"></div></div>
        <label class="check-row"><input type="checkbox" id="set-motion" ${UI.motion ? 'checked' : ''}>${tr('Slowly move image backgrounds')}</label>
        <div class="field"><span>${tr('Panels')}</span><button class="btn sm" data-set="reset-sizes">${tr('Reset panel sizes')}</button></div>
      </section>
      <section class="set-card">
        <h4>${tr('App')}</h4>
        <label class="check-row"><input type="checkbox" id="set-tray" ${P.closeToTray ? 'checked' : ''}>${tr('Keep running in the background when the window is closed')}</label>
        <div class="hint" style="margin:-2px 0 8px 28px">${tr('Koprik stays in the tray near the clock, so transfers and messages keep going. Quit from the tray icon.')}</div>
        ${P.platform === 'linux' ? '' : `<label class="check-row"><input type="checkbox" id="set-login" ${P.startAtLogin ? 'checked' : ''}>${tr('Start Koprik when Windows starts')}</label>
        <div class="hint" style="margin:-2px 0 0 28px">${tr('Starts quietly in the tray, so clients can download from you right away.')}</div>`}
      </section>
      <section class="set-card">
        <h4>${tr('Updates')}</h4>
        <label class="check-row"><input type="checkbox" id="set-autoupdate" ${P.autoUpdate ? 'checked' : ''}>${tr('Check for updates automatically')}</label>
        <div class="update-row" id="update-row">${updateRowHtml()}</div>
      </section>
      <section class="set-card about"><h4>${tr('About')}</h4><p>Koprik ${esc(APP_VERSION)} · ${tr('free and open source (MIT) · end-to-end encrypted, peer-to-peer.')}</p>
        <div class="support-row">
          <p>${tr('Koprik is free. Support pays for the Apple and Windows signing certificates that remove the security warnings on first launch, and later for an always-online relay.')}</p>
          <button class="btn sm primary" data-act="open-link" data-url="https://boosty.to/unsubdivide">${icon('heart')}${tr('Support on Boosty')}</button>
          <button class="btn sm ghost" data-act="open-link" data-url="https://github.com/unsubdivide/koprik">${icon('external')}GitHub</button>
        </div>
      </section>
    </div>`
  const syncSegs = () => {
    $$('[data-bgmode]', main).forEach(b => b.classList.toggle('on', b.dataset.bgmode === UI.bgMode))
  }
  syncSegs()
  const save = patch => api.call('setSettings', patch).then(() => toast('Saved', 'ok')).catch(e => toast(cleanErr(e), 'error'))
  $('#set-name').onchange = e => save({ name: e.target.value })
  $('#set-dir').onchange = e => save({ downloadDir: e.target.value })
  $('#set-conc').onchange = e => save({ concurrency: Number(e.target.value) })
  $('#set-up').onchange = e => save({ upLimit: Math.round(Number(e.target.value || 0) * 1048576) })
  $('#set-down').onchange = e => save({ downLimit: Math.round(Number(e.target.value || 0) * 1048576) })
  $('#set-notify').onchange = e => save({ notify: e.target.checked })
  $('#set-motion').onchange = e => { UI.motion = e.target.checked; saveUI(); applyBackground() }
  $('#solid-color').oninput = e => { UI.solid = e.target.value; UI.bgMode = 'solid'; saveUI(); applyBackground(); syncSegs() }
  $$('[data-bgmode]', main).forEach(b => {
    b.onclick = async () => {
      if (b.dataset.bgmode === 'image') { const [p] = await api.pick('image'); if (!p) return; UI.bg = p }
      UI.bgMode = b.dataset.bgmode; saveUI(); applyBackground(); syncSegs()
    }
  })
  $('[data-set="browse"]', main).onclick = async () => { const [p] = await api.pick('downloadDir'); if (p) { $('#set-dir').value = p; save({ downloadDir: p }) } }
  $('[data-set="avatar"]', main).onclick = async () => {
    try { const url = await api.pickAvatar(); if (url) $('#me-av').innerHTML = avatar({ ...S.st.me, avatar: url }, 72) } catch (e) { toast(cleanErr(e), 'error') }
  }
  $('[data-set="reset-sizes"]', main).onclick = () => { delete UI.listW; delete UI.sideW; saveUI(); applySizes() }
  const savePref = patch => api.setPrefs(patch).then(p => { S.prefs = { ...S.prefs, ...p }; toast(tr('Saved'), 'ok') }).catch(e => toast(cleanErr(e), 'error'))
  $('#set-tray').onchange = e => savePref({ closeToTray: e.target.checked })
  if ($('#set-login')) $('#set-login').onchange = e => savePref({ startAtLogin: e.target.checked })
  $('#set-autoupdate').onchange = e => savePref({ autoUpdate: e.target.checked })
  $$('[data-lang]', main).forEach(b => {
    b.onclick = async () => {
      if (b.dataset.lang === LANG) return
      await api.setPrefs({ lang: b.dataset.lang })
      S.prefs = { ...S.prefs, lang: b.dataset.lang }
      setLang(b.dataset.lang)
      rerenderAll()
    }
  })
}

// Re-draw every part of the window (after a language change).
function rerenderAll () {
  $('#list-head').dataset.mode = ''
  const main = $('#main'); main.dataset.page = ''; main.dataset.chat = ''
  render()
  if (S.view.mode === 'chat') loadChat(S.view.key)
  renderUpdateBanner()
}

// ---------- updates -------------------------------------------------------------

function updateRowHtml () {
  const u = S.update || {}
  const ver = u.version ? esc(u.version) : ''
  let text = ''; let btn = `<button class="btn sm" data-act="update-check">${icon('retry')}${tr('Check now')}</button>`
  switch (u.status) {
    case 'checking': text = tr('Checking for updates…'); btn = ''; break
    case 'latest': text = tr('You have the latest version ({v}).', { v: esc(APP_VERSION) }); break
    case 'downloading': text = tr('Downloading Koprik {v}… {p}%', { v: ver, p: u.progress || 0 }); btn = ''; break
    case 'ready': text = tr('Koprik {v} is ready to install.', { v: ver }); btn = `<button class="btn sm primary" data-act="update-install">${icon('retry')}${tr('Restart and update')}</button>`; break
    case 'available': text = tr('Koprik {v} is out. The portable version can\'t update itself: download the new one from GitHub.', { v: ver }); btn = `<button class="btn sm primary" data-act="update-install">${icon('external')}${tr('Open download page')}</button>`; break
    case 'error': text = tr('Could not check for updates. {err}', { err: esc(tErr(u.error || '')) }); break
    case 'dev': text = tr('Updates are off in the development version.'); break
    default: text = tr('Version {v}', { v: esc(APP_VERSION) })
  }
  return `<span class="update-text">${text}</span>${btn}`
}
function renderUpdateBanner () {
  const u = S.update || {}
  let el = $('#update-banner')
  const show = (u.status === 'ready' || u.status === 'available') && S.updateDismissed !== u.version
  if (!show) { if (el) el.remove(); return }
  if (!el) { el = document.createElement('div'); el.id = 'update-banner'; document.body.appendChild(el) }
  el.innerHTML = `${icon('download')}<span>${u.status === 'ready' ? tr('Koprik {v} is ready. It installs when you close Koprik, or now:', { v: esc(u.version) }) : tr('Koprik {v} is out.', { v: esc(u.version) })}</span>
    <button class="btn sm primary" data-act="update-install">${u.status === 'ready' ? tr('Restart and update') : tr('Download')}</button>
    <button class="btn icon sm ghost" data-act="update-dismiss" title="${tr('Later')}">${icon('x')}</button>`
}
function onUpdate (st) {
  S.update = st
  const row = $('#update-row'); if (row) row.innerHTML = updateRowHtml()
  renderUpdateBanner()
}

// ---------- resizable panels ------------------------------------------------------

const LIST_MIN = 280
const SIDE_MIN = 340
function applySizes () {
  const app = $('#app')
  if (UI.listW) UI.listW = Math.max(LIST_MIN, UI.listW)
  if (UI.sideW) UI.sideW = Math.max(SIDE_MIN, UI.sideW)
  app.style.setProperty('--list-w', (UI.listW || 300) + 'px')
  app.style.setProperty('--side-w', (UI.sideW || 340) + 'px')
  placeResizers()
}
function placeResizers () {
  const gap = 10
  const list = $('#list').getBoundingClientRect()
  const side = $('#side').getBoundingClientRect()
  const rl = $('#rz-list'); const rs = $('#rz-side')
  if (rl) { rl.style.display = list.width ? 'block' : 'none'; rl.style.left = (list.right + gap / 2 - 4) + 'px'; rl.style.top = list.top + 'px'; rl.style.height = list.height + 'px' }
  if (rs) { rs.style.display = side.width ? 'block' : 'none'; rs.style.left = (side.left - gap / 2 - 4) + 'px'; rs.style.top = side.top + 'px'; rs.style.height = side.height + 'px' }
}
function initResizers () {
  for (const [id, which] of [['rz-list', 'list'], ['rz-side', 'side']]) {
    const el = document.createElement('div')
    el.className = 'resizer'; el.id = id; el.title = tr('Drag to resize · double-click to reset')
    document.body.appendChild(el)
    el.addEventListener('dblclick', () => { if (which === 'list') delete UI.listW; else delete UI.sideW; saveUI(); applySizes() })
    el.addEventListener('mousedown', e => {
      e.preventDefault()
      el.classList.add('active'); document.body.classList.add('resizing')
      const startX = e.clientX
      const start = which === 'list' ? (UI.listW || 300) : (UI.sideW || 340)
      const move = ev => {
        const dx = ev.clientX - startX
        // Never let a panel get so narrow its buttons are cut, and keep the chat at least 420px.
        const room = window.innerWidth - 64 - 4 * 10 - 420
        if (which === 'list') UI.listW = Math.max(LIST_MIN, Math.min(440, room - (UI.sideW || 340), start + dx))
        else UI.sideW = Math.max(SIDE_MIN, Math.min(520, room - (UI.listW || 300), start - dx))
        applySizes()
      }
      const up = () => { el.classList.remove('active'); document.body.classList.remove('resizing'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); saveUI() }
      window.addEventListener('mousemove', move)
      window.addEventListener('mouseup', up)
    })
  }
  window.addEventListener('resize', placeResizers)
  applySizes()
}

// ---------- modal ------------------------------------------------------------

function modal ({ title, body = '', fields = [], ok = 'OK', cancel = 'Cancel', danger = false, onOk, wide = false }) {
  title = tr(title); ok = ok && tr(ok); cancel = cancel && tr(cancel)
  fields = fields.map(f => ({ ...f, label: f.label && tr(f.label), placeholder: f.placeholder && tr(f.placeholder), hint: f.hint && tr(f.hint), options: f.options && f.options.map(o => ({ ...o, label: tr(o.label) })) }))
  return new Promise(resolve => {
    const root = $('#modal-root')
    const fieldHtml = f => {
      if (f.type === 'checkbox') return `<label class="check-row"><input type="checkbox" name="${f.name}" ${f.value ? 'checked' : ''}>${esc(f.label)}</label>`
      if (f.type === 'select') {
        return `<label class="field"><span>${esc(f.label)}</span><select class="select" name="${f.name}">${f.options.map(o => `<option value="${esc(o.value)}" ${String(o.value) === String(f.value ?? '') ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>${f.hint ? `<div class="hint">${esc(f.hint)}</div>` : ''}</label>`
      }
      if (f.type === 'html') return f.html
      return `<label class="field"><span>${esc(f.label)}</span>
        ${f.type === 'textarea'
          ? `<textarea name="${f.name}" placeholder="${esc(f.placeholder || '')}" spellcheck="${f.spell ? 'true' : 'false'}" style="${f.tall ? 'height:120px;font-family:inherit;font-size:13px' : ''}">${esc(f.value || '')}</textarea>`
          : `<div class="inline"><input name="${f.name}" type="${f.type || 'text'}" value="${esc(f.value ?? '')}" placeholder="${esc(f.placeholder || '')}" ${f.min != null ? `min="${f.min}" max="${f.max}" step="${f.step || 1}"` : ''} spellcheck="false">
             ${f.browse ? `<button class="btn" type="button" data-browse="${f.name}">${tr('Browse…')}</button>` : ''}</div>`}
        ${f.hint ? `<div class="hint">${esc(f.hint)}</div>` : ''}</label>`
    }
    root.innerHTML = `
      <div class="overlay"><div class="modal" role="dialog" style="${wide ? 'width:min(720px,94vw)' : ''}">
        <header>${esc(title)}</header>
        <div class="body">${body}${fields.map(fieldHtml).join('')}<div class="err-text"></div></div>
        <footer>
          ${cancel ? `<button class="btn ghost" data-m="cancel">${esc(cancel)}</button>` : ''}
          ${ok ? `<button class="btn ${danger ? 'danger' : 'primary'}" data-m="ok">${esc(ok)}</button>` : ''}
        </footer>
      </div></div>`
    const close = val => { root.innerHTML = ''; document.removeEventListener('keydown', onKey); resolve(val) }
    const submit = async () => {
      const vals = {}
      for (const f of fields) {
        if (!f.name) continue
        const el = $(`[name="${f.name}"]`, root)
        vals[f.name] = f.type === 'checkbox' ? el.checked : el.value
      }
      try { if (onOk) await onOk(vals); close(vals) } catch (e) { $('.err-text', root).textContent = cleanErr(e) }
    }
    const onKey = e => {
      if (e.key === 'Escape') close(null)
      if (e.key === 'Enter' && !(e.target.tagName === 'TEXTAREA') && ok) { e.preventDefault(); submit() }
    }
    document.addEventListener('keydown', onKey)
    root.querySelector('.overlay').addEventListener('mousedown', e => { if (e.target.classList.contains('overlay')) close(null) })
    const cb = root.querySelector('[data-m="cancel"]'); if (cb) cb.onclick = () => close(null)
    const okBtn = root.querySelector('[data-m="ok"]'); if (okBtn) okBtn.onclick = submit
    root.querySelectorAll('[data-browse]').forEach(b => {
      b.onclick = async () => { const [p] = await api.pick('downloadDir'); if (p) $(`[name="${b.dataset.browse}"]`, root).value = p }
    })
    root.querySelectorAll('[data-bg]').forEach(b => {
      b.onclick = async () => {
        if (b.dataset.bg === 'reset') UI.bg = null
        else { const [p] = await api.pick('image'); if (!p) return; UI.bg = p }
        saveUI(); applyBackground()
      }
    })
    root.querySelectorAll('[data-bgmode]').forEach(b => {
      b.onclick = async () => {
        if (b.dataset.bgmode === 'image') { const [p] = await api.pick('image'); if (!p) return; UI.bg = p }
        UI.bgMode = b.dataset.bgmode; saveUI(); applyBackground()
        $$('[data-bgmode]', root).forEach(x => x.classList.toggle('on', x === b))
      }
    })
    const sc = root.querySelector('#solid-color')
    if (sc) sc.oninput = () => { UI.solid = sc.value; UI.bgMode = 'solid'; saveUI(); applyBackground(); $$('[data-bgmode]', root).forEach(x => x.classList.toggle('on', x.dataset.bgmode === 'solid')) }
    const avBtn = root.querySelector('[data-avatar]')
    if (avBtn) {
      avBtn.onclick = async () => {
        try { const url = await api.pickAvatar(); if (url) { $('#me-av', root).innerHTML = avatar({ ...S.st.me, avatar: url }, 64) } } catch (e) { toast(cleanErr(e), 'error') }
      }
    }
    const first = root.querySelector('input:not([type=checkbox]), textarea')
    if (first) { first.focus(); first.select && first.select() }
  })
}

// ---------- dialogs -----------------------------------------------------------

async function addPaths (folderId, paths) {
  if (!paths.length) return
  const n = await run('addItems', folderId, paths)
  toast(n ? tr('Added {items}', { items: tn(n, 'item') }) : tr('Already in this folder'))
}

function newFolder (parentId = null) {
  return modal({
    title: parentId ? 'New sub-folder' : 'New folder',
    fields: [{ name: 'name', label: 'Name', placeholder: 'e.g. SH010 delivery' }],
    ok: 'Create',
    onOk: async v => {
      const id = await api.call('createFolder', v.name, parentId)
      if (parentId) S.open.add(parentId)
      S.list = 'folders'
      S.view = { mode: 'local', folderId: id }
    }
  })
}

function addContactModal () {
  return modal({
    title: 'Add contact by key',
    body: `<p style="margin:0 0 4px">${tr('For colleagues you work with often. Paste their key; they\'ll see a request, or you connect right away if they added you too.')}</p>
      <span class="label">${tr('Your key (send this to them)')}</span>
      <div class="keybox"><code>${esc(S.st.me.key)}</code><button class="btn sm" type="button" data-act="copy-key">${icon('copy')}</button></div>`,
    fields: [
      { name: 'key', label: 'Their key', type: 'textarea', placeholder: 'Paste the 52-character key' },
      { name: 'name', label: 'Name (optional)', placeholder: 'Their own name appears once connected' }
    ],
    ok: 'Add',
    onOk: async v => {
      const key = await api.call('addContact', v.key, v.name)
      S.list = 'chats'; S.view = { mode: 'chat', key }; S.chat = null
      setTimeout(() => go(S.view), 50)
    }
  })
}

function joinInviteModal () {
  return modal({
    title: 'Join with an invite code',
    body: '<p style="margin:0 0 4px">' + tr('Paste the code you were sent. It looks like {code}. You\'ll be connected and see the shared folder as soon as you are both online.', { code: '<code style="font-family:var(--mono)">koprik:abc…:xyz…</code>' }) + '</p>',
    fields: [
      { name: 'code', label: 'Invite code', type: 'textarea', placeholder: 'koprik:…' },
      { name: 'name', label: 'Name for this contact (optional)', placeholder: 'e.g. the studio name' }
    ],
    ok: 'Join',
    onOk: async v => {
      const key = await api.call('joinInvite', v.code, v.name)
      S.list = 'chats'; S.view = { mode: 'chat', key }; S.chat = null
      setTimeout(() => go(S.view), 50)
    }
  })
}

async function createInviteModal (folderId) {
  const f = localFolder(folderId)
  const res = await modal({
    title: tr('Invite to "{name}"', { name: f.name }),
    body: '<p style="margin:0 0 4px">' + tr('The person who uses this code becomes your contact and sees {only} (and its sub-folders). No key swap, no accept click.', { only: '<b>' + tr('only this folder') + '</b>' }) + '</p>',
    fields: [
      { name: 'who', label: 'Who can use the code', type: 'select', value: 'one', options: [{ value: 'one', label: 'One person (code stops working after first use)' }, { value: 'many', label: 'Anyone who has the code' }] },
      { name: 'valid', label: 'Code works for', type: 'select', value: String(7 * DAY), options: [{ value: String(DAY), label: '24 hours' }, { value: String(7 * DAY), label: '7 days' }, { value: String(30 * DAY), label: '30 days' }, { value: '', label: 'Until I delete it' }] },
      { name: 'access', label: 'Their access lasts', type: 'select', value: '', options: durations }
    ],
    ok: 'Create code'
  })
  if (!res) return
  const code = await run('createInvite', folderId, { singleUse: res.who === 'one', validFor: res.valid ? Number(res.valid) : null, access: res.access ? Number(res.access) : null })
  await modal({
    title: 'Invite code ready',
    body: `<p style="margin:0">${tr('Send this to your client. In Koprik they click {join} and paste it.', { join: `<b>${tr('Join invite')}</b>` })}</p>
      <div class="codebox">${esc(code)}</div>
      <button class="btn primary" data-act="copy" data-text="${esc(code)}">${icon('copy')}${tr('Copy code')}</button>`,
    ok: '', cancel: 'Done'
  })
}

function shareModal ({ folderId, key }) {
  // From a folder: pick a contact. From a chat: pick a folder.
  if (folderId) {
    const f = localFolder(folderId)
    const options = S.st.contacts.filter(c => !f.shares.includes(c.key)).map(c => ({ value: c.key, label: c.name || shortKey(c.key) }))
    if (!options.length) return toast('Everyone in your contacts already has this folder. Use "Create invite" for someone new.')
    return modal({
      title: `Share "${f.name}"`,
      fields: [{ name: 'key', label: 'With', type: 'select', options }, { name: 'dur', label: 'Access lasts', type: 'select', options: durations, value: '' }],
      ok: 'Share',
      onOk: v => api.call('shareFolder', folderId, v.key, v.dur ? Date.now() + Number(v.dur) : null)
    })
  }
  const c = contact(key)
  const options = S.st.library.filter(f => !f.shares.includes(key)).map(f => ({ value: f.id, label: chain(S.st.library, f.id).map(x => x.name).join(' / ') }))
  if (!options.length) return toast('No other folders to share. Drop files on the page to send new ones.')
  return modal({
    title: tr('Share a folder with {name}', { name: c.name || tr('this contact') }),
    fields: [{ name: 'folder', label: 'Folder', type: 'select', options }, { name: 'dur', label: 'Access lasts', type: 'select', options: durations, value: '' }],
    ok: 'Share',
    onOk: v => api.call('shareFolder', v.folder, key, v.dur ? Date.now() + Number(v.dur) : null)
  })
}

function editShareModal (folderId, key) {
  const f = localFolder(folderId)
  const info = (f.shareInfo || {})[key] || {}
  const c = contact(key)
  return modal({
    title: tr('{name}\'s access to "{folder}"', { name: c ? c.name || tr('Contact') : tr('Contact'), folder: f.name }),
    body: info.expires ? `<p style="margin:0">${tr('Currently ends {date}.', { date: esc(fmtDate(info.expires)) })}</p>` : `<p style="margin:0">${tr('Currently has no end date.')}</p>`,
    fields: [
      { name: 'dur', label: 'Access lasts (from now)', type: 'select', options: [{ value: 'keep', label: 'Keep as it is' }, ...durations], value: 'keep' },
      { type: 'html', html: `<button class="btn ghost danger" type="button" data-act="unshare" data-folder="${f.id}" data-key="${key}" style="margin-top:6px">${tr('Stop sharing now')}</button>` }
    ],
    ok: 'Save',
    onOk: async v => { if (v.dur !== 'keep') await api.call('setShareExpiry', folderId, key, v.dur ? Date.now() + Number(v.dur) : null) }
  })
}

function contactMenu (anchor) {
  closeMenu()
  const c = contact(S.view.key)
  const m = document.createElement('div')
  m.className = 'menu'; m.id = 'menu'
  m.innerHTML = `
    <button data-act="share-to-contact">${icon('folderPlus')}${tr('Share one of my folders')}</button>
    <button data-act="rename-contact" data-key="${c.key}">${icon('edit')}${tr('Rename')}</button>
    ${c.keyShared ? `<button data-act="copy" data-text="${esc(c.key)}">${icon('key')}${tr('Copy their key')}</button>` : `<button data-act="request-key" data-key="${c.key}">${icon('key')}${tr('Request their key')}</button>`}
    <hr>
    <button data-act="remove-contact" data-key="${c.key}">${icon('trash')}${tr('Remove contact')}</button>`
  document.body.appendChild(m)
  const r = anchor.getBoundingClientRect()
  m.style.left = Math.max(12, r.right - 260) + 'px'
  m.style.top = (r.bottom + 8) + 'px'
}

async function sendFilesTo (key, paths) {
  if (!paths || !paths.length) return
  const c = contact(key)
  const list = paths.slice(0, 8).map(p => { const n = p.split(/[\\/]/).filter(Boolean).pop(); return `<div class="file-row">${ficon(n, /\.[A-Za-z0-9]{1,8}$/.test(n) ? 'file' : 'dir')}<div class="fmid">${fileName(n, /\.[A-Za-z0-9]{1,8}$/.test(n) ? 'file' : 'dir')}</div></div>` }).join('') +
    (paths.length > 8 ? `<div class="fsub" style="padding:4px 8px">${tr('+ {n} more', { n: paths.length - 8 })}</div>` : '')
  const res = await modal({
    title: tr('Send {items} to {name}', { items: tn(paths.length, 'item'), name: c.name || tr('contact') }),
    body: `<div style="margin:4px 0 8px">${list}</div>`,
    fields: [
      { name: 'note', label: 'Caption', type: 'textarea', tall: true, spell: true, placeholder: 'Add a caption (optional)' },
      { name: 'dur', label: 'They can download it', type: 'select', options: durations.map(d => ({ ...d, label: d.value ? tr('For {time}', { time: tr(d.label) }) : tr('Any time (no end date)') })), value: '' }
    ],
    ok: 'Send'
  })
  if (!res) return
  const first = paths[0].split(/[\\/]/).filter(Boolean).pop()
  const id = await run('sendToContact', key, paths, paths.length === 1 ? first : `${first} +${paths.length - 1}`, res.note)
  if (res.dur) await run('setShareExpiry', id, key, Date.now() + Number(res.dur))
  loadChat(key, true)
}

// Find the currently viewed peer folder/item objects.
function peerCtx () {
  const v = S.view
  const tree = peerTree()
  const fid = v.sub && v.sub.folderId
  const folder = tree.find(f => f.id === fid) || null
  const vnames = chain(tree, fid).map(f => f.name)
  return { v, tree, folder, vnames }
}

async function startDownload (fn, label) {
  try {
    const id = await fn()
    if (String(id).startsWith('d:')) toast(tr('{name}: will download when they\'re back online', { name: label }))
    S.xf = await api.call('transfers')
    renderSide(); renderRail(); updateRings()
  } catch (e) { toast(cleanErr(e), 'error') }
}

// ---------- actions ----------------------------------------------------------

const actions = {
  home: () => go({ mode: 'home' }),
  'plus-menu': el => { if ($('#menu')) closeMenu(); else openPlusMenu(el) },
  'contact-menu': el => { if ($('#menu')) closeMenu(); else contactMenu(el) },
  win: el => api.win && api.win(el.dataset.a),
  'list-chats': () => { S.list = 'chats'; if (['downloads', 'settings', 'local', 'notifications', 'phone'].includes(S.view.mode)) S.view = S.lastChat && contact(S.lastChat) ? { mode: 'chat', key: S.lastChat } : { mode: 'home' }; render() },
  'list-folders': () => { S.list = 'folders'; if (['downloads', 'settings', 'notifications', 'phone'].includes(S.view.mode)) S.view = { mode: 'home' }; render() },
  'downloads-page': () => go({ mode: 'downloads' }),
  'dl-tab': el => { S.dlTab = el.dataset.tab; if (S.dlTab === 'analytics') loadStats(); renderDownloadsPage() },
  analytics: () => { S.dlTab = 'analytics'; go({ mode: 'downloads' }) },
  'copy-key': () => copy(S.st.me.key, 'Your key is copied. Send it to your contact.'),
  copy: el => copy(el.dataset.text),
  settings: () => go({ mode: 'settings' }),
  'new-folder': () => newFolder(null),
  'new-sub': () => newFolder(S.view.folderId),
  'add-contact': () => addContactModal(),
  'join-invite': () => joinInviteModal(),
  toggle: el => { const id = el.dataset.id; S.open.has(id) ? S.open.delete(id) : S.open.add(id); render() },
  'open-local': el => go({ mode: 'local', folderId: el.dataset.id }),
  'open-chat': el => { S.list = 'chats'; go({ mode: 'chat', key: el.dataset.key }) },
  'chat-back': () => go({ mode: 'chat', key: S.view.key }),
  'chat-open-in': el => go({ mode: 'chat', key: S.view.key, sub: { kind: 'in', folderId: el.dataset.id } }),
  'chat-open-out': el => go({ mode: 'chat', key: S.view.key, sub: { kind: 'out', folderId: el.dataset.id } }),
  browse: el => {
    const { folder } = peerCtx()
    const item = folder.items.find(i => i.id === el.dataset.item)
    go({ ...S.view, sub: { ...S.view.sub, item: { id: item.id, name: item.name }, path: '' } })
  },
  'browse-sub': el => go({ ...S.view, sub: { ...S.view.sub, path: el.dataset.sub } }),
  'add-files': async el => { const fid = el.dataset.folder || S.view.folderId; if (fid) addPaths(fid, await api.pick('files')) },
  'add-dirs': async el => { const fid = el.dataset.folder || S.view.folderId; if (fid) addPaths(fid, await api.pick('folders')) },
  'remove-item': el => run('removeItem', el.dataset.folder, el.dataset.id),
  'edit-note': el => {
    const f = localFolder(el.dataset.folder)
    modal({ title: tr('Note for "{name}"', { name: f.name }), body: `<p style="margin:0">${tr('Everyone who can see this folder sees the note.')}</p>`, fields: [{ name: 'note', label: 'Note', type: 'textarea', tall: true, spell: true, value: f.note }], ok: 'Save', onOk: v => api.call('setNote', f.id, v.note) })
  },
  'rename-folder': el => {
    const f = localFolder(el.dataset.folder || S.view.folderId)
    modal({ title: 'Rename folder', fields: [{ name: 'name', label: 'Name', value: f.name }], ok: 'Rename', onOk: v => api.call('renameFolder', f.id, v.name) })
  },
  'delete-folder': el => {
    const f = localFolder(el.dataset.folder || S.view.folderId)
    modal({
      title: `Delete "${f.name}"?`,
      body: tr('This removes the Koprik folder and its sub-folders. {safe} Contacts will no longer see it, and its invite codes stop working.', { safe: '<b>' + tr('Your files on disk are not touched.') + '</b>' }),
      ok: 'Delete folder', danger: true,
      onOk: async () => { await api.call('deleteFolder', f.id); S.view = { mode: 'home' } }
    })
  },
  'create-invite': el => createInviteModal(el.dataset.folder),
  'revoke-invite': el => run('revokeInvite', el.dataset.id),
  'share-folder': el => shareModal({ folderId: el.dataset.folder }),
  'share-to-contact': () => shareModal({ key: S.view.key }),
  'edit-share': el => editShareModal(el.dataset.folder, el.dataset.key),
  unshare: async el => {
    $('#modal-root').innerHTML = ''
    await run('unshareFolder', el.dataset.folder, el.dataset.key)
    if (S.view.mode === 'chat') loadChat(S.view.key, true)
  },
  accept: el => modal({
    title: 'Accept contact',
    fields: [{ name: 'name', label: 'Name (optional)', placeholder: 'Their own name is used if empty' }],
    ok: 'Accept',
    onOk: async v => { const key = await api.call('addContact', el.dataset.key, v.name); S.view = { mode: 'chat', key }; S.chat = null; setTimeout(() => go(S.view), 50) }
  }),
  dismiss: el => run('dismissRequest', el.dataset.key),
  'rename-contact': el => {
    const c = contact(el.dataset.key)
    modal({ title: 'Rename contact', fields: [{ name: 'name', label: 'Name', value: c.customName || c.name }], ok: 'Save', onOk: v => api.call('renameContact', c.key, v.name) })
  },
  'remove-contact': el => {
    const c = contact(el.dataset.key)
    modal({
      title: `Remove ${c.name || 'contact'}?`,
      body: tr('They will be disconnected and removed from all your shared folders. You can add them again later with their key.'),
      ok: 'Remove', danger: true,
      onOk: async () => { await api.call('removeContact', c.key); S.view = { mode: 'home' } }
    })
  },
  'send-files': async () => { const key = S.view.key; if (!key) return; const paths = [...await api.pick('files')]; sendFilesTo(key, paths) },
  'send-msg': () => sendMsg(),
  'dl-folder': el => {
    const { v, tree } = peerCtx()
    const f = tree.find(x => x.id === el.dataset.id)
    startDownload(() => api.call('downloadFolder', v.key, f.id), f.name)
  },
  'dl-item': el => {
    const { v, folder, vnames } = peerCtx()
    const it = folder.items.find(i => i.id === el.dataset.item)
    startDownload(() => api.call('download', v.key, { itemId: it.id, sub: '', name: it.name, kind: it.kind, size: it.size, mtime: it.mtime }, vnames), it.name)
  },
  'dl-entry': el => {
    const { v, vnames } = peerCtx()
    const e = S.ls.data.find(x => x.name === el.dataset.name)
    const subParts = (v.sub.path || '').split('/').filter(Boolean)
    startDownload(() => api.call('download', v.key, { itemId: v.sub.item.id, sub: [...subParts, e.name].join('/'), name: e.name, kind: e.kind, size: e.size, mtime: e.mtime }, [...vnames, v.sub.item.name, ...subParts]), e.name)
  },
  'toggle-seq': el => { const id = el.dataset.id; S.seqOpen.has(id) ? S.seqOpen.delete(id) : S.seqOpen.add(id); renderMain() },
  'dl-seq': el => {
    const { v, vnames } = peerCtx()
    const q = groupSequences(S.ls.data).seqs.find(x => x.id === el.dataset.id)
    const subParts = (v.sub.path || '').split('/').filter(Boolean)
    const files = q.frames.map(f => ({ sub: [...subParts, f.name].join('/'), name: f.name, size: f.size, mtime: f.mtime }))
    startDownload(() => api.call('downloadFiles', v.key, v.sub.item.id, files, [...vnames, v.sub.item.name, ...subParts], q.name), q.name)
  },
  'dl-here': () => {
    const { v, vnames } = peerCtx()
    const subParts = (v.sub.path || '').split('/').filter(Boolean)
    const name = subParts.length ? subParts[subParts.length - 1] : v.sub.item.name
    const parent = subParts.length ? [...vnames, v.sub.item.name, ...subParts.slice(0, -1)] : vnames
    startDownload(() => api.call('download', v.key, { itemId: v.sub.item.id, sub: v.sub.path || '', name, kind: 'dir' }, parent), name)
  },
  preview: el => {
    const src = el.getAttribute('src')
    if (!src) return
    modal({ title: el.dataset.name || 'Preview', body: `<img class="preview" src="${esc(src)}" alt=""><p style="margin:10px 0 0;font-size:12px;text-align:center">${tr('Small preview made on the owner\'s computer. Download for the full file.')}</p>`, ok: '', cancel: 'Close', wide: true })
  },
  reveal: el => api.reveal(el.dataset.path),
  pause: el => run('pauseGroup', el.dataset.id),
  resume: el => run('resumeGroup', el.dataset.id),
  cancel: el => run('cancelGroup', el.dataset.id),
  'clear-finished': () => run('clearFinished'),
  'side-tab': el => { S.side = el.dataset.tab; renderSide() },
  'dl-filter': el => { S.dlFilter = el.dataset.f; renderSide(); renderDownloadsBody() },
  'open-file': el => api.open ? api.open(el.dataset.path) : api.reveal(el.dataset.path),
  'msg-dl': el => {
    const key = S.view.key
    const f = peerTree().find(x => x.id === el.dataset.folder)
    if (!f) return
    startDownload(() => api.call('downloadFolder', key, f.id, f.id), f.sent && f.items.length === 1 ? f.items[0].name : f.name)
  },
  'msg-dl-item': el => {
    const key = S.view.key
    const f = peerTree().find(x => x.id === el.dataset.folder)
    const it = f && f.items.find(i => i.id === el.dataset.item)
    if (!it) return
    startDownload(() => api.call('download', key, { itemId: it.id, sub: '', name: it.name, kind: it.kind, size: it.size, mtime: it.mtime }, f.sent ? [] : [f.name], f.id + ':' + it.id), it.name)
  },
  'dl-menu': el => {
    const id = el.dataset.id
    if (el.dataset.done === '1') return run('removeGroup', id, false)
    closeMenu()
    const m = document.createElement('div')
    m.className = 'menu'; m.id = 'menu'
    m.innerHTML = `<button data-act="dl-remove" data-id="${id}" data-del="0">${icon('x')}Remove from list (keep partial data)</button>
      <button data-act="dl-remove" data-id="${id}" data-del="1">${icon('trash')}${tr('Remove and delete partial data')}</button>`
    document.body.appendChild(m)
    const r = el.getBoundingClientRect()
    m.style.left = Math.max(12, r.right - 320) + 'px'
    m.style.top = Math.min(window.innerHeight - 140, r.bottom + 6) + 'px'
  },
  'dl-remove': el => run('removeGroup', el.dataset.id, el.dataset.del === '1'),
  'msg-copy': el => { const e = S.chat.events.find(v => v.id === el.dataset.id); if (e) copy(e.text, 'Text copied') },
  'msg-edit': el => { const e = S.chat.events.find(v => v.id === el.dataset.id); if (e) startEdit(e) },
  'cancel-edit': () => cancelEdit(),
  'msg-del': async el => { await run('deleteMessage', S.view.key, el.dataset.id, el.dataset.all === '1'); loadChat(S.view.key) },
  'stop-sending': el => modal({
    title: 'Stop sending?',
    body: tr('Their download stops right away and the file disappears from their side. Files on your disk are not touched.'),
    ok: 'Stop sending', danger: true,
    onOk: async () => { await api.call('stopSending', el.dataset.key, el.dataset.folder); if (S.view.mode === 'chat') loadChat(S.view.key) }
  }),
  'request-key': async el => { await run('requestKey', el.dataset.key); toast('Request sent. You can copy their key once they agree.'); loadChat(S.view.key) },
  'key-answer': async el => { await run('answerKeyRequest', S.view.key, el.dataset.id, el.dataset.yes === '1'); loadChat(S.view.key) },
  'phone-page': () => go({ mode: 'phone' }),
  'phone-on': () => phoneCall('start'),
  'phone-off': () => phoneCall('stop'),
  'phone-files': async () => phoneAdd(await api.pick('files')),
  'phone-dirs': async () => phoneAdd(await api.pick('folders')),
  'phone-remove': el => phoneCall('removeOffer', el.dataset.id),
  'phone-clear': () => phoneCall('clearOffers'),
  'phone-answer': el => phoneCall('answerAsk', el.dataset.id, el.dataset.yes === '1'),
  'phone-forget': el => phoneCall('removeDevice', el.dataset.id),
  'notifications-page': () => go({ mode: 'notifications' }),
  'notif-open': el => { if (el.dataset.page === 'phone') go({ mode: 'phone' }); else if (el.dataset.key && contact(el.dataset.key)) { S.list = 'chats'; go({ mode: 'chat', key: el.dataset.key }) } },
  'update-check': async () => { S.update = { ...(S.update || {}), status: 'checking' }; onUpdate(S.update); try { onUpdate(await api.checkUpdate()) } catch (e) { onUpdate({ status: 'error', error: cleanErr(e) }) } },
  'update-install': async () => {
    const u = S.update || {}
    if (u.status === 'ready' && S.xf.groups.some(g => g.status === 'active') ) {
      const ok = await modal({ title: tr('Restart now?'), body: tr('Downloads pause for a moment and continue where they stopped after the restart.'), ok: tr('Restart and update') })
      if (!ok) return
    }
    api.installUpdate()
  },
  'open-link': el => api.openUrl(el.dataset.url),
  'update-dismiss': () => { S.updateDismissed = (S.update || {}).version; renderUpdateBanner() },
  'notif-clear': async () => { await run('clearNotifications'); loadNotifs() }
}

document.addEventListener('click', e => {
  // The innermost element with data-act wins (e.g. a button inside a clickable row).
  const el = e.target.closest('[data-act]')
  if (!(el && ['plus-menu', 'contact-menu', 'dl-menu'].includes(el.dataset.act)) && !e.target.closest('.menu-note')) closeMenu()
  if (!el) return
  const fn = actions[el.dataset.act]
  if (!fn) return
  e.stopPropagation()
  Promise.resolve(fn(el)).catch(() => {})
})
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu() })

// ---------- drag & drop from the OS ----------------------------------------

const droppedPaths = e => [...(e.dataTransfer.files || [])].map(f => { try { return api.pathForFile(f) } catch { return '' } }).filter(Boolean)
const hasFiles = e => [...(e.dataTransfer.types || [])].includes('Files')

document.addEventListener('dragover', e => e.preventDefault())
let dragDepth = 0
const mainEl = () => $('#main')
document.addEventListener('dragenter', e => {
  if (!hasFiles(e)) return
  if (mainEl().contains(e.target)) {
    dragDepth++
    const v = S.view
    if (['local', 'home', 'chat', 'phone'].includes(v.mode)) mainEl().classList.add('dragging')
  }
  const row = e.target.closest && e.target.closest('[data-drop],[data-dropkey]')
  $$('.row.drop,.chat-row.drop').forEach(r => r !== row && r.classList.remove('drop'))
  if (row) row.classList.add('drop')
})
document.addEventListener('dragleave', e => {
  if (mainEl().contains(e.target)) { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) mainEl().classList.remove('dragging') }
})
document.addEventListener('drop', async e => {
  e.preventDefault()
  dragDepth = 0
  mainEl().classList.remove('dragging')
  $$('.row.drop,.chat-row.drop').forEach(r => r.classList.remove('drop'))
  const paths = droppedPaths(e)
  if (!paths.length) return
  const row = e.target.closest && e.target.closest('[data-drop],[data-dropkey]')
  if (row && row.dataset.drop) return addPaths(row.dataset.drop, paths)
  if (row && row.dataset.dropkey) return sendFilesTo(row.dataset.dropkey, paths)
  if (!mainEl().contains(e.target)) return
  const v = S.view
  if (v.mode === 'chat') {
    if (v.sub && v.sub.kind === 'out') return addPaths(v.sub.folderId, paths)
    return sendFilesTo(v.key, paths)
  }
  if (v.mode === 'local') return addPaths(v.folderId, paths)
  if (v.mode === 'phone') return phoneAdd(paths)
  if (v.mode === 'home') {
    const name = paths.length === 1 ? paths[0].split(/[\\/]/).filter(Boolean).pop() : tr('Shared files')
    const id = await run('createFolder', name, null)
    S.list = 'folders'; S.view = { mode: 'local', folderId: id }
    await addPaths(id, paths)
  }
})
// In chat mode the chat's own drop overlay is used instead of the folder dropzone.
const style = document.createElement('style')
style.textContent = '#main.chatmode .dropzone { display: none !important; }'
document.head.appendChild(style)

// ---------- paste files or screenshots (Ctrl+V) into a chat ------------------------

document.addEventListener('paste', async ev => {
  const toPhone = S.view.mode === 'phone'
  if (!toPhone && (S.view.mode !== 'chat' || S.view.sub)) return
  const dt = ev.clipboardData
  if (!dt) return
  const files = [...(dt.files || [])]
  if (!files.length) return // plain text: let the text box handle it
  ev.preventDefault()
  const paths = []
  for (const f of files) {
    let p = ''
    try { p = api.pathForFile(f) } catch {}
    if (!p) {
      // Image data with no file behind it, e.g. a Snipping Tool screenshot.
      const ext = (f.type.split('/')[1] || 'png').replace('jpeg', 'jpg')
      const name = f.name && f.name !== 'image.png' ? f.name : `Screenshot.${ext}`
      try { p = await api.savePaste(name, new Uint8Array(await f.arrayBuffer())) } catch (e) { toast(cleanErr(e), 'error') }
    }
    if (p) paths.push(p)
  }
  if (!paths.length) return
  if (toPhone) phoneAdd(paths); else sendFilesTo(S.view.key, paths)
})

// ---------- background -----------------------------------------------------------

const fileUrl = p => 'file:///' + encodeURI(p.replace(/\\/g, '/').replace(/^\/+/, '')).replace(/#/g, '%23').replace(/\?/g, '%3F')
function applyBackground () {
  const bg = $('#bg')
  document.body.classList.toggle('solid', UI.bgMode === 'solid')
  document.body.style.setProperty('--solid', UI.solid || '#0e0e0e')
  if (api.setTitlebar) Promise.resolve(api.setTitlebar(UI.bgMode === 'solid' ? (UI.solid || '#0e0e0e') : '#00000000')).catch(() => {})
  if (UI.bgMode === 'solid') { bg.classList.remove('moving'); return }
  const url = UI.bgMode === 'image' && UI.bg ? fileUrl(UI.bg) : 'background.jpg'
  const img = new Image()
  img.onload = () => {
    bg.style.setProperty('--bg-image', `url("${url}")`)
    bg.style.setProperty('--bg-aspect', (img.naturalWidth / img.naturalHeight).toFixed(4))
  }
  img.onerror = () => { if (UI.bgMode === 'image') { toast('Could not load that background image', 'error'); UI.bgMode = 'sky'; saveUI(); applyBackground() } }
  img.src = url
  bg.classList.toggle('moving', !!UI.motion)
}

// ---------- boot -------------------------------------------------------------

api.on('state', () => scheduleRefresh())
let sideTimer = null
api.on('transfers', t => {
  S.xf = t
  if (!S.st) return
  renderRail()
  updateRings()
  if (!sideTimer) sideTimer = setTimeout(() => { sideTimer = null; renderSide(); renderDownloadsBody() }, 400)
})
api.on('activity', a => {
  if (S.view.mode === 'chat' && S.view.key === a.key) scheduleChat(a.key, true)
  if (S.view.mode === 'downloads' && S.dlTab === 'analytics') loadStats()
})
api.on('peer-changed', key => {
  if (S.view.mode === 'chat' && S.view.key === key) {
    scheduleChat(key, false)
    const sub = S.view.sub
    if (sub && sub.kind === 'in' && sub.item) loadLs(key, sub.item.id, sub.path || '')
  }
})
api.on('toast', n => {
  if (n.page && S.view.mode === n.page) return
  if (S.view.mode === 'chat' && S.view.key === n.key) return // already looking at it
  const c = n.key && contact(n.key)
  toast({ html: `${c ? avatar(c, 0) && '' : ''}<b>${esc(n.title)}</b>${esc(n.body)}` }, '', n.key ? () => { S.list = 'chats'; go({ mode: 'chat', key: n.key }) } : n.page ? () => go({ mode: n.page }) : null)
})
api.on('open-chat', key => { S.list = 'chats'; go({ mode: 'chat', key }) })
window.addEventListener('focus', () => { if (S.view.mode === 'chat') markReadIfNeeded(S.view.key) })
setInterval(() => { if (S.st) { renderListBody(); if (S.view.mode === 'chat' && !S.view.sub) renderChatTop() } }, 60000)

;(async () => {
  try {
    S.prefs = await api.prefs()
    setLang(S.prefs.lang)
    S.update = S.prefs.update || null
  } catch {}
  api.on('prefs', p => { S.prefs = { ...S.prefs, ...p }; if (S.view.mode === 'settings') { $('#main').dataset.page = ''; renderMain() } })
  api.on('update', onUpdate)
  if (api.platform === 'darwin') document.body.classList.add('mac')
  else document.body.classList.add('native-caption')
  api.on('notifications', loadNotifs)
  api.on('phone', loadPhone)
  api.on('phone-progress', p => { S.phoneActive = p; renderPhoneActive() })
  api.on('open-page', mode => go({ mode }))
  loadNotifs()
  for (const id of ['list', 'main', 'side']) $('#' + id).classList.add('glass')
  applyBackground()
  await refresh()
  initResizers()
  S.xf = await api.call('transfers')
  renderSide(); renderRail()
  renderUpdateBanner()
  loadPhone()
})()
