// Draws light, and writes it like other programs do. Nothing in here uses the code of the plugin.
import { deflateSync } from 'node:zlib'

export interface Light {
  width: number
  height: number
  /** Red, green and blue, in rows from top to bottom. */
  colors: Float32Array
}

/** Numbers that look random, but are the same in every run. */
function noise(seed: number): () => number {
  let step = seed
  return () => {
    // Mixes the bits of a counter, so nothing repeats.
    let value = (step++ * 0x9e3779b1) | 0
    for (const factor of [0x7feb352d, 0x5bd1e995]) value = Math.imul(value ^ (value >>> 15), factor)
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32
  }
}

/** A sky with a sun above a dark ground, with the noise of a camera. */
export function sky(width: number, sun = 20_000): Light {
  const height = width / 2
  const colors = new Float32Array(width * height * 3)
  const random = noise(1)
  const sunHeight = 0.7
  for (let y = 0, i = 0; y < height; y++) {
    const up = Math.PI / 2 - ((y + 0.5) / height) * Math.PI
    for (let x = 0; x < width; x++) {
      const around = ((x + 0.5) / width) * 2 * Math.PI - 2
      const toSun = Math.acos(
        Math.sin(up) * Math.sin(sunHeight) + Math.cos(up) * Math.cos(sunHeight) * Math.cos(around),
      )
      const glow = 2 * Math.exp(-toSun * 6) + (toSun < 0.03 ? sun : 0)
      const ground = 0.08 + 0.05 * Math.sin(x * 0.21) * Math.sin(y * 0.33)
      const color =
        up > 0 ? [0.25 + 0.4 * (1 - up), 0.45 + 0.3 * (1 - up), 0.95] : [ground * 1.3, ground, ground * 0.6]
      for (const part of color) colors[i++] = (part + glow) * (0.97 + 0.06 * random())
    }
  }
  return { width, height, colors }
}

const PROGRAM = '#?RADIANCE\n# A comment\nFORMAT=32-bit_rle_rgbe\n'

/** Writes a `.hdr` file. Many programs only use runs of at least four bytes. */
export function writeHdr({ width, height, colors }: Light, { flat = false, header = PROGRAM } = {}): Buffer {
  const parts: number[][] = []
  for (let y = 0; y < height; y++) {
    const channels: number[][] = [[], [], [], []]
    for (let x = 0; x < width; x++) {
      const color = [...colors.subarray((y * width + x) * 3, (y * width + x) * 3 + 3)]
      const exponent = Math.floor(Math.log2(Math.max(...color, 1e-30))) + 1
      const bytes = [...color.map((value) => Math.floor(value * 2 ** (8 - exponent))), exponent + 128]
      if (flat) parts.push(bytes)
      else for (const [i, byte] of bytes.entries()) channels[i]!.push(byte)
    }
    if (flat) continue
    parts.push([2, 2, width >> 8, width & 255])
    for (const bytes of channels) {
      let literals: number[] = []
      const flush = (): void => {
        for (let i = 0; i < literals.length; i += 128) {
          const some = literals.slice(i, i + 128)
          parts.push([some.length, ...some])
        }
        literals = []
      }
      for (let i = 0; i < width;) {
        let run = 1
        while (run < 127 && bytes[i + run] === bytes[i]) run++
        if (run >= 4) {
          flush()
          parts.push([128 + run, bytes[i]!])
        } else literals.push(...bytes.slice(i, i + run))
        i += run
      }
      flush()
    }
  }
  return Buffer.concat([Buffer.from(`${header}\n-Y ${height} +X ${width}\n`), Buffer.from(parts.flat())])
}

type Numbers = Float16Array | Float32Array
export interface ExrChannels {
  [name: string]: Numbers
}

/** The channels of an `.exr` file. */
export function channelsOf({ colors }: Light, Type: typeof Float16Array | typeof Float32Array): ExrChannels {
  const count = colors.length / 3
  const channel = (offset: number): Numbers => {
    const numbers = new Type(count)
    for (let i = 0; i < count; i++) numbers[i] = colors[i * 3 + offset]!
    return numbers
  }
  return { R: channel(0), G: channel(1), B: channel(2) }
}

export interface ExrSettings {
  compression?: 'none' | 'RLE' | 'ZIPS' | 'ZIP'
  /** The width and height of tiles. The file also gets smaller copies. */
  tile?: number
  /** The place of the first pixel. */
  left?: number
  top?: number
  attributes?: [name: string, type: string, data: Buffer][]
}

function runs(bytes: Uint8Array): Buffer {
  const output: number[] = []
  for (let i = 0; i < bytes.length;) {
    let run = 1
    while (run < 128 && i + run < bytes.length && bytes[i + run] === bytes[i]) run++
    if (run >= 3) output.push(run - 1, bytes[i]!)
    else output.push(256 - run, ...bytes.subarray(i, i + run))
    i += run
  }
  return Buffer.from(output)
}

/** Writes an `.exr` file as other programs do, but only with the simple compressions. */
export function writeExrLike(
  { width, height }: Pick<Light, 'width' | 'height'>,
  channels: ExrChannels,
  { compression = 'ZIP', tile, left = 0, top = 0, attributes = [] }: ExrSettings = {},
): Buffer {
  const names = Object.keys(channels).toSorted((a, b) => (a < b ? -1 : 1))
  const ints = (...values: number[]): Buffer => Buffer.from(new Int32Array(values).buffer)
  const window = ints(left, top, left + width - 1, top + height - 1)
  const list = names.flatMap((name) => [
    Buffer.from(`${name}\0`),
    ints(channels[name] instanceof Float16Array ? 1 : 2, 0, 1, 1),
  ])
  const all: [string, string, Buffer][] = [
    ['channels', 'chlist', Buffer.concat([...list, Buffer.alloc(1)])],
    ['compression', 'compression', Buffer.of(['none', 'RLE', 'ZIPS', 'ZIP'].indexOf(compression))],
    ['dataWindow', 'box2i', window],
    ['displayWindow', 'box2i', window],
    ['lineOrder', 'lineOrder', Buffer.alloc(1)],
    ['pixelAspectRatio', 'float', Buffer.from(new Float32Array([1]).buffer)],
    ['screenWindowCenter', 'v2f', Buffer.alloc(8)],
    ['screenWindowWidth', 'float', Buffer.from(new Float32Array([1]).buffer)],
    ...attributes,
  ]
  if (tile) all.push(['tiles', 'tiledesc', Buffer.concat([ints(tile, tile), Buffer.of(1)])])
  const header = Buffer.concat([
    ints(20000630),
    Buffer.of(2, tile ? 2 : 0, 0, 0),
    ...all.flatMap(([name, type, data]) => [Buffer.from(`${name}\0${type}\0`), ints(data.length), data]),
    Buffer.alloc(1),
  ])

  /** One block. `step` is how many pixels a smaller copy leaves out. */
  const block = (x: number, y: number, columns: number, rows: number, step: number): Buffer => {
    const parts: Buffer[] = []
    for (let row = 0; row < rows; row++) {
      for (const name of names) {
        const from = channels[name]!
        const Type = from instanceof Float16Array ? Float16Array : Float32Array
        const line = new Type(columns)
        for (let i = 0; i < columns; i++) line[i] = from[(y + row) * step * width + (x + i) * step]!
        parts.push(Buffer.from(line.buffer))
      }
    }
    const raw = Buffer.concat(parts)
    if (compression === 'none') return raw
    const half = (raw.length + 1) >> 1
    const split = Uint8Array.from(raw, (_, i) => raw[i < half ? i * 2 : (i - half) * 2 + 1]!)
    const differences = split.map((value, i) => (i === 0 ? value : value - split[i - 1]! + 128))
    const packed = compression === 'RLE' ? runs(differences) : deflateSync(differences)
    return packed.length < raw.length ? packed : raw
  }

  const chunks: Buffer[] = []
  const add = (place: number[], content: Buffer): void =>
    void chunks.push(Buffer.concat([ints(...place, content.length), content]))
  if (tile) {
    for (let level = 0; Math.max(width, height) >> level >= 1; level++) {
      const [w, h] = [Math.max(1, width >> level), Math.max(1, height >> level)]
      for (let y = 0; y < h; y += tile) {
        for (let x = 0; x < w; x += tile) {
          const content = block(x, y, Math.min(tile, w - x), Math.min(tile, h - y), 2 ** level)
          add([x / tile, y / tile, level, level], content)
        }
      }
    }
  } else {
    const rows = compression === 'ZIP' ? 16 : 1
    for (let y = 0; y < height; y += rows) {
      add([top + y], block(0, y, width, Math.min(rows, height - y), 1))
    }
  }
  const places = Buffer.alloc(chunks.length * 8)
  let place = header.length + places.length
  for (const [i, chunk] of chunks.entries()) {
    places.writeBigUInt64LE(BigInt(place), i * 8)
    place += chunk.length
  }
  return Buffer.concat([header, places, ...chunks])
}
