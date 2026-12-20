// Decodes one EXR in a worker thread and returns a small JPEG preview.
// Runs off the main thread so a 100 MB EXR never freezes the app.
import { parentPort, workerData } from 'node:worker_threads'
import { readFile } from 'node:fs/promises'
import { EXRLoader } from './vendor/EXRLoader.js'
import { FloatType } from 'three'
import jpeg from 'jpeg-js'

const { file, size } = workerData

// Soft highlight roll-off, then sRGB. Linear scene values -> 0..255.
function toSrgb8 (x) {
  if (!(x > 0)) return 0
  if (x > 0.8) x = 0.8 + 0.2 * (1 - Math.exp(-(x - 0.8) / 0.2))
  const s = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055
  return Math.max(0, Math.min(255, Math.round(s * 255)))
}

try {
  const buf = await readFile(file)
  const tex = new EXRLoader().setDataType(FloatType).parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
  const { width: W, height: H, data } = tex
  const scale = Math.min(1, size / Math.max(W, H))
  const w = Math.max(1, Math.round(W * scale))
  const h = Math.max(1, Math.round(H * scale))
  const out = Buffer.alloc(w * h * 4)
  // Box filter: average all source pixels that fall into each output pixel.
  for (let y = 0; y < h; y++) {
    const sy0 = Math.floor(y / h * H); const sy1 = Math.max(sy0 + 1, Math.floor((y + 1) / h * H))
    for (let x = 0; x < w; x++) {
      const sx0 = Math.floor(x / w * W); const sx1 = Math.max(sx0 + 1, Math.floor((x + 1) / w * W))
      let r = 0; let g = 0; let b = 0; let n = 0
      // Sample a sparse grid for speed on very large frames.
      const stepY = Math.max(1, Math.floor((sy1 - sy0) / 4))
      const stepX = Math.max(1, Math.floor((sx1 - sx0) / 4))
      for (let sy = sy0; sy < sy1; sy += stepY) {
        const row = (H - 1 - sy) * W // EXR rows come bottom-up
        for (let sx = sx0; sx < sx1; sx += stepX) {
          const i = (row + sx) * 4
          r += data[i]; g += data[i + 1]; b += data[i + 2]; n++
        }
      }
      const o = (y * w + x) * 4
      out[o] = toSrgb8(r / n); out[o + 1] = toSrgb8(g / n); out[o + 2] = toSrgb8(b / n); out[o + 3] = 255
    }
  }
  const jpg = jpeg.encode({ data: out, width: w, height: h }, 82).data
  parentPort.postMessage({ ok: true, jpeg: jpg, width: W, height: H })
} catch (err) {
  parentPort.postMessage({ ok: false, error: err.message })
}
