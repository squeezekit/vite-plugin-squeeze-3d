import {
  MathUtils,
  Primitive,
  type Accessor,
  type Document,
  type Node,
  type mat4,
  type vec3,
  type vec4,
} from '@gltf-transform/core'
import type { InstancedMesh } from '@gltf-transform/extensions'
import { compactPrimitive, weldPrimitive } from '@gltf-transform/functions'
import { MeshoptSimplifier } from 'meshoptimizer'

/** How far a surface may move, in pixels on the screen. With one pixel, skin shows through clothes. */
const MOVE = 0.5
/** What other changes count as, also in pixels. A normal can turn by about 7 degrees. */
const NORMAL = 4
const COLOR = 8
/** A corner that follows another bone is only visible when the model moves. This keeps elbows and knees. */
const BONE = 15
/** Bones and morph targets can move single corners far, and an average over the surface hides them. */
const MOVED = 2
/** meshoptimizer compares 32 numbers at most, so bones and morph targets share these. */
const SLOTS = 3
/** Corners in the same place touch each other. This is a part of the size of the model. */
const TOUCH = 1e-5
/** How many places of corners are compared for each part. With more, its whole border stays. */
const PLACES = 300_000

/** A place where a scene shows a mesh. */
interface Use {
  /** One matrix, or one for each bone. */
  matrices: mat4[]
  /** The bones that move each corner. */
  joints: Accessor[]
  weights: Accessor[]
  /** Copies of the mesh from `EXT_mesh_gpu_instancing`. */
  instances: mat4[]
  /** How large the mesh can get there. */
  scale: number
}

interface Part {
  primitive: Primitive
  indices: Uint32Array
  positions: Float32Array
  uses: Use[]
  /** The corners at open edges, where another part can continue. */
  border: number[]
  /** Where these corners are in the scene, for each use and instance. */
  touches: Float32Array[]
  /** Whether there are too many of them to compare. */
  isCrowded: boolean
}

/** Numbers for each corner, and how much a difference of 1 counts, in the units of the mesh. */
interface Column {
  values: Float32Array
  size: number
  offset: number
  worth: number
}

/** All numbers of an accessor, as an engine sees them. */
function numbers(accessor: Accessor): Float32Array {
  const size = accessor.getElementSize()
  const values = new Float32Array(accessor.getCount() * size)
  const element: number[] = []
  for (let i = 0; i < accessor.getCount(); i++) values.set(accessor.getElement(i, element), i * size)
  return values
}

const multiply = (a: mat4, b: mat4): mat4 =>
  Array.from({ length: 16 }, (_, i) => {
    const [row, column] = [i % 4, i - (i % 4)]
    return [0, 1, 2, 3].reduce((sum, k) => sum + a[row + k * 4]! * b[column + k]!, 0)
  }) as mat4

/** One of the three coordinates of a point after a matrix. */
const placeOn = (axis: number, m: mat4, x: number, y: number, z: number): number =>
  m[axis]! * x + m[axis + 4]! * y + m[axis + 8]! * z + m[axis + 12]!

const scaleOf = (m: mat4): number =>
  Math.max(...[0, 4, 8].map((i) => Math.hypot(m[i]!, m[i + 1]!, m[i + 2]!)))

const largest = (values: Iterable<number>): number => {
  let found = 0
  for (const value of values) found = Math.max(found, Math.abs(value))
  return found
}

/** How large the animations make a node, compared to its size in the scene. */
function growthIn(document: Document): (node: Node) => number {
  const scales = new Map<Node, number>()
  for (const animation of document.getRoot().listAnimations()) {
    for (const channel of animation.listChannels()) {
      const [node, output] = [channel.getTargetNode(), channel.getSampler()?.getOutput()]
      if (!node || !output || channel.getTargetPath() !== 'scale') continue
      scales.set(node, Math.max(scales.get(node) ?? 0, largest(numbers(output))))
    }
  }
  return (start) => {
    let growth = 1
    for (let node: Node | null = start; node; node = node.getParentNode()) {
      const animated = scales.get(node)
      // A node that starts with the size 0 has no useful number.
      if (animated) growth *= Math.max(1, animated / (Math.min(...node.getScale().map(Math.abs)) || 1e-3))
    }
    return growth
  }
}

function useOf(node: Node, primitive: Primitive, growth: (node: Node) => number): Use {
  const accessors = (name: string): Accessor[] =>
    [0, 1].flatMap((set) => primitive.getAttribute(`${name}_${set}`) ?? [])
  const skin = node.getSkin()
  const [joints, weights] = [accessors('JOINTS'), accessors('WEIGHTS')]
  if (skin && joints.length > 0 && joints.length === weights.length) {
    const inverse = skin.getInverseBindMatrices()
    const bones = skin.listJoints()
    const matrices = bones.map((bone, i) =>
      inverse
        ? multiply(bone.getWorldMatrix(), inverse.getElement(i, []) as number[] as mat4)
        : bone.getWorldMatrix(),
    )
    const scale = Math.max(...matrices.map((matrix, i) => scaleOf(matrix) * growth(bones[i]!)))
    return { matrices, joints, weights, instances: [], scale }
  }
  const world = node.getWorldMatrix()
  const batch = node.getExtension<InstancedMesh>('EXT_mesh_gpu_instancing')
  const [moves, turns, sizes] = ['TRANSLATION', 'ROTATION', 'SCALE'].map((name) => batch?.getAttribute(name))
  const count = (moves ?? turns ?? sizes)?.getCount() ?? 0
  const instances = Array.from({ length: count }, (_, i) => {
    const matrix = [] as unknown as mat4
    MathUtils.compose(
      (moves?.getElement(i, []) ?? [0, 0, 0]) as vec3,
      (turns?.getElement(i, []) ?? [0, 0, 0, 1]) as vec4,
      (sizes?.getElement(i, []) ?? [1, 1, 1]) as vec3,
      matrix,
    )
    return multiply(world, matrix)
  })
  const scale = growth(node) * (count > 0 ? largest(instances.map(scaleOf)) : scaleOf(world))
  return { matrices: [world], joints: [], weights: [], instances, scale }
}

/** Where the corners of a mesh are in the scene, without an animation. */
function placeIn({ matrices, joints, weights }: Use, positions: Float32Array): Float32Array {
  const placed = new Float32Array(positions.length)
  const [bones, shares]: [number[], number[]] = [[], []]
  for (let i = 0; i < positions.length; i += 3) {
    const [x, y, z] = [positions[i]!, positions[i + 1]!, positions[i + 2]!]
    let total = 0
    for (const [set, joint] of joints.entries()) {
      joint.getElement(i / 3, bones)
      weights[set]!.getElement(i / 3, shares)
      for (const [k, share] of shares.entries()) {
        const matrix = matrices[bones[k]!]
        if (!share || !matrix) continue
        total += share
        for (let axis = 0; axis < 3; axis++) placed[i + axis]! += share * placeOn(axis, matrix, x, y, z)
      }
    }
    for (let axis = 0; axis < 3; axis++) {
      if (total === 0) placed[i + axis] = placeOn(axis, matrices[0]!, x, y, z)
      else placed[i + axis]! /= total
    }
  }
  return placed
}

const cornersOf = (positions: Float32Array, corners: readonly number[]): Float32Array =>
  Float32Array.from(
    { length: corners.length * 3 },
    (_, i) => positions[corners[Math.floor(i / 3)]! * 3 + (i % 3)]!,
  )

/** A box around points. */
class Box {
  readonly min = [Infinity, Infinity, Infinity]
  readonly max = [-Infinity, -Infinity, -Infinity]

  add(points: ArrayLike<number>): void {
    for (let i = 0; i < points.length; i++) {
      this.min[i % 3] = Math.min(this.min[i % 3]!, points[i]!)
      this.max[i % 3] = Math.max(this.max[i % 3]!, points[i]!)
    }
  }

  /** Adds another box after a matrix. */
  addBox({ min, max }: Box, matrix: mat4): void {
    for (let corner = 0; corner < 8; corner++) {
      const [x, y, z] = [0, 1, 2].map((axis) => ((corner >> axis) & 1 ? max : min)[axis]!)
      this.add([0, 1, 2].map((axis) => placeOn(axis, matrix, x!, y!, z!)))
    }
  }

  get longest(): number {
    return Math.max(0, ...this.max.map((value, axis) => value - this.min[axis]!))
  }
}

/** The corners at the open edges of a part. */
function borderOf(indices: Uint32Array, positions: Float32Array): number[] {
  const same = MeshoptSimplifier.generatePositionRemap(positions, 3)
  const count = same.length
  const edges = Float64Array.from(indices, (corner, i) => {
    const next = indices[i % 3 === 2 ? i - 2 : i + 1]!
    const [a, b] = [same[corner]!, same[next]!]
    return Math.min(a, b) * count + Math.max(a, b)
  }).toSorted()
  const open = new Uint8Array(count)
  for (const [i, edge] of edges.entries()) {
    if (edge === edges[i - 1] || edge === edges[i + 1]) continue
    open[Math.floor(edge / count)] = open[edge % count] = 1
  }
  return Array.from({ length: count }, (_, i) => i).filter((i) => open[same[i]!])
}

/** Finds corners that have to stay where they are, or there would be a gap between two parts. */
function touching(parts: readonly Part[], size: number): Map<Part, Uint8Array> {
  const locks = new Map(parts.map((part) => [part, new Uint8Array(part.positions.length / 3)]))
  const owners = new Map<string, { part: Part; use: number; corners: number[] }>()
  for (const part of parts) {
    if (part.isCrowded) for (const corner of part.border) locks.get(part)![corner] = 1
  }
  if (parts.reduce((sum, { touches }) => sum + touches.length, 0) < 2) return locks
  for (const part of parts) {
    for (const [use, points] of part.touches.entries()) {
      for (const [i, corner] of part.border.entries()) {
        const place = [0, 1, 2].map((axis) => Math.round(points[i * 3 + axis]! / (size * TOUCH))).join()
        const owner = owners.get(place)
        if (!owner) owners.set(place, { part, use, corners: [corner] })
        else if (owner.part === part && owner.use === use) owner.corners.push(corner)
        else {
          locks.get(part)![corner] = 1
          for (const other of owner.corners) locks.get(owner.part)![other] = 1
        }
      }
    }
  }
  return locks
}

/** How large a texture is on a surface: the length for a step of 1 in its coordinates. */
function textureSize({ indices, positions }: Part, coordinates: Float32Array): number {
  let [surface, area] = [0, 0]
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i]!, indices[i + 1]!, indices[i + 2]!]
    const side = (values: Float32Array, size: number, to: number, k: number): number =>
      values[to * size + k]! - values[a * size + k]!
    const [e, f] = [b, c].map((to) => [0, 1, 2].map((k) => side(positions, 3, to, k)))
    surface += Math.hypot(
      e![1]! * f![2]! - e![2]! * f![1]!,
      e![2]! * f![0]! - e![0]! * f![2]!,
      e![0]! * f![1]! - e![1]! * f![0]!,
    )
    const [u, v] = [b, c].map((to) => [0, 1].map((k) => side(coordinates, 2, to, k)))
    area += Math.abs(u![0]! * v![1]! - v![0]! * u![1]!)
  }
  return Math.sqrt(surface / area)
}

/** Everything besides positions that is visible. `pixel` is its size in the units of the mesh. */
function columnsOf(part: Part, pixel: number, extent: number): Column[] {
  const { primitive, positions } = part
  const count = positions.length / 3
  const columns: Column[] = []
  const add = (values: Float32Array, size: number, worth: number): void => {
    for (let offset = 0; offset < size; offset++) columns.push({ values, size, offset, worth })
  }
  const attribute = (name: string, worth: (values: Float32Array) => number): void => {
    const accessor = primitive.getAttribute(name)
    if (!accessor) return
    const values = numbers(accessor)
    add(values, accessor.getElementSize(), worth(values))
  }
  // Nothing on a part can be more visible than the part itself.
  const atMost = (pixels: number): number => Math.min(pixels * pixel, extent)
  attribute('NORMAL', () => atMost(NORMAL))
  attribute('COLOR_0', () => atMost(COLOR))
  // A step on a texture moves the picture. Some models use only a single point of it for a surface.
  for (const name of ['TEXCOORD_0', 'TEXCOORD_1']) {
    attribute(name, (values) => Math.min(textureSize(part, values), extent))
  }

  // A bone moves a corner by its share and by the place of the corner. When both and their product
  // are right between two corners, the surface is right there too, no matter how the bones move.
  const [use] = part.uses
  if (use!.joints.length > 0) {
    const shares = new Float32Array(count * SLOTS)
    for (const [set, joints] of use!.joints.entries()) {
      const [bones, weights] = [numbers(joints), numbers(use!.weights[set]!)]
      for (const [i, bone] of bones.entries()) {
        shares[Math.floor(i / 4) * SLOTS + (bone % SLOTS)]! += weights[i]!
      }
    }
    add(shares, SLOTS, atMost(BONE))
    const moved = Float32Array.from({ length: count * SLOTS * 3 }, (_, i) => {
      const [corner, axis] = [Math.floor(i / (SLOTS * 3)), i % 3]
      const share = shares[corner * SLOTS + (Math.floor(i / 3) % SLOTS)]!
      return share * (positions[corner * 3 + axis]! - positions[axis]!)
    })
    add(moved, SLOTS * 3, MOVED)
  }

  const targets = primitive.listTargets().flatMap((target) => target.getAttribute('POSITION') ?? [])
  if (targets.length > 0) {
    const size = SLOTS * 3
    const values = new Float32Array(count * size)
    for (const [t, target] of targets.entries()) {
      for (const [i, move] of numbers(target).entries()) {
        values[Math.floor(i / 3) * size + (t % SLOTS) * 3 + (i % 3)]! += move
      }
    }
    add(values, size, MOVED)
  }
  return columns
}

/** The triangles that are left when nothing moves by more than `limit`, in the units of the mesh. */
function reduce(part: Part, columns: Column[], extent: number, limit: number, lock: Uint8Array): Uint32Array {
  const { indices, positions } = part
  const attributes = new Float32Array((positions.length / 3) * columns.length)
  for (const [c, { values, size, offset }] of columns.entries()) {
    for (let i = 0; i < positions.length / 3; i++) {
      attributes[i * columns.length + c] = values[i * size + offset]!
    }
  }
  const weights = columns.map(({ worth }) => worth / extent)
  // A part that is smaller than a pixel would disappear, and code can look for it.
  for (let error = limit; error > limit / 1000; error /= 2) {
    const [left] = MeshoptSimplifier.simplifyWithAttributes(
      indices,
      positions,
      3,
      attributes,
      columns.length,
      weights,
      lock,
      0,
      error,
      ['ErrorAbsolute', 'Prune'],
    )
    if (left.length > 0) return left
  }
  return indices
}

/** Why a part keeps all of its triangles, or nothing. */
function obstacleOf(primitive: Primitive): string | undefined {
  const own = primitive.listSemantics().find((name) => name.startsWith('_'))
  if (own) return `they have the attribute ${own}`
  // Engines draw these flat, so no corner belongs to two triangles.
  return primitive.getAttribute('NORMAL') ? undefined : 'they have no normals'
}

/**
 * Removes triangles that nobody can see when the longest side of the model has `pixels` pixels on the
 * screen. Corners never move and all parts stay, so bones, morph targets, animations and materials work as before.
 * Returns what the user may want to know.
 */
export async function simplify(document: Document, pixels: number): Promise<string[]> {
  await MeshoptSimplifier.ready
  const growth = growthIn(document)
  const parts = new Map<Primitive, Part>()
  const kept = new Map<string, number>()
  const box = new Box()
  for (const node of document.getRoot().listNodes()) {
    for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
      let part = parts.get(primitive)
      if (!part) {
        const position = primitive.getAttribute('POSITION')
        if (!position || primitive.getMode() !== Primitive.Mode.TRIANGLES) continue
        if (primitive.getAttribute('NORMAL')) weldPrimitive(primitive)
        const positions = numbers(primitive.getAttribute('POSITION')!)
        const indices = Uint32Array.from(
          primitive.getIndices()?.getArray() ?? Array.from({ length: positions.length / 3 }, (_, i) => i),
        )
        const border = borderOf(indices, positions)
        part = { primitive, indices, positions, uses: [], border, touches: [], isCrowded: false }
        parts.set(primitive, part)
      }
      const use = useOf(node, primitive, growth)
      part.uses.push(use)
      const { instances } = use
      const { positions, border, touches } = part
      if ((touches.length + instances.length) * border.length > PLACES) part.isCrowded = true
      if (instances.length === 0) {
        const placed = placeIn(use, positions)
        box.add(placed)
        if (!part.isCrowded) touches.push(cornersOf(placed, border))
      } else {
        // There can be many thousands, so the corners of a box have to be enough.
        const own = new Box()
        own.add(positions)
        for (const matrix of instances) box.addBox(own, matrix)
        const edge = cornersOf(positions, border)
        for (const matrix of part.isCrowded ? [] : instances) {
          touches.push(placeIn({ ...use, matrices: [matrix] }, edge))
        }
      }
    }
  }

  const all = [...parts.values()]
  const size = box.longest
  const locks = touching(all, size)
  for (const part of all) {
    const { primitive, indices, positions, uses } = part
    const obstacle = obstacleOf(primitive)
    const extent = MeshoptSimplifier.getScale(positions, 3)
    if (obstacle) kept.set(obstacle, (kept.get(obstacle) ?? 0) + 1)
    if (obstacle || !(extent > 0)) continue
    // A mesh with the size 0 is hidden, and code can show it.
    const scale = largest(uses.map((use) => use.scale)) || size / extent
    const pixel = size / pixels / scale
    const left = reduce(part, columnsOf(part, pixel, extent), extent, MOVE * pixel, locks.get(part)!)
    if (left.length === indices.length) continue
    const [buffer] = document.getRoot().listBuffers()
    primitive.setIndices(
      document.createAccessor().setType('SCALAR').setArray(new Uint32Array(left)).setBuffer(buffer!),
    )
    compactPrimitive(primitive)
  }
  return [...kept].map(([why, count]) => `${count} of its parts kept all triangles, because ${why}.`)
}
