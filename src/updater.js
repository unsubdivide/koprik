'use strict'
// Updates from GitHub Releases.
// - Installed copies (the Setup .exe): electron-updater downloads the new version in the
//   background and installs it when Koprik closes, or right away on "Restart now".
// - The portable .exe can't replace itself, so it only checks GitHub and offers a link.
const { app, net, shell } = require('electron')
const pkg = require('../package.json')

// electron-builder drops "build" from the packaged package.json, so read the repo from "repository".
const REPO = (/github\.com[/:]([^/]+\/[^/.]+)/.exec((pkg.repository && pkg.repository.url) || pkg.repository || '') || [])[1] || 'unsubdivide/koprik'
const RELEASES = `https://github.com/${REPO}/releases/latest`
const SIX_HOURS = 6 * 3600 * 1000

const isPortable = !!process.env.PORTABLE_EXECUTABLE_DIR
const canAutoInstall = app.isPackaged && !isPortable && (process.platform === 'win32' || (process.platform === 'linux' && !!process.env.APPIMAGE))

function newer (a, b) { // is version a newer than b?
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0)
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map(n => parseInt(n, 10) || 0)
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0)
  return false
}

class Updater {
  constructor ({ prefs, emit, beforeInstall }) {
    this.prefs = prefs
    this.emit = emit
    this.beforeInstall = beforeInstall
    this.state = { status: 'idle', current: app.getVersion(), portable: isPortable, auto: canAutoInstall, url: RELEASES }
    this.timer = null
    this.au = null
    if (canAutoInstall) {
      try {
        this.au = require('electron-updater').autoUpdater
        this.au.autoDownload = true
        this.au.autoInstallOnAppQuit = true
        this.au.logger = null
        this.au.on('checking-for-update', () => this._set({ status: 'checking' }))
        this.au.on('update-not-available', () => this._set({ status: 'latest', checkedAt: Date.now() }))
        this.au.on('update-available', info => this._set({ status: 'downloading', version: info.version, progress: 0, notes: notesOf(info) }))
        this.au.on('download-progress', p => this._set({ status: 'downloading', progress: Math.round(p.percent || 0) }))
        this.au.on('update-downloaded', info => this._set({ status: 'ready', version: info.version, notes: notesOf(info) }))
        this.au.on('error', err => this._set({ status: 'error', error: friendly(err) }))
      } catch { this.au = null }
    }
  }

  _set (patch) {
    this.state = { ...this.state, ...patch }
    if (patch.status && patch.status !== 'error') delete this.state.error
    this.emit(this.state)
  }

  start () {
    clearInterval(this.timer)
    if (!this.prefs.data.autoUpdate) return
    setTimeout(() => this.check(false), 15000)
    this.timer = setInterval(() => this.check(false), SIX_HOURS)
  }

  stop () { clearInterval(this.timer); this.timer = null }

  async check (manual) {
    if (!app.isPackaged) { this._set({ status: manual ? 'dev' : 'idle' }); return this.state }
    if (['checking', 'downloading', 'ready'].includes(this.state.status)) return this.state
    if (this.au) {
      try { await this.au.checkForUpdates() } catch (e) { this._set({ status: 'error', error: friendly(e) }) }
      return this.state
    }
    // Portable (or a platform without self-update): ask GitHub which version is newest.
    this._set({ status: 'checking' })
    try {
      const res = await net.fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Koprik' } })
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const rel = await res.json()
      if (newer(rel.tag_name, app.getVersion())) this._set({ status: 'available', version: String(rel.tag_name).replace(/^v/, ''), url: rel.html_url || RELEASES, notes: String(rel.body || '').slice(0, 4000) })
      else this._set({ status: 'latest', checkedAt: Date.now() })
    } catch (e) {
      this._set({ status: 'error', error: friendly(e) })
    }
    return this.state
  }

  install () {
    if (this.state.status === 'ready' && this.au) {
      this.beforeInstall()
      setImmediate(() => this.au.quitAndInstall(false, true))
      return true
    }
    shell.openExternal(this.state.url || RELEASES)
    return false
  }
}

function friendly (e) {
  const m = String((e && e.message) || e || '')
  if (/\b404\b/.test(m)) return 'No releases on GitHub yet'
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|ERR_INTERNET|ERR_NAME|net::/i.test(m)) return 'No internet connection'
  return m.split('\n')[0].slice(0, 160)
}

function notesOf (info) {
  const n = info && info.releaseNotes
  if (!n) return ''
  const text = Array.isArray(n) ? n.map(x => x.note || '').join('\n') : String(n)
  return text.replace(/<[^>]+>/g, '').slice(0, 4000)
}

module.exports = { Updater, newer }
