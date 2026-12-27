import type { GltfJson } from './container.ts'

interface Accessor {
  count: number
  type: string
  componentType: number
}
interface MeshPrimitive {
  attributes: Record<string, number>
  indices?: number
  mode?: number
  targets?: Record<string, number>[]
}
interface Scene extends GltfJson {
  accessors?: Accessor[]
  meshes?: { primitives: MeshPrimitive[] }[]
  scene?: number
}

export interface Measures {
  triangles: number
  /** How often the engine talks to the graphics card for one picture, if it does not combine parts. */
  drawCalls: number
  /** Bytes of the triangles on the graphics card. */
  geometry: number
}

const COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
}
const BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }
const TRIANGLES = 4

/** Counts what an engine has to draw for the scene of a model. */
export function measure(input: GltfJson): Measures {
  const { accessors = [], meshes = [], nodes = [], scenes = [], scene = 0 } = input as Scene
  const corners = ({ indices, attributes }: MeshPrimitive): number =>
    accessors[indices ?? attributes['POSITION'] ?? -1]?.count ?? 0
  const trianglesOf = (primitive: MeshPrimitive): number => {
    const { mode = TRIANGLES } = primitive
    if (mode < TRIANGLES) return 0
    const count = corners(primitive)
    return mode === TRIANGLES ? Math.floor(count / 3) : Math.max(0, count - 2)
  }

  let [triangles, drawCalls] = [0, 0]
  const seen = new Set<number>()
  const queue = [...(scenes[scene]?.nodes ?? [])]
  for (let index = queue.pop(); index !== undefined; index = queue.pop()) {
    // A broken file could have a circle.
    if (seen.has(index)) continue
    seen.add(index)
    const node = nodes[index]
    queue.push(...(node?.children ?? []))
    const instances = node?.extensions?.['EXT_mesh_gpu_instancing'] as
      | { attributes?: Record<string, number> }
      | undefined
    const copies = accessors[Object.values(instances?.attributes ?? {})[0] ?? -1]?.count ?? 1
    for (const primitive of meshes[node?.mesh ?? -1]?.primitives ?? []) {
      triangles += trianglesOf(primitive) * copies
      drawCalls++
    }
  }

  const used = new Set<number>()
  for (const { indices, attributes, targets = [] } of meshes.flatMap(({ primitives }) => primitives)) {
    if (indices !== undefined) used.add(indices)
    for (const list of [attributes, ...targets])
      for (const accessor of Object.values(list)) used.add(accessor)
  }
  let geometry = 0
  for (const index of used) {
    const accessor = accessors[index]
    if (!accessor) continue
    const size = (COMPONENTS[accessor.type] ?? 0) * (BYTES[accessor.componentType] ?? 0)
    // Everything except for indices starts at a multiple of four bytes.
    geometry += accessor.count * (accessor.type === 'SCALAR' ? size : Math.ceil(size / 4) * 4)
  }
  return { triangles, drawCalls, geometry }
}
