import { readExr, resizeWindows, writeExr, type ExrChannel } from './exr.ts'
import type { ResolvedEnvironment } from './options.ts'
import { Unsupported, fit, shrink, type Size } from './pixels.ts'
import { decodeRgbe, encodeRgbe, readRadiance, tolerance, writeRadiance } from './radiance.ts'

/** What to do with one environment map. */
export interface EnvironmentJob {
  file: Uint8Array
  format: EnvironmentFormat
  settings: ResolvedEnvironment
  /** Whether an `.exr` file may use ZIP when it did not before. */
  zip: boolean
  /** Whether the engine cuts off light above `BRIGHTEST`. */
  cut: boolean
}

export type EnvironmentFormat = 'hdr' | 'exr'

export interface EnvironmentStats extends Size {
  bytes: number
}

export interface SqueezedEnvironment {
  data: Uint8Array
  before: EnvironmentStats
  after: EnvironmentStats
  /** What the user may want to know, in full sentences. */
  notes: string[]
}

/** Why a file stays as it is. */
export interface KeptEnvironment {
  kept: string
  /** The plugin cannot read the file. */
  unreadable?: true
}

/** The largest half float. */
const BRIGHTEST = 65_504
/** A new file has to be this much smaller, or it is not worth a change. */
const WORTH = 0.97
/** Browsers open ZIP faster than PIZ, so PIZ has to be this much smaller. */
const FASTER = 0.95
/** Half floats have 10 bits after the first one. With 7, they are as exact as a `.hdr` file. */
const LOSSY_BITS = 7

/** Stops when the new file does not contain what it should. */
function check(correct: boolean): void {
  if (!correct) throw new Error('the new file is not the same')
}

/** The light in each pixel, as an engine sees it. */
function visible(light: Float32Array, cut: boolean): Float32Array {
  for (let i = 0; i < light.length; i++) {
    if (light[i]! > BRIGHTEST && (cut || light[i] === Infinity)) light[i] = BRIGHTEST
  }
  return light
}

interface Changed {
  data: Uint8Array
  from: Size
  to: Size
  notes: string[]
}

const isSame = (a: Size, b: Size): boolean => a.width === b.width && a.height === b.height

function squeezeRadiance({ file, settings: { maxSize, lossy }, cut }: EnvironmentJob): Changed {
  const image = read(() => readRadiance(file))
  const to = maxSize === false ? image : fit(image, maxSize)
  const pixels = isSame(image, to)
    ? image.pixels
    : encodeRgbe(shrink(visible(decodeRgbe(image.pixels), cut), image, to, 3))
  const { width, height } = to
  const data = writeRadiance({ header: image.header, width, height, pixels }, lossy)
  const written = readRadiance(data).pixels
  let correct = written.length === pixels.length
  for (let i = 0; i < pixels.length; i++) {
    const allowed = lossy && i % 4 < 3 ? tolerance(pixels[i]!) : 0
    if (Math.abs(written[i]! - pixels[i]!) > allowed) correct = false
  }
  check(correct)
  return { data, from: image, to, notes: [] }
}

const isHalf = ({ bits }: ExrChannel): boolean => bits instanceof Uint16Array

const floatsOf = ({ bits }: ExrChannel): Float32Array =>
  bits instanceof Uint16Array
    ? new Float32Array(new Float16Array(bits.buffer))
    : new Float32Array(bits.slice().buffer)

/** Stores light as half floats, if `accept` agrees with each number and what becomes of it. */
function halves(
  channels: { name: string; light: Float32Array }[],
  accept: (value: number, half: number) => boolean,
): ExrChannel[] | undefined {
  const result: ExrChannel[] = []
  for (const { name, light } of channels) {
    const half = new Float16Array(light)
    for (let i = 0; i < light.length; i++) if (!accept(light[i]!, half[i]!)) return undefined
    result.push({ name, bits: new Uint16Array(half.buffer) })
  }
  return result
}

/** Rounds to numbers that are easier to compress. */
function round({ name, bits }: ExrChannel): ExrChannel {
  // Transparency is no light.
  if (name === 'A') return { name, bits }
  const [infinite, digits] = bits instanceof Uint16Array ? [0x7c00, 10] : [0x7f800000, 23]
  const step = 2 ** (digits - LOSSY_BITS)
  const isFinite = (value: number): boolean => (value & infinite) !== infinite
  const rounded = bits.map((value) => {
    const near = Math.round(value / step) * step
    // The largest numbers must not become infinite.
    return isFinite(near) || !isFinite(value) ? near : Math.floor(value / step) * step
  })
  return { name, bits: rounded }
}

/** Creates nothing when engines could not open the new file as well as the old one. */
function squeezeExr({ file, settings: { maxSize, lossy }, zip, cut }: EnvironmentJob): Changed | undefined {
  const image = read(() => readExr(file))
  const to = maxSize === false ? image : fit(image, maxSize)
  let { channels, attributes } = image
  const names = channels.map(({ name }) => name)
  if (['R', 'G', 'B'].every((name) => names.includes(name))) {
    // Engines use 1 when there is no channel for transparency.
    channels = channels.filter((one) => one.name !== 'A' || floatsOf(one).some((value) => value !== 1))
  }
  const withLight = (convert: (light: Float32Array) => Float32Array) =>
    channels.map((one) => ({ name: one.name, light: convert(floatsOf(one)) }))
  if (!isSame(image, to)) {
    attributes = resizeWindows(attributes, to)
    const smaller = withLight((light) => shrink(visible(light, cut), image, to, 1))
    channels =
      halves(smaller, (value) => Math.abs(value) <= BRIGHTEST) ??
      smaller.map(({ name, light }) => ({ name, bits: new Uint32Array(light.buffer) }))
  } else if (!channels.every(isHalf)) {
    // Many programs write half floats with 32 bits. The other ones only become half floats with a loss.
    const accept = lossy
      ? (value: number): boolean => Math.abs(value) <= BRIGHTEST
      : (value: number, half: number): boolean => Number.isFinite(value) && value === half
    channels =
      halves(
        withLight((light) => light),
        accept,
      ) ?? channels
  }
  if (lossy) channels = channels.map(round)

  const { width, height } = to
  const result = { width, height, attributes, channels }
  const canZip = zip || image.compression === 'ZIP' || image.compression === 'ZIPS'
  // Browsers need seconds to open a large PIZ file with exact numbers of 32 bits.
  const canPiz = lossy || !isSame(image, to) || channels.every(isHalf)
  const piz = canPiz ? writeExr(result, 'PIZ') : undefined
  const deflated = canZip ? writeExr(result, 'ZIP') : undefined
  const data = piz && deflated && piz.length > deflated.length * FASTER ? deflated : (piz ?? deflated)
  if (!data) return undefined
  const written = readExr(data).channels
  check(written.length === channels.length)
  for (const [i, { name, bits }] of written.entries()) {
    const wanted = channels[i]!
    check(name === wanted.name && Buffer.from(bits.buffer).equals(Buffer.from(wanted.bits.buffer)))
  }
  const { others } = image
  const [first, rest] = [others.slice(0, 4).join(', '), others.length - 4]
  const notes =
    others.length > 0
      ? [`Channels that engines do not show were removed: ${first}${rest > 0 ? ` and ${rest} more` : ''}.`]
      : []
  return { data, from: image, to, notes }
}

/** Opens a file of the user. Errors in here are about the file, and not about the plugin. */
class Unreadable extends Error {}
function read<Image>(open: () => Image): Image {
  try {
    return open()
  } catch (error) {
    if (error instanceof Unsupported) throw error
    throw new Unreadable('its data is broken', { cause: error })
  }
}

/** Makes an environment map smaller. Every new file is opened again and compared. */
export function squeezeEnvironment(job: EnvironmentJob): SqueezedEnvironment | KeptEnvironment {
  const { file, format, settings } = job
  try {
    const changed = (format === 'hdr' ? squeezeRadiance : squeezeExr)(job)
    if (!changed || changed.data.length > file.length * WORTH) {
      const isLossless = !settings.lossy && settings.maxSize === false
      return {
        kept: isLossless
          ? 'it cannot get much smaller without a loss. "environments" has settings that change more'
          : 'it cannot get much smaller',
      }
    }
    const { data, from, to, notes } = changed
    return {
      data,
      before: { width: from.width, height: from.height, bytes: file.length },
      after: { width: to.width, height: to.height, bytes: data.length },
      notes,
    }
  } catch (error) {
    if (error instanceof Unsupported || error instanceof Unreadable) {
      return { kept: error.message, unreadable: true }
    }
    throw error
  }
}
