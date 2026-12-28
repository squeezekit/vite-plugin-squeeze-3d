import { Unsupported, type Size } from './pixels.ts'

/** A `.hdr` file. */
export interface RadianceImage extends Size {
  /** The lines before the size. */
  header: string
  /** Red, green, blue and their shared exponent, in rows from top to bottom. */
  pixels: Uint8Array
}

const FORMAT = 'FORMAT=32-bit_rle_rgbe'
/** Rows with another length cannot be compressed. */
const [MIN_WIDTH, MAX_WIDTH] = [8, 0x7fff]
const MAX_RUN = 127
const MAX_LITERALS = 128

export function readRadiance(file: Uint8Array): RadianceImage {
  const input = Buffer.from(file.buffer, file.byteOffset, file.byteLength)
  if (input.toString('latin1', 0, 2) !== '#?') throw new Unsupported('it is not a Radiance file')
  const end = input.indexOf('\n\n') + 2
  const sizeEnd = input.indexOf('\n', end)
  if (end < 2 || sizeEnd < 0) throw new Error('it has no size')
  const header = input.toString('latin1', 0, end)
  if (!header.split('\n').includes(FORMAT)) throw new Unsupported('its colors are not stored as RGBE')
  const size = /^-Y (\d+) \+X (\d+)$/.exec(input.toString('latin1', end, sizeEnd))
  if (!size) throw new Unsupported('its rows do not go from top to bottom')
  const [height, width] = [Number(size[1]), Number(size[2])]
  const count = width * height
  if (count === 0) throw new Error('it has no pixels')

  const data = input.subarray(sizeEnd + 1)
  const compressed =
    width >= MIN_WIDTH && width <= MAX_WIDTH && data[0] === 2 && data[1] === 2 && data[2]! < 128
  if (!compressed) {
    if (data.length < count * 4) throw new Unsupported('it is not complete, or uses an old compression')
    return { header, width, height, pixels: data.subarray(0, count * 4) }
  }
  // The longest runs need 8 bytes for 127 pixels.
  if (count > data.length * 16) throw new Error('its data is broken')
  const pixels = new Uint8Array(count * 4)
  let at = 0
  for (let y = 0; y < height; y++) {
    if (data[at] !== 2 || data[at + 1] !== 2 || data.readUInt16BE(at + 2) !== width) {
      throw new Error('its data is broken')
    }
    at += 4
    for (let channel = 0; channel < 4; channel++) {
      let output = y * width * 4 + channel
      const rowEnd = output + width * 4
      while (output < rowEnd) {
        const code = data[at++]!
        const isRun = code > 128
        const length = isRun ? code - 128 : code
        // An end that is missing gives `undefined`, and none of these is true for it.
        if (!(length > 0 && output + (length - 1) * 4 < rowEnd)) throw new Error('its data is broken')
        for (let i = 0; i < length; i++, output += 4) pixels[output] = data[isRun ? at : at + i]!
        at += isRun ? 1 : length
      }
    }
  }
  if (at > data.length) throw new Error('its data is broken')
  return { header, width, height, pixels }
}

/** Reused for every row. */
interface Workspace {
  /** The bytes of one channel, and what each may become. */
  values: Uint8Array
  low: Uint8Array
  high: Uint8Array
  /** The smallest number of bytes from here to the end of the row. */
  cost: Uint32Array
  /** The length of the next run, or of the next bytes without one as a negative number. */
  step: Int16Array
  /** The byte that a run repeats. */
  repeated: Uint8Array
  sums: Uint32Array
  queues: [Uint32Array, Uint32Array, Uint32Array]
}

/**
 * Finds the smallest way to write a row, from its end to its start. Most programs only write
 * runs of a fixed length, which needs up to 9% more.
 */
function planRow({ values, low, high, cost, step, repeated, sums, queues }: Workspace): void {
  const width = values.length
  const [highest, lowest, ends] = queues
  cost[width] = 0
  sums[width] = 0
  // Positions in these lists fall. Each list has the best position for its question at `head`.
  const literals = { head: 0, tail: 0 }
  ends[literals.tail++] = width
  const lows = { head: 0, tail: 0 }
  const highs = { head: 0, tail: 0 }
  let runEnd = width
  for (let i = width - 1; i >= 0; i--) {
    sums[i] = sums[i + 1]! + values[i]!
    // Bytes without a run cost one more than their number.
    while (ends[literals.head]! > i + MAX_LITERALS) literals.head++
    const literalEnd = ends[literals.head]!
    let best = 1 + literalEnd - i + cost[literalEnd]!
    step[i] = i - literalEnd

    // The longest run in which all bytes may become the same one.
    while (lows.tail > lows.head && low[highest[lows.tail - 1]!]! <= low[i]!) lows.tail--
    highest[lows.tail++] = i
    while (highs.tail > highs.head && high[lowest[highs.tail - 1]!]! >= high[i]!) highs.tail--
    lowest[highs.tail++] = i
    runEnd = Math.min(runEnd, i + MAX_RUN)
    while (highest[lows.head]! >= runEnd) lows.head++
    while (lowest[highs.head]! >= runEnd) highs.head++
    while (low[highest[lows.head]!]! > high[lowest[highs.head]!]!) {
      runEnd = Math.max(highest[lows.head]!, lowest[highs.head]!)
      while (highest[lows.head]! >= runEnd) lows.head++
      while (lowest[highs.head]! >= runEnd) highs.head++
    }
    if (2 + cost[runEnd]! <= best) {
      best = 2 + cost[runEnd]!
      const length = runEnd - i
      step[i] = length
      // The average keeps the light.
      const average = Math.round((sums[i]! - sums[runEnd]!) / length)
      repeated[i] = Math.min(high[lowest[highs.head]!]!, Math.max(low[highest[lows.head]!]!, average))
    }
    cost[i] = best
    while (literals.tail > literals.head) {
      const last = ends[literals.tail - 1]!
      if (cost[last]! + last < best + i) break
      literals.tail--
    }
    ends[literals.tail++] = i
  }
}

/**
 * Writes a `.hdr` file. With `lossy`, bytes can change by one step, so that runs get longer.
 */
export function writeRadiance({ header, width, height, pixels }: RadianceImage, lossy = false): Buffer {
  const start = Buffer.from(`${header}-Y ${height} +X ${width}\n`, 'latin1')
  if (width < MIN_WIDTH || width > MAX_WIDTH) return Buffer.concat([start, pixels])
  const largest = height * 4 * (1 + width + Math.ceil(width / MAX_LITERALS))
  const output = Buffer.alloc(start.length + largest)
  let at = start.copy(output)
  const row: Workspace = {
    values: new Uint8Array(width),
    low: new Uint8Array(width),
    high: new Uint8Array(width),
    cost: new Uint32Array(width + 1),
    step: new Int16Array(width),
    repeated: new Uint8Array(width),
    sums: new Uint32Array(width + 1),
    queues: [new Uint32Array(width + 1), new Uint32Array(width + 1), new Uint32Array(width + 1)],
  }
  const { values, low, high, step, repeated } = row
  for (let y = 0; y < height; y++) {
    output[at++] = 2
    output[at++] = 2
    at = output.writeUInt16BE(width, at)
    for (let channel = 0; channel < 4; channel++) {
      for (let x = 0, input = y * width * 4 + channel; x < width; x++, input += 4) {
        const value = pixels[input]!
        const change = lossy && channel < 3 ? tolerance(value) : 0
        values[x] = value
        low[x] = value - change
        high[x] = value + change
      }
      planRow(row)
      for (let x = 0; x < width;) {
        const length = step[x]!
        if (length > 0) {
          output[at++] = 128 + length
          output[at++] = repeated[x]!
          x += length
        } else {
          output[at++] = -length
          for (const end = x - length; x < end; x++) output[at++] = values[x]!
        }
      }
    }
  }
  return output.subarray(0, at)
}

/** Small numbers stay, because one step changes them a lot. */
export const tolerance = (value: number): number => (value >= 64 && value < 255 ? 1 : 0)

/** The numbers for red, green and blue. */
export function decodeRgbe(pixels: Uint8Array): Float32Array {
  const output = new Float32Array((pixels.length / 4) * 3)
  for (let input = 0, i = 0; input < pixels.length; input += 4) {
    const exponent = pixels[input + 3]!
    const scale = exponent === 0 ? 0 : 2 ** (exponent - 136)
    for (let channel = 0; channel < 3; channel++) output[i++] = pixels[input + channel]! * scale
  }
  return output
}

export function encodeRgbe(colors: Float32Array): Uint8Array {
  const output = new Uint8Array((colors.length / 3) * 4)
  for (let input = 0, i = 0; input < colors.length; input += 3, i += 4) {
    const largest = Math.max(colors[input]!, colors[input + 1]!, colors[input + 2]!)
    if (!(largest > 0)) continue
    let exponent = Math.floor(Math.log2(largest)) + 129
    // After rounding, the largest number needs 8 bits, and not 9 or 7.
    while (Math.round(largest * 2 ** (136 - exponent)) > 255) exponent++
    while (Math.round(largest * 2 ** (137 - exponent)) <= 255) exponent--
    if (exponent < 1) continue
    const scale = 2 ** (136 - exponent)
    for (let channel = 0; channel < 3; channel++) {
      output[i + channel] = Math.round(colors[input + channel]! * scale)
    }
    output[i + 3] = exponent
  }
  return output
}
