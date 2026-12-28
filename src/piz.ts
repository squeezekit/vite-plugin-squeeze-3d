/**
 * PIZ, the compression of OpenEXR for pictures with noise: numbers that a block does not use are
 * left out, a wavelet turns neighbors into small differences, and Huffman codes store these.
 */

/** One channel in a block. Its rows follow each other. */
export interface Plane {
  width: number
  height: number
  /** 1 for half floats, and 2 for floats. */
  words: number
}

const NUMBERS = 1 << 16
const BITMAP_BYTES = NUMBERS >> 3
/** Codes can have 58 bits, but decoders in browsers calculate with 32. */
const MAX_CODE_BITS = 24
const FORMAT_CODE_BITS = 58
/** Lengths from here on mean codes that do not exist: 2 to 5 of them, or a number of them. */
const SHORT_GAP = 59
const LONG_GAP = 63
const MIN_LONG_GAP = 6
const MAX_LONG_GAP = 255 + MIN_LONG_GAP
const MAX_REPEATS = 255
const HEADER_BYTES = 20
/** Codes up to this length are found with one look. */
const FAST_BITS = 14

const broken = (): Error => new Error('its data is broken')

/** Calls `pair` for the neighbors in each step of the wavelet. `horizontal` is false for columns. */
type Pair = (data: Uint16Array, first: number, second: number) => void

// With less than 2^14 different numbers, a difference still fits into 16 bits with its sign.
const joinSmall: Pair = (data, first, second) => {
  const a = (data[first]! << 16) >> 16
  const b = (data[second]! << 16) >> 16
  data[first] = (a + b) >> 1
  data[second] = a - b
}
const splitSmall: Pair = (data, first, second) => {
  const difference = (data[second]! << 16) >> 16
  const a = ((data[first]! << 16) >> 16) + (difference & 1) + (difference >> 1)
  data[first] = a
  data[second] = a - difference
}
const joinLarge: Pair = (data, first, second) => {
  const a = (data[first]! + 0x8000) & 0xffff
  const b = data[second]!
  data[first] = ((a + b) >> 1) + (a < b ? 0x8000 : 0)
  data[second] = a - b
}
const splitLarge: Pair = (data, first, second) => {
  const difference = data[second]!
  const b = (data[first]! - (difference >> 1)) & 0xffff
  data[first] = b + difference - 0x8000
  data[second] = b
}

/** One step of the wavelet, with neighbors that are `gap` pixels away from each other. */
function transform(data: Uint16Array, start: number, plane: Plane, gap: number, pair: Pair, join: boolean) {
  const { width, height, words } = plane
  const right = gap * words
  const down = gap * width * words
  let y = 0
  for (; y + 2 * gap <= height; y += 2 * gap) {
    let i = start + y * width * words
    for (let x = 0; x + 2 * gap <= width; x += 2 * gap, i += 2 * right) {
      if (join) {
        pair(data, i, i + right)
        pair(data, i + down, i + down + right)
      }
      pair(data, i, i + down)
      pair(data, i + right, i + down + right)
      if (!join) {
        pair(data, i, i + right)
        pair(data, i + down, i + down + right)
      }
    }
    if (width & gap) pair(data, i, i + down)
  }
  if (height & gap) {
    let i = start + y * width * words
    for (let x = 0; x + 2 * gap <= width; x += 2 * gap, i += 2 * right) pair(data, i, i + right)
  }
}

function wavelet(data: Uint16Array, planes: Plane[], largest: number, join: boolean): void {
  const small = largest < 1 << 14
  const pair = join ? (small ? joinSmall : joinLarge) : small ? splitSmall : splitLarge
  let start = 0
  for (const plane of planes) {
    const gaps: number[] = []
    for (let gap = 1; gap * 2 <= Math.min(plane.width, plane.height); gap *= 2) gaps.push(gap)
    if (!join) gaps.reverse()
    for (let word = 0; word < plane.words; word++) {
      for (const gap of gaps) transform(data, start + word, plane, gap, pair, join)
    }
    start += plane.width * plane.height * plane.words
  }
}

/** The lengths of Huffman codes for symbols that appear this often. */
function codeLengths(counts: Uint32Array): Uint8Array {
  const lengths = new Uint8Array(counts.length)
  const symbols: number[] = []
  for (const [symbol, count] of counts.entries()) if (count > 0) symbols.push(symbol)
  const leaves = symbols.length
  if (leaves === 1) {
    lengths[symbols[0]!] = 1
    return lengths
  }
  const nodes = 2 * leaves - 1
  const weights = new Float64Array(nodes)
  const parents = new Uint32Array(nodes)
  const depths = new Uint8Array(nodes)
  const sorted = new Float64Array(leaves)
  const RANGE = 2 * NUMBERS
  for (let scale = 1; ; scale *= 2) {
    // The count and the position in one number, because sorting numbers is fast.
    for (const [i, symbol] of symbols.entries()) sorted[i] = Math.ceil(counts[symbol]! / scale) * RANGE + i
    sorted.sort()
    for (let i = 0; i < leaves; i++) weights[i] = Math.floor(sorted[i]! / RANGE)
    let leaf = 0
    let inner = leaves
    for (let node = leaves; node < nodes; node++) {
      const lightest = (): number =>
        leaf < leaves && (inner === node || weights[leaf]! <= weights[inner]!) ? leaf++ : inner++
      const [a, b] = [lightest(), lightest()]
      weights[node] = weights[a]! + weights[b]!
      parents[a] = node
      parents[b] = node
    }
    let longest = 0
    for (let node = nodes - 2; node >= 0; node--) {
      depths[node] = depths[parents[node]!]! + 1
      longest = Math.max(longest, depths[node]!)
    }
    // Counts that are closer to each other give shorter codes.
    if (longest > MAX_CODE_BITS) continue
    for (let i = 0; i < leaves; i++) lengths[symbols[sorted[i]! % RANGE]!] = depths[i]!
    return lengths
  }
}

/** The first code of each length. The longest codes have the smallest values. */
function firstCodes(lengths: Uint8Array): Float64Array {
  const counts = new Float64Array(FORMAT_CODE_BITS + 1)
  for (const length of lengths) counts[length]!++
  const first = new Float64Array(FORMAT_CODE_BITS + 1)
  let code = 0
  for (let length = FORMAT_CODE_BITS; length > 0; length--) {
    first[length] = code
    code = Math.floor((code + counts[length]!) / 2)
  }
  return first
}

class BitWriter {
  bits = 0
  #output: Uint8Array
  #at = 0
  #pending = 0
  #count = 0

  constructor(bytes: number) {
    this.#output = new Uint8Array(bytes)
  }

  put(length: number, value: number): void {
    this.#pending = (this.#pending << length) | value
    this.#count += length
    this.bits += length
    while (this.#count >= 8) {
      this.#count -= 8
      if (this.#at === this.#output.length) {
        const larger = new Uint8Array(this.#output.length * 2)
        larger.set(this.#output)
        this.#output = larger
      }
      this.#output[this.#at++] = this.#pending >> this.#count
    }
  }

  finish(): Uint8Array {
    const { bits } = this
    if (this.#count > 0) this.put(8 - this.#count, 0)
    this.bits = bits
    return this.#output.subarray(0, this.#at)
  }
}

function encodeHuffman(data: Uint16Array): Buffer {
  let [min, max] = [NUMBERS, 0]
  const counts = new Uint32Array(NUMBERS + 1)
  for (const symbol of data) {
    counts[symbol]!++
    if (symbol < min) min = symbol
    if (symbol > max) max = symbol
  }
  /** The symbol that repeats the one before. */
  const repeat = max + 1
  counts[repeat] = 1
  let lengths = codeLengths(counts)
  const eachRun = (visit: (symbol: number, repeats: number, short: boolean) => void): void => {
    for (let i = 0; i < data.length;) {
      const symbol = data[i]!
      const start = i++
      while (i < data.length && data[i] === symbol && i - start <= MAX_REPEATS) i++
      const repeats = i - start - 1
      visit(symbol, repeats, lengths[repeat]! + 8 < lengths[symbol]! * repeats)
    }
  }
  // The first codes do not know how often something repeats.
  counts.fill(0)
  eachRun((symbol, repeats, short) => {
    counts[symbol]! += short ? 1 : repeats + 1
    if (short) counts[repeat]!++
  })
  counts[repeat] ||= 1
  lengths = codeLengths(counts)

  const next = firstCodes(lengths)
  const codes = new Uint32Array(lengths.length)
  for (let symbol = min; symbol <= repeat; symbol++) {
    if (lengths[symbol]) codes[symbol] = next[lengths[symbol]!]!++
  }
  const table = new BitWriter(1024)
  for (let symbol = min; symbol <= repeat;) {
    let gap = 0
    while (gap < MAX_LONG_GAP && symbol + gap <= repeat && !lengths[symbol + gap]) gap++
    if (gap < 2) table.put(6, lengths[symbol]!)
    else if (gap < MIN_LONG_GAP) table.put(6, SHORT_GAP + gap - 2)
    else {
      table.put(6, LONG_GAP)
      table.put(8, gap - MIN_LONG_GAP)
    }
    symbol += Math.max(1, gap)
  }
  const body = new BitWriter(data.length)
  eachRun((symbol, repeats, short) => {
    const [length, code] = [lengths[symbol]!, codes[symbol]!]
    body.put(length, code)
    if (short) {
      body.put(lengths[repeat]!, codes[repeat]!)
      body.put(8, repeats)
    } else for (let i = 0; i < repeats; i++) body.put(length, code)
  })
  const [tableBytes, bodyBytes] = [table.finish(), body.finish()]
  const header = Buffer.alloc(HEADER_BYTES)
  header.writeUInt32LE(min, 0)
  header.writeUInt32LE(repeat, 4)
  header.writeUInt32LE(tableBytes.length, 8)
  header.writeUInt32LE(body.bits, 12)
  return Buffer.concat([header, tableBytes, bodyBytes])
}

function decodeHuffman(input: Buffer, output: Uint16Array): void {
  const [min, repeat] = [input.readUInt32LE(0), input.readUInt32LE(4)]
  const total = input.readUInt32LE(12)
  if (min > repeat || repeat > NUMBERS) throw broken()
  let at = HEADER_BYTES * 8
  /** Reads up to 14 bits, without moving on. After the end, there are zeros. */
  const peek = (position: number, length: number): number => {
    const byte = position >> 3
    const three = ((input[byte] ?? 0) << 16) | ((input[byte + 1] ?? 0) << 8) | (input[byte + 2] ?? 0)
    return (three >> (24 - (position & 7) - length)) & ((1 << length) - 1)
  }
  const lengths = new Uint8Array(NUMBERS + 1)
  for (let symbol = min; symbol <= repeat;) {
    const length = peek(at, 6)
    at += 6
    if (length < SHORT_GAP) lengths[symbol++] = length
    else if (length < LONG_GAP) symbol += length - SHORT_GAP + 2
    else {
      symbol += peek(at, 8) + MIN_LONG_GAP
      at += 8
    }
  }
  at = Math.ceil(at / 8) * 8
  if (at + total > input.length * 8) throw broken()

  const first = firstCodes(lengths)
  const byLength = Array.from({ length: FORMAT_CODE_BITS + 1 }, (): number[] => [])
  for (let symbol = min; symbol <= repeat; symbol++)
    if (lengths[symbol]) byLength[lengths[symbol]!]!.push(symbol)
  /** Symbol and length of the code that these bits start with, or 0. */
  const fast = new Uint32Array(1 << FAST_BITS)
  for (let length = 1; length <= FAST_BITS; length++) {
    for (const [i, symbol] of byLength[length]!.entries()) {
      const start = (first[length]! + i) << (FAST_BITS - length)
      fast.fill(symbol * 64 + length, start, start + (1 << (FAST_BITS - length)))
    }
  }
  const end = at + total
  let written = 0
  while (at < end) {
    let found = fast[peek(at, FAST_BITS)]!
    if (found === 0) {
      let code = peek(at, FAST_BITS)
      for (let length = FAST_BITS + 1; found === 0; length++) {
        if (length > FORMAT_CODE_BITS) throw broken()
        code = code * 2 + peek(at + length - 1, 1)
        const symbol = byLength[length]![code - first[length]!]
        if (symbol !== undefined) found = symbol * 64 + length
      }
    }
    at += found % 64
    const symbol = found >>> 6
    if (symbol === repeat) {
      const repeats = peek(at, 8)
      at += 8
      if (written === 0 || written + repeats > output.length) throw broken()
      output.fill(output[written - 1]!, written, written + repeats)
      written += repeats
    } else {
      if (written === output.length) throw broken()
      output[written++] = symbol
    }
  }
  if (at !== end || written !== output.length) throw broken()
}

/** Compresses the planes of a block, which follow each other. It uses `data` for its work. */
export function compressPiz(data: Uint16Array, planes: Plane[]): Buffer {
  const used = new Uint8Array(NUMBERS)
  for (const number of data) used[number] = 1
  // Zero always counts as used.
  used[0] = 0
  const bitmap = new Uint8Array(BITMAP_BYTES)
  const short = new Uint16Array(NUMBERS)
  let largest = 0
  for (let number = 1; number < NUMBERS; number++) {
    if (!used[number]) continue
    bitmap[number >> 3]! |= 1 << (number & 7)
    short[number] = ++largest
  }
  let [min, max] = [bitmap.findIndex(Boolean), bitmap.findLastIndex(Boolean)]
  if (min < 0) [min, max] = [BITMAP_BYTES - 1, 0]
  for (let i = 0; i < data.length; i++) data[i] = short[data[i]!]!
  wavelet(data, planes, largest, true)
  const codes = encodeHuffman(data)
  const range = Buffer.alloc(4)
  range.writeUInt16LE(min, 0)
  range.writeUInt16LE(max, 2)
  const length = Buffer.alloc(4)
  length.writeUInt32LE(codes.length)
  return Buffer.concat([range, bitmap.subarray(min, Math.max(min, max + 1)), length, codes])
}

/** Opens a block. The planes follow each other in the result. */
export function decompressPiz(input: Buffer, planes: Plane[]): Uint16Array {
  const [min, max] = [input.readUInt16LE(0), input.readUInt16LE(2)]
  if (max >= BITMAP_BYTES) throw broken()
  const numbers = new Uint16Array(NUMBERS)
  let largest = 0
  let at = 4
  for (let byte = min; byte <= max; byte++) {
    const bits = input.readUInt8(at++)
    for (let bit = 0; bit < 8; bit++) {
      const number = byte * 8 + bit
      if (number > 0 && bits & (1 << bit)) numbers[++largest] = number
    }
  }
  const length = input.readUInt32LE(at)
  const data = new Uint16Array(
    planes.reduce((sum, { width, height, words }) => sum + width * height * words, 0),
  )
  decodeHuffman(input.subarray(at + 4, at + 4 + length), data)
  wavelet(data, planes, largest, false)
  for (let i = 0; i < data.length; i++) data[i] = numbers[data[i]!]!
  return data
}
