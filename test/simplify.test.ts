import { Document, Primitive, type Mesh, type Node, type mat4 } from '@gltf-transform/core'
import { EXTMeshGPUInstancing, type InstancedMesh } from '@gltf-transform/extensions'
import { describe, expect, it } from 'vite-plus/test'
import { simplify } from '../src/simplify.ts'

type Point = [number, number, number]
interface Corner {
  position: Point
  normal?: Point
  uv?: [number, number]
  color?: Point
  /** How much each of the two bones moves it. */
  bones?: [number, number]
  /** Where a morph target moves it. */
  move?: Point
}

const PIXELS = 100

function start(): { document: Document; mesh: Mesh; node: Node } {
  const document = new Document()
  document.createBuffer()
  const mesh = document.createMesh('mesh')
  const node = document.createNode('node').setMesh(mesh)
  document.createScene().addChild(node)
  return { document, mesh, node }
}

/** Draws a surface of squares. */
function surface(
  document: Document,
  [columns, rows]: [number, number],
  corner: (u: number, v: number) => Corner,
): Primitive {
  const corners = Array.from({ length: (columns + 1) * (rows + 1) }, (_, i) =>
    corner((i % (columns + 1)) / columns, Math.floor(i / (columns + 1)) / rows),
  )
  const indices = Array.from({ length: columns * rows }, (_, i) => {
    const a = i + Math.floor(i / columns)
    return [a, a + 1, a + columns + 1, a + 1, a + columns + 2, a + columns + 1]
  }).flat()
  const [buffer] = document.getRoot().listBuffers()
  const accessor = (type: 'VEC2' | 'VEC3' | 'VEC4' | 'SCALAR', array: Float32Array | Uint16Array) =>
    document
      .createAccessor()
      .setType(type)
      .setArray(array as Float32Array<ArrayBuffer>)
      .setBuffer(buffer!)
  const floats = (key: 'position' | 'normal' | 'uv' | 'color' | 'move') =>
    Float32Array.from(corners.flatMap((one) => [...(one[key] ?? [])]))
  const primitive = document
    .createPrimitive()
    .setIndices(accessor('SCALAR', Uint16Array.from(indices)))
    .setAttribute('POSITION', accessor('VEC3', floats('position')))
    .setMaterial(document.createMaterial())
  if (corners[0]!.normal) primitive.setAttribute('NORMAL', accessor('VEC3', floats('normal')))
  if (corners[0]!.uv) primitive.setAttribute('TEXCOORD_0', accessor('VEC2', floats('uv')))
  if (corners[0]!.color) primitive.setAttribute('COLOR_0', accessor('VEC3', floats('color')))
  if (corners[0]!.bones) {
    const joints = Uint16Array.from(corners.flatMap(() => [0, 1, 0, 0]))
    const weights = Float32Array.from(corners.flatMap(({ bones }) => [...bones!, 0, 0]))
    primitive.setAttribute('JOINTS_0', accessor('VEC4', joints))
    primitive.setAttribute('WEIGHTS_0', accessor('VEC4', weights))
  }
  if (corners[0]!.move) {
    primitive.addTarget(
      document.createPrimitiveTarget().setAttribute('POSITION', accessor('VEC3', floats('move'))),
    )
  }
  return primitive
}

const ball =
  (radius = 1, center: Point = [0, 0, 0], from = 0, to = 1) =>
  (u: number, v: number): Corner => {
    const [turn, height] = [u * Math.PI * 2, (from + v * (to - from)) * Math.PI]
    const normal: Point = [
      // Without this, the first and the last column would not be in the same place.
      Math.sin(height) * Math.cos(u === 1 ? 0 : turn),
      Math.cos(height),
      Math.sin(height) * Math.sin(u === 1 ? 0 : turn),
    ]
    // All corners at a pole have to be in exactly the same place.
    const position = normal.map((n, i) => Math.round(n * 1e6) * 1e-6 * radius + center[i]!) as Point
    return { normal, position, uv: [u, v] }
  }

const instancesAt = (document: Document, places: number[]): InstancedMesh =>
  document
    .createExtension(EXTMeshGPUInstancing)
    .createInstancedMesh()
    .setAttribute(
      'TRANSLATION',
      document.createAccessor().setType('VEC3').setArray(Float32Array.from(places)),
    )

const trianglesOf = (document: Document): number =>
  document
    .getRoot()
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives())
    .reduce((sum, primitive) => sum + (primitive.getIndices()?.getCount() ?? 0) / 3, 0)

const apply = (m: mat4, [x, y, z]: Point): Point =>
  [0, 1, 2].map((i) => m[i]! * x + m[i + 4]! * y + m[i + 8]! * z + m[i + 12]!) as Point

/** All triangles in the scene, with the bones where they are now, and with the morph targets at `morph`. */
function drawn(document: Document, morph = 0): Point[][] {
  const triangles: Point[][] = []
  for (const node of document.getRoot().listNodes()) {
    for (const primitive of node.getMesh()?.listPrimitives() ?? []) {
      const read = (name: string, i: number, from: Primitive = primitive): number[] =>
        from.getAttribute(name)!.getElement(i, [])
      const [target] = primitive.listTargets()
      const place = (i: number): Point => {
        const position = read('POSITION', i) as Point
        if (target) {
          for (const [k, move] of target.getAttribute('POSITION')!.getElement(i, []).entries()) {
            position[k]! += move * morph
          }
        }
        const skin = node.getSkin()
        if (!skin) return apply(node.getWorldMatrix(), position)
        const [joints, weights] = [read('JOINTS_0', i), read('WEIGHTS_0', i)]
        const sum: Point = [0, 0, 0]
        for (const [k, weight] of weights.entries()) {
          const bone = skin.listJoints()[joints[k]!]!
          const inverse = skin.getInverseBindMatrices()!.getElement(joints[k]!, []) as number[] as mat4
          const moved = apply(bone.getWorldMatrix(), apply(inverse, position))
          for (let axis = 0; axis < 3; axis++) sum[axis]! += moved[axis]! * weight
        }
        return sum
      }
      const corners = Array.from(primitive.getIndices()!.getArray()!, place)
      for (let i = 0; i < corners.length; i += 3) triangles.push(corners.slice(i, i + 3))
    }
  }
  return triangles
}

const minus = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: Point, b: Point): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const along = (a: Point, b: Point, t: number): Point =>
  [0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * t) as Point

function distanceTo(point: Point, [a, b, c]: Point[]): number {
  const toLine = (from: Point, to: Point): number => {
    const line = minus(to, from)
    const t = Math.min(1, Math.max(0, dot(minus(point, from), line) / (dot(line, line) || 1)))
    const rest = minus(point, along(from, to, t))
    return Math.sqrt(dot(rest, rest))
  }
  const [ab, ac, ap] = [minus(b!, a!), minus(c!, a!), minus(point, a!)]
  const [d1, d2, d3, d4, d5] = [dot(ab, ab), dot(ab, ac), dot(ac, ac), dot(ap, ab), dot(ap, ac)]
  const area = d1 * d3 - d2 * d2
  const [v, w] = [(d3 * d4 - d2 * d5) / area, (d1 * d5 - d2 * d4) / area]
  if (area > 1e-12 && v >= 0 && w >= 0 && v + w <= 1) {
    const rest = minus(ap, [0, 1, 2].map((i) => ab[i]! * v + ac[i]! * w) as Point)
    return Math.sqrt(dot(rest, rest))
  }
  return Math.min(toLine(a!, b!), toLine(b!, c!), toLine(c!, a!))
}

/** The largest distance between two surfaces, in pixels, for a model with this size. */
function gap(one: Point[][], other: Point[][], size: number): number {
  const points = (from: Point[][]): Point[] => {
    const all = from.flatMap(([a, b, c]) => [a!, along(along(a!, b!, 0.5), c!, 1 / 3)])
    const step = Math.max(1, Math.floor(all.length / 1500))
    return all.filter((_, i) => i % step === 0)
  }
  const farthest = (from: Point[][], to: Point[][]): number =>
    Math.max(...points(from).map((point) => Math.min(...to.map((triangle) => distanceTo(point, triangle)))))
  return (Math.max(farthest(one, other), farthest(other, one)) / size) * PIXELS
}

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

describe('fewer triangles', () => {
  it('look the same from far away', async () => {
    const make = (): Document => {
      const { document, mesh } = start()
      mesh.addPrimitive(surface(document, [60, 30], ball()))
      return document
    }
    const [model, copy, large] = [make(), make(), make()]
    expect(await simplify(copy, PIXELS)).toEqual([])
    await simplify(large, 1000)
    expect(trianglesOf(model)).toBe(3600)
    expect(trianglesOf(copy)).toBeLessThan(1000)
    expect(trianglesOf(large)).toBeGreaterThan(trianglesOf(copy) * 2)
    expect(gap(drawn(model), drawn(copy), 2)).toBeLessThan(1)
  })

  it('depend on the size of the whole model, and not of its parts', async () => {
    const make = async (...sizes: number[]): Promise<Primitive[]> => {
      const { document, mesh } = start()
      for (const [i, size] of sizes.entries()) {
        mesh.addPrimitive(surface(document, [40, 20], ball(size, [i * 3, 0, 0])))
      }
      await simplify(document, PIXELS)
      return mesh.listPrimitives()
    }
    const [alone] = await make(0.1)
    const [, small] = await make(3, 0.1, 0.001)
    const count = (primitive?: Primitive): number => primitive!.getIndices()!.getCount()
    expect(count(small)).toBeLessThan(count(alone) / 4)
    // Code can look for a part, so none of them may disappear.
    const [, , tiny] = await make(3, 0.1, 0.001)
    expect(count(tiny)).toBeGreaterThan(0)
  })

  it('keep what is only visible in the light, the colors and the textures', async () => {
    const make = async (change: (u: number) => Partial<Corner>): Promise<number> => {
      const { document, mesh } = start()
      const flat = (u: number, v: number): Corner => ({ position: [u, 0, v], normal: [0, 1, 0], uv: [u, v] })
      mesh.addPrimitive(surface(document, [40, 40], (u, v) => ({ ...flat(u, v), ...change(u) })))
      await simplify(document, PIXELS)
      return trianglesOf(document)
    }
    const wave = (u: number): number => Math.sin(u * 20) / 2
    const [plain, ...others] = await Promise.all([
      make(() => ({})),
      make((u) => ({ normal: [wave(u), Math.sqrt(1 - wave(u) ** 2), 0] })),
      make((u) => ({ color: [0.5 + wave(u), 0, 0] })),
      make((u) => ({ uv: [wave(u), 0.5] })),
    ])
    expect(plain).toBe(2)
    for (const count of others) expect(count).toBeGreaterThan(15)
  })

  it('see the size of a node, of its animation and of instances', async () => {
    const make = async (change: (document: Document, node: Node) => void): Promise<number> => {
      const { document, node, mesh } = start()
      mesh.addPrimitive(surface(document, [60, 30], ball(0.01)))
      const box = document.createMesh('box').addPrimitive(surface(document, [1, 1], ball(1)))
      document
        .getRoot()
        .listScenes()[0]!
        .addChild(document.createNode('box').setMesh(box).setScale([1, 1, 1]))
      change(document, node)
      await simplify(document, PIXELS)
      return mesh.listPrimitives()[0]!.getIndices()!.getCount() / 3
    }
    const floats = (document: Document, type: 'SCALAR' | 'VEC3', values: number[]) =>
      document.createAccessor().setType(type).setArray(Float32Array.from(values))
    const [small, ...large] = await Promise.all([
      make(() => {}),
      make((_, node) => node.setScale([100, 100, 100])),
      make((document, node) => {
        const sampler = document
          .createAnimationSampler()
          .setInput(floats(document, 'SCALAR', [0, 1]))
          .setOutput(floats(document, 'VEC3', [1, 1, 1, 100, 100, 100]))
        const channel = document
          .createAnimationChannel()
          .setTargetNode(node)
          .setTargetPath('scale')
          .setSampler(sampler)
        document.createAnimation().addSampler(sampler).addChannel(channel)
      }),
      make((document, node) => {
        const instances = document
          .createExtension(EXTMeshGPUInstancing)
          .createInstancedMesh()
          .setAttribute('SCALE', floats(document, 'VEC3', [1, 1, 1, 100, 100, 100]))
        node.setExtension('EXT_mesh_gpu_instancing', instances)
      }),
    ])
    expect(small).toBeLessThan(20)
    for (const count of large) expect(count).toBeGreaterThan(100)
  })

  it('keep their border when there are too many places to compare', async () => {
    const make = async (count: number): Promise<number> => {
      const { document, node, mesh } = start()
      mesh.addPrimitive(surface(document, [20, 20], (u, v) => ({ position: [u, 0, v], normal: [0, 1, 0] })))
      const places = Array.from({ length: count }, (_, i) => [i * 0.0021, 0, 0]).flat()
      node.setExtension('EXT_mesh_gpu_instancing', instancesAt(document, places))
      await simplify(document, PIXELS)
      return trianglesOf(document)
    }
    expect(await make(10)).toBeLessThan(10)
    // 80 corners are at the border of each.
    expect(await make(5000)).toBeGreaterThanOrEqual(78)
  })

  it('see how far instances are from each other', async () => {
    const make = async (distance: number): Promise<number> => {
      const { document, node, mesh } = start()
      mesh.addPrimitive(surface(document, [60, 30], ball()))
      node.setExtension('EXT_mesh_gpu_instancing', instancesAt(document, [0, 0, 0, distance, 0, 0]))
      await simplify(document, PIXELS)
      return trianglesOf(document)
    }
    expect(await make(100)).toBeLessThan((await make(0)) / 3)
  })
})

describe('models that move', () => {
  it('can still bend where nothing is curved', async () => {
    const make = (): Document => {
      const { document, mesh, node } = start()
      mesh.addPrimitive(
        surface(document, [16, 40], (u, v) => {
          const turn = u === 1 ? 0 : u * Math.PI * 2
          const second = Math.min(1, Math.max(0, (v - 0.4) / 0.2))
          const normal: Point = [Math.cos(turn), 0, Math.sin(turn)]
          return {
            normal,
            position: [normal[0] * 0.05, v, normal[2] * 0.05],
            uv: [u, v],
            bones: [1 - second, second],
          }
        }),
      )
      const upper = document.createNode('upper')
      const lower = document.createNode('lower').setTranslation([0, 0.5, 0])
      document.getRoot().listScenes()[0]!.addChild(upper.addChild(lower))
      const inverse = [...identity, ...identity]
      inverse[16 + 13] = -0.5
      const matrices = document.createAccessor().setType('MAT4').setArray(Float32Array.from(inverse))
      node.setSkin(document.createSkin().addJoint(upper).addJoint(lower).setInverseBindMatrices(matrices))
      return document
    }
    const [model, copy] = [make(), make()]
    await simplify(copy, PIXELS)
    expect(trianglesOf(copy)).toBeLessThan(trianglesOf(model) / 4)
    for (const document of [model, copy]) {
      const elbow = document
        .getRoot()
        .listNodes()
        .find((one) => one.getName() === 'lower')!
      elbow.setRotation([0, 0, Math.SQRT1_2, Math.SQRT1_2])
    }
    expect(gap(drawn(model), drawn(copy), 1)).toBeLessThan(3)
  })

  it('see the size that bones give a mesh', async () => {
    const make = async (scale: number): Promise<number> => {
      const { document, mesh, node } = start()
      mesh.addPrimitive(
        surface(document, [60, 30], (u, v) => ({ ...ball(0.01)(u, v), bones: [1, 0] as [number, number] })),
      )
      const matrices = document.createAccessor().setType('MAT4').setArray(Float32Array.from(identity))
      const bone = document.createNode('bone').setScale([scale, scale, scale])
      const box = document.createMesh('box').addPrimitive(surface(document, [1, 1], ball(1)))
      document.getRoot().listScenes()[0]!.addChild(bone).addChild(document.createNode('box').setMesh(box))
      node.setSkin(document.createSkin().addJoint(bone).setInverseBindMatrices(matrices))
      await simplify(document, PIXELS)
      return mesh.listPrimitives()[0]!.getIndices()!.getCount() / 3
    }
    expect(await make(1)).toBeLessThan(20)
    expect(await make(100)).toBeGreaterThan(100)
  })

  it('can still change their shape', async () => {
    const make = (): Document => {
      const { document, mesh } = start()
      mesh.addPrimitive(
        surface(document, [40, 40], (u, v) => ({
          position: [u, 0, v],
          normal: [0, 1, 0],
          uv: [u, v],
          move: [0, 0.4 * Math.exp(-((u - 0.5) ** 2 + (v - 0.5) ** 2) * 30), 0],
        })),
      )
      return document
    }
    const [model, copy] = [make(), make()]
    await simplify(copy, PIXELS)
    expect(trianglesOf(copy)).toBeLessThan(trianglesOf(model) / 4)
    for (const morph of [0, 1]) expect(gap(drawn(model, morph), drawn(copy, morph), 1)).toBeLessThan(2)
  })
})

it('leaves no gap between two parts', async () => {
  const { document, mesh, node } = start()
  // Two halves of a ball with other materials, and the same mesh again next to them.
  mesh.addPrimitive(surface(document, [60, 15], ball(1, [0, 0, 0], 0, 0.5)))
  mesh.addPrimitive(surface(document, [60, 15], ball(1, [0, 0, 0], 0.5, 1)))
  const tile = (height: number): Mesh =>
    document.createMesh('tile').addPrimitive(
      surface(document, [20, 20], (u, v) => ({
        position: [u, height + Math.sin(u * 6) * 0.1 + Math.sin(v * Math.PI * 2) * 0.1, v],
        normal: [0, 1, 0],
      })),
    )
  const [copied, instanced] = [tile(2), tile(3)]
  const scene = document.getRoot().listScenes()[0]!
  scene.addChild(document.createNode('a').setMesh(copied))
  scene.addChild(document.createNode('b').setMesh(copied).setTranslation([0, 0, 1]))
  scene.addChild(
    document
      .createNode('c')
      .setMesh(instanced)
      .setExtension('EXT_mesh_gpu_instancing', instancesAt(document, [0, 0, 0, 0, 0, 1])),
  )
  const before = trianglesOf(document)
  await simplify(document, PIXELS)
  expect(trianglesOf(document)).toBeLessThan(before / 3)
  const places = (primitive: Primitive, match: (point: Point) => boolean): string[] => {
    const position = primitive.getAttribute('POSITION')!
    const all = Array.from(
      { length: position.getCount() },
      (_, i) => position.getElement(i, []) as number[] as Point,
    )
    return [...new Set(all.filter(match).map(([x, y, z]) => [x, y, z].map((n) => n.toFixed(4)).join()))]
  }
  const [top, bottom] = node
    .getMesh()!
    .listPrimitives()
    .map((primitive) => places(primitive, ([, y]) => Math.abs(y) < 1e-6).toSorted())
  expect(top!.length).toBeGreaterThan(10)
  expect(top).toEqual(bottom)
  for (const mesh of [copied, instanced]) {
    const [part] = mesh.listPrimitives()
    const [first, last] = [0, 1].map((z) =>
      places(part!, (point) => Math.abs(point[2] - z) < 1e-6).map((one) => one.split(',')[0]),
    )
    expect(first!.toSorted()).toEqual(last!.toSorted())
  }
})

it('leaves parts alone that it does not understand, and says so', async () => {
  const { document, mesh } = start()
  const flat = surface(document, [20, 20], (u, v) => ({ position: [u, 0, v] }))
  const own = surface(document, [20, 20], (u, v) => ({ position: [u, 1, v], normal: [0, 1, 0] }))
  own.setAttribute('_BARYCENTRIC', own.getAttribute('POSITION'))
  const lines = surface(document, [20, 20], (u, v) => ({ position: [u, 2, v] })).setMode(1)
  const point = surface(document, [2, 2], () => ({ position: [0, 0, 0], normal: [0, 1, 0] }))
  for (const primitive of [flat, own, lines, point]) mesh.addPrimitive(primitive)
  const before = mesh.listPrimitives().map((primitive) => primitive.getIndices()!.getCount())
  expect(await simplify(document, PIXELS)).toEqual([
    '1 of its parts kept all triangles, because they have no normals.',
    '1 of its parts kept all triangles, because they have the attribute _BARYCENTRIC.',
  ])
  expect(mesh.listPrimitives().map((primitive) => primitive.getIndices()!.getCount())).toEqual(before)
})
