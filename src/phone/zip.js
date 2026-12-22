'use strict'
// Streams files as one uncompressed ZIP. The exact size is known up front, so a
// phone shows real download progress. ZIP64 is used only where it is needed.
const fs = require('fs')
const zlib = require('zlib')

const MAX32 = 0xffffffff
const BIG = 0xfffffff0 // sizes at or above this use ZIP64 fields

function dosTime (ms) {
  const d = new Date(ms || Date.now())
  const y = Math.min(127, Math.max(0, d.getFullYear() - 1980))
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1),
    date: (y << 9) | ((d.getMonth() + 1) << 5) | d.getDate()
  }
}

// files: [{ rel, size, mtime, abs }]
class ZipPlan {
  constructor (files) {
    let offset = 0
    let central = 0
    this.entries = files.map(f => {
      const name = Buffer.from(f.rel, 'utf8')
      const big = f.size >= BIG
      const far = offset >= BIG
      const e = { ...f, nameBuf: name, big, far, offset, crc: 0 }
      offset += 30 + name.length + (big ? 20 : 0) + f.size + (big ? 24 : 16)
      e.extraLen = big || far ? 4 + (big ? 16 : 0) + (far ? 8 : 0) : 0
      central += 46 + name.length + e.extraLen
      return e
    })
    this.cdOffset = offset
    this.cdSize = central
    this.zip64 = offset >= BIG || central >= BIG || files.length >= 0xffff
    this.size = offset + central + (this.zip64 ? 56 + 20 : 0) + 22
  }

  _local (e) {
    const b = Buffer.alloc(30 + e.nameBuf.length + (e.big ? 20 : 0))
    const t = dosTime(e.mtime)
    b.writeUInt32LE(0x04034b50, 0)
    b.writeUInt16LE(e.big ? 45 : 20, 4)
    b.writeUInt16LE(0x0808, 6) // checksum follows the data; names are UTF-8
    b.writeUInt16LE(t.time, 10); b.writeUInt16LE(t.date, 12)
    b.writeUInt32LE(e.big ? MAX32 : e.size, 18)
    b.writeUInt32LE(e.big ? MAX32 : e.size, 22)
    b.writeUInt16LE(e.nameBuf.length, 26)
    b.writeUInt16LE(e.big ? 20 : 0, 28)
    e.nameBuf.copy(b, 30)
    if (e.big) {
      const x = 30 + e.nameBuf.length
      b.writeUInt16LE(1, x); b.writeUInt16LE(16, x + 2)
      b.writeBigUInt64LE(BigInt(e.size), x + 4); b.writeBigUInt64LE(BigInt(e.size), x + 12)
    }
    return b
  }

  _descriptor (e) {
    const b = Buffer.alloc(e.big ? 24 : 16)
    b.writeUInt32LE(0x08074b50, 0); b.writeUInt32LE(e.crc, 4)
    if (e.big) { b.writeBigUInt64LE(BigInt(e.size), 8); b.writeBigUInt64LE(BigInt(e.size), 16) } else { b.writeUInt32LE(e.size, 8); b.writeUInt32LE(e.size, 12) }
    return b
  }

  _central (e) {
    const b = Buffer.alloc(46 + e.nameBuf.length + e.extraLen)
    const t = dosTime(e.mtime)
    const v = e.extraLen ? 45 : 20
    b.writeUInt32LE(0x02014b50, 0)
    b.writeUInt16LE(v, 4); b.writeUInt16LE(v, 6)
    b.writeUInt16LE(0x0808, 8)
    b.writeUInt16LE(t.time, 12); b.writeUInt16LE(t.date, 14)
    b.writeUInt32LE(e.crc, 16)
    b.writeUInt32LE(e.big ? MAX32 : e.size, 20)
    b.writeUInt32LE(e.big ? MAX32 : e.size, 24)
    b.writeUInt16LE(e.nameBuf.length, 28)
    b.writeUInt16LE(e.extraLen, 30)
    b.writeUInt32LE(e.far ? MAX32 : e.offset, 42)
    e.nameBuf.copy(b, 46)
    if (e.extraLen) {
      let x = 46 + e.nameBuf.length
      b.writeUInt16LE(1, x); b.writeUInt16LE(e.extraLen - 4, x + 2); x += 4
      if (e.big) { b.writeBigUInt64LE(BigInt(e.size), x); b.writeBigUInt64LE(BigInt(e.size), x + 8); x += 16 }
      if (e.far) b.writeBigUInt64LE(BigInt(e.offset), x)
    }
    return b
  }

  _end () {
    const n = this.entries.length
    const parts = []
    if (this.zip64) {
      const z = Buffer.alloc(76)
      z.writeUInt32LE(0x06064b50, 0); z.writeBigUInt64LE(44n, 4)
      z.writeUInt16LE(45, 12); z.writeUInt16LE(45, 14)
      z.writeBigUInt64LE(BigInt(n), 24); z.writeBigUInt64LE(BigInt(n), 32)
      z.writeBigUInt64LE(BigInt(this.cdSize), 40); z.writeBigUInt64LE(BigInt(this.cdOffset), 48)
      z.writeUInt32LE(0x07064b50, 56)
      z.writeBigUInt64LE(BigInt(this.cdOffset + this.cdSize), 64); z.writeUInt32LE(1, 72)
      parts.push(z)
    }
    const b = Buffer.alloc(22)
    const count = this.zip64 ? 0xffff : n
    b.writeUInt32LE(0x06054b50, 0)
    b.writeUInt16LE(count, 8); b.writeUInt16LE(count, 10)
    b.writeUInt32LE(this.zip64 ? MAX32 : this.cdSize, 12)
    b.writeUInt32LE(this.zip64 ? MAX32 : this.cdOffset, 16)
    parts.push(b)
    return Buffer.concat(parts)
  }

  async * stream () {
    for (const e of this.entries) {
      yield this._local(e)
      let left = e.size
      if (left > 0) {
        for await (const chunk of fs.createReadStream(e.abs, { end: e.size - 1, highWaterMark: 1 << 20 })) {
          e.crc = zlib.crc32(chunk, e.crc)
          left -= chunk.length
          yield chunk
        }
      }
      // The announced size would be wrong: abort rather than deliver a broken archive.
      if (left !== 0) throw new Error('File changed while sending: ' + e.rel)
      yield this._descriptor(e)
    }
    for (const e of this.entries) yield this._central(e)
    yield this._end()
  }
}

module.exports = { ZipPlan }
