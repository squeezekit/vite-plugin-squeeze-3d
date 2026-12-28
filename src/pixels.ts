/** A file that the plugin leaves as it is. The message says why, and continues a sentence. */
export class Unsupported extends Error {
  override name = 'Unsupported'
}

export interface Size {
  width: number
  height: number
}

/** The size with its longest side at `longest`. Smaller pictures stay as they are. */
export function fit({ width, height }: Size, longest: number): Size {
  const factor = longest / Math.max(width, height)
  if (factor >= 1) return { width, height }
  return {
    width: Math.max(1, Math.round(width * factor)),
    height: Math.max(1, Math.round(height * factor)),
  }
}

/**
 * Makes a picture smaller. Each new pixel is the average of the area that it covers, so the whole
 * picture gives as much light as before. Sharper filters draw dark rings around a sun.
 */
export function shrink(pixels: Float32Array, from: Size, to: Size, channels: number): Float32Array {
  const output = new Float32Array(to.width * to.height * channels)
  const [stepX, stepY] = [from.width / to.width, from.height / to.height]
  const row = new Float64Array(to.width * channels)
  const sums = new Float64Array(to.width * channels)
  /** The new pixels that a pixel belongs to: the first one, and its share of it. */
  const shares = (
    length: number,
    step: number,
    limit: number,
  ): { index: Uint32Array; first: Float64Array } => {
    const index = new Uint32Array(length)
    const first = new Float64Array(length)
    for (let i = 0; i < length; i++) {
      const target = Math.min(limit - 1, Math.floor(i / step + 1e-9))
      const border = target === limit - 1 ? length : (target + 1) * step
      index[i] = target
      first[i] = Math.min(1, border - i)
    }
    return { index, first }
  }
  const x = shares(from.width, stepX, to.width)
  const y = shares(from.height, stepY, to.height)
  const area = stepX * stepY

  for (let line = 0, input = 0; line < from.height; line++) {
    row.fill(0)
    for (let column = 0; column < from.width; column++) {
      const target = x.index[column]! * channels
      const share = x.first[column]!
      for (let channel = 0; channel < channels; channel++) {
        // One pixel without a real value must not destroy its neighbors.
        const value = pixels[input++]! || 0
        row[target + channel]! += value * share
        if (share < 1) row[target + channels + channel]! += value * (1 - share)
      }
    }
    const share = y.first[line]!
    const start = y.index[line]! * row.length
    for (let i = 0; i < row.length; i++) sums[i]! += row[i]! * share
    const next = line + 1 === from.height ? undefined : y.index[line + 1]!
    if (share < 1 || next !== y.index[line]) {
      for (let i = 0; i < row.length; i++) {
        output[start + i] = sums[i]! / area
        sums[i] = row[i]! * (1 - share)
      }
    }
  }
  return output
}
