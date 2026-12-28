import { deflateSync, inflateSync } from 'node:zlib'
import { compressPiz, decompressPiz, type Plane } from './piz.ts'
import { Unsupported, type Size } from './pixels.ts'

export interface ExrChannel {
  name: string
  /** The bits of all numbers in rows from top to bottom: half floats, or floats with 32 bits. */
  bits: Uint16Array | Uint32Array
}

export interface ExrAttribute {
  name: string
  type: string
  data: Uint8Array
}

/** An `.exr` file with one picture. */
export interface ExrImage extends Size {
  /** Everything from the header that does not say how the pixels are stored. */
  attributes: ExrAttribute[]
  /** The channels that engines show, in the order of their names. */
  channels: ExrChannel[]
  /** The names of all other channels. */
  others: string[]
  compression: ExrCompression
}

export type ExrCompression = (typeof COMPRESSIONS)[number]

const MAGIC = 20000630
const VERSION = 2
/** Flags in the second byte of the version. */
const [TILED, LONG_NAMES, DEEP, PARTS] = [2, 4, 8, 16]
const COMPRESSIONS = ['none', 'RLE', 'ZIPS', 'ZIP', 'PIZ', 'PXR24', 'B44', 'B44A', 'DWAA', 'DWAB'] as const
/** The rows in one block of each compression that the plugin reads. */
const ROWS: Partial<Record<ExrCompression, number>> = { none: 1, RLE: 1, ZIPS: 1, ZIP: 16, PIZ: 32 }
const [UINT, HALF, FLOAT] = [0, 1, 2]
/** Level 9 only saves 1% more, and needs five times as long. */
const LEVEL = 6
const SHOWN = new Set(['R', 'G', 'B', 'A', 'Y', 'RY', 'BY'])
/** Attributes that `writeExr` writes itself, or that a file with rows does not have. */
const STORAGE = new Set(['channels', 'compression', 'lineOrder', 'tiles', 'chunkCount', 'preview', 'type'])

const broken = (): Error => new Error('its data is broken')

interface StoredChannel {
  name: string
  type: number
  bytes: number
}

/** ZIP and RLE store the first bytes of all numbers before the second ones, and only differences. */
function filter(raw: Uint8Array): Uint8Array {
  const output = new Uint8Array(raw.length)
  const half = (raw.length + 1) >> 1
  for (let i = 0; i < raw.length; i++) output[(i & 1 ? half : 0) + (i >> 1)] = raw[i]!
  for (let i = output.length - 1; i > 0; i--) output[i] = output[i]! - output[i - 1]! + 128
  return output
}

function unfilter(data: Uint8Array): Uint8Array {
  const output = new Uint8Array(data.length)
  const half = (data.length + 1) >> 1
  for (let i = 1; i < data.length; i++) data[i] = data[i - 1]! + data[i]! - 128
  for (let i = 0; i < output.length; i++) output[i] = data[(i & 1 ? half : 0) + (i >> 1)]!
  return output
}

function decodeRuns(input: Uint8Array, size: number): Uint8Array {
  const output = new Uint8Array(size)
  let written = 0
  for (let at = 0; at < input.length;) {
    const code = (input[at++]! << 24) >> 24
    const length = code < 0 ? -code : code + 1
    if (written + length > size || at + (code < 0 ? length : 1) > input.length) throw broken()
    if (code < 0) output.set(input.subarray(at, at + length), written)
    else output.fill(input[at]!, written, written + length)
    at += code < 0 ? length : 1
    written += length
  }
  if (written !== size) throw broken()
  return output
}

/** Opens a block, and calls `visit` with each row of each channel. */
function openBlock(
  input: Buffer,
  compression: ExrCompression,
  { width, height }: Size,
  channels: StoredChannel[],
  visit: (channel: number, row: number, bytes: Uint8Array) => void,
): void {
  const rowBytes = channels.reduce((sum, { bytes }) => sum + bytes * width, 0)
  const size = rowBytes * height
  let raw: Uint8Array = input
  // A block that did not get smaller is not compressed.
  if (input.length < size && compression === 'PIZ') {
    const planes = channels.map(({ bytes }): Plane => ({ width, height, words: bytes / 2 }))
    const data = new Uint8Array(decompressPiz(input, planes).buffer)
    let start = 0
    for (const [index, { bytes }] of channels.entries()) {
      for (let row = 0; row < height; row++, start += bytes * width) {
        visit(index, row, data.subarray(start, start + bytes * width))
      }
    }
    return
  }
  if (input.length < size) {
    if (compression === 'none') throw broken()
    raw = unfilter(compression === 'RLE' ? decodeRuns(input, size) : new Uint8Array(inflateSync(input)))
  }
  if (raw.length !== size) throw broken()
  let start = 0
  for (let row = 0; row < height; row++) {
    for (const [index, { bytes }] of channels.entries()) {
      visit(index, row, raw.subarray(start, start + bytes * width))
      start += bytes * width
    }
  }
}

export function readExr(file: Uint8Array): ExrImage {
  const input = Buffer.from(file.buffer, file.byteOffset, file.byteLength)
  if (input.length < 8 || input.readUInt32LE(0) !== MAGIC) throw new Unsupported('it is not an OpenEXR file')
  const flags = input[5]!
  if (input[4] !== VERSION || flags & ~(TILED | LONG_NAMES | DEEP | PARTS)) {
    throw new Unsupported('it uses a newer version of OpenEXR')
  }
  if (flags & DEEP) throw new Unsupported('it has several values for each pixel')
  if (flags & PARTS) throw new Unsupported('it has several parts')

  let at = 8
  const text = (): string => {
    const end = input.indexOf(0, at)
    if (end < 0) throw broken()
    const value = input.toString('latin1', at, end)
    at = end + 1
    return value
  }
  const all = new Map<string, ExrAttribute & { data: Buffer }>()
  for (let name = text(); name; name = text()) {
    const type = text()
    const length = input.readUInt32LE(at)
    at += 4 + length
    all.set(name, { name, type, data: input.subarray(at - length, at) })
  }
  const attribute = (name: string): Buffer => {
    const found = all.get(name)
    if (!found) throw broken()
    return found.data
  }
  const compression = COMPRESSIONS[attribute('compression')[0]!]
  const blockRows = compression && ROWS[compression]
  if (!blockRows) {
    throw new Unsupported(
      `its compression ${compression ? `is ${compression}` : 'is not known'}, and the plugin only reads ZIP, PIZ, RLE and files without compression`,
    )
  }
  const channelData = attribute('channels')
  const stored: StoredChannel[] = []
  for (let i = 0; channelData[i]; i += 16) {
    const end = channelData.indexOf(0, i)
    const name = channelData.toString('latin1', i, end)
    i = end + 1
    const type = channelData.readInt32LE(i)
    if (channelData.readInt32LE(i + 8) !== 1 || channelData.readInt32LE(i + 12) !== 1) {
      throw new Unsupported('some of its channels have fewer pixels')
    }
    if (stored.some((other) => other.name === name)) throw broken()
    stored.push({ name, type, bytes: type === HALF ? 2 : 4 })
  }
  const shown = stored.filter(({ name }) => SHOWN.has(name))
  const type = shown[0]?.type
  if (type === undefined) throw new Unsupported('it has no channels that engines show')
  if (type === UINT || type > FLOAT || shown.some((channel) => channel.type !== type)) {
    throw new Unsupported('its channels have types that engines do not read')
  }

  const window = attribute('dataWindow')
  const [left, top] = [window.readInt32LE(0), window.readInt32LE(4)]
  const width = window.readInt32LE(8) - left + 1
  const height = window.readInt32LE(12) - top + 1
  if (width < 1 || height < 1) throw broken()
  const count = width * height
  if (count > input.length * 1024) throw broken()
  const channels = shown.map(({ name }): ExrChannel => {
    return { name, bits: type === HALF ? new Uint16Array(count) : new Uint32Array(count) }
  })
  const targets = stored.map(({ name }) => {
    const bits = channels.find((channel) => channel.name === name)?.bits
    return bits && new Uint8Array(bits.buffer)
  })
  const open = (block: Buffer, x: number, y: number, size: Size): void =>
    openBlock(block, compression, size, stored, (channel, row, bytes) => {
      targets[channel]?.set(bytes, ((y + row) * width + x) * (bytes.length / size.width))
    })

  /** Follows the list with the places of all blocks, which is at the end of the header. */
  const eachBlock = (blocks: number, visit: (start: number) => void): void => {
    for (let i = 0; i < blocks; i++) visit(Number(input.readBigUInt64LE(at + i * 8)))
  }
  const content = (start: number): Buffer => {
    const length = input.readUInt32LE(start)
    if (start + 4 + length > input.length) throw broken()
    return input.subarray(start + 4, start + 4 + length)
  }
  if (flags & TILED) {
    const tiles = attribute('tiles')
    const [tileWidth, tileHeight] = [tiles.readUInt32LE(0), tiles.readUInt32LE(4)]
    const mode = tiles.readUInt8(8) & 15
    if (mode > 1) throw new Unsupported('it has copies in many sizes')
    if (tileWidth < 1 || tileHeight < 1) throw broken()
    // The largest picture comes first.
    eachBlock(Math.ceil(width / tileWidth) * Math.ceil(height / tileHeight), (start) => {
      const [x, y] = [input.readUInt32LE(start) * tileWidth, input.readUInt32LE(start + 4) * tileHeight]
      if (x >= width || y >= height || input.readUInt32LE(start + 8) || input.readUInt32LE(start + 12)) {
        throw broken()
      }
      open(content(start + 16), x, y, {
        width: Math.min(tileWidth, width - x),
        height: Math.min(tileHeight, height - y),
      })
    })
  } else {
    eachBlock(Math.ceil(height / blockRows), (start) => {
      const y = input.readInt32LE(start) - top
      if (y < 0 || y >= height || y % blockRows) throw broken()
      open(content(start + 4), 0, y, { width, height: Math.min(blockRows, height - y) })
    })
  }
  return {
    width,
    height,
    attributes: [...all.values()].filter(({ name }) => !STORAGE.has(name)),
    channels,
    others: stored.filter(({ name }) => !SHOWN.has(name)).map(({ name }) => name),
    compression,
  }
}

const ints = (...values: number[]): Buffer => Buffer.from(new Int32Array(values).buffer)

/** Says that the picture has another size now. */
export function resizeWindows(attributes: ExrAttribute[], { width, height }: Size): ExrAttribute[] {
  const window = ints(0, 0, width - 1, height - 1)
  return attributes.map((one) =>
    one.name === 'dataWindow' || one.name === 'displayWindow' ? { ...one, data: window } : one,
  )
}

/** Writes a file with rows, which every engine can read. */
export function writeExr(
  { width, height, attributes, channels }: Pick<ExrImage, 'width' | 'height' | 'attributes' | 'channels'>,
  compression: 'ZIP' | 'PIZ',
): Buffer {
  const text = (value: string): Buffer => Buffer.from(`${value}\0`, 'latin1')
  const types = channels.map(({ bits }) => (bits instanceof Uint16Array ? HALF : FLOAT))
  const list = channels.flatMap(({ name }, i) => [text(name), ints(types[i]!, 0, 1, 1)])
  const all: ExrAttribute[] = [
    { name: 'channels', type: 'chlist', data: Buffer.concat([...list, Buffer.alloc(1)]) },
    { name: 'compression', type: 'compression', data: Buffer.of(COMPRESSIONS.indexOf(compression)) },
    { name: 'lineOrder', type: 'lineOrder', data: Buffer.alloc(1) },
    ...attributes,
  ]
  const isLong = all.some(({ name, type }) => name.length > 31 || type.length > 31)
  const header = Buffer.concat([
    ints(MAGIC),
    Buffer.of(VERSION, isLong ? LONG_NAMES : 0, 0, 0),
    ...all.flatMap(({ name, type, data }) => [text(name), text(type), ints(data.length), data]),
    Buffer.alloc(1),
  ])
  const window = all.find(({ name }) => name === 'dataWindow')!.data
  const top = Buffer.from(window).readInt32LE(4)

  const blockRows = ROWS[compression]!
  const blocks: Buffer[] = []
  const places = Buffer.alloc(Math.ceil(height / blockRows) * 8)
  let place = header.length + places.length
  for (let y = 0, i = 0; y < height; y += blockRows, i++) {
    const rows = Math.min(blockRows, height - y)
    const planes = channels.map(({ bits }) => bits.subarray(y * width, (y + rows) * width))
    const size = planes.reduce((sum, { byteLength }) => sum + byteLength, 0)
    const raw = (): Uint8Array => {
      const output = new Uint8Array(size)
      let start = 0
      for (let row = 0; row < rows; row++) {
        for (const plane of planes) {
          const bytes = plane.byteLength / rows
          output.set(new Uint8Array(plane.buffer, plane.byteOffset + row * bytes, bytes), start)
          start += bytes
        }
      }
      return output
    }
    let block: Buffer
    if (compression === 'ZIP') block = deflateSync(filter(raw()), { level: LEVEL })
    else {
      const data = new Uint16Array(size / 2)
      let start = 0
      for (const plane of planes) {
        data.set(new Uint16Array(plane.buffer, plane.byteOffset, plane.byteLength / 2), start)
        start += plane.byteLength / 2
      }
      const words = types.map((type) => (type === HALF ? 1 : 2))
      block = compressPiz(
        data,
        words.map((count) => ({ width, height: rows, words: count })),
      )
    }
    // Readers know by the size that a block is not compressed.
    if (block.length >= size) block = Buffer.from(raw())
    places.writeBigUInt64LE(BigInt(place), i * 8)
    blocks.push(ints(y + top, block.length), block)
    place += 8 + block.length
  }
  return Buffer.concat([header, places, ...blocks])
}
