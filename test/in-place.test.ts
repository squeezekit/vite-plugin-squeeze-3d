import sharp from 'sharp'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { readAccessor } from '../src/accessors.ts'
import { parseGlb, writeGlb, type Container, type GltfJson } from '../src/container.ts'
import { TEXTURES, createIo, draw, drawModel, glb } from './drawing.ts'
import type { ModelOptions } from '../src/index.ts'
import { problems, squeezeFile } from './helpers.ts'

type Json = GltfJson & Record<string, unknown>
type Change = (json: Json, add: (bytes: Uint8Array) => number) => void

let model: Buffer
beforeAll(async () => {
  model = await glb(drawModel({ size: 32, detail: 16 }))
})

/** Changes the JSON of a model. `add` stores data in a new buffer view and returns its number. */
function edit(file: Buffer, change: Change): Buffer {
  const { json, data } = parseGlb(file)
  const chunks = [Buffer.from(data!)]
  let length = data!.byteLength
  change(json as Json, (bytes) => {
    const gap = (4 - (length % 4)) % 4
    chunks.push(Buffer.alloc(gap), Buffer.from(bytes))
    const number = json.bufferViews!.push({ buffer: 0, byteOffset: length + gap, byteLength: bytes.length })
    length += gap + bytes.length
    return number - 1
  })
  json.buffers = [{ byteLength: length }]
  return writeGlb(json, Buffer.concat(chunks))
}

const HUMANOID = { humanoid: { humanBones: { hips: { node: 6 }, spine: { node: 7 } } } }
/** Says that a model is an avatar in VRM 1.0. */
const asAvatar: Change = (json) => {
  json.extensionsUsed = [...(json.extensionsUsed ?? []), 'VRMC_vrm']
  json.extensions = { VRMC_vrm: { specVersion: '1.0', ...HUMANOID } }
}
const avatar = (change: Change = () => {}): Buffer =>
  edit(model, (json, add) => {
    asAvatar(json, add)
    change(json, add)
  })

/** Reads all numbers of an accessor as an engine sees them, also compressed ones. */
async function read(file: Uint8Array): Promise<(index: number) => number[]> {
  // The library of the glTF working group decodes Meshopt, and keeps the order of accessors.
  const { json, data } = parseGlb(file)
  const io = await createIo()
  if (json.extensionsUsed?.includes('EXT_meshopt_compression')) {
    const document = await io.readBinary(new Uint8Array(file))
    const all = document.getRoot().listAccessors()
    expect(all).toHaveLength(json.accessors!.length)
    return (index) =>
      Array.from({ length: all[index]!.getCount() }, (_, i) => all[index]!.getElement(i, [])).flat()
  }
  const container = { json, buffers: [data] } as unknown as Container
  const largest = { 5120: 127, 5121: 255, 5122: 32_767, 5123: 65_535 } as Record<number, number>
  return (index) => {
    const { array, normalized } = readAccessor(container, index)!
    const scale = normalized ? largest[json.accessors![index]!.componentType]! : 1
    return Array.from(array, (value) => value / scale)
  }
}
const difference = (a: number[], b: number[]): number => {
  expect(b).toHaveLength(a.length)
  return Math.max(...a.map((value, i) => Math.abs(value - b[i]!)))
}
/** Triangles that start with their lowest vertex. Meshopt can start them at another corner. */
const trianglesOf = (indices: number[]): number[][] =>
  Array.from({ length: indices.length / 3 }, (_, i) => {
    const corners = indices.slice(i * 3, i * 3 + 3)
    const first = corners.indexOf(Math.min(...corners))
    return [...corners.slice(first), ...corners.slice(0, first)]
  })
/** What engines show between two keys. Rotations move along an arc. */
function between(from: number[], to: number[], t: number): number[] {
  const angle =
    from.length === 4
      ? Math.acos(
          Math.min(
            1,
            from.reduce((sum, a, k) => sum + a * to[k]!, 0),
          ),
        )
      : 0
  if (angle < 1e-4) return from.map((a, k) => a + (to[k]! - a) * t)
  return from.map((a, k) => (a * Math.sin((1 - t) * angle) + to[k]! * Math.sin(t * angle)) / Math.sin(angle))
}
const primitivesOf = (json: GltfJson) => json.meshes!.flatMap(({ primitives }) => primitives)
/** Without Vite, nobody looks for an engine, and `auto` would not become Meshopt. */
const MODES = { safe: { mode: 'safe' }, small: { mode: 'small', geometry: 'meshopt' } } as const
const squeeze = (file: Buffer, mode: keyof typeof MODES = 'safe', options: ModelOptions = {}) =>
  squeezeFile({ 'avatar.vrm': file }, 'avatar.vrm', { ...MODES[mode], ...options })

describe.each(['safe', 'small'] as const)('avatars with mode: %s', (mode) => {
  it('makes triangles smaller, and leaves the number of everything as it is', async () => {
    const input = avatar()
    const [result, textures] = await Promise.all([
      squeeze(input, mode),
      squeeze(input, mode, { geometry: false }),
    ])
    expect(result.notes).toEqual([])
    expect(await problems(input)).toEqual([])
    expect(await problems(result.data)).toEqual([])
    expect(result.data.byteLength).toBeLessThan(textures.data.byteLength * (mode === 'safe' ? 0.85 : 0.5))
    const [before, after] = [input, result.data].map((file) => parseGlb(file).json as Json)
    for (const part of ['nodes', 'meshes', 'materials', 'skins', 'scenes', 'scene', 'extensions']) {
      expect(after![part], part).toEqual(before![part])
    }
    for (const [i, { type, count }] of before!.accessors!.entries()) {
      expect(after!.accessors![i]!.type).toBe(type)
      const isTrack = before!.animations!.some(({ samplers }) =>
        samplers.some(({ input, output }) => input === i || output === i),
      )
      if (!isTrack) expect(after!.accessors![i]!.count, `accessor ${i}`).toBe(count)
    }
  })

  it('keeps every vertex and every triangle where it was', async () => {
    const input = avatar()
    const { data } = await squeeze(input, mode)
    const [old, now] = await Promise.all([read(input), read(data)])
    const exact = mode === 'safe' ? 1e-4 : 3e-3
    for (const { attributes, indices, targets = [] } of primitivesOf(parseGlb(input).json)) {
      expect(trianglesOf(now(indices!))).toEqual(trianglesOf(old(indices!)))
      for (const [name, index] of [attributes, ...targets].flatMap((list) => Object.entries(list))) {
        const distance = difference(old(index), now(index))
        if (name === 'JOINTS_0') expect(distance).toBe(0)
        else if (name === 'POSITION') expect(distance).toBeLessThanOrEqual(mode === 'safe' ? 0 : 1e-4)
        else expect(distance, name).toBeLessThan(name === 'WEIGHTS_0' ? 0.004 : exact)
      }
    }
  })

  it('plays the same animations with fewer keys', async () => {
    const input = avatar()
    const { data } = await squeeze(input, mode)
    const [before, after] = [input, data].map((file) => parseGlb(file).json)
    const [old, now] = await Promise.all([read(input), read(data)])
    expect(after!.animations![0]!.channels).toEqual(before!.animations![0]!.channels)
    let removed = 0
    for (const [i, sampler] of before!.animations![0]!.samplers.entries()) {
      const next = after!.animations![0]!.samplers[i]!
      const [times, values, keys, results] = [
        old(sampler.input),
        old(sampler.output),
        now(next.input),
        now(next.output),
      ]
      const size = values.length / times.length
      expect(results).toHaveLength(keys.length * size)
      removed += times.length - keys.length
      const at = (list: number[], key: number): number[] => list.slice(key * size, (key + 1) * size)
      for (const [key, time] of times.entries()) {
        const right = keys.findIndex((other) => other >= time - 1e-6)
        const [b, a] = [right < 0 ? keys.length - 1 : right, Math.max(0, right - 1)]
        const t = keys[b]! > keys[a]! ? (time - keys[a]!) / (keys[b]! - keys[a]!) : 0
        const shown = right < 0 ? at(results, b) : between(at(results, a), at(results, b), t)
        expect(difference(at(values, key), shown)).toBeLessThan(0.001)
      }
    }
    expect(removed).toBeGreaterThan(100)
  })

  it('never forgets a bone that moves a vertex only a little', async () => {
    const tiny = [0.9995, 0.0005, 0, 0, 0.4, 0.3, 0.2, 0.1, 1, 0, 0, 0]
    let index = -1
    const input = avatar((json, add) => {
      const primitive = primitivesOf(json).find(({ attributes }) => 'WEIGHTS_0' in attributes)!
      index = primitive.attributes['WEIGHTS_0']!
      const accessor = json.accessors![index]!
      const weights = Float32Array.from({ length: accessor.count * 4 }, (_, i) => tiny[i % 12]!)
      delete accessor.byteOffset
      delete accessor.min
      delete accessor.max
      accessor.bufferView = add(new Uint8Array(weights.buffer))
    })
    const { data } = await squeeze(input, mode)
    expect(parseGlb(data).json.accessors![index]).toMatchObject({ componentType: 5121, normalized: true })
    const weights = (await read(data))(index).map((value) => Math.round(value * 255))
    expect(weights.slice(0, 4)).toEqual([254, 1, 0, 0])
    expect(weights.slice(8, 12)).toEqual([255, 0, 0, 0])
    expect(difference(weights.slice(4, 8), [102, 76.5, 51, 25.5])).toBeLessThanOrEqual(1)
    for (let i = 0; i < weights.length; i += 4) {
      expect(weights.slice(i, i + 4).reduce((sum, weight) => sum + weight)).toBe(255)
    }
  })

  it('does not mix bones and weights with other data', async () => {
    const { json } = parseGlb((await squeeze(avatar(), mode)).data)
    for (const { attributes } of primitivesOf(json)) {
      for (const [name, index] of Object.entries(attributes)) {
        if (!/^(?:JOINTS|WEIGHTS)_/.test(name)) continue
        // `three-vrm` reads these arrays without looking at the space between two vertices.
        expect(json.bufferViews![json.accessors![index]!.bufferView!]!.byteStride).toBe(4)
      }
    }
  })

  it('gives the same file each time', async () => {
    const [a, b] = await Promise.all([squeeze(avatar(), mode), squeeze(avatar(), mode)])
    expect(Buffer.from(a.data).equals(b.data)).toBe(true)
  })
})

describe('morph targets', () => {
  const morphOf = (json: GltfJson) => primitivesOf(json).find(({ targets }) => targets)!
  const withTarget = (values: (vertex: number) => number[]): Buffer =>
    avatar((json, add) => {
      const accessor = json.accessors![morphOf(json).targets![0]!['POSITION']!]!
      const all = Float32Array.from(Array.from({ length: accessor.count }, (_, i) => values(i)).flat())
      delete accessor.byteOffset
      Object.assign(accessor, {
        bufferView: add(new Uint8Array(all.buffer)),
        min: [0, 1, 2].map((k) => Math.min(...all.filter((_, i) => i % 3 === k))),
        max: [0, 1, 2].map((k) => Math.max(...all.filter((_, i) => i % 3 === k))),
      })
    })
  const targetOf = (file: Uint8Array) => {
    const { json } = parseGlb(file)
    return json.accessors![morphOf(json).targets![0]!['POSITION']!]!
  }

  it('stores only the vertices that move', async () => {
    const input = withTarget((i) => (i % 9 === 4 ? [0.125, 0, i / 64] : [0, 0, 0]))
    const { data } = await squeeze(input)
    expect(await problems(data)).toEqual([])
    const target = targetOf(data)
    expect(target.bufferView).toBeUndefined()
    expect(target.sparse!.count).toBe(9)
    const index = morphOf(parseGlb(input).json).targets![0]!['POSITION']!
    expect((await read(data))(index)).toEqual((await read(input))(index))
  })

  it('keeps one vertex of a target that changes nothing, because PixiJS 3D needs one', async () => {
    const { data } = await squeeze(withTarget(() => [0, 0, 0]))
    expect(await problems(data)).toEqual([])
    expect(targetOf(data).sparse!.count).toBe(1)
  })

  it('stores all vertices when most of them move', async () => {
    const { data } = await squeeze(withTarget((i) => [i / 100 + 0.01, 0.5, 0.25]))
    expect(targetOf(data).sparse).toBeUndefined()
  })
})

describe('data of extensions', () => {
  const sound = Uint8Array.from({ length: 501 }, (_, i) => (i * 37) % 251)

  it.each(['safe', 'small'] as const)('keeps a sound in the file with mode: %s', async (mode) => {
    let view = -1
    const input = edit(model, (json, add) => {
      view = add(sound)
      json.extensionsUsed = ['KHR_audio_emitter']
      json.extensions = { KHR_audio_emitter: { audio: [{ mimeType: 'audio/mpeg', bufferView: view }] } }
    })
    const result = await squeeze(input, mode)
    expect(result.notes).toEqual([])
    expect(result.data.byteLength).toBeLessThan(input.length * 0.75)
    const { json, data } = parseGlb(result.data)
    expect(json.extensions).toEqual(parseGlb(input).json.extensions)
    const { byteOffset = 0, byteLength, buffer } = json.bufferViews![view]!
    expect(buffer).toBe(0)
    expect(Buffer.from(data!.subarray(byteOffset, byteOffset + byteLength)).equals(sound)).toBe(true)
  })

  it.each<[string, (view: number) => Record<string, unknown>]>([
    ['KHR_audio_emitter', (bufferView) => ({ audio: [{ mimeType: 'audio/wav', bufferView }] })],
    ['EXT_structural_metadata', (values) => ({ propertyTables: [{ properties: { height: { values } } }] })],
  ])('does not move data that a mesh shares with %s', async (name, create) => {
    let view = -1
    const input = avatar((json) => {
      view = json.accessors![primitivesOf(json)[0]!.attributes['POSITION']!]!.bufferView!
      json.extensionsUsed!.push(name)
      Object.assign(json.extensions!, { [name]: create(view) })
    })
    const [before, after] = [input, (await squeeze(input, 'small')).data].map((file) => {
      const { json, data } = parseGlb(file)
      const { byteOffset = 0, byteLength } = json.bufferViews![view]!
      return Buffer.from(data!.subarray(byteOffset, byteOffset + byteLength))
    })
    expect(after!.equals(before!)).toBe(true)
  })

  it('keeps the number of data behind many small parts', async () => {
    let view = -1
    const input = edit(model, (json, add) => {
      const { data } = parseGlb(model)
      // Many programs write each accessor into its own buffer view.
      const container = { json: structuredClone(json), buffers: [data] } as unknown as Container
      for (const [i, accessor] of json.accessors!.entries()) {
        const { array } = readAccessor(container, i)!
        accessor.bufferView = add(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))
        delete accessor.byteOffset
      }
      view = add(sound)
      json.extensionsUsed = ['KHR_audio_emitter']
      json.extensions = { KHR_audio_emitter: { audio: [{ mimeType: 'audio/mpeg', bufferView: view }] } }
    })
    const result = await squeeze(input)
    expect(await problems(result.data)).toEqual([])
    const { json, data } = parseGlb(result.data)
    const { byteOffset = 0, byteLength } = json.bufferViews![view]!
    expect(Buffer.from(data!.subarray(byteOffset, byteOffset + byteLength)).equals(sound)).toBe(true)
    // What was in between is almost empty now.
    expect(json.bufferViews!.filter((one) => one.byteLength === 4).length).toBeGreaterThan(5)
  })

  it('keeps the properties of a building', async () => {
    let view = -1
    const input = avatar((json, add) => {
      view = add(sound)
      json.extensionsUsed!.push('EXT_structural_metadata')
      const propertyTables = [{ class: 'wall', count: 501, properties: { height: { values: view } } }]
      Object.assign(json.extensions!, { EXT_structural_metadata: { propertyTables } })
    })
    const { json, data } = parseGlb((await squeeze(input)).data)
    const { byteOffset = 0, byteLength } = json.bufferViews![view]!
    expect(Buffer.from(data!.subarray(byteOffset, byteOffset + byteLength)).equals(sound)).toBe(true)
  })

  it('keeps lines that belong to the triangles of a mesh', async () => {
    const lines = Uint16Array.from([0, 1, 1, 18, 18, 0])
    let accessor = -1
    const input = edit(model, (json, add) => {
      const bufferView = add(new Uint8Array(lines.buffer))
      accessor = json.accessors!.push({ bufferView, componentType: 5123, type: 'SCALAR', count: 6 }) - 1
      json.extensionsUsed = ['CESIUM_primitive_outline']
      Object.assign(primitivesOf(json)[0]!, {
        extensions: { CESIUM_primitive_outline: { indices: accessor } },
      })
    })
    const result = await squeeze(input)
    expect(result.notes).toEqual([])
    expect((await read(result.data))(accessor)).toEqual([...lines])
    const [old, now] = await Promise.all([read(input), read(result.data)])
    const { indices, attributes } = primitivesOf(parseGlb(input).json)[0]!
    expect(now(indices!)).toEqual(old(indices!))
    expect(now(attributes['POSITION']!)).toEqual(old(attributes['POSITION']!))
  })
})

describe('models that stay as they were', () => {
  const partsOf = (file: Uint8Array) => {
    const { nodes, meshes, accessors, animations, skins } = parseGlb(file).json
    return { nodes, meshes, accessors, animations, skins }
  }

  it.each<[string, Change]>([
    ['announces', (json) => json.extensionsUsed!.push('ACME_secret')],
    ['only uses', (json) => Object.assign(json.nodes![0]!, { extensions: { ACME_secret: { a: 1 } } })],
  ])('changes only the textures of an avatar that %s an unknown extension', async (_, change) => {
    const input = avatar(change)
    const result = await squeeze(input)
    expect(result.notes).toEqual(['Only its textures were changed, because it uses ACME_secret.'])
    expect(partsOf(result.data)).toEqual(partsOf(input))
    expect(result.data.byteLength).toBeLessThan(input.length)
  })

  it('does not look for extensions in the notes of an author', async () => {
    const input = avatar((json) => Object.assign(json, { extras: { extensions: { ACME_secret: {} } } }))
    expect((await squeeze(input)).notes).toEqual([])
  })

  it('does not compress the triangles of an avatar twice', async () => {
    const once = await squeeze(avatar(), 'small')
    const twice = await squeeze(Buffer.from(once.data), 'small')
    expect(twice.notes).toEqual([
      'Only its textures were changed, because its triangles are already compressed with Meshopt.',
    ])
    expect(partsOf(twice.data)).toEqual(partsOf(once.data))
  })

  it('changes nothing more when it runs again', async () => {
    const once = await squeeze(avatar())
    const twice = await squeeze(Buffer.from(once.data))
    expect(await problems(twice.data)).toEqual([])
    expect(partsOf(twice.data)).toEqual(partsOf(once.data))
  })

  it('leaves weights alone that belong together with others', async () => {
    let numbers: number[] = []
    const input = avatar((json) => {
      const { attributes } = primitivesOf(json).find((one) => 'WEIGHTS_0' in one.attributes)!
      const copy = (index: number): number => json.accessors!.push({ ...json.accessors![index]! }) - 1
      attributes['JOINTS_1'] = copy(attributes['JOINTS_0']!)
      attributes['WEIGHTS_1'] = copy(attributes['WEIGHTS_0']!)
      numbers = [attributes['WEIGHTS_0']!, attributes['WEIGHTS_1']]
    })
    const { json } = parseGlb((await squeeze(input)).data)
    for (const index of numbers) expect(json.accessors![index]!.componentType).toBe(5126)
  })

  it('leaves positions alone that are not numbers', async () => {
    const input = avatar((json, add) => {
      const accessor = json.accessors![primitivesOf(json)[0]!.attributes['POSITION']!]!
      const values = new Float32Array(accessor.count * 3).fill(Number.NaN)
      delete accessor.byteOffset
      accessor.bufferView = add(new Uint8Array(values.buffer))
    })
    const [before, after] = [input, (await squeeze(input, 'small')).data].map((file) => {
      const { json } = parseGlb(file)
      return json.accessors![primitivesOf(json)[0]!.attributes['POSITION']!]!
    })
    expect(after).toEqual(before)
  })

  it.each(['safe', 'small'] as const)('reads data with 8 and 16 bits with mode: %s', async (mode) => {
    const parts: number[] = []
    const input = avatar((json, add) => {
      json.extensionsUsed!.push('KHR_mesh_quantization')
      json.extensionsRequired = ['KHR_mesh_quantization']
      const leaf = primitivesOf(json).find(({ indices }) => json.accessors![indices!]!.count === 6)!
      const bufferView = add(Uint8Array.from([0, 1, 2, 2, 1, 3]))
      parts.push(json.accessors!.push({ bufferView, componentType: 5121, type: 'SCALAR', count: 6 }) - 1)
      leaf.indices = parts[0]!
      const morph = primitivesOf(json).find(({ targets }) => targets)!
      const { count } = json.accessors![morph.targets![0]!['POSITION']!]!
      const moves = Int16Array.from({ length: count * 3 }, (_, i) => (i % 9 === 0 ? i * 40 : 0))
      const target = { componentType: 5122, normalized: true, type: 'VEC3', count, min: [0, 0, 0] }
      const max = [Math.max(...moves) / 1, 0, 0]
      parts.push(json.accessors!.push({ bufferView: add(new Uint8Array(moves.buffer)), ...target, max }) - 1)
      morph.targets![0]!['POSITION'] = parts[1]!
    })
    const { data, notes } = await squeeze(input, mode)
    expect(notes).toEqual([])
    const [old, now] = await Promise.all([read(input), read(data)])
    for (const index of parts) expect(difference(old(index), now(index))).toBeLessThan(1e-6)
    expect(parseGlb(data).json.accessors![parts[1]!]!.sparse).toBeDefined()
  })

  it('keeps the order of a strip of triangles', async () => {
    let index = -1
    const input = avatar((json) => {
      const primitive = primitivesOf(json)[0]!
      primitive.mode = 5
      index = primitive.indices!
    })
    const { data } = await squeeze(input, 'small')
    expect((await read(data))(index)).toEqual((await read(input))(index))
  })
})

describe('textures of avatars', () => {
  const textureOf = (json: Json, name: string): number =>
    json.textures!.findIndex(({ source }) => json.images![source!]!.name === name)
  const typeOf = (file: Uint8Array, name: string): string | undefined =>
    parseGlb(file).json.images!.find((image) => image.name === name)!.mimeType

  it('knows the textures of MToon materials', async () => {
    const input = avatar((json) => {
      json.extensionsUsed!.push('VRMC_materials_mtoon')
      const index = textureOf(json, 'stone-color')
      const mtoon = { shadeMultiplyTexture: { index }, outlineWidthMultiplyTexture: { index: 1 } }
      Object.assign(json.materials![0]!, { extensions: { VRMC_materials_mtoon: mtoon } })
    })
    const result = await squeeze(input)
    expect(result.notes).toEqual([])
    expect(typeOf(result.data, 'stone-color')).toBe('image/webp')
  })

  const old = (name: string, shader = 'VRM/MToon'): Buffer =>
    edit(model, (json) => {
      json.extensionsUsed = [...(json.extensionsUsed ?? []), 'VRM']
      const textureProperties = { [name]: textureOf(json, 'stone-color') }
      json.extensions = { VRM: { materialProperties: [{ shader, textureProperties }] } }
    })

  it('knows the names of these textures in VRM 0.x', async () => {
    for (const file of [old('_ShadeTexture'), old('_Secret', 'VRM_USE_GLTFSHADER')]) {
      const result = await squeeze(file)
      expect(result.notes).toEqual([])
      expect(typeOf(result.data, 'stone-color')).toBe('image/webp')
    }
    const result = await squeeze(old('_Secret'))
    expect(result.notes).toEqual(['A texture stayed as it was: its use is unknown.'])
    expect(typeOf(result.data, 'stone-color')).toBe('image/png')
  })

  it.each(['VRM', 'VRMC_vrm'])('keeps the thumbnail of %s as an image that pages can show', async (name) => {
    const picture = await draw(64, TEXTURES.color)
    const input = edit(model, (json, add) => {
      const image = json.images!.push({ name: 'face', mimeType: 'image/png', bufferView: add(picture) }) - 1
      json.extensionsUsed = [...(json.extensionsUsed ?? []), name]
      const texture = name === 'VRM' && json.textures!.push({ source: image }) - 1
      json.extensions = { [name]: { meta: name === 'VRM' ? { texture } : { thumbnailImage: image } } }
    })
    const result = await squeeze(input, 'small', { textures: 'ktx2' })
    expect(result.notes).toEqual([])
    const { json, data } = parseGlb(result.data)
    const image = json.images!.find((one) => one.name === 'face')!
    expect(image.mimeType).toBe('image/webp')
    expect(json.extensionsUsed).toEqual(expect.arrayContaining(['EXT_texture_webp', 'KHR_texture_basisu']))
    const { byteOffset = 0, byteLength } = json.bufferViews![image.bufferView!]!
    const { width, format } = await sharp(data!.subarray(byteOffset, byteOffset + byteLength)).metadata()
    expect({ width, format }).toEqual({ width: 64, format: 'webp' })
  })
})
