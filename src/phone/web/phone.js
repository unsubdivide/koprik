'use strict'
/* global I18N, LU */
// The page a phone opens. Plain browser code, no app needed.
;(() => {
  const app = document.getElementById('app')
  const picker = document.getElementById('picker')
  const store = { get: k => { try { return localStorage.getItem(k) } catch { return null } }, set: (k, v) => { try { localStorage.setItem(k, v) } catch {} } }
  const guess = (navigator.language || 'en').slice(0, 2).toLowerCase()
  let lang = store.get('koprik.lang') || (I18N.LANGS.includes(guess) ? guess : 'en')
  let tr = I18N.make(lang)
  const err = m => I18N.err(tr, m)
  document.documentElement.lang = lang

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  const icon = n => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${LU[n] || ''}</svg>`
  const bytes = n => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++ } return (i && n < 100 ? n.toFixed(1) : Math.round(n)) + ' ' + u[i] }
  const ext = n => { const m = /\.([a-z0-9]{1,8})$/i.exec(n); return m ? m[1].toLowerCase() : '' }
  const IMG = /^(jpe?g|png|gif|webp|avif|bmp|heic)$/; const VID = /^(mp4|m4v|mov|webm)$/; const AUD = /^(mp3|m4a|wav|ogg|flac)$/
  const PREVIEW = /^(jpe?g|png|gif|webp|bmp|heic|tiff?|exr|mp4|m4v|mov|avi|mkv|webm)$/
  const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
  const phoneName = () => /iPhone/.test(navigator.userAgent) ? 'iPhone' : iOS ? 'iPad' : (/Android[^;]*;\s*(?:[a-z]{2}-[a-z]{2};\s*)?([^;)]{3,40}?)(?:\s+Build|[;)])/.exec(navigator.userAgent) || [])[1] || (/Android/.test(navigator.userAgent) ? 'Android' : 'Browser')
  const q = o => new URLSearchParams(Object.entries(o).filter(([, v]) => v)).toString()

  let screen = 'wait' // wait | connect | asking | main | off
  let data = null
  let path = [] // where we are: [{ name, folder }] or [{ name, src, sub }]
  let entries = null
  let number = ''
  let note = ''
  let online = true
  let events = null
  const ups = []

  async function api (url, opts) {
    const r = await fetch(url, opts)
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { const e = new Error(j.error || 'Something went wrong'); e.status = r.status; throw e }
    return j
  }
  const post = (url, body) => api(url, { method: 'POST', body: JSON.stringify(body) })

  function toast (m) {
    document.querySelector('.toast')?.remove()
    const d = document.createElement('div')
    d.className = 'toast'; d.setAttribute('role', 'status'); d.textContent = m
    document.body.appendChild(d)
    setTimeout(() => d.remove(), 3500)
  }

  // ---------- connecting ---------------------------------------------------------

  async function boot () {
    const code = location.hash.slice(1)
    if (code) history.replaceState(null, '', location.pathname) // the code works once: don't leave it in the address
    try { await load(); return } catch (e) { if (e.status !== 401) { screen = 'off'; return render() } }
    if (code) {
      try { await post('/api/pair', { code, name: phoneName() }); await load(); return } catch (e) { note = err(e.message) }
    }
    screen = 'connect'; render()
  }

  async function ask () {
    try {
      const a = await post('/api/ask', { name: phoneName() })
      number = a.number; screen = 'asking'; note = ''; render()
      for (;;) {
        await new Promise(resolve => setTimeout(resolve, 1200))
        if (screen !== 'asking') return
        let s
        try { s = await api('/api/ask?id=' + encodeURIComponent(a.id)) } catch { continue }
        if (s.state === 'wait') continue
        if (s.state === 'ok') return load()
        note = s.state === 'no' ? tr('The computer declined the request.') : tr('No answer from the computer. Try again.')
        screen = 'connect'; return render()
      }
    } catch (e) { note = err(e.message); render() }
  }

  async function load () {
    data = await api('/api/state')
    screen = 'main'; online = true
    if (!events) {
      events = new EventSource('/api/events')
      events.addEventListener('changed', () => refresh())
      events.onopen = () => { if (!online) { online = true; refresh() } }
      events.onerror = () => { online = false; render(); refresh() }
    }
    render()
  }

  let refreshing = null
  function refresh () {
    refreshing = refreshing || (async () => {
      try { data = await api('/api/state'); online = true; await enter(false) } catch (e) {
        if (e.status === 401) { events?.close(); events = null; path = []; entries = null; screen = 'connect'; note = tr('This phone was disconnected.') } else online = false
        render()
      } finally { refreshing = null }
    })()
    return refreshing
  }

  // ---------- browsing --------------------------------------------------------------

  const here = () => path[path.length - 1]
  function go (step) { path = [...path, step]; history.pushState({ path }, ''); entries = null; render(); scrollTo(0, 0); enter(true) }
  window.addEventListener('popstate', e => {
    if (document.querySelector('.view')) closeView()
    path = (e.state && e.state.path) || []; entries = null; render(); enter(true)
  })

  async function enter (loud) {
    const h = here()
    if (h && h.src) {
      try {
        const list = await api('/api/ls?' + q({ src: h.src, sub: h.sub }))
        if (here() !== h) return
        entries = list.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'dir' ? -1 : 1) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
      } catch (e) {
        if (here() !== h) return
        entries = []
        if (loud) toast(err(e.message))
      }
    }
    render()
  }

  const fileUrl = (e, view) => '/api/file?' + q({ src: e.src, sub: e.sub, view: view ? 1 : '' })
  let shown = []
  function row (e) {
    const i = shown.push(e) - 1
    const x = ext(e.name)
    if (e.kind === 'dir' || e.folder) {
      return `<div class="row"><button class="main" data-do="open" data-i="${i}"><span class="ic">${icon('folder')}</span><span class="txt"><span class="nm">${esc(e.name)}</span><small>${e.folder ? tr.n(e.count, 'item') : tr('Folder')}</small></span></button></div>`
    }
    const can = IMG.test(x) || VID.test(x) || AUD.test(x) || x === 'pdf'
    const inner = `<span class="ic">${esc(x.slice(0, 4).toUpperCase() || 'FILE')}${PREVIEW.test(x) ? `<img loading="lazy" alt="" src="/api/thumb?${esc(q({ src: e.src, sub: e.sub }))}">` : ''}</span><span class="txt"><span class="nm">${esc(e.name)}</span><small>${bytes(e.size)}</small></span>`
    return `<div class="row">${can ? `<button class="main" data-do="view" data-i="${i}">${inner}</button>` : `<div class="main">${inner}</div>`}
      <a class="rb" href="${esc(fileUrl(e))}" download aria-label="${esc(tr('Download'))} ${esc(e.name)}">${icon('download')}</a></div>`
  }

  function listing () {
    const h = here()
    const zip = (src, sub) => `<a class="btn wide" style="margin-top:12px" href="/api/zip?${esc(q({ src, sub }))}" download>${icon('download')}${tr('Download all as ZIP')}</a>`
    const folderRow = f => ({ folder: f.id, name: f.name, count: f.items.length + data.folders.filter(c => c.parentId === f.id).length })
    if (!h) {
      const tops = data.folders.filter(f => !f.parentId)
      return `<h2>${tr('From the computer')}</h2>
        <div class="card">${data.offers.map(row).join('') || `<div class="empty">${tr('Nothing here yet. On the computer, open the Phone page in Koprik and drop files there.')}</div>`}</div>
        ${data.offers.length > 1 || data.offers.some(o => o.kind === 'dir') ? zip('all') : ''}
        ${tops.length ? `<h2>${tr('Koprik folders')}</h2><div class="card">${tops.map(f => row(folderRow(f))).join('')}</div>` : ''}`
    }
    let list; let z = ''
    if (h.folder) {
      const f = data.folders.find(x => x.id === h.folder)
      list = f ? [...data.folders.filter(c => c.parentId === f.id).map(folderRow), ...f.items] : []
      z = zip('f:' + h.folder)
    } else { list = entries; z = zip(h.src, h.sub) }
    return `<div class="crumb"><button class="rb" data-do="back" aria-label="${esc(tr('Back'))}">${icon('arrowLeft')}</button><b>${esc(h.name)}</b></div>
      <div class="card">${!list ? `<div class="empty">${tr('Loading…')}</div>` : list.map(row).join('') || `<div class="empty">${tr('This folder is empty.')}</div>`}</div>${list && list.length ? z : ''}`
  }

  function openView (e) {
    const x = ext(e.name)
    if (x === 'pdf') { location.href = fileUrl(e, true); return }
    history.pushState({ path }, '')
    const src = esc(fileUrl(e, true))
    const v = document.createElement('div')
    v.className = 'view'; v.setAttribute('role', 'dialog')
    v.innerHTML = `<div class="vtop"><button class="rb" data-do="back" aria-label="${esc(tr('Close'))}">${icon('x')}</button><span>${esc(e.name)}</span><a class="rb" href="${esc(fileUrl(e))}" download aria-label="${esc(tr('Download'))}">${icon('download')}</a></div>
      <div class="stage">${IMG.test(x) ? `<img src="${src}" alt="${esc(e.name)}">` : VID.test(x) ? `<video src="${src}" controls playsinline autoplay></video>` : `<audio src="${src}" controls autoplay></audio>`}</div>
      ${iOS && IMG.test(x) ? `<p class="hint">${tr('To save to Photos, hold your finger on the picture.')}</p>` : ''}`
    v.querySelector('img,video,audio').addEventListener('error', () => { v.querySelector('.stage').innerHTML = `<p class="hint">${tr('This phone cannot show this file. You can still download it.')}</p>` })
    document.body.appendChild(v)
    document.body.style.overflow = 'hidden'
  }
  function closeView () { document.querySelector('.view')?.remove(); document.body.style.overflow = '' }

  // ---------- sending -----------------------------------------------------------------

  const newId = () => [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(16).padStart(2, '0')).join('')
  picker.addEventListener('change', () => {
    for (const f of picker.files) ups.push({ id: newId(), file: f, name: f.name, size: f.size, sent: 0, state: 'queue' })
    picker.value = ''
    render(); pump()
  })

  const put = (u, offset) => new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    u.xhr = x
    x.open('PUT', '/api/upload?' + q({ id: u.id }) + '&offset=' + offset)
    let last = 0
    x.upload.onprogress = e => {
      u.sent = Math.min(u.size, offset + e.loaded)
      const now = Date.now()
      if (now - last > 200) { last = now; paint(u) }
    }
    x.onload = () => {
      let j = {}
      try { j = JSON.parse(x.responseText) } catch {}
      if (x.status === 200) return resolve(j)
      const e = new Error(j.error || 'Something went wrong'); e.status = x.status; reject(e)
    }
    x.onerror = x.onabort = () => reject(new Error('Upload interrupted'))
    x.send(offset ? u.file.slice(offset) : u.file)
  })

  let pumping = false
  async function pump () {
    if (pumping) return
    pumping = true
    let u
    while ((u = ups.find(x => x.state === 'queue'))) {
      u.state = 'send'; render()
      for (let tries = 0; u.state === 'send';) {
        const before = u.sent
        try {
          const s = await post('/api/upload', { id: u.id, name: u.name, size: u.size, mtime: u.file.lastModified })
          u.sent = s.offset; u.wait = false
          const r = s.done ? s : await put(u, s.offset)
          if (r.done) { u.sent = u.size; u.state = 'done' }
        } catch (e) {
          if (u.state !== 'send') break
          if ([401, 403, 413, 429, 507].includes(e.status)) { u.state = 'bad'; u.error = err(e.message); break }
          tries = u.sent > before ? 1 : tries + 1
          if (tries > 60) { u.state = 'bad'; u.error = err(e.message); break }
          u.wait = true; paint(u)
          await new Promise(resolve => setTimeout(resolve, Math.min(5000, 700 * tries)))
        }
      }
      u.xhr = null
      if (u.state === 'done') u.file = null
      render()
    }
    pumping = false
  }
  window.addEventListener('beforeunload', e => { if (ups.some(u => u.state === 'send' || u.state === 'queue')) e.preventDefault() })

  const upText = u => u.state === 'done' ? '✓ ' + tr('On the computer') : u.state === 'bad' ? u.error : u.state === 'queue' ? tr('Queued') : u.wait ? tr('Connection lost, trying again…') : `${bytes(u.sent)} / ${bytes(u.size)}`
  function upRow (u) {
    return `<div class="row" data-up="${u.id}"><div class="main"><span class="ic">${icon(u.state === 'done' ? 'check' : 'upload')}</span><span class="txt"><span class="nm">${esc(u.name)}</span><small class="${u.state === 'bad' ? 'bad' : ''}">${esc(upText(u))}</small>${u.state === 'send' ? `<div class="bar"><i style="width:${u.size ? u.sent / u.size * 100 : 0}%"></i></div>` : ''}</span></div>
      ${u.state === 'bad' && u.file ? `<button class="rb" data-do="retry" data-id="${u.id}" aria-label="${esc(tr('Retry'))}">${icon('refresh')}</button>` : ''}
      <button class="rb" data-do="drop" data-id="${u.id}" aria-label="${esc(u.state === 'send' || u.state === 'queue' ? tr('Cancel') : tr('Remove'))}">${icon('x')}</button></div>`
  }
  function paint (u) {
    const el = document.querySelector(`[data-up="${u.id}"]`)
    if (!el) return
    el.querySelector('small').textContent = upText(u)
    const b = el.querySelector('.bar i'); if (b) b.style.width = (u.size ? u.sent / u.size * 100 : 0) + '%'
  }

  // ---------- drawing --------------------------------------------------------------------

  const langs = () => `<select id="lang" aria-label="${esc(tr('Language'))}">${I18N.LANGS.map(l => `<option value="${l}" ${l === lang ? 'selected' : ''}>${l.toUpperCase()}</option>`).join('')}</select>`
  const mid = html => `<div class="top"><div></div>${langs()}</div><div class="mid"><img src="/icon.png" alt="">${html}</div>`

  function render () {
    shown = []
    if (screen === 'wait') app.innerHTML = ''
    else if (screen === 'off') app.innerHTML = mid(`<h1>${tr('The computer is not answering')}</h1><p>${tr('Check that Koprik is running and that the phone is on the same Wi-Fi.')}</p><button class="btn pri" data-do="reload">${tr('Retry')}</button>`)
    else if (screen === 'connect') app.innerHTML = mid(`<h1>${tr('Connect to this computer')}</h1><p>${note ? esc(note) : tr('Scan the QR code on the Phone page in Koprik, or ask the computer to let you in.')}</p><button class="btn pri" data-do="ask">${tr('Ask to connect')}</button>`)
    else if (screen === 'asking') app.innerHTML = mid(`<h1>${tr('Press Allow on the computer')}</h1><p>${tr('Check that it shows the same number:')}</p><div class="num">${esc(number)}</div><button class="btn" data-do="cancel-ask">${tr('Cancel')}</button>`)
    else {
      const busy = ups.some(u => u.state === 'send' || u.state === 'queue')
      app.innerHTML = `<div class="top ${online ? '' : 'off'}"><img src="/icon.png" alt=""><div><b>${esc(data.name)}</b><small>${online ? tr('Connected') : tr('Connection lost, trying again…')}</small></div>${langs()}</div>
        ${ups.length ? `<h2>${tr('To the computer')}</h2><div class="card">${ups.map(upRow).join('')}</div>${busy ? `<p class="hint">${tr('Keep this page open and the screen on until everything is sent.')}</p>` : ''}` : ''}
        ${listing()}
        <div class="dock"><button class="btn pri wide" data-do="pick">${icon('upload')}${tr('Send files to the computer')}</button></div>`
      for (const im of app.querySelectorAll('.ic img')) im.addEventListener('error', () => im.remove())
    }
  }

  document.addEventListener('change', e => {
    if (e.target.id !== 'lang') return
    lang = e.target.value; store.set('koprik.lang', lang); tr = I18N.make(lang); document.documentElement.lang = lang
    render()
  })
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-do]')
    if (!el) return
    const item = shown[el.dataset.i]
    const u = ups.find(x => x.id === el.dataset.id)
    switch (el.dataset.do) {
      case 'ask': ask(); break
      case 'cancel-ask': screen = 'connect'; note = ''; render(); break
      case 'reload': location.reload(); break
      case 'pick': picker.click(); break
      case 'back': history.back(); break
      case 'open': go(item.folder ? { name: item.name, folder: item.folder } : { name: item.name, src: item.src, sub: item.sub || '' }); break
      case 'view': openView(item); break
      case 'retry': u.state = 'queue'; u.error = ''; render(); pump(); break
      case 'drop': ups.splice(ups.indexOf(u), 1); u.state = 'gone'; if (u.xhr) u.xhr.abort(); render(); break
    }
  })
  document.addEventListener('visibilitychange', () => { if (!document.hidden && screen === 'main') refresh() })
  history.replaceState({ path: [] }, '', location.href)
  boot()
})()
