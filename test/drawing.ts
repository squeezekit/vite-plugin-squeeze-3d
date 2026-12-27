import {
  Document,
  NodeIO,
  type Accessor,
  type Material,
  type Node,
  type Primitive,
} from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { MeshoptDecoder, MeshoptEncoder } from 'meshoptimizer'
import sharp from 'sharp'

type Pixel = (u: number, v: number) => number[]
type Point = [number, number, number]

const noise = (x: number, y: number): number => {
  const value = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453
  return value - Math.floor(value)
}
const smooth = (x: number, y: number): number => {
  const [i, j] = [Math.floor(x), Math.floor(y)]
  const [u, v] = [x - i, y - j].map((t) => t * t * (3 - 2 * t)) as [number, number]
  const mix = (a: number, b: number, t: number): number => a + (b - a) * t
  return mix(mix(noise(i, j), noise(i + 1, j), u), mix(noise(i, j + 1), noise(i + 1, j + 1), u), v)
}
/** Soft spots with fine grain, like stone. */
const stone = (u: number, v: number): number =>
  [4, 8, 16, 32].reduce((sum, size, i) => sum + smooth(u * size, v * size) / 2 ** (i + 1), 0)

export async function draw(size: number, pixel: Pixel, format: 'png' | 'jpeg' = 'png'): Promise<Uint8Array> {
  const pixels = Array.from({ length: size * size }, (_, i) =>
    pixel((i % size) / size, Math.floor(i / size) / size),
  )
  const channels = pixels[0]!.length as 3 | 4
  const image = sharp(Uint8Array.from(pixels.flat()), { raw: { width: size, height: size, channels } })
  return new Uint8Array(await image[format]().toBuffer())
}

export const TEXTURES = {
  color: (u: number, v: number) => [90 + stone(u, v) * 160, 60 + stone(u, v) * 130, 40 + stone(v, u) * 90],
  normal: (u: number, v: number) => [96 + stone(u, v) * 64, 96 + stone(v, u) * 64, 240],
  rough: (u: number, v: number) => [255, 80 + stone(u, v) * 170, stone(u, v) > 0.5 ? 255 : 0],
  leaf: (u: number, v: number) => [90, 150 - 60 * u, 40, Math.hypot(u - 0.5, v - 0.5) < 0.4 ? 255 : 0],
  glass: (u: number, v: number) => [80, 170, 230, 60 + 120 * stone(u, v)],
} satisfies Record<string, Pixel>

export interface Drawing {
  /** Width of the textures. */
  size?: number
  /** Number of squares around the ring. */
  detail?: number
}

/** Draws a model with all that games use: bones, morph targets, animations and transparent parts. */
export async function drawModel({ size = 64, detail = 24 }: Drawing = {}): Promise<Document> {
  const document = new Document()
  const buffer = document.createBuffer()
  const scene = document.createScene('Level')
  document.getRoot().setDefaultScene(scene)
  const accessor = (
    type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4' | 'MAT4',
    array: number[] | Uint8Array<ArrayBuffer>,
  ): Accessor =>
    document
      .createAccessor()
      .setType(type)
      .setArray(array instanceof Uint8Array ? array : new Float32Array(array))
      .setBuffer(buffer)
  const texture = async (name: string, pixel: Pixel) =>
    document
      .createTexture(name)
      .setMimeType('image/png')
      .setImage(await draw(size, pixel))

  const [color, normal, rough, leaf, glass] = await Promise.all([
    texture('stone-color', TEXTURES.color),
    texture('stone-normal', TEXTURES.normal),
    texture('stone-rough', TEXTURES.rough),
    texture('leaf', TEXTURES.leaf),
    texture('glass', TEXTURES.glass),
  ])
  const copy = document.createTexture('stone-copy').setMimeType('image/png').setImage(color.getImage()!)
  document.createTexture('never-used').setMimeType('image/png').setImage(leaf.getImage()!)

  const material = (name: string): Material => document.createMaterial(name).setMetallicFactor(0)
  const rocky = (name: string, base = color): Material =>
    material(name).setBaseColorTexture(base).setNormalTexture(normal).setMetallicRoughnessTexture(rough)
  const painted = material('Painted').setRoughnessFactor(0.6)

  /** A surface over a square, with `at` as its shape. */
  const surface = (
    columns: number,
    rows: number,
    at: (u: number, v: number) => Point,
    skin: Material,
  ): Primitive => {
    const [position, normals, coordinates, indices] = [[], [], [], []] as number[][] as [
      number[],
      number[],
      number[],
      number[],
    ]
    for (let j = 0; j <= rows; j++) {
      for (let i = 0; i <= columns; i++) {
        const [u, v] = [i / columns, j / rows]
        const point = at(u, v)
        const length = Math.hypot(...point) || 1
        position.push(...point)
        normals.push(...point.map((value) => value / length))
        if (length === 1 && Math.hypot(...point) === 0) normals.splice(-3, 3, 0, 1, 0)
        coordinates.push(u * 2, v * 2)
        if (i === columns || j === rows) continue
        const [a, b] = [j * (columns + 1) + i, (j + 1) * (columns + 1) + i]
        indices.push(a, a + 1, b, b, a + 1, b + 1)
      }
    }
    return document
      .createPrimitive()
      .setAttribute('POSITION', accessor('VEC3', position))
      .setAttribute('NORMAL', accessor('VEC3', normals))
      .setAttribute('TEXCOORD_0', accessor('VEC2', coordinates))
      .setIndices(document.createAccessor().setArray(new Uint16Array(indices)).setBuffer(buffer))
      .setMaterial(skin)
  }
  const add = (name: string, primitive: Primitive | undefined, at: Point): Node => {
    const node = document.createNode(name).setTranslation(at)
    if (primitive) node.setMesh(document.createMesh(name).addPrimitive(primitive))
    scene.addChild(node)
    return node
  }
  const torus = (u: number, v: number): Point => {
    const [a, b] = [u * 2 * Math.PI, v * 2 * Math.PI]
    const radius = 0.6 + 0.25 * Math.cos(b)
    return [radius * Math.cos(a), 0.25 * Math.sin(b), radius * Math.sin(a)]
  }

  const ring = add('Ring', surface(detail * 2, detail, torus, rocky('Rock')), [-1.4, 0.9, 0])
  // Any direction along the surface works as a tangent.
  const [rock] = ring.getMesh()!.listPrimitives()
  const up = rock!.getAttribute('NORMAL')!
  const tangents = Array.from({ length: up.getCount() }, (_, i) => {
    const [x = 0, , z = 0] = up.getElement(i, [])
    const length = Math.hypot(x, z)
    return length > 0.001 ? [z / length, 0, -x / length, 1] : [1, 0, 0, 1]
  })
  rock!.setAttribute('TANGENT', accessor('VEC4', tangents.flat()))
  add('Ring_2', undefined, [1, 0, 0]).setMesh(ring.getMesh())
  add('Stone', surface(detail, detail, torus, rocky('Rock_2', copy)), [0, 1, 0]).setScale([1, 2, 1])
  const flat = (u: number, v: number): Point => [u, v, 0.25]
  add('Leaf', surface(1, 1, flat, material('Leaf').setBaseColorTexture(leaf).setAlphaMode('MASK')), [0, 0, 1])
  add(
    'Window',
    surface(1, 1, flat, material('Glass').setBaseColorTexture(glass).setAlphaMode('BLEND')),
    [1, 0, 1],
  )
  scene.addChild(document.createNode('SpawnPoint').setTranslation([0, 0, 2]).setExtras({ team: 'red' }))
  document.createMesh('Unused').addPrimitive(surface(detail, detail, torus, painted))

  const arm = surface(8, 12, (u, v) => [0.1 * Math.sin(u * 6.28), 1.5 * v, 0.1 * Math.cos(u * 6.28)], painted)
  const corners = arm.getAttribute('POSITION')!.getCount()
  const heights = Array.from(
    { length: corners },
    (_, i) => arm.getAttribute('POSITION')!.getElement(i, [])[1]!,
  )
  arm
    .setAttribute(
      'JOINTS_0',
      accessor('VEC4', Uint8Array.from(heights.flatMap((y) => [0, y > 0 ? 1 : 0, 0, 0]))),
    )
    .setAttribute(
      'WEIGHTS_0',
      accessor(
        'VEC4',
        heights.flatMap((y) => [1 - y / 1.5, y / 1.5, 0, 0]),
      ),
    )
  const shades = heights.flatMap((y) => [1, 0.3 + y / 4, 0.4, 1])
  arm.setAttribute('COLOR_0', accessor('VEC4', shades))
  const bones = ['Bone_0', 'Bone_1'].map((name) => document.createNode(name))
  bones[0]!.addChild(bones[1]!.setTranslation([0, 0.75, 0]))
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const inverse = accessor('MAT4', [...identity, ...identity.with(13, -0.75)])
  const skin = document.createSkin('Arm').setInverseBindMatrices(inverse)
  for (const bone of bones) skin.addJoint(bone)
  scene.addChild(bones[0]!)
  add('Arm', arm, [0, 0, 0]).setSkin(skin)

  const box = surface(8, 8, (u, v) => [Math.sign(u - 0.5) * 0.3, v * 0.6, (u - 0.5) * 0.4], painted)
  const target = Array.from({ length: box.getAttribute('POSITION')!.getCount() }, (_, i) => [i / 500, 0, 0])
  box.addTarget(
    document.createPrimitiveTarget('wide').setAttribute('POSITION', accessor('VEC3', target.flat())),
  )
  const morph = add('Morph', box, [-1, 0, 1])
  morph.getMesh()!.setWeights([0])

  // A key in every frame. Most of them are not needed.
  const times = accessor(
    'SCALAR',
    Array.from({ length: 61 }, (_, i) => i / 30),
  )
  const animation = document.createAnimation('Idle')
  const track = (
    node: Node,
    path: 'rotation' | 'translation' | 'weights',
    type: 'SCALAR' | 'VEC3' | 'VEC4',
    at: (time: number) => number[],
  ): void => {
    const output = accessor(type, Array.from({ length: 61 }, (_, i) => at(i / 30)).flat())
    const sampler = document.createAnimationSampler().setInput(times).setOutput(output)
    const channel = document
      .createAnimationChannel()
      .setTargetNode(node)
      .setTargetPath(path)
      .setSampler(sampler)
    animation.addSampler(sampler).addChannel(channel)
  }
  track(ring, 'rotation', 'VEC4', (time) => [Math.sin(time / 2), 0, 0, Math.cos(time / 2)])
  track(ring, 'translation', 'VEC3', () => [-1.4, 0.9, 0])
  track(bones[1]!, 'rotation', 'VEC4', (time) => [0, 0, Math.sin(time / 3), Math.cos(time / 3)])
  track(morph, 'weights', 'SCALAR', (time) => [Math.min(1, time)])
  return document
}

/** Reads and writes everything, also what is compressed with Meshopt. */
export async function createIo(): Promise<NodeIO> {
  await Promise.all([MeshoptDecoder.ready, MeshoptEncoder.ready])
  return new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'meshopt.encoder': MeshoptEncoder })
}

export async function glb(document: Document | Promise<Document>): Promise<Buffer> {
  return Buffer.from(await (await createIo()).writeBinary(await document))
}
