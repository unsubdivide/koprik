'use strict'
// Wire format over the encrypted Hyperswarm stream.
//
//   frame = [u32 length][u8 type][body]
//   type 0 = JSON control message
//   type 1 = file data: [u32 requestId][bytes]
//
// The decoder accepts arbitrary chunking, so large frames can be split
// across several socket writes.

const TYPE_JSON = 0
const TYPE_DATA = 1
const MAX_FRAME = 64 * 1024 * 1024 // 64 MB hard cap on a single frame
const MAX_WRITE = 1024 * 1024 // never hand more than 1 MB to the socket at once

function encodeJson (obj) {
  const body = Buffer.from(JSON.stringify(obj))
  const buf = Buffer.allocUnsafe(5 + body.length)
  buf.writeUInt32BE(1 + body.length, 0)
  buf[4] = TYPE_JSON
  body.copy(buf, 5)
  return buf
}

function encodeData (reqId, chunk) {
  const buf = Buffer.allocUnsafe(9 + chunk.length)
  buf.writeUInt32BE(5 + chunk.length, 0)
  buf[4] = TYPE_DATA
  buf.writeUInt32BE(reqId, 5)
  chunk.copy(buf, 9)
  return buf
}

class Decoder {
  constructor (onJson, onData, onError) {
    this.onJson = onJson
    this.onData = onData
    this.onError = onError
    this.chunks = []
    this.length = 0
  }

  push (chunk) {
    this.chunks.push(chunk)
    this.length += chunk.length
    while (this.length >= 4) {
      const head = this._peek(4)
      const len = head.readUInt32BE(0)
      if (len < 1 || len > MAX_FRAME) return this.onError(new Error('Bad frame length ' + len))
      if (this.length < 4 + len) return
      const frame = this._take(4 + len)
      const type = frame[4]
      if (type === TYPE_JSON) {
        let msg
        try { msg = JSON.parse(frame.subarray(5).toString()) } catch (e) { return this.onError(e) }
        this.onJson(msg)
      } else if (type === TYPE_DATA) {
        this.onData(frame.readUInt32BE(5), frame.subarray(9))
      } else {
        return this.onError(new Error('Unknown frame type ' + type))
      }
    }
  }

  _peek (n) {
    if (this.chunks[0].length >= n) return this.chunks[0]
    const joined = Buffer.concat(this.chunks)
    this.chunks = [joined]
    return joined
  }

  _take (n) {
    if (this.chunks[0].length < n) this.chunks = [Buffer.concat(this.chunks)]
    const first = this.chunks[0]
    const out = first.subarray(0, n)
    if (first.length === n) this.chunks.shift()
    else this.chunks[0] = first.subarray(n)
    this.length -= n
    return out
  }
}

// Write a (possibly large) buffer in socket-friendly slices.
// Returns false if the socket asked us to slow down.
function writeSliced (socket, buf) {
  if (buf.length <= MAX_WRITE) return socket.write(buf)
  let ok = true
  for (let i = 0; i < buf.length; i += MAX_WRITE) {
    ok = socket.write(buf.subarray(i, i + MAX_WRITE))
  }
  return ok
}

module.exports = { encodeJson, encodeData, Decoder, writeSliced }
