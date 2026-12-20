// Writes a 4K test EXR (ZIP compressed) to the given path.
import { DataTexture, FloatType, RGBAFormat } from 'three'
import { EXRExporter, ZIP_COMPRESSION } from 'three/examples/jsm/exporters/EXRExporter.js'
import { writeFileSync } from 'node:fs'
const W = Number(process.argv[3]) || 4096; const H = Number(process.argv[4]) || 2160; const ph = Number(process.argv[5]) || 0
const d = new Float32Array(W * H * 4)
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = ((H - 1 - y) * W + x) * 4
    const top = 1 - y / H
    const sun = Math.hypot(x - W * (0.3 + ph * 0.4), y - H * 0.45) < H * 0.14 ? 4 : 0
    d[i] = (x / W * 1.4 + ph * 0.6) * top + sun; d[i + 1] = (0.35 + ph * 0.3) * top + sun * 0.8; d[i + 2] = (1 - x / W) * top * (1 - ph * 0.5) + sun * 0.5; d[i + 3] = 1
  }
}
const out = await new EXRExporter().parse(new DataTexture(d, W, H, RGBAFormat, FloatType), { type: FloatType, compression: ZIP_COMPRESSION })
writeFileSync(process.argv[2], Buffer.from(out))
