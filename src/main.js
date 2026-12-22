'use strict'
// Electron main process: hosts the engine and bridges it to the window.

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu, nativeImage, Notification, Tray } = require('electron')
const path = require('path')
const fs = require('fs')
const { Engine } = require('./engine')
const { Prefs } = require('./prefs')
const { Updater } = require('./updater')
const { PhoneServer } = require('./phone/server')
const I18N = require('./renderer/i18n.js')

// `npm run start:second` (or --profile=b) -> a second, independent identity on the same
// machine. Handy for trying a transfer between two windows.
const argProfile = (process.argv.find(a => a.startsWith('--profile=')) || '').split('=')[1]
const profile = (argProfile || process.env.KOPRIK_PROFILE || '').replace(/[^a-z0-9_-]/gi, '') || null
if (profile) {
  app.setPath('userData', path.join(app.getPath('appData'), 'Koprik-' + profile))
} else if (!app.requestSingleInstanceLock()) {
  app.quit()
}

let win = null
let engine = null
let tray = null
let prefs = null
let updater = null
let phone = null // local web page for phones on the same Wi-Fi
let appQuitting = false // true once the user really quits (tray menu, update, OS shutdown)
let tr = s => s
const startHidden = process.argv.includes('--hidden') // launched by "Start with Windows"
const ASSETS = path.join(__dirname, 'assets')
const LOGIN_NAME = 'Koprik'
// For the portable .exe, process.execPath is a temporary unpacked copy: point at the real file.
const exePath = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath

function send (channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
}

function createWindow () {
  win = new BrowserWindow({
    width: 1240,
    height: 800,
    minWidth: 900,
    minHeight: 560,
    backgroundColor: '#0e0e0e',
    title: profile ? `Koprik (${profile})` : 'Koprik',
    show: !startHidden,
    autoHideMenuBar: true,
    // Our own title bar: the background runs edge to edge.
    // Native window buttons (Windows/Linux draw their own minimize / maximize / close,
    // including Windows 11 snap layouts); our content runs under the title bar.
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 18, y: 18 } }
      : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#0e0e0e', symbolColor: '#e6e6e6', height: 44 } }),
    icon: path.join(ASSETS, process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  win.webContents.on('will-navigate', e => e.preventDefault())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.on('focus', () => win.flashFrame(false))
  // The close button hides the window; Koprik keeps running in the tray.
  win.on('close', e => {
    if (appQuitting || !tray || !prefs.data.closeToTray) return
    e.preventDefault()
    win.hide()
    if (!prefs.data.trayHintShown && Notification.isSupported()) {
      prefs.set({ trayHintShown: true })
      new Notification({ title: tr('Koprik is still running'), body: tr('Transfers keep going in the background. To quit, right-click the Koprik icon near the clock.'), icon: iconPath }).show()
    }
  })
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'))
}

function showWindow () {
  if (!win || win.isDestroyed()) { createWindow(); return }
  if (win.isMinimized()) win.restore()
  win.show(); win.focus()
}

app.on('second-instance', () => showWindow())

// ---------- tray icon ---------------------------------------------------------------

let trayInfo = ''
function trayMenu () {
  const items = [
    { label: tr('Open Koprik'), click: showWindow },
    { label: trayInfo || tr('No active transfers'), enabled: false },
    { type: 'separator' }
  ]
  if (process.platform !== 'linux') {
    items.push({ label: tr('Start with Windows'), type: 'checkbox', checked: prefs.data.startAtLogin, click: m => setStartAtLogin(m.checked) })
  }
  items.push(
    { label: tr('Keep running when closed'), type: 'checkbox', checked: prefs.data.closeToTray, click: m => { prefs.set({ closeToTray: m.checked }); send('prefs', prefs.data) } },
    { type: 'separator' },
    { label: tr('Quit Koprik'), click: () => { appQuitting = true; app.quit() } }
  )
  return Menu.buildFromTemplate(items)
}
function createTray () {
  if (tray) return
  try {
    tray = new Tray(process.platform === 'win32' ? path.join(ASSETS, 'icon.ico') : nativeImage.createFromPath(path.join(ASSETS, 'tray.png')))
  } catch { tray = null; return }
  tray.setToolTip(profile ? `Koprik (${profile})` : 'Koprik')
  tray.setContextMenu(trayMenu())
  tray.on('click', () => { if (win && win.isVisible() && win.isFocused()) win.hide(); else showWindow() })
  tray.on('double-click', showWindow)
}
let trayTimer = null
function updateTray (x) {
  if (!tray) return
  const down = x.groups.filter(g => g.status === 'active').length
  const up = x.uploads.length
  const info = down || up
    ? [down ? tr('Downloading {n}', { n: down }) : '', up ? tr('Sending {n}', { n: up }) : ''].filter(Boolean).join(' · ')
    : ''
  if (info === trayInfo) return
  trayInfo = info
  clearTimeout(trayTimer)
  trayTimer = setTimeout(() => {
    if (!tray) return
    tray.setContextMenu(trayMenu())
    tray.setToolTip('Koprik' + (trayInfo ? ' · ' + trayInfo : ''))
  }, 500)
}

// ---------- start with Windows ---------------------------------------------------------

function setStartAtLogin (on) {
  prefs.set({ startAtLogin: on })
  if (process.platform === 'linux' || !app.isPackaged || profile) { send('prefs', prefs.data); return }
  try {
    app.setLoginItemSettings({ openAtLogin: !!on, path: exePath, args: ['--hidden'], name: LOGIN_NAME, enabled: !!on })
  } catch {}
  if (tray) tray.setContextMenu(trayMenu())
  send('prefs', prefs.data)
}

function applyLang () {
  const lang = prefs.data.lang || 'en'
  tr = I18N.make(lang)
  if (engine) engine.setTranslator(tr)
  if (tray) tray.setContextMenu(trayMenu())
}


// Previews for photos and video come from the operating system (Windows
// Explorer / macOS Quick Look thumbnails). EXR is decoded by the engine itself.
async function osThumb (file, size) {
  try {
    if (process.platform === 'win32' || process.platform === 'darwin') {
      const img = await nativeImage.createThumbnailFromPath(file, { width: size, height: size })
      if (img && !img.isEmpty()) return img.toJPEG(82)
    }
    const img = nativeImage.createFromPath(file)
    if (img.isEmpty()) return null
    const s = img.getSize()
    const k = Math.min(1, size / Math.max(s.width, s.height))
    return img.resize({ width: Math.round(s.width * k), height: Math.round(s.height * k), quality: 'good' }).toJPEG(82)
  } catch { return null }
}

const iconPath = path.join(ASSETS, 'icon.png')

app.whenReady().then(async () => {
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  if (process.platform === 'win32') app.setAppUserModelId(profile ? 'org.koprik.app.' + profile : 'org.koprik.app')

  prefs = new Prefs(app.getPath('userData'))
  if (!prefs.data.lang) {
    const sys = (app.getPreferredSystemLanguages()[0] || app.getLocale() || 'en').toLowerCase()
    prefs.set({ lang: sys.startsWith('ru') ? 'ru' : sys.startsWith('uz') ? 'uz' : 'en' })
  }
  tr = I18N.make(prefs.data.lang)

  engine = new Engine({
    dataDir: path.join(app.getPath('userData'), 'data'),
    downloadDir: path.join(app.getPath('downloads'), profile ? `Koprik-${profile}` : 'Koprik'),
    osThumb
  })
  engine.setTranslator(tr)
  await engine.start()
  phone = new PhoneServer({ file: path.join(app.getPath('userData'), 'phone.json'), engine, t: () => tr })
  phone.on('changed', () => send('phone'))
  phone.on('progress', p => send('phone-progress', p))
  engine.on('state', () => send('state'))
  engine.on('transfers', t => { send('transfers', t); updateTray(t) })
  engine.on('peer-changed', key => send('peer-changed', key))
  engine.on('activity', a => send('activity', a))
  engine.on('notifications', () => send('notifications'))
  engine.on('notify', n => {
    if (win && !win.isDestroyed() && win.isFocused()) { send('toast', n); return }
    if (Notification.isSupported()) {
      const note = new Notification({ title: n.title, body: n.body, icon: iconPath, silent: false })
      note.on('click', () => {
        showWindow()
        if (n.key) send('open-chat', n.key)
        else if (n.page) send('open-page', n.page)
      })
      note.show()
    }
    if (win && !win.isDestroyed()) win.flashFrame(true)
  })

  ipcMain.handle('engine', (e, method, args) => {
    if (!Engine.API.includes(method)) throw new Error('Unknown method ' + method)
    return engine[method](...(args || []))
  })

  ipcMain.handle('phone', (e, method, args) => {
    if (!PhoneServer.API.includes(method)) throw new Error('Unknown method ' + method)
    return phone[method](...(args || []))
  })

  ipcMain.handle('pick', async (e, kind) => {
    const props = {
      files: ['openFile', 'multiSelections'],
      folders: ['openDirectory', 'multiSelections'],
      downloadDir: ['openDirectory', 'createDirectory'],
      image: ['openFile']
    }[kind]
    if (!props) return []
    const filters = kind === 'image' ? [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }] : undefined
    const res = await dialog.showOpenDialog(win, { properties: props, filters })
    return res.canceled ? [] : res.filePaths
  })

  ipcMain.handle('reveal', async (e, p) => {
    if (typeof p !== 'string' || !p) return
    try {
      const st = fs.statSync(p)
      if (st.isDirectory()) await shell.openPath(p)
      else shell.showItemInFolder(p)
    } catch {
      // Folder doesn't exist yet: open the nearest parent that does.
      let dir = path.dirname(p)
      while (dir && !fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir)
      if (dir) await shell.openPath(dir)
    }
  })

  ipcMain.handle('copy', (e, text) => clipboard.writeText(String(text)))

  // Open a downloaded file with its default app (only files inside the download folder).
  ipcMain.handle('open', async (e, p) => {
    if (typeof p !== 'string') return
    const root = path.resolve(engine.settings.data.downloadDir)
    const abs = path.resolve(p)
    const rel = path.relative(root, abs)
    if (rel.startsWith('..') || path.isAbsolute(rel)) return shell.showItemInFolder(abs)
    const err = await shell.openPath(abs)
    if (err) shell.showItemInFolder(abs)
  })

  // Profile photo: crop to a square and shrink to 160 px before storing.
  ipcMain.handle('pick-avatar', async () => {
    const res = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] })
    if (res.canceled || !res.filePaths[0]) return null
    const img = nativeImage.createFromPath(res.filePaths[0])
    if (img.isEmpty()) throw new Error('Could not read that image')
    const { width, height } = img.getSize()
    const side = Math.min(width, height)
    const sq = img.crop({ x: Math.floor((width - side) / 2), y: Math.floor((height - side) / 2), width: side, height: side })
    const small = sq.resize({ width: 160, height: 160, quality: 'best' })
    const url = 'data:image/jpeg;base64,' + small.toJPEG(85).toString('base64')
    await engine.setAvatar(url)
    return url
  })

  // Match the native caption buttons to the app background.
  ipcMain.handle('titlebar', (e, color) => {
    if (!win || process.platform === 'darwin' || typeof win.setTitleBarOverlay !== 'function') return
    if (typeof color !== 'string' || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color)) return
    try { win.setTitleBarOverlay({ color, symbolColor: '#e6e6e6', height: 44 }) } catch {}
  })

  // Ctrl+V of an image (e.g. a Snipping Tool screenshot): save it so it can be shared by reference.
  ipcMain.handle('save-paste', async (e, name, bytes) => {
    if (!(bytes instanceof Uint8Array) || bytes.length > 512 * 1024 * 1024) throw new Error('Pasted data is too large')
    const dir = path.join(app.getPath('userData'), 'pasted')
    fs.mkdirSync(dir, { recursive: true })
    const clean = String(name || 'Pasted image.png').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120) || 'Pasted image.png'
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
    const ext = path.extname(clean) || '.png'
    const file = path.join(dir, `${path.basename(clean, ext)} ${stamp}${ext}`)
    fs.writeFileSync(file, bytes)
    return file
  })

  // App preferences (language, tray, start with Windows, updates).
  ipcMain.handle('prefs', () => ({ ...prefs.data, platform: process.platform, packaged: app.isPackaged, update: updater.state }))
  ipcMain.handle('set-prefs', (e, patch) => {
    patch = patch || {}
    if ('startAtLogin' in patch) setStartAtLogin(!!patch.startAtLogin)
    const rest = { ...patch }; delete rest.startAtLogin
    prefs.set(rest)
    if ('lang' in rest) applyLang()
    if ('autoUpdate' in rest) { if (prefs.data.autoUpdate) updater.start(); else updater.stop() }
    if (tray) tray.setContextMenu(trayMenu())
    return prefs.data
  })
  ipcMain.handle('update-check', () => updater.check(true))
  ipcMain.handle('update-install', () => updater.install())
  ipcMain.handle('open-url', (e, url) => { if (/^https:\/\/(github\.com|boosty\.to)\//.test(String(url))) shell.openExternal(url) })

  ipcMain.handle('win', (e, action) => {
    if (!win) return
    if (action === 'min') win.minimize()
    else if (action === 'max') win.isMaximized() ? win.unmaximize() : win.maximize()
    else if (action === 'close') win.close()
  })

  updater = new Updater({ prefs, emit: st => send('update', st), beforeInstall: () => { appQuitting = true } })
  await phone.init()
  createWindow()
  createTray()
  // Keep the Windows "Run at startup" entry pointing at this copy of Koprik.
  if (prefs.data.startAtLogin) setStartAtLogin(true)
  updater.start()
  app.on('activate', () => showWindow())
})

let quitting = false
app.on('before-quit', async e => {
  appQuitting = true
  if (quitting || !engine) return
  e.preventDefault()
  quitting = true
  try { await phone.stop(false) } catch {}
  try { await engine.stop() } catch {}
  app.quit()
})

app.on('window-all-closed', () => { if (!tray || appQuitting) app.quit() })
