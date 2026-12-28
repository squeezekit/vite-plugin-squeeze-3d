import { MeshoptEncoder } from 'meshoptimizer'
import { Storage, bytesOf, limitsOf, readAccessor, requireExtension, viewsOf } from './accessors.ts'
import type { Data, Kind, Numbers } from './accessors.ts'
import type { AnimationJson, Container, GltfJson, PrimitiveJson } from './container.ts'
import { reservedViews } from './extensions.ts'
import { TRIANGLES } from './measure.ts'
import type { GeometryFormat } from './options.ts'
import { removeKeys } from './resample.ts'

/** Positions get a grid with this many steps along the longest side of a mesh. */
const POSITION_STEPS = 2 ** 16
/** Other numbers are between -1 and 1, or close to it. */
const ROTATION_STEP = 2 ** -15
const COORDINATE_STEP = 2 ** -14
const DIRECTION_STEP = 2 ** -10

const primitivesOf = (json: GltfJson): PrimitiveJson[] =>
  (json.meshes ?? []).flatMap(({ primitives }) => primitives)

/** What the accessors are used for. The same data can have several uses. */
class Uses {
  readonly #uses = new Map<number, Set<string>>()

  constructor(json: GltfJson) {
    for (const { indices, attributes, targets = [] } of primitivesOf(json)) {
      this.add(indices, 'indices')
      for (const [name, index] of Object.entries(attributes)) this.add(index, name)
      for (const target of targets) {
        for (const [name, index] of Object.entries(target)) this.add(index, `target ${name}`)
      }
    }
    for (const skin of json.skins ?? []) this.add(skin.inverseBindMatrices, 'skin')
    for (const { channels, samplers } of json.animations ?? []) {
      for (const [index, { input, output }] of samplers.entries()) {
        this.add(input, 'times')
        const users = channels.filter(({ sampler }) => sampler === index)
        for (const { target } of users) this.add(output, `values ${target.path}`)
      }
    }
  }

  add(index: number | undefined, use: string): void {
    if (index !== undefined) this.#uses.set(index, (this.#uses.get(index) ?? new Set()).add(use))
  }

  numbers(): number[] {
    return [...this.#uses.keys()]
  }

  /** The use of an accessor, or an empty text when it has several. */
  only(index: number): string {
    const [use = '', ...others] = this.#uses.get(index) ?? []
    return others.length === 0 ? use : ''
  }
}

type Sampler = AnimationJson['samplers'][number]

/** Removes the keys of animations that engines can calculate from others. */
function shortenAnimations(json: GltfJson, data: Map<number, Data>, uses: Uses): void {
  const samplers = (json.animations ?? []).flatMap((animation) => animation.samplers)
  /** Samplers can share their times, and need different ones after this. */
  const lists = new Map<number, { times: Numbers; samplers: Sampler[] }[]>()
  for (const sampler of samplers) {
    const [input, output] = [data.get(sampler.input), data.get(sampler.output)]
    let times = input?.array
    if (!times) continue
    const { interpolation = 'LINEAR' } = sampler
    const use = uses.only(sampler.output)
    if (
      /^values (?:translation|rotation|scale|weights)$/.test(use) &&
      interpolation !== 'CUBICSPLINE' &&
      samplers.filter((other) => other.output === sampler.output).length === 1 &&
      times instanceof Float32Array &&
      output?.array instanceof Float32Array &&
      output.array.length % times.length === 0
    ) {
      const [keys, values] = [times.slice(), output.array.slice()]
      const kind = interpolation === 'STEP' ? 'step' : use === 'values rotation' ? 'slerp' : 'lerp'
      const count = removeKeys(keys, values, kind)
      if (count < keys.length) {
        times = keys.slice(0, count)
        data.set(sampler.output, { ...output, array: values.slice(0, (values.length / keys.length) * count) })
      }
    }
    const list = lists.get(sampler.input) ?? []
    lists.set(sampler.input, list)
    const same = list.find((other) => Buffer.compare(bytesOf(other.times), bytesOf(times)) === 0)
    if (same) same.samplers.push(sampler)
    else list.push({ times, samplers: [sampler] })
  }
  for (const [index, list] of lists) {
    const original = data.get(index)!
    const isOriginal = ({ times }: { times: Numbers }): boolean => times === original.array
    // One list can have the old number, unless something else needs the original times.
    const isFree = uses.only(index) !== '' && !list.some(isOriginal)
    for (const [i, entry] of list.entries()) {
      if (isOriginal(entry)) continue
      const changed = { ...original, array: entry.times }
      if (i === 0 && isFree) data.set(index, changed)
      else {
        const added = json.accessors!.push({ ...json.accessors![index]! }) - 1
        data.set(added, changed)
        uses.add(added, 'times')
        for (const sampler of entry.samplers) sampler.input = added
      }
    }
  }
}

type Whole = typeof Int16Array | typeof Uint16Array | typeof Uint8Array

/** Stores numbers up to 1 as whole numbers. `bits` is how exact they are. */
function toWhole({ array, size }: Data, Type: Whole, bits: number): Data {
  const sign = Type === Int16Array ? 1 : 0
  const steps = 2 ** (bits - sign) - 1
  const largest = 2 ** (Type.BYTES_PER_ELEMENT * 8 - sign) - 1
  const convert = (value: number): number => Math.round((Math.round(value * steps) / steps) * largest)
  return { array: Type.from(Array.from(array, convert)), size, normalized: true }
}

/**
 * Stores weights with one byte each. Together they stay 1, and none that moves a vertex becomes zero:
 * `three-vrm` looks for these to hide the head from the eyes of the avatar.
 */
function toWeights({ array, size }: Data): Data {
  const result = new Uint8Array(array.length)
  for (let start = 0; start < array.length; start += size) {
    const weights = Array.from(array.subarray(start, start + size))
    const sum = weights.reduce((total, weight) => total + weight, 0)
    if (sum <= 0) continue
    const bytes = weights.map((weight) => (weight > 0 ? Math.max(1, Math.round((weight / sum) * 255)) : 0))
    // What is missing or too much goes to the largest weight, where it matters least.
    const rest = 255 - bytes.reduce((total, weight) => total + weight, 0)
    bytes[bytes.indexOf(Math.max(...bytes))]! += rest
    result.set(bytes, start)
  }
  return { array: result, size, normalized: true }
}

/** Rounds numbers to a multiple of a power of two. What is left has many zeros, which compress well. */
const snap = (data: Data, step: number): Data =>
  step > 0 ? { ...data, array: data.array.map((value) => Math.round(value / step) * step) } : data

function stepOf(data: Data): number {
  const { min, max } = limitsOf(data)
  const longest = Math.max(...max.map((value, i) => value - min[i]!))
  return longest > 0 ? 2 ** Math.ceil(Math.log2(longest)) / POSITION_STEPS : 0
}

/** The grid for all positions. The changes of a morph target need the same one as the shape itself. */
function positionSteps(json: GltfJson, data: ReadonlyMap<number, Data>): Map<number, number> {
  const steps = new Map<number, number>()
  for (const { attributes, targets = [] } of primitivesOf(json)) {
    const position = data.get(attributes['POSITION'] ?? -1)
    if (!position) continue
    const step = stepOf(position)
    for (const index of [attributes, ...targets].flatMap((list) => list['POSITION'] ?? [])) {
      steps.set(index, Math.min(step, steps.get(index) ?? Infinity))
    }
  }
  return steps
}

/** Stores the same with smaller numbers. The precision is the one of `squeezeGeometry`. */
function convert(data: Data, use: string, meshopt: boolean, positionStep: number): Data {
  const { array } = data
  const isWithin = (min: number): boolean => array.every((value) => value >= min && value <= 1)
  if (use === 'indices') {
    // The largest number can have a special meaning.
    const isSmall = array instanceof Uint32Array && array.every((vertex) => vertex < 65_535)
    return isSmall ? { ...data, array: Uint16Array.from(array) } : data
  }
  if (use.startsWith('JOINTS_')) {
    return array.every((joint) => joint < 256) ? { ...data, array: Uint8Array.from(array) } : data
  }
  if (!(array instanceof Float32Array)) return data
  if (use === 'NORMAL' || use === 'TANGENT') {
    return isWithin(-1) ? toWhole(data, Int16Array, meshopt ? 10 : 16) : data
  }
  if (use.startsWith('COLOR_')) {
    if (!isWithin(0)) return data
    return meshopt ? toWhole(data, Uint8Array, 8) : toWhole(data, Uint16Array, 16)
  }
  if (use.startsWith('TEXCOORD_') && isWithin(0)) return toWhole(data, Uint16Array, meshopt ? 14 : 16)
  if (use === 'WEIGHTS_0') return isWithin(0) ? toWeights(data) : data
  if (!meshopt) return data
  if (use.startsWith('TEXCOORD_')) return snap(data, COORDINATE_STEP)
  if (use === 'POSITION' || use === 'target POSITION') return snap(data, positionStep)
  if (use === 'target NORMAL' || use === 'target TANGENT') return snap(data, DIRECTION_STEP)
  if (use === 'values rotation') return snap(data, ROTATION_STEP)
  if (use === 'values translation') return snap(data, stepOf(data))
  return data
}

/**
 * Makes triangles and animations smaller, and leaves the number of everything as it is: nodes,
 * meshes, vertices, triangles, morph targets, materials, accessors and buffer views. Extensions such
 * as VRM refer to all of these, and still find what they mean.
 */
export async function squeezeInPlace(original: Container, format: GeometryFormat): Promise<Container> {
  await MeshoptEncoder.ready
  const meshopt = format === 'meshopt'
  const json = structuredClone(original.json)
  const container = { ...original, json }
  const reserved = reservedViews(json)
  const uses = new Uses(json)
  const data = new Map<number, Data>()
  for (const index of uses.numbers()) {
    const accessor = json.accessors?.[index]
    if (!accessor || viewsOf(accessor).some((view) => reserved.has(view))) continue
    const found = readAccessor(container, index)
    if (found) data.set(index, found)
  }
  const [changed, kept] = [new Set<number>(), new Set(reserved)]
  for (const [index, accessor] of (json.accessors ?? []).entries()) {
    for (const view of viewsOf(accessor)) (data.has(index) ? changed : kept).add(view)
  }

  shortenAnimations(json, data, uses)
  const steps = positionSteps(json, data)
  const meshes = new Map<number, number>()
  const [strips, severalWeights] = [new Set<number | undefined>(), new Set<number | undefined>()]
  for (const [mesh, { primitives }] of (json.meshes ?? []).entries()) {
    for (const { attributes, targets = [], indices, mode = TRIANGLES } of primitives) {
      for (const index of [attributes, ...targets].flatMap((list) => Object.values(list))) {
        if (!meshes.has(index)) meshes.set(index, mesh)
      }
      if (mode !== TRIANGLES) strips.add(indices)
      // These would have to be 1 together with others.
      if ('WEIGHTS_1' in attributes) severalWeights.add(attributes['WEIGHTS_0'])
    }
  }
  const storage = new Storage()
  let needsExtension = false
  for (const [index, before] of data) {
    const use = uses.only(index)
    const after = severalWeights.has(index) ? before : convert(before, use, meshopt, steps.get(index) ?? 0)
    needsExtension ||= /^(?:NORMAL|TANGENT)$/.test(use) && after !== before
    const mesh = meshes.get(index)
    const kind: Kind =
      use === 'indices'
        ? { triangles: !strips.has(index) && after.array.length % 3 === 0 }
        : mesh === undefined
          ? // Loaders do not agree on how long an element of these is.
            { loose: use === 'values weights' }
          : { mesh, morph: use.startsWith('target ') }
    json.accessors![index] = storage.accessor(json.accessors![index]!, after, kind)
  }
  const result = storage.write(
    container,
    [...changed].filter((view) => !kept.has(view)),
    meshopt,
  )
  return needsExtension ? { ...result, json: requireExtension(result.json, 'KHR_mesh_quantization') } : result
}
