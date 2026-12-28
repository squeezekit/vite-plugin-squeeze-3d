import { closeSync, openSync, readSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { count } from '@squeezekit/core'
import { findSplats, LONGEST_HEADER, readPlyHeader, type SplatLayout } from './ply.ts'

/** How splats are stored: as a compressed `.ply` file, or as `.spz`. */
export type SplatFormat = 'ply' | 'spz'

/** A `.ply` file with splats that are not compressed. */
export interface SplatFile {
  file: string
  /** Where the numbers start. */
  start: number
  layout: SplatLayout
  comments: string[]
}

/** What to do with one file of splats. */
export interface SplatJob extends SplatFile {
  format: SplatFormat
  /** Writes a `.ply` file when `format` cannot store these splats well enough. */
  otherwisePly: boolean
}

export interface SplatStats {
  splats: number
  bytes: number
}

export interface SqueezedSplats {
  data: Uint8Array<ArrayBuffer>
  format: SplatFormat
  before: SplatStats
  after: SplatStats
  notes: string[]
}

/** Why a file stays as it is. */
export interface KeptSplats {
  kept: string
  /** The user chose a format, and has to know that it does not work. */
  impossible?: boolean
}

/** Reads the start of a file. Throws `Unsupported` for everything that has to stay as it is. */
export async function openSplats(file: string): Promise<SplatFile> {
  const handle = await open(file)
  try {
    const { size } = await handle.stat()
    const start = Buffer.alloc(Math.min(size, LONGEST_HEADER))
    const { bytesRead } = await handle.read(start, 0, start.length, 0)
    const header = readPlyHeader(start.subarray(0, bytesRead))
    const layout = findSplats(header, size)
    return { file, start: header!.bytes, layout, comments: header!.comments }
  } finally {
    await handle.close()
  }
}

/** Everything about the splats that a new file needs, one after the other. */
interface Splats {
  count: number
  centers: Float32Array
  /** Logarithms, as in the original file. */
  scales: Float32Array
  /** The three smallest numbers of each rotation in 30 bits, and which one is missing in 2 bits. */
  rotations: Uint32Array
  opacities: Uint8Array
  colors: Float32Array
  /** The numbers for reflections in bytes, in the order of the new file. */
  harmonics: Uint8Array
  /** How many bytes of `harmonics` each splat has. */
  bands: number
}

/** The factor of the color that is the same from all sides. */
const C0 = 0.28209479177387814
/** `.ply` files store the smallest and largest numbers once for this many splats. */
export const CHUNK = 256
/** Nobody sees a difference between smaller numbers, and flat splats can have `-Infinity`. */
const SMALLEST_SCALE = -20
/** A new file has to be at least this much smaller. */
const WORTH = 0.97
/** Bytes that are read at the same time. */
const BLOCK = 1 << 22

const clamp = (value: number, low: number, high: number): number =>
  value < low ? low : value > high ? high : value
const toByte = (value: number): number => clamp(Math.round(value), 0, 255)

/** How each format stores rotations and reflections. */
interface Codec {
  /** One number of a rotation, from -√½ to √½, with 10 bits. */
  angle(value: number): number
  /** The order of W, X, Y and Z. */
  order: readonly [number, number, number, number]
  /** Where number `i` of `size` comes from, when the file has all numbers of a color together. */
  harmonic(i: number, size: number): number
  reflection(value: number, i: number, size: number, odd: boolean): number
}

const PLY: Codec = {
  angle: (value) => clamp(Math.round((value * Math.SQRT1_2 + 0.5) * 1023), 0, 1023),
  order: [0, 1, 2, 3],
  harmonic: (i) => i,
  // From -4 to 4. Half of the splats round zero up and the others down, or all would get a tint.
  reflection: (value, _i, _size, odd) => {
    const exact = (value / 8 + 0.5) * 255
    const low = Math.floor(exact)
    return clamp(exact - low === 0.5 && odd ? low : Math.round(exact), 0, 255)
  },
}

/** Bits for the reflections of the first degree and of the others. All of them have 8 in the file. */
const [FIRST_BITS, OTHER_BITS] = [6, 5]

const SPZ: Codec = {
  angle: (value) => (value < 0 ? 512 : 0) + Math.min(511, Math.round(Math.abs(value) * Math.SQRT2 * 511)),
  order: [1, 2, 3, 0],
  harmonic: (i, size) => (i % 3) * (size / 3) + Math.floor(i / 3),
  reflection: (value, i, size) => {
    const step = 2 ** (8 - (i % (size / 3) < 3 ? FIRST_BITS : OTHER_BITS))
    return clamp(Math.round((value * 128 + 128) / step) * step, 0, 255)
  },
}

/** Reads the splats that somebody can see. The original file is never in memory as a whole. */
function readSplats({ file, start, layout }: SplatFile, format: SplatFormat): Splats {
  const { splats, stride, center, scale, rotation, opacity, color, harmonics } = layout
  const codec = format === 'ply' ? PLY : SPZ
  const bands = harmonics.length
  const result: Splats = {
    count: 0,
    centers: new Float32Array(splats * 3),
    scales: new Float32Array(splats * 3),
    rotations: new Uint32Array(splats),
    opacities: new Uint8Array(splats),
    colors: new Float32Array(splats * 3),
    harmonics: new Uint8Array(splats * bands),
    bands,
  }
  const sources = Array.from({ length: bands }, (_, i) => codec.harmonic(i, bands))
  const rowBytes = stride * 4
  const rows = Math.max(1, Math.floor(BLOCK / rowBytes))
  const block = new Float32Array(rows * stride)
  const bytes = new Uint8Array(block.buffer)
  const quaternion = [0, 0, 0, 0]
  const handle = openSync(file, 'r')
  try {
    for (let first = 0; first < splats; first += rows) {
      const wanted = Math.min(rows, splats - first) * rowBytes
      for (let read = 0; read < wanted;) {
        const more = readSync(handle, bytes, read, wanted - read, start + first * rowBytes + read)
        if (more === 0) throw new Error('the file changed while it was read')
        read += more
      }
      for (let row = 0; row < wanted / 4; row += stride) {
        const i = result.count
        const alpha = toByte(255 / (1 + Math.exp(-block[row + opacity]!)))
        // Viewers have 8 bits for this, so they do not draw these splats.
        if (!(alpha > 0)) continue
        let valid = true
        for (let axis = 0; axis < 3; axis++) {
          const position = block[row + center[axis]!]!
          const size = Math.max(SMALLEST_SCALE, block[row + scale[axis]!]!)
          const shade = block[row + color[axis]!]!
          if (!Number.isFinite(position + size + shade)) valid = false
          result.centers[i * 3 + axis] = position
          result.scales[i * 3 + axis] = size
          result.colors[i * 3 + axis] = shade
        }
        let length = 0
        for (let j = 0; j < 4; j++) {
          quaternion[j] = block[row + rotation[codec.order[j]!]!]!
          length += quaternion[j]! ** 2
        }
        if (!valid || !(length > 0 && length < Infinity)) continue
        let largest = 0
        for (let j = 1; j < 4; j++) if (Math.abs(quaternion[j]!) > Math.abs(quaternion[largest]!)) largest = j
        // The opposite rotation is the same one, so the missing number can always be positive.
        const factor = Math.sign(quaternion[largest]!) / Math.sqrt(length)
        let packed = largest
        for (let j = 0; j < 4; j++) {
          if (j !== largest) packed = packed * 1024 + codec.angle(quaternion[j]! * factor)
        }
        result.rotations[i] = packed
        result.opacities[i] = alpha
        for (let j = 0; j < bands; j++) {
          const source = sources[j]!
          // A number that is broken must not change the others.
          const value = block[row + harmonics[source]!]! || 0
          result.harmonics[i * bands + j] = codec.reflection(value, source, bands, (source + i) % 2 === 1)
        }
        result.count++
      }
    }
  } finally {
    closeSync(handle)
  }
  return result
}

/** Counts of steps between the smallest and the largest position of a group in a `.ply` file. */
const STEPS = [2047, 1023, 2047]
/** So many splats of a group can move by more than a quarter of their size. */
const MOVED = 16
/** So many splats have to stay in place for each group that hidden splats fill. */
const WORTH_A_GROUP = 32
/** Added to the number of a splat that is only there to fill a group. Nobody sees it. */
const HIDDEN = 2 ** 31
/** Parts of a box where it can be cut. */
const PARTS = 32
/** So often a box can be cut close to one of its ends. More would take too long. */
const UNEVEN = 40

/** Orders splats so that splats next to each other in the file are also close together in space. */
class Groups {
  /** The numbers of all splats in their new order. */
  readonly order: Uint32Array
  readonly #centers: Float32Array
  /** One divided by the size of each splat. Small splats need more precise positions. */
  readonly #need: Float32Array
  readonly #low = [0, 0, 0]
  readonly #high = [0, 0, 0]

  constructor({ count, centers, scales }: Splats) {
    this.#centers = centers
    this.order = new Uint32Array(count)
    this.#need = new Float32Array(count)
    for (let i = 0; i < count; i++) {
      this.order[i] = i
      this.#need[i] = Math.exp(-Math.max(scales[i * 3]!, scales[i * 3 + 1]!, scales[i * 3 + 2]!))
    }
    const boxes: [from: number, to: number, uneven: number][] = [[0, count, 0]]
    for (let box = boxes.pop(); box; box = boxes.pop()) {
      const [from, to, uneven] = box
      const groups = Math.ceil((to - from) / CHUNK)
      if (groups <= 1) continue
      const [axis, best] = this.#bestCut(from, to)
      // Only the last group may have fewer splats.
      let left = clamp(Math.round((best - from) / CHUNK), 1, groups - 1)
      const close = Math.min(left, groups - left) < groups / 16
      if (close && uneven >= UNEVEN) left = groups >> 1
      const middle = from + left * CHUNK
      this.#cut(axis, from, to - 1, middle)
      boxes.push([middle, to, uneven + Number(close)], [from, middle, uneven + Number(close)])
    }
  }

  /**
   * The order for a `.ply` file, which stores positions as a part of the box around each group. A single
   * splat far away makes this box so large that all others would move. Such a group becomes several
   * ones, and hidden splats fill them.
   */
  filled(): Uint32Array {
    const { order } = this
    const groups: [from: number, to: number][] = []
    for (let first = 0; first < order.length; first += CHUNK) {
      const whole: [from: number, to: number] = [first, Math.min(order.length, first + CHUNK)]
      const cut: [from: number, to: number][] = []
      const parts = [whole]
      let saved = this.#moved(...whole)
      for (let part = parts.pop(); part; part = parts.pop()) {
        const moved = this.#moved(...part)
        if (moved <= MOVED) {
          cut.push(part)
          saved -= moved
          continue
        }
        const [axis, middle] = this.#bestCut(...part)
        this.#cut(axis, part[0], part[1] - 1, middle)
        parts.push([middle, part[1]], [part[0], middle])
      }
      // Tiny splats with much space between them move in small groups too, and would only fill the file.
      groups.push(...(saved >= (cut.length - 1) * WORTH_A_GROUP ? cut : [whole]))
    }
    const last = groups.at(-1)!
    const filled = new Uint32Array((groups.length - 1) * CHUNK + last[1] - last[0])
    for (const [i, [from, to]] of groups.entries()) {
      if (i < groups.length - 1) filled.fill(order[from]! + HIDDEN, i * CHUNK, (i + 1) * CHUNK)
      filled.set(order.subarray(from, to), i * CHUNK)
    }
    return filled
  }

  #measure(from: number, to: number): void {
    this.#low.fill(Infinity)
    this.#high.fill(-Infinity)
    for (let i = from; i < to; i++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = this.#centers[this.order[i]! * 3 + axis]!
        if (value < this.#low[axis]!) this.#low[axis] = value
        if (value > this.#high[axis]!) this.#high[axis] = value
      }
    }
  }

  /** How many splats of a group could move by more than a quarter of their size. */
  #moved(from: number, to: number): number {
    this.#measure(from, to)
    const error = Math.max(...STEPS.map((steps, axis) => (this.#high[axis]! - this.#low[axis]!) / steps / 2))
    let moved = 0
    for (let i = from; i < to; i++) if (error * this.#need[this.order[i]!]! > 0.25) moved++
    return moved
  }

  /** Where to cut a box, so that small splats are in small boxes: the axis, and how many are in front. */
  #bestCut(from: number, to: number): [axis: number, middle: number] {
    this.#measure(from, to)
    let result: [axis: number, middle: number] = [0, (from + to) >> 1]
    let least = Infinity
    const counts = new Float64Array(PARTS)
    const needs = new Float64Array(PARTS)
    const lows = new Float64Array(PARTS)
    const highs = new Float64Array(PARTS)
    for (let axis = 0; axis < 3; axis++) {
      const low = this.#low[axis]!
      const size = this.#high[axis]! - low
      if (!(size > 0)) continue
      counts.fill(0)
      needs.fill(0)
      lows.fill(Infinity)
      highs.fill(-Infinity)
      for (let i = from; i < to; i++) {
        const index = this.order[i]!
        const value = this.#centers[index * 3 + axis]!
        const part = Math.min(PARTS - 1, Math.floor(((value - low) / size) * PARTS))
        counts[part]! += 1
        needs[part]! += this.#need[index]!
        if (value < lows[part]!) lows[part] = value
        if (value > highs[part]!) highs[part] = value
      }
      const all = needs.reduce((sum, need) => sum + need, 0)
      let [count, need, end] = [0, 0, low]
      for (let part = 0; part < PARTS - 1; part++) {
        count += counts[part]!
        need += needs[part]!
        end = Math.max(end, highs[part]!)
        if (counts[part + 1] === 0) continue
        // What is left of the errors after the cut, compared with the box as it is.
        const start = lows[part + 1]!
        const cost = need * (end - low) + (all - need) * (this.#high[axis]! - start) - all * size
        if (cost < least) [least, result] = [cost, [axis, from + count]]
      }
    }
    return result
  }

  /** Moves everything that is smaller than the splat at `middle` in front of it. */
  #cut(axis: number, from: number, to: number, middle: number): void {
    const { order } = this
    const at = (i: number): number => this.#centers[order[i]! * 3 + axis]!
    while (from < to) {
      const [a, b, c] = [at(from), at((from + to) >> 1), at(to)]
      const pivot = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c))
      let [left, right] = [from, to]
      while (left <= right) {
        while (at(left) < pivot) left++
        while (at(right) > pivot) right--
        if (left > right) break
        const swap = order[left]!
        order[left++] = order[right]!
        order[right--] = swap
      }
      if (middle <= right) to = right
      else if (middle >= left) from = left
      else return
    }
  }
}

const AXES = ['x', 'y', 'z']
const COLORS = ['r', 'g', 'b']
const ends = (names: string[], prefix = ''): string[] =>
  ['min', 'max'].flatMap((end) => names.map((name) => `property float ${end}_${prefix}${name}`))

/** Writes the compressed `.ply` format of PlayCanvas. */
function writePly(splats: Splats, comments: string[]): Uint8Array<ArrayBuffer> {
  const { centers, scales, rotations, opacities, colors, harmonics, bands } = splats
  const order = new Groups(splats).filled()
  const count = order.length
  const chunks = Math.ceil(count / CHUNK)
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    ...comments,
    `element chunk ${chunks}`,
    ...ends(AXES),
    ...ends(AXES, 'scale_'),
    ...ends(COLORS),
    `element vertex ${count}`,
    ...['position', 'rotation', 'scale', 'color'].map((name) => `property uint packed_${name}`),
    ...(bands > 0 ? [`element sh ${count}`] : []),
    ...Array.from({ length: bands }, (_, i) => `property uchar f_rest_${i}`),
    'end_header\n',
  ].join('\n')
  const start = Buffer.byteLength(header, 'latin1')
  const vertices = start + chunks * 18 * 4
  const rest = vertices + count * 16
  const data = Buffer.allocUnsafeSlow(rest + count * bands)
  data.write(header, 'latin1')

  const low = new Float32Array(3)
  const high = new Float32Array(3)
  /** Writes the smallest and largest numbers of a chunk, and then where each splat is between them. */
  const pack = (
    chunk: number,
    values: Float32Array,
    [chunkOffset, offset]: [number, number],
    write: (index: number, hidden: boolean) => number,
    adjust: (value: number) => number = (value) => value,
  ): void => {
    const [from, to] = [chunk * CHUNK, Math.min(count, (chunk + 1) * CHUNK)]
    low.fill(Infinity)
    high.fill(-Infinity)
    for (let i = from; i < to; i++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = adjust(values[(order[i]! % HIDDEN) * 3 + axis]!)
        if (value < low[axis]!) low[axis] = value
        if (value > high[axis]!) high[axis] = value
      }
    }
    for (let axis = 0; axis < 3; axis++) {
      data.writeFloatLE(low[axis]!, start + (chunk * 18 + chunkOffset + axis) * 4)
      data.writeFloatLE(high[axis]!, start + (chunk * 18 + chunkOffset + 3 + axis) * 4)
    }
    for (let i = from; i < to; i++) {
      const packed = write(order[i]! % HIDDEN, order[i]! >= HIDDEN)
      data.writeUInt32LE(packed, vertices + i * 16 + offset)
    }
  }
  /** One of `steps` positions between the ends of a chunk. */
  const between = (value: number, axis: number, steps = STEPS[axis]!): number => {
    const range = high[axis]! - low[axis]!
    return range > 0 ? clamp(Math.round(((value - low[axis]!) / range) * steps), 0, steps) : 0
  }
  const three = (values: Float32Array, index: number): number =>
    (between(values[index * 3]!, 0) * 2 ** 21 +
      between(values[index * 3 + 1]!, 1) * 2 ** 11 +
      between(values[index * 3 + 2]!, 2)) >>>
    0
  const visible = (value: number): number => value * C0 + 0.5
  for (let chunk = 0; chunk < chunks; chunk++) {
    pack(chunk, centers, [0, 0], (index) => three(centers, index))
    pack(chunk, scales, [6, 8], (index) => three(scales, index))
    pack(
      chunk,
      colors,
      [12, 12],
      (index, hidden) => {
        let packed = 0
        for (let axis = 0; axis < 3; axis++) {
          packed = packed * 256 + between(visible(colors[index * 3 + axis]!), axis, 255)
        }
        return packed * 256 + (hidden ? 0 : opacities[index]!)
      },
      visible,
    )
  }
  for (let i = 0; i < count; i++) {
    const index = order[i]! % HIDDEN
    data.writeUInt32LE(rotations[index]!, vertices + i * 16 + 4)
    for (let j = 0; j < bands; j++) data[rest + i * bands + j] = harmonics[index * bands + j]!
  }
  return data
}

/** `.spz` files store positions as whole numbers with 24 bits. */
const LARGEST_POSITION = 2 ** 23 - 1

/**
 * Bits after the point, so that small splats move by at most 1/64 of their size. `undefined` when
 * others are so far away that there are not enough bits.
 */
function positionBits({ count, centers, scales }: Splats): number | undefined {
  let farthest = 0
  for (let i = 0; i < count * 3; i++) farthest = Math.max(farthest, Math.abs(centers[i]!))
  const sizes = new Float32Array(count)
  for (let i = 0; i < count; i++) sizes[i] = Math.max(scales[i * 3]!, scales[i * 3 + 1]!, scales[i * 3 + 2]!)
  const small = Math.exp(sizes.sort()[Math.floor(count / 10)]!)
  const possible = Math.min(24, Math.floor(Math.log2(LARGEST_POSITION / Math.max(farthest, 1e-6))))
  const wanted = Math.max(0, Math.ceil(Math.log2(32 / small)))
  if (wanted - possible > 3) return undefined
  return Math.min(possible, wanted)
}

/** Writes version 3 of the `.spz` format of Niantic, which most viewers read. */
function writeSpz(splats: Splats): Uint8Array<ArrayBuffer> | undefined {
  const { count, centers, scales, rotations, opacities, colors, harmonics, bands } = splats
  const bits = positionBits(splats)
  if (bits === undefined) return undefined
  const { order } = new Groups(splats)
  const data = Buffer.allocUnsafeSlow(16 + count * (9 + 1 + 3 + 3 + 4 + bands))
  data.write('NGSP', 'latin1')
  data.writeUInt32LE(3, 4)
  data.writeUInt32LE(count, 8)
  data.set([Math.sqrt(bands / 3 + 1) - 1, bits, 0, 0], 12)
  let at = 16
  for (const index of order) {
    for (let axis = 0; axis < 3; axis++) {
      at = data.writeIntLE(Math.round(centers[index * 3 + axis]! * 2 ** bits), at, 3)
    }
  }
  for (const index of order) data[at++] = opacities[index]!
  for (const index of order) {
    for (let axis = 0; axis < 3; axis++) data[at++] = toByte((colors[index * 3 + axis]! * 0.15 + 0.5) * 255)
  }
  for (const index of order) {
    for (let axis = 0; axis < 3; axis++) data[at++] = toByte((scales[index * 3 + axis]! + 10) * 16)
  }
  for (const index of order) at = data.writeUInt32LE(rotations[index]!, at)
  for (const index of order) {
    for (let j = 0; j < bands; j++) data[at++] = harmonics[index * bands + j]!
  }
  // A copy, because the buffer behind the result can be larger.
  return Uint8Array.from(gzipSync(data, { level: 9 }))
}

/** Makes a file with splats smaller. */
export function squeezeSplats(job: SplatJob): SqueezedSplats | KeptSplats {
  const { start, layout, comments } = job
  const before = { splats: layout.splats, bytes: start + layout.splats * layout.stride * 4 }
  let { format } = job
  let splats = readSplats(job, format)
  if (splats.count === 0) return { kept: 'nobody can see any of its splats' }
  let data = format === 'spz' ? writeSpz(splats) : undefined
  const notes: string[] = []
  if (!data) {
    if (format === 'spz') {
      const reason = 'some of its splats are too far away for .spz'
      if (!job.otherwisePly) return { kept: reason, impossible: true }
      notes.push(`This is a compressed .ply file, because ${reason}.`)
      format = 'ply'
      splats = readSplats(job, format)
    }
    data = writePly(splats, comments)
  }
  if (data.length > before.bytes * WORTH) return { kept: 'it cannot get much smaller' }
  const removed = before.splats - splats.count
  if (removed > 0) notes.push(`${removed} of ${count(before.splats, 'splat')} were invisible and are gone.`)
  return { data, format, before, after: { splats: splats.count, bytes: data.length }, notes }
}
