import { Unsupported } from './pixels.ts'

/** A part of a `.ply` file with rows of numbers, such as `vertex` or `face`. */
export interface PlyElement {
  name: string
  count: number
  properties: { type: string; name: string }[]
}

export interface PlyHeader {
  format: string
  /** The lines with comments, as they are in the file. */
  comments: string[]
  elements: PlyElement[]
  /** Where the numbers start. */
  bytes: number
}

/** Where the numbers of a splat are, counted in numbers from the start of its row. */
export interface SplatLayout {
  splats: number
  /** Numbers in each row. */
  stride: number
  center: number[]
  scale: number[]
  /** W, X, Y and Z. */
  rotation: number[]
  opacity: number
  /** The color from all sides. */
  color: number[]
  /** How the color changes with the direction: all numbers for red, then for green, then for blue. */
  harmonics: number[]
}

/** More than this is no header. */
export const LONGEST_HEADER = 65_536
const END = '\nend_header\n'
const PLY = 'ply\n'

const numbered = (name: string, count: number): string[] =>
  Array.from({ length: count }, (_, i) => `${name}_${i}`)

/** What every file with splats has. */
const CENTER = ['x', 'y', 'z']
const SCALE = numbered('scale', 3)
const ROTATION = numbered('rot', 4)
const COLOR = numbered('f_dc', 3)
const REQUIRED = [...CENTER, ...SCALE, ...ROTATION, ...COLOR, 'opacity']
/** Many programs write them, but no viewer reads them. */
const UNUSED = new Set(['nx', 'ny', 'nz'])
/** Three colors for each number of a degree: 0, 3, 8 or 15. */
const HARMONICS = [0, 9, 24, 45]

/** Reads the lines at the start of a `.ply` file. Creates nothing when it cannot be one. */
export function readPlyHeader(start: Uint8Array): PlyHeader | undefined {
  const text = Buffer.from(start.buffer, start.byteOffset, start.byteLength).toString('latin1')
  const end = text.indexOf(END)
  if (!text.startsWith(PLY) || end < 0) return undefined
  const header: PlyHeader = { format: '', comments: [], elements: [], bytes: end + END.length }
  for (const line of text.slice(PLY.length, end).split('\n')) {
    const words = line.split(' ')
    const [keyword, first = '', second = ''] = words
    if (keyword === 'comment') header.comments.push(line)
    else if (keyword === 'format') header.format = first
    else if (keyword === 'element')
      header.elements.push({ name: first, count: Number(second), properties: [] })
    else if (keyword === 'property' && header.elements.length > 0) {
      header.elements.at(-1)!.properties.push({ type: first, name: words.at(-1)! })
    } else return undefined
  }
  return header
}

/** Finds the splats in a `.ply` file, or says why the file has to stay as it is. */
export function findSplats(header: PlyHeader | undefined, fileBytes: number): SplatLayout {
  if (!header) throw new Unsupported('it has no header that the plugin can read')
  const { elements, format } = header
  if (elements.some(({ name }) => name === 'chunk'))
    throw new Unsupported('its splats are compressed already')
  const vertex = elements.find(({ name }) => name === 'vertex')
  const names = vertex?.properties.map(({ name }) => name) ?? []
  // Most `.ply` files are something else.
  if (!vertex || REQUIRED.some((name) => !names.includes(name))) {
    throw new Unsupported('it has a mesh or points, and no splats')
  }
  if (format !== 'binary_little_endian') throw new Unsupported(`its numbers are stored as ${format}`)
  const other = elements.find((element) => element !== vertex)
  if (other) throw new Unsupported(`it also has "${other.name}", which other formats cannot store`)
  const rest = names.filter((name) => /^f_rest_\d+$/.test(name))
  const known = new Set([...REQUIRED, ...rest, ...UNUSED])
  const unknown = names.find((name) => !known.has(name))
  if (unknown) throw new Unsupported(`its splats also have "${unknown}", which other formats cannot store`)
  const harmonics = numbered('f_rest', rest.length)
  if (!HARMONICS.includes(rest.length) || harmonics.some((name) => !rest.includes(name))) {
    throw new Unsupported(`its splats have ${rest.length} numbers for reflections, and not 9, 24 or 45`)
  }
  const wrong = vertex.properties.find(({ type }) => type !== 'float' && type !== 'float32')
  if (wrong) throw new Unsupported(`"${wrong.name}" is stored as ${wrong.type}, and not as float`)
  if (new Set(names).size < names.length) throw new Unsupported('it has two properties with the same name')
  const { count: splats } = vertex
  const stride = names.length
  if (!Number.isInteger(splats) || splats < 1) throw new Unsupported('it has no splats')
  const missing = header.bytes + splats * stride * 4 - fileBytes
  if (missing > 0) throw new Unsupported('it is not complete')
  if (missing < 0) throw new Unsupported('it has more data than its header says')
  const at = (wanted: string[]): number[] => wanted.map((name) => names.indexOf(name))
  return {
    splats,
    stride,
    center: at(CENTER),
    scale: at(SCALE),
    rotation: at(ROTATION),
    opacity: names.indexOf('opacity'),
    color: at(COLOR),
    harmonics: at(harmonics),
  }
}
