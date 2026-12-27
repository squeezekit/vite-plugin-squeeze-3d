import { NodeIO, type ILogger } from '@gltf-transform/core'
import { ALL_EXTENSIONS, KHRTextureBasisu, EXTTextureAVIF, EXTTextureWebP } from '@gltf-transform/extensions'
import { listTextureSlots } from '@gltf-transform/functions'
import { MeshoptEncoder } from 'meshoptimizer'
import { packContainer, parseGlb, type Container, type GltfJson } from './container.ts'
import { clean, squeezeGeometry } from './geometry.ts'
import { measure } from './measure.ts'
import type { Settings } from './options.ts'
import { TEXTURE_EXTENSIONS, memoryOf, type TextureInput, type TextureResult } from './textures.ts'

/**
 * With these, the plugin only changes textures. Triangles are already compressed, or
 * glTF Transform cannot write the file again without losing something.
 */
const ONLY_TEXTURES: Record<string, string> = {
  EXT_meshopt_compression: 'its triangles are already compressed with Meshopt',
  KHR_meshopt_compression: 'its triangles are already compressed with Meshopt',
  KHR_draco_mesh_compression: 'its triangles are already compressed with Draco',
  KHR_mesh_primitive_restart: 'it uses KHR_mesh_primitive_restart',
}
const KNOWN = new Set(ALL_EXTENSIONS.map(({ EXTENSION_NAME }) => EXTENSION_NAME))

export interface ModelStats {
  bytes: number
  triangles: number
  drawCalls: number
  /** Bytes on the graphics card. */
  memory: number
}

export interface SqueezedModel {
  data: Uint8Array
  before: ModelStats
  after: ModelStats
  /** What the user may want to know, in full sentences. */
  notes: string[]
}

export type SqueezeTexture = (input: TextureInput) => Promise<TextureResult>

const silent: ILogger = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} }

/** Where materials use each image, read from the JSON of a model. */
export function imageSlots(json: GltfJson): Map<number, string[]> {
  const slots = new Map<number, string[]>()
  const visit = (value: unknown, name: string): void => {
    if (typeof value !== 'object' || value === null) return
    const { index } = value as { index?: unknown }
    const texture = name.endsWith('Texture') && typeof index === 'number' ? json.textures?.[index] : undefined
    if (texture) {
      const sources = [texture.source, ...Object.values(texture.extensions ?? {}).map((item) => item?.source)]
      for (const source of sources) {
        if (typeof source === 'number') slots.set(source, [...(slots.get(source) ?? []), name])
      }
    }
    for (const [key, child] of Object.entries(value)) visit(child, key)
  }
  for (const material of json.materials ?? []) visit(material, '')
  return slots
}

/** Why the plugin only changes the textures of a model, or nothing when it understands all of it. */
function limitation(json: GltfJson): string | undefined {
  const used = json.extensionsUsed ?? []
  const compressed = used.find((name) => name in ONLY_TEXTURES)
  if (compressed) return ONLY_TEXTURES[compressed]
  const unknown = used.find((name) => !KNOWN.has(name))
  if (unknown) return `it uses ${unknown}`
  // Code can load these parts by their number, and cleaning up would remove them.
  const { nodes = [], scenes = [] } = json
  const reached = new Set([...scenes, ...nodes].flatMap((parent) => parent.nodes ?? parent.children ?? []))
  if (scenes.length === 0) return 'it has no scene'
  return nodes.some((_, index) => !reached.has(index)) ? 'some of its nodes are in no scene' : undefined
}

/** Changes only the textures of a model. Everything else stays as it is, byte by byte. */
async function squeezeTextures(
  container: Container,
  squeeze: SqueezeTexture,
): Promise<[Buffer, TextureResult[]]> {
  const slots = imageSlots(container.json)
  const results = await Promise.all(
    container.images.map((data, index) => {
      const { name, uri } = container.json.images![index]!
      const file = uri?.startsWith('data:') ? undefined : uri
      return squeeze({ data, name: name ?? file ?? 'texture', slots: slots.get(index) ?? [] })
    }),
  )
  const replaced = new Map<number, TextureResult>()
  for (const [index, result] of results.entries()) {
    if (result.data !== container.images[index]) replaced.set(index, result)
  }
  // Images that no material uses never reach the graphics card.
  return [
    packContainer(container, replaced, TEXTURE_EXTENSIONS),
    results.filter((_, index) => slots.has(index)),
  ]
}

/** Changes the whole model with glTF Transform. */
async function squeezeAll(
  container: Container,
  settings: Settings,
  squeeze: SqueezeTexture,
): Promise<[Uint8Array, TextureResult[]]> {
  await MeshoptEncoder.ready
  const io = new NodeIO()
    .setLogger(silent)
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.encoder': MeshoptEncoder })
  const document = (await io.readBinary(packContainer(container, new Map(), {}))).setLogger(silent)
  await clean(document)
  if (settings.geometry) {
    await squeezeGeometry(document, settings.geometry)
    await clean(document)
  }
  const extensions: Record<string, typeof EXTTextureWebP | typeof EXTTextureAVIF | typeof KHRTextureBasisu> =
    {
      'image/webp': EXTTextureWebP,
      'image/avif': EXTTextureAVIF,
      'image/ktx2': KHRTextureBasisu,
    }
  const results = await Promise.all(
    document
      .getRoot()
      .listTextures()
      .map(async (texture) => {
        const data = texture.getImage()
        if (!data) throw new Error('a texture has no data')
        const name = texture.getName() || texture.getURI()
        const result = await squeeze({ data, name, slots: listTextureSlots(texture) })
        if (result.data !== data) texture.setImage(new Uint8Array(result.data)).setMimeType(result.mimeType)
        const Extension = extensions[result.mimeType]
        if (Extension) document.createExtension(Extension as typeof EXTTextureWebP).setRequired(true)
        return result
      }),
  )
  for (const buffer of document.getRoot().listBuffers().slice(1)) {
    // A GLB file has one buffer.
    const [first] = document.getRoot().listBuffers()
    for (const accessor of document.getRoot().listAccessors()) {
      if (accessor.getBuffer() === buffer) accessor.setBuffer(first!)
    }
    buffer.dispose()
  }
  return [await io.writeBinary(document), results]
}

/** Texture memory of the original file. */
export type OriginalMemory = (data: Uint8Array) => Promise<number>

export async function squeezeModel(
  container: Container,
  settings: Settings,
  squeeze: SqueezeTexture,
  originalMemory: OriginalMemory,
): Promise<SqueezedModel> {
  const { json, images, bytes } = container
  const reason = limitation(json)
  const [data, results] = reason
    ? await squeezeTextures(container, squeeze)
    : await squeezeAll(container, settings, squeeze)

  const notes: string[] = []
  if (reason) notes.push(`Only its textures were changed, because ${reason}.`)
  const reduced = results.filter(({ from }) => from)
  if (reduced.length > 0) {
    const largest = Math.max(...reduced.map(({ from }) => Math.max(from!.width, from!.height)))
    notes.push(
      `${reduced.length} of its textures had up to ${largest} pixels and now ${settings.maxSize}. "maxSize" changes this.`,
    )
  }
  for (const texture of results) {
    if (texture.reason) notes.push(`A texture stayed as it was: ${texture.reason}.`)
  }

  const visible = imageSlots(json)
  const memories = await Promise.all(images.filter((_, index) => visible.has(index)).map(originalMemory))
  const sum = (numbers: number[]): number => numbers.reduce((total, number) => total + number, 0)
  const stats = (from: GltfJson, size: number, textures: number): ModelStats => {
    const { triangles, drawCalls, geometry } = measure(from)
    return { bytes: size, triangles, drawCalls, memory: geometry + textures }
  }
  return {
    data,
    before: stats(json, bytes, sum(memories)),
    after: stats(parseGlb(data).json, data.byteLength, sum(results.map(memoryOf))),
    notes: [...new Set(notes)],
  }
}
