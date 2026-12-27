import { Document, Primitive, type Node } from '@gltf-transform/core'
import { EXTMeshGPUInstancing } from '@gltf-transform/extensions'
import { listTextureSlots } from '@gltf-transform/functions'
import sharp from 'sharp'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { parseGlb, writeGlb, type GltfJson } from '../src/container.ts'
import { TEXTURES, createIo, draw, drawModel, glb } from './drawing.ts'
import { problems, squeezeFile, type Squeezed } from './helpers.ts'

const pixels = async (file: Uint8Array): Promise<Buffer> => sharp(file).ensureAlpha().raw().toBuffer()
const names = (list: { getName(): string }[]): string[] => list.map((item) => item.getName()).toSorted()
const nodeNamed = (document: Document, name: string): Node =>
  document
    .getRoot()
    .listNodes()
    .find((node) => node.getName() === name)!
const primitiveOf = (document: Document, name: string): Primitive =>
  nodeNamed(document, name).getMesh()!.listPrimitives()[0]!

/** Every corner of every triangle, in the order in which a graphics card draws them. */
function corners(primitive: Primitive, attribute: string): number[][] {
  const data = primitive.getAttribute(attribute)!
  const indices = primitive.getIndices()
  const count = indices?.getCount() ?? data.getCount()
  return Array.from({ length: count }, (_, i) => data.getElement(indices ? indices.getScalar(i) : i, []))
}
/** The largest difference between two lists of corners. */
const difference = (a: number[][], b: number[][]): number =>
  Math.max(...a.flatMap((corner, i) => corner.map((value, k) => Math.abs(value - b[i]![k]!))))

let original: Document
let file: Buffer
let safe: Squeezed
let full: Squeezed

beforeAll(async () => {
  original = await drawModel()
  file = await glb(original)
  ;[safe, full] = await Promise.all([
    squeezeFile({ 'level.glb': file }, 'level.glb'),
    squeezeFile({ 'level.glb': file }, 'level.glb', { mode: 'full' }),
  ])
}, 60_000)

describe.each(['safe', 'full'] as const)('mode: %s', (mode) => {
  const result = (): Squeezed => (mode === 'safe' ? safe : full)

  it('writes a smaller model without mistakes', async () => {
    expect(await problems(file)).toEqual([])
    expect(await problems(result().data)).toEqual([])
    expect(result().data.byteLength).toBeLessThan(file.length * 0.7)
    expect(result().after.bytes).toBe(result().data.byteLength)
    expect(result().before.bytes).toBe(file.length)
  })

  it('keeps every name and drops what nothing uses', () => {
    const [before, after] = [original.getRoot(), result().document.getRoot()]
    expect(names(after.listNodes())).toEqual(names(before.listNodes()))
    expect(names(after.listMaterials())).toEqual(names(before.listMaterials()))
    expect(names(after.listAnimations())).toEqual(['Idle'])
    expect(names(after.listSkins())).toEqual(['Arm'])
    expect(names(after.listMeshes())).toEqual(names(before.listMeshes()).filter((name) => name !== 'Unused'))
    expect(after.listTextures()).toHaveLength(5)
  })

  it('leaves the position of every node alone', () => {
    for (const node of original.getRoot().listNodes()) {
      const same = nodeNamed(result().document, node.getName())
      expect(same.getTranslation()).toEqual(node.getTranslation())
      expect(same.getRotation()).toEqual(node.getRotation())
      expect(same.getScale()).toEqual(node.getScale())
      expect(same.getExtras()).toEqual(node.getExtras())
      expect(names(same.listChildren())).toEqual(names(node.listChildren()))
    }
  })

  it('keeps positions in the space of their mesh', () => {
    const [before, after] = [original, result().document].map((document) => primitiveOf(document, 'Ring'))
    const range = (primitive: Primitive | undefined): number[] => {
      const position = primitive!.getAttribute('POSITION')!
      return [...position.getMin([]), ...position.getMax([])]
    }
    expect(difference([range(after)], [range(before)])).toBeLessThan(0.0001)
    expect(after!.getAttribute('POSITION')!.getArray()).toBeInstanceOf(Float32Array)
  })

  it('writes morph targets as floating point numbers', () => {
    const [target] = primitiveOf(result().document, 'Morph').listTargets()
    expect(target!.getAttribute('POSITION')!.getArray()).toBeInstanceOf(Float32Array)
    expect(target!.getName()).toBe('wide')
  })

  it('removes keys that an animation does not need', () => {
    const channels = result().document.getRoot().listAnimations()[0]!.listChannels()
    expect(channels.map((channel) => channel.getTargetPath()).toSorted()).toEqual(
      ['rotation', 'rotation', 'translation', 'weights'].toSorted(),
    )
    for (const channel of channels) {
      const keys = channel.getSampler()!.getInput()!.getCount()
      if (channel.getTargetPath() === 'rotation') expect(keys).toBeLessThan(61)
      else expect(keys).toBeLessThanOrEqual(4)
    }
  })

  it('measures what an engine draws', () => {
    const { before, after } = result()
    expect(after.triangles).toBe(before.triangles)
    expect(after.drawCalls).toBe(before.drawCalls)
    // Ring twice, the stone, a leaf, a window, an arm and a box.
    expect(before.drawCalls).toBe(7)
    expect(before.triangles).toBe(2 * 48 * 24 * 2 + 24 * 24 * 2 + 2 + 2 + 8 * 12 * 2 + 8 * 8 * 2)
    expect(after.memory).toBeLessThan(before.memory)
  })
})

describe('triangles', () => {
  it('keeps the corners of every triangle in the safe mode', () => {
    for (const name of ['Ring', 'Stone', 'Leaf', 'Arm', 'Morph']) {
      const [before, after] = [original, safe.document].map((document) => primitiveOf(document, name))
      expect(difference(corners(before!, 'POSITION'), corners(after!, 'POSITION')), name).toBe(0)
      expect(difference(corners(before!, 'NORMAL'), corners(after!, 'NORMAL')), name).toBeLessThan(0.0001)
      const uv = [before!, after!].map((primitive) => corners(primitive, 'TEXCOORD_0')) as [
        number[][],
        number[][],
      ]
      const transform = after!.getMaterial()?.getBaseColorTextureInfo()
      if (transform?.listExtensions().length === 0) expect(difference(...uv), name).toBeLessThan(0.0001)
    }
  })

  it('moves corners by less than anyone can see in the full mode', () => {
    const extent = 1.7
    const sorted = (primitive: Primitive): number[] =>
      corners(primitive, 'POSITION')
        .flat()
        .toSorted((a, b) => a - b)
    const [before, after] = [original, full.document].map((document) => sorted(primitiveOf(document, 'Ring')))
    expect(difference([after!], [before!])).toBeLessThan(extent / 30_000)
  })

  it('does not share corners of a model without normals, because it is drawn flat', async () => {
    const document = new Document()
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0])
    const buffer = document.createBuffer()
    const primitive = document
      .createPrimitive()
      .setAttribute(
        'POSITION',
        document.createAccessor().setType('VEC3').setArray(positions).setBuffer(buffer),
      )
    const node = document.createNode('Flat').setMesh(document.createMesh('Flat').addPrimitive(primitive))
    document.createScene().addChild(node)
    for (const mode of ['safe', 'full'] as const) {
      const result = await squeezeFile({ 'a.glb': await glb(document) }, 'a.glb', { mode })
      const flat = primitiveOf(result.document, 'Flat')
      expect(flat.getAttribute('POSITION')!.getCount()).toBe(6)
    }
  })

  it('counts instances', async () => {
    const document = await drawModel({ size: 16, detail: 4 })
    const extension = document.createExtension(EXTMeshGPUInstancing)
    const places = document
      .createAccessor()
      .setType('VEC3')
      .setArray(new Float32Array(30))
      .setBuffer(document.getRoot().listBuffers()[0]!)
    const batch = extension.createInstancedMesh().setAttribute('TRANSLATION', places)
    nodeNamed(document, 'Leaf').setExtension('EXT_mesh_gpu_instancing', batch)
    const plain = await squeezeFile({ 'a.glb': await glb(drawModel({ size: 16, detail: 4 })) }, 'a.glb')
    const many = await squeezeFile({ 'a.glb': await glb(document) }, 'a.glb')
    expect(many.after.triangles - plain.after.triangles).toBe(9 * 2)
    expect(many.after.drawCalls).toBe(plain.after.drawCalls)
  })
})

describe('textures', () => {
  const textureOf = (document: Document, name: string) =>
    document
      .getRoot()
      .listTextures()
      .find((texture) => texture.getName() === name)!

  it('writes WebP in the safe mode, and data without any loss', async () => {
    for (const texture of safe.document.getRoot().listTextures()) {
      const before = textureOf(original, texture.getName())
      const image = texture.getImage()!
      expect(image.byteLength).toBeLessThanOrEqual(before.getImage()!.byteLength)
      const same = (await pixels(image)).equals(await pixels(before.getImage()!))
      const isData = listTextureSlots(texture).some((slot) => /normal|Roughness/.test(slot))
      if (isData) expect(same, texture.getName()).toBe(true)
    }
    expect(textureOf(safe.document, 'stone-color').getMimeType()).toBe('image/webp')
    expect(parseGlb(safe.data).json.extensionsRequired).toContain('EXT_texture_webp')
  })

  it('writes KTX2 in the full mode, which needs a quarter of the memory', () => {
    const { json } = parseGlb(full.data)
    expect(json.extensionsRequired).toEqual(
      expect.arrayContaining(['KHR_texture_basisu', 'EXT_meshopt_compression', 'KHR_mesh_quantization']),
    )
    expect(json.images!.map(({ mimeType }) => mimeType)).toEqual(
      Array.from({ length: 5 }, () => 'image/ktx2'),
    )
    const saved = safe.after.memory - full.after.memory
    expect(saved).toBeGreaterThanOrEqual(5 * 64 * 64 * 4)
  })

  it('makes large textures smaller, and says so', async () => {
    const input = { 'a.glb': await glb(drawModel({ size: 128, detail: 4 })) }
    const { document, notes } = await squeezeFile(input, 'a.glb', { maxSize: 32 })
    for (const texture of document.getRoot().listTextures()) expect(texture.getSize()).toEqual([32, 32])
    expect(notes).toEqual(['5 of its textures had up to 128 pixels and now 32. "maxSize" changes this.'])
  })

  it('leaves out what is turned off', async () => {
    const [triangles, textures] = await Promise.all([
      squeezeFile({ 'a.glb': file }, 'a.glb', { textures: false }),
      squeezeFile({ 'a.glb': file }, 'a.glb', { geometry: false }),
    ])
    for (const texture of triangles.document.getRoot().listTextures())
      expect(texture.getMimeType()).toBe('image/png')
    expect(primitiveOf(textures.document, 'Ring').getAttribute('NORMAL')!.getArray()).toBeInstanceOf(
      Float32Array,
    )
    expect(textureOf(textures.document, 'stone-color').getMimeType()).toBe('image/webp')
  })

  it('keeps a JPEG with data, because it would grow without loss', async () => {
    const document = await drawModel({ size: 16, detail: 4 })
    const jpeg = await draw(64, TEXTURES.normal, 'jpeg')
    textureOf(document, 'stone-normal').setImage(jpeg).setMimeType('image/jpeg')
    const result = await squeezeFile({ 'a.glb': await glb(document) }, 'a.glb')
    expect(Buffer.from(textureOf(result.document, 'stone-normal').getImage()!).equals(jpeg)).toBe(true)
    const small = await squeezeFile({ 'a.glb': await glb(document) }, 'a.glb', { maxSize: 32 })
    expect(textureOf(small.document, 'stone-normal').getMimeType()).toBe('image/jpeg')
    expect(textureOf(small.document, 'stone-normal').getSize()).toEqual([32, 32])
  })
})

describe('models that are only partly understood', () => {
  it('changes only the textures of a model with an unknown extension', async () => {
    const { json, data } = parseGlb(file)
    json.extensionsUsed = [...(json.extensionsUsed ?? []), 'VRMC_vrm']
    Object.assign(json, { extensions: { VRMC_vrm: { specVersion: '1.0', humanoid: { hips: 3 } } } })
    const input = writeGlb(json, data!)
    const result = await squeezeFile({ 'avatar.glb': input }, 'avatar.glb')
    const after = parseGlb(result.data).json as typeof json & Record<string, unknown>
    expect(result.notes).toEqual(['Only its textures were changed, because it uses VRMC_vrm.'])
    expect(result.data.byteLength).toBeLessThan(input.length)
    const before = json as typeof after
    for (const key of ['nodes', 'meshes', 'accessors', 'animations', 'skins', 'extensions', 'scenes']) {
      expect(after[key], key).toEqual(before[key])
    }
    expect(await problems(result.data)).toEqual([])
    const io = await createIo()
    const [old, now] = [await io.readBinary(new Uint8Array(input)), result.document]
    expect(
      difference(corners(primitiveOf(old, 'Ring'), 'NORMAL'), corners(primitiveOf(now, 'Ring'), 'NORMAL')),
    ).toBe(0)
  })

  it('leaves a texture alone that a material uses in an unknown way', async () => {
    const { json, data } = parseGlb(file)
    json.extensionsUsed = [...(json.extensionsUsed ?? []), 'VRMC_materials_mtoon']
    const index = json.images!.findIndex(({ name }) => name === 'stone-color')
    const texture = json.textures!.findIndex(({ source }) => source === index)
    json.materials![0]!['extensions'] = { VRMC_materials_mtoon: { shadeMultiplyTexture: { index: texture } } }
    const result = await squeezeFile({ 'a.glb': writeGlb(json, data!) }, 'a.glb')
    expect(result.notes).toContain('A texture stayed as it was: its use is unknown.')
    const images = parseGlb(result.data).json.images!
    expect(images[index]!.mimeType).toBe('image/png')
    expect(images.filter(({ mimeType }) => mimeType === 'image/webp').length).toBeGreaterThan(2)
  })

  it.each([
    ['it has no scene', (json: GltfJson) => delete json.scenes],
    ['some of its nodes are in no scene', (json: GltfJson) => json.scenes![0]!.nodes!.pop()],
  ])('keeps all parts when %s', async (reason, change) => {
    const { json, data } = parseGlb(file)
    change(json)
    const result = await squeezeFile({ 'a.glb': writeGlb(json, data!) }, 'a.glb')
    expect(result.notes[0]).toBe(`Only its textures were changed, because ${reason}.`)
    expect(parseGlb(result.data).json.nodes).toEqual(json.nodes)
  })

  it('changes nothing more when it runs again', async () => {
    const again = await squeezeFile({ 'a.glb': safe.data }, 'a.glb')
    expect(await problems(again.data)).toEqual([])
    expect(again.after.triangles).toBe(safe.after.triangles)
    expect(Math.abs(again.data.byteLength - safe.data.byteLength)).toBeLessThan(500)
  })

  it('keeps the copyright', async () => {
    const { json, data } = parseGlb(file)
    json.asset = { version: '2.0', copyright: '2026 Somebody, CC BY 4.0' }
    const result = await squeezeFile({ 'a.glb': writeGlb(json, data!) }, 'a.glb')
    expect(parseGlb(result.data).json.asset.copyright).toBe('2026 Somebody, CC BY 4.0')
  })

  it('does not compress triangles twice', async () => {
    const twice = await squeezeFile({ 'a.glb': full.data }, 'a.glb')
    expect(twice.notes).toEqual([
      'Only its textures were changed, because its triangles are already compressed with Meshopt.',
    ])
    expect(await problems(twice.data)).toEqual([])
    const [a, b] = [full.document, twice.document].map((document) => primitiveOf(document, 'Ring'))
    expect(difference(corners(a!, 'POSITION'), corners(b!, 'POSITION'))).toBe(0)
  })
})

describe('.gltf files', () => {
  it('puts all files of a model into one', async () => {
    const io = await createIo()
    const { json, resources } = await io.writeJSON(original, { basename: 'my level' })
    const files = { ...resources, 'level.gltf': JSON.stringify(json) }
    expect(Object.keys(files).length).toBeGreaterThan(5)
    const result = await squeezeFile(files, 'level.gltf')
    expect(await problems(result.data)).toEqual([])
    expect(result.before.bytes).toBe(
      Object.values(files).reduce((sum, content) => sum + Buffer.byteLength(content), 0),
    )
    expect(result.after).toEqual(safe.after)
    expect(parseGlb(result.data).json.buffers).toHaveLength(1)
  })

  it('reads data inside of the file', async () => {
    const io = await createIo()
    const { json, resources } = await io.writeJSON(original)
    for (const item of [...json.buffers!, ...json.images!]) {
      const type = item.uri!.endsWith('.bin') ? 'application/octet-stream' : 'image/png'
      item.uri = `data:${type};base64,${Buffer.from(resources[item.uri!]!).toString('base64')}`
    }
    const result = await squeezeFile({ 'level.gltf': JSON.stringify(json) }, 'level.gltf')
    expect(result.after.triangles).toBe(safe.after.triangles)
    expect(await problems(result.data)).toEqual([])
  })

  it.each([
    [{ buffers: [{ uri: 'no.bin', byteLength: 4 }] }, /the file no\.bin that belongs to it is missing/],
    [{ images: [{ uri: 'https://example.com/a.png' }] }, /loads https:\/\/example\.com\/a\.png from another/],
    [{ asset: { version: '1.0' } }, /only glTF 2 is supported/],
  ])('explains why %j does not work', async (parts, message) => {
    const json = { asset: { version: '2.0' }, ...parts }
    await expect(squeezeFile({ 'a.gltf': JSON.stringify(json) }, 'a.gltf')).rejects.toThrow(message)
  })
})
