import { digest } from '@squeezekit/core'
import { MeshoptEncoder } from 'meshoptimizer'
import type { AccessorJson, BufferViewJson, Container, GltfJson } from './container.ts'
import { COMPONENTS } from './measure.ts'

const TYPES = {
  5120: Int8Array,
  5121: Uint8Array,
  5122: Int16Array,
  5123: Uint16Array,
  5125: Uint32Array,
  5126: Float32Array,
} as const
export type Numbers = InstanceType<(typeof TYPES)[keyof typeof TYPES]>

/** All numbers of an accessor, one after the other. */
export interface Data {
  array: Numbers
  /** Numbers for each vertex or key. */
  size: number
  normalized: boolean
}

/** What a buffer view is for on the graphics card. */
const VERTICES = 34962
const INDICES = 34963
/** A compressed buffer view needs this many bytes more for its description. */
const DESCRIPTION = 150

export const bytesOf = ({ buffer, byteOffset, byteLength }: Numbers): Uint8Array =>
  new Uint8Array(buffer, byteOffset, byteLength)

const typeOf = (array: Numbers): number =>
  Number(Object.entries(TYPES).find(([, Type]) => array instanceof Type)![0])

/** The buffer views that an accessor uses. */
export const viewsOf = ({ bufferView, sparse }: AccessorJson): number[] =>
  [bufferView, sparse?.indices.bufferView, sparse?.values.bufferView].filter((view) => view !== undefined)

/** Reads an accessor, or returns nothing when it is stored in a way that is not known here. */
export function readAccessor({ json, buffers }: Container, index: number): Data | undefined {
  const accessor = json.accessors?.[index]
  if (!accessor || accessor.extensions) return undefined
  const { count, type, componentType, bufferView, byteOffset = 0, normalized = false, sparse } = accessor
  const Type = TYPES[componentType as keyof typeof TYPES]
  const size = COMPONENTS[type]
  // The columns of small matrices can have gaps between them.
  if (!count || !Type || !size || /^MAT[23]$/.test(type)) return undefined
  const element = size * Type.BYTES_PER_ELEMENT

  const read = (number: number, offset: number, length: number, bytes: number): Uint8Array | undefined => {
    const view = json.bufferViews?.[number]
    const source = view && buffers[view.buffer]
    if (!source || view.extensions) return undefined
    const { byteOffset: start = 0, byteStride: stride = bytes } = view
    if (offset + (length - 1) * stride + bytes > view.byteLength) return undefined
    const result = new Uint8Array(length * bytes)
    for (let i = 0; i < length; i++) {
      const from = start + offset + i * stride
      result.set(source.subarray(from, from + bytes), i * bytes)
    }
    return result
  }
  const all =
    bufferView === undefined ? new Uint8Array(count * element) : read(bufferView, byteOffset, count, element)
  if (!all) return undefined
  if (sparse) {
    const { indices, values } = sparse
    const Index = TYPES[indices.componentType as keyof typeof TYPES]
    const places = read(indices.bufferView, indices.byteOffset ?? 0, sparse.count, Index.BYTES_PER_ELEMENT)
    const changes = read(values.bufferView, values.byteOffset ?? 0, sparse.count, element)
    if (!places || !changes) return undefined
    for (const [i, place] of new Index(places.buffer as ArrayBuffer).entries()) {
      all.set(changes.subarray(i * element, (i + 1) * element), place * element)
    }
  }
  const array = new Type(all.buffer as ArrayBuffer)
  // JSON has no way to write the limits of such numbers.
  return array.every(Number.isFinite) ? { array, size, normalized } : undefined
}

export function limitsOf({ array, size }: Data): { min: number[]; max: number[] } {
  const min = Array.from({ length: size }, () => Infinity)
  const max = min.map(() => -Infinity)
  for (const [i, value] of array.entries()) {
    min[i % size] = Math.min(min[i % size]!, value)
    max[i % size] = Math.max(max[i % size]!, value)
  }
  return { min, max }
}

/** Every element of a vertex starts at a multiple of four bytes. */
function padded({ array, size }: Data): { bytes: Uint8Array; stride: number } {
  const bytes = bytesOf(array)
  const element = size * array.BYTES_PER_ELEMENT
  const stride = Math.ceil(element / 4) * 4
  if (stride === element) return { bytes, stride }
  const result = new Uint8Array((bytes.length / element) * stride)
  for (let i = 0; i < bytes.length / element; i++) {
    result.set(bytes.subarray(i * element, (i + 1) * element), i * stride)
  }
  return { bytes: result, stride }
}

/** The elements that are not zero. PixiJS 3D cannot read a list without any, so there is always one. */
function changesOf({ array, size }: Data): { places: Numbers; values: Numbers } {
  const places: number[] = []
  for (let i = 0; i < array.length / size; i++) {
    if (array.subarray(i * size, (i + 1) * size).some((value) => value !== 0)) places.push(i)
  }
  if (places.length === 0) places.push(0)
  const values = array.slice(0, places.length * size)
  for (const [i, place] of places.entries()) {
    values.set(array.subarray(place * size, (place + 1) * size), i * size)
  }
  const Type = places.at(-1)! < 65_535 ? Uint16Array : Uint32Array
  return { places: Type.from(places), values }
}

type Mode = 'ATTRIBUTES' | 'TRIANGLES' | 'INDICES'

/** Whether Meshopt can compress elements with this many bytes. */
const fits = (mode: Mode, stride: number): boolean => (mode === 'ATTRIBUTES' ? stride % 4 === 0 : stride > 1)

/** Data that is stored together in one buffer view. */
interface View {
  parts: Uint8Array[]
  byteLength: number
  /** Bytes from one element to the next. */
  stride: number
  /** How Meshopt can compress it. */
  mode?: Mode
  target?: number
  /** Where data starts, by its content. */
  known: Map<string, number>
  /** What uses it, and gets its number at the end. */
  users: { bufferView?: number }[]
}

/** How an accessor is used. */
export type Kind =
  /** Vertices of the mesh with this number. */
  | { mesh: number; morph?: boolean }
  | { triangles: boolean }
  /** `loose` data cannot be compressed. */
  | { loose?: boolean }

/** Collects new data for accessors. The same data is only stored once. */
export class Storage {
  readonly #views = new Map<string, View>()

  #add(
    user: { bufferView?: number; byteOffset?: number },
    name: string,
    bytes: Uint8Array,
    options: Pick<View, 'stride' | 'mode' | 'target'>,
  ): void {
    const key = `${name} ${options.stride} ${options.mode}`
    const empty: View = { ...options, parts: [], byteLength: 0, known: new Map(), users: [] }
    const view = this.#views.get(key) ?? empty
    this.#views.set(key, view)
    const content = digest(bytes)
    if (!view.known.has(content)) {
      view.known.set(content, view.byteLength)
      view.parts.push(bytes)
      view.byteLength += bytes.byteLength
    }
    view.users.push(user)
    user.byteOffset = view.known.get(content)!
  }

  /** Returns the description of an accessor with other data. */
  accessor(before: AccessorJson, data: Data, kind: Kind): AccessorJson {
    const { array, size, normalized } = data
    const element = size * array.BYTES_PER_ELEMENT
    const {
      bufferView: _view,
      byteOffset: _offset,
      sparse: _sparse,
      normalized: _normalized,
      ...rest
    } = before
    const after: AccessorJson = { ...rest, componentType: typeOf(array), count: array.length / size }
    if (normalized) after.normalized = true
    if (after.min || after.max) Object.assign(after, limitsOf(data))
    if ('triangles' in kind) {
      const mode = kind.triangles ? 'TRIANGLES' : 'INDICES'
      this.#add(after, 'indices', bytesOf(array), { stride: element, mode, target: INDICES })
    } else if ('mesh' in kind) {
      const { places, values } = kind.morph ? changesOf(data) : { places: undefined, values: array }
      if (places && places.byteLength + values.byteLength < array.byteLength) {
        const indices = { bufferView: 0, componentType: typeOf(places) }
        after.sparse = { count: places.length, indices, values: { bufferView: 0 } }
        this.#add(indices, 'places', bytesOf(places), { stride: places.BYTES_PER_ELEMENT, mode: 'INDICES' })
        this.#add(after.sparse.values, 'changes', bytesOf(values), { stride: element, mode: 'ATTRIBUTES' })
      } else {
        const { bytes, stride } = padded(data)
        const name = `${kind.morph ? 'morph' : 'mesh'} ${kind.mesh}`
        this.#add(after, name, bytes, { stride, mode: 'ATTRIBUTES', target: VERTICES })
      }
    } else {
      this.#add(after, 'other', bytesOf(array), {
        stride: element,
        ...(kind.loose ? {} : { mode: 'ATTRIBUTES' as const }),
      })
    }
    return after
  }

  /**
   * Adds the data to a file. New buffer views use the `free` numbers first. All others keep their
   * number, because extensions can refer to them.
   */
  write({ json, ...container }: Container, free: readonly number[], meshopt: boolean): Container {
    const views = [...(json.bufferViews ?? [])]
    const left = free.toSorted((a, b) => a - b)
    const [binary, decoded] = [container.buffers.length, container.buffers.length + 1]
    const chunks: Uint8Array[] = []
    let [length, decodedLength] = [0, 0]
    const append = (bytes: Uint8Array): number => {
      const start = length
      const gap = (4 - (bytes.byteLength % 4)) % 4
      chunks.push(bytes, new Uint8Array(gap))
      length += bytes.byteLength + gap
      return start
    }
    for (const { parts, byteLength, stride, mode, target, users } of this.#views.values()) {
      const bytes = Buffer.concat(parts)
      const count = byteLength / stride
      const packed =
        meshopt && mode && fits(mode, stride)
          ? MeshoptEncoder.encodeGltfBuffer(bytes, count, stride, mode)
          : bytes
      const view: BufferViewJson = { buffer: binary, byteLength }
      if (target === VERTICES) view.byteStride = stride
      if (target) view.target = target
      if (packed.byteLength + DESCRIPTION < byteLength) {
        view.buffer = decoded
        view.byteOffset = decodedLength
        decodedLength += Math.ceil(byteLength / 4) * 4
        const place = { buffer: binary, byteOffset: append(packed), byteLength: packed.byteLength }
        view.extensions = { EXT_meshopt_compression: { ...place, byteStride: stride, mode, count } }
      } else view.byteOffset = append(bytes)
      const number = left.shift() ?? views.length
      views[number] = view
      for (const user of users) user.bufferView = number
    }
    for (const number of left.toReversed()) {
      if (number === views.length - 1) views.pop()
      else views[number] = { buffer: binary, byteLength: Math.min(4, length) }
    }
    const result: GltfJson = { ...json, bufferViews: views }
    result.buffers = [...(json.buffers ?? []), { byteLength: length }]
    const buffers = [...container.buffers, Buffer.concat(chunks)]
    if (decodedLength === 0) return { ...container, json: result, buffers }
    const extensions = { EXT_meshopt_compression: { fallback: true } }
    result.buffers.push({ byteLength: decodedLength, extensions })
    return {
      ...container,
      json: requireExtension(result, 'EXT_meshopt_compression'),
      buffers: [...buffers, undefined],
    }
  }
}

/** Says that nobody can open the file without an extension. */
export const requireExtension = (json: GltfJson, name: string): GltfJson => ({
  ...json,
  extensionsUsed: [...new Set([...(json.extensionsUsed ?? []), name])],
  extensionsRequired: [...new Set([...(json.extensionsRequired ?? []), name])],
})
