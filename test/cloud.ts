/** Creates files with Gaussian splats, and other `.ply` files. */

export interface Cloud {
  count: number
  /** All numbers of a splat, by the name of the property. */
  numbers: Record<string, Float32Array>
}

export const NAMES = [
  'x',
  'y',
  'z',
  'f_dc_0',
  'f_dc_1',
  'f_dc_2',
  'opacity',
  'scale_0',
  'scale_1',
  'scale_2',
  'rot_0',
  'rot_1',
  'rot_2',
  'rot_3',
]
export const C0 = 0.28209479177387814

/** The same numbers in every test. */
export function randomFrom(seed: number): () => number {
  let state = seed
  return () => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff
    return state / 0x7fffffff
  }
}

/**
 * Splats in a grid, a bit moved, so that tests find each one again by its rounded position. `rest` is how
 * many numbers for reflections a splat has: 0, 9, 24 or 45.
 */
export function drawCloud({ count = 1000, rest = 0 } = {}): Cloud {
  const random = randomFrom(count + rest)
  const side = Math.ceil(Math.cbrt(count))
  const names = [...NAMES, ...Array.from({ length: rest }, (_, i) => `f_rest_${i}`)]
  const numbers = Object.fromEntries(names.map((name) => [name, new Float32Array(count)]))
  const spread = (from: number, to: number): number => from + random() * (to - from)
  for (let i = 0; i < count; i++) {
    const cell = [i % side, Math.floor(i / side) % side, Math.floor(i / side ** 2)]
    for (const [axis, name] of ['x', 'y', 'z'].entries()) numbers[name]![i] = cell[axis]! + spread(-0.4, 0.4)
    for (let j = 0; j < 3; j++) {
      numbers[`f_dc_${j}`]![i] = spread(-1.7, 1.7)
      numbers[`scale_${j}`]![i] = spread(-6, -1)
    }
    // Rotations do not have to be normalized.
    for (let j = 0; j < 4; j++) numbers[`rot_${j}`]![i] = spread(-2, 2)
    numbers['opacity']![i] = spread(-4, 6)
    for (let j = 0; j < rest; j++) numbers[`f_rest_${j}`]![i] = spread(-0.9, 0.9)
  }
  return { count, numbers }
}

export interface PlySettings {
  comments?: string[]
  /** Lines in front of `end_header`. */
  extra?: string[]
  format?: string
  type?: string
  /** Splats in the header, when it is not the real number. */
  claimed?: number
}

export function writeCloud({ count, numbers }: Cloud, settings: PlySettings = {}): Buffer {
  const { comments = [], extra = [], format = 'binary_little_endian', type = 'float' } = settings
  const columns = Object.values(numbers)
  const header = [
    'ply',
    `format ${format} 1.0`,
    ...comments.map((text) => `comment ${text}`),
    `element vertex ${settings.claimed ?? count}`,
    ...Object.keys(numbers).map((name) => `property ${type} ${name}`),
    ...extra,
    'end_header\n',
  ].join('\n')
  const rows = new Float32Array(count * columns.length)
  for (let i = 0; i < count; i++) {
    for (const [j, column] of columns.entries()) rows[i * columns.length + j] = column[i]!
  }
  return Buffer.concat([Buffer.from(header), Buffer.from(rows.buffer)])
}

/** A mesh with one triangle, and with colors, as other programs write it. */
export const MESH = Buffer.from(
  [
    'ply\nformat ascii 1.0\ncomment made by hand\nelement vertex 3',
    ...['x', 'y', 'z', 'red', 'green', 'blue'].map((name) => `property float ${name}`),
    'element face 1\nproperty list uchar int vertex_indices\nend_header',
    '0 0 0 1 0 0\n1 0 0 0 1 0\n0 1 0 0 0 1\n3 0 1 2\n',
  ].join('\n'),
)
