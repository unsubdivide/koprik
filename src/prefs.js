'use strict'
// App-level preferences that the main process needs before any window opens.
const fs = require('fs')
const path = require('path')

const DEFAULTS = {
  lang: null, // null = pick from the system language on first run
  closeToTray: true, // closing the window keeps Koprik running in the tray
  startAtLogin: false,
  autoUpdate: true,
  trayHintShown: false
}

class Prefs {
  constructor (dir) {
    this.file = path.join(dir, 'prefs.json')
    let saved = {}
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch {}
    this.data = { ...DEFAULTS, ...saved }
  }

  set (patch) {
    for (const k of Object.keys(patch || {})) {
      if (!(k in DEFAULTS)) continue
      const v = patch[k]
      if (k === 'lang') { if (['en', 'ru', 'uz'].includes(v)) this.data.lang = v; continue }
      this.data[k] = !!v
    }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 2))
      fs.renameSync(this.file + '.tmp', this.file)
    } catch {}
    return this.data
  }
}

module.exports = { Prefs }
