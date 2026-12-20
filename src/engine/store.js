'use strict'
// Tiny JSON file store with atomic, debounced writes.
const fs = require('fs')
const path = require('path')

class JsonStore {
  constructor (file, defaults) {
    this.file = file
    this.data = structuredClone(defaults)
    this._timer = null
    try {
      const raw = fs.readFileSync(file, 'utf8')
      this.data = Object.assign(this.data, JSON.parse(raw))
    } catch (err) {
      if (err.code !== 'ENOENT') console.error('[store] could not read', file, err.message)
    }
  }

  save () {
    if (this._timer) return
    this._timer = setTimeout(() => this.flush(), 300)
  }

  flush () {
    clearTimeout(this._timer)
    this._timer = null
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2))
    fs.renameSync(tmp, this.file)
  }
}

module.exports = JsonStore
