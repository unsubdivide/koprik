'use strict'
// Preview images. The *owner* of a file makes a small JPEG (about 20 KB) and
// sends only that, so nobody downloads a 100 MB EXR just to see what it is.
// Results are cached on disk, keyed by path + size + modified time.

const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const crypto = require('crypto')
const { Worker } = require('worker_threads')

const THUMB_EXT = new Set(['exr', 'jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'tif', 'tiff', 'mp4', 'mov', 'm4v', 'avi', 'mkv', 'webm', 'heic'])
const SIZE = 320
const MAX_PARALLEL = 2

const canThumb = name => THUMB_EXT.has(String(name).split('.').pop().toLowerCase())

// Inside an Electron build, worker files must be read from app.asar.unpacked.
const workerPath = path.join(__dirname, 'thumb-worker.mjs').replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')

function exrThumb (file, size) {
  return new Promise(resolve => {
    let done = false
    const w = new Worker(workerPath, { workerData: { file, size }, resourceLimits: { maxOldGenerationSizeMb: 2048 } })
    const finish = v => { if (!done) { done = true; resolve(v); w.terminate().catch(() => {}) } }
    const timer = setTimeout(() => finish(null), 60000)
    w.on('message', m => { clearTimeout(timer); finish(m.ok ? Buffer.from(m.jpeg) : null) })
    w.on('error', () => { clearTimeout(timer); finish(null) })
    w.on('exit', () => { clearTimeout(timer); finish(null) })
  })
}

class Thumbs {
  // osThumb(file, size) -> Promise<Buffer|null>: optional platform thumbnailer
  // (Electron supplies one for photos and video using the OS).
  constructor (cacheDir, osThumb) {
    this.cacheDir = cacheDir
    this.osThumb = osThumb
    this.running = 0
    this.queue = []
    this.inflight = new Map()
  }

  async get (file) {
    if (!canThumb(file)) return null
    let st
    try { st = await fsp.stat(file) } catch { return null }
    if (!st.isFile()) return null
    const id = crypto.createHash('sha1').update(`${file}|${st.size}|${st.mtimeMs}|${SIZE}`).digest('hex')
    const cached = path.join(this.cacheDir, id + '.jpg')
    try { return await fsp.readFile(cached) } catch {}
    if (this.inflight.has(id)) return this.inflight.get(id)
    const p = this._schedule(() => this._make(file)).then(async buf => {
      this.inflight.delete(id)
      if (buf) {
        await fsp.mkdir(this.cacheDir, { recursive: true }).catch(() => {})
        await fsp.writeFile(cached, buf).catch(() => {})
      }
      return buf
    })
    this.inflight.set(id, p)
    return p
  }

  _schedule (fn) {
    return new Promise(resolve => {
      const run = async () => {
        this.running++
        try { resolve(await fn()) } catch { resolve(null) }
        this.running--
        const next = this.queue.shift()
        if (next) next()
      }
      if (this.running < MAX_PARALLEL) run()
      else this.queue.push(run)
    })
  }

  async _make (file) {
    const ext = file.split('.').pop().toLowerCase()
    if (ext === 'exr') return exrThumb(file, SIZE)
    if (this.osThumb) return this.osThumb(file, SIZE)
    return null
  }
}

module.exports = { Thumbs, canThumb }
