import { readFile } from 'node:fs/promises'
import path from 'node:path'

interface TextureJson {
  source?: number
  extensions?: Record<string, { source?: number } | undefined>
}

export interface BufferViewJson {
  buffer: number
  byteOffset?: number
  byteLength: number
  byteStride?: number
  target?: number
  extensions?: Record<
    string,
    { buffer?: number; byteOffset?: number; byteLength?: number; [key: string]: unknown }
  >
}

export interface AccessorJson {
  count: number
  type: string
  componentType: number
  bufferView?: number
  byteOffset?: number
  normalized?: boolean
  min?: number[]
  max?: number[]
  sparse?: {
    count: number
    indices: { bufferView: number; byteOffset?: number; componentType: number }
    values: { bufferView: number; byteOffset?: number }
  }
  extensions?: Record<string, unknown>
}

export interface PrimitiveJson {
  attributes: Record<string, number>
  indices?: number
  mode?: number
  material?: number
  targets?: Record<string, number>[]
}

export interface AnimationJson {
  channels: { sampler: number; target: { node?: number; path: string } }[]
  samplers: { input: number; output: number; interpolation?: string }[]
}

/** The parts of a glTF file that the plugin reads itself. */
export interface GltfJson {
  asset: { version: string; copyright?: string }
  buffers?: { uri?: string; byteLength: number; extensions?: Record<string, unknown> }[]
  bufferViews?: BufferViewJson[]
  accessors?: AccessorJson[]
  images?: { uri?: string; bufferView?: number; mimeType?: string; name?: string }[]
  textures?: TextureJson[]
  materials?: Record<string, unknown>[]
  meshes?: { primitives: PrimitiveJson[] }[]
  skins?: { inverseBindMatrices?: number }[]
  animations?: AnimationJson[]
  scene?: number
  scenes?: { nodes?: number[]; children?: undefined }[]
  nodes?: { mesh?: number; children?: number[]; nodes?: undefined; extensions?: Record<string, unknown> }[]
  extensions?: Record<string, unknown>
  extensionsUsed?: string[]
  extensionsRequired?: string[]
}

/** A model with everything that belongs to it. */
export interface Container {
  json: GltfJson
  /** The data of `json.buffers`. A buffer without data is only a placeholder for decoded triangles. */
  buffers: (Uint8Array | undefined)[]
  /** The data of `json.images`. */
  images: Uint8Array[]
  /** Size of all files together. */
  bytes: number
  /** Everything that decides about the result, for the key in the cache. */
  parts: Uint8Array[]
  /** The `.bin` files and textures next to a `.gltf` file. */
  resources: string[]
}

const MAGIC = 0x46546c67
const JSON_CHUNK = 0x4e4f534a
const BINARY_CHUNK = 0x004e4942

const bytesOf = (view: Uint8Array): Buffer => Buffer.from(view.buffer, view.byteOffset, view.byteLength)

/** Splits a GLB file into its JSON and its data. */
export function parseGlb(file: Uint8Array): { json: GltfJson; data: Uint8Array | undefined } {
  const input = bytesOf(file)
  if (input.length < 20 || input.readUInt32LE(0) !== MAGIC) throw new Error('this is not a GLB file')
  const version = input.readUInt32LE(4)
  if (version !== 2) throw new Error(`glTF ${version} is not supported, only glTF 2`)
  let json: GltfJson | undefined
  let data: Uint8Array | undefined
  for (let offset = 12; offset + 8 <= input.length;) {
    const length = input.readUInt32LE(offset)
    const type = input.readUInt32LE(offset + 4)
    const chunk = input.subarray(offset + 8, offset + 8 + length)
    if (chunk.length < length) throw new Error('the end of the file is missing')
    if (type === JSON_CHUNK) json = JSON.parse(chunk.toString()) as GltfJson
    if (type === BINARY_CHUNK) data ??= chunk
    offset += 8 + length
  }
  if (!json) throw new Error('the file has no JSON part')
  return { json, data }
}

const padded = (data: Uint8Array, fill: number): Buffer =>
  Buffer.concat([data, Buffer.alloc((4 - (data.byteLength % 4)) % 4, fill)])

export function writeGlb(json: GltfJson, data: Uint8Array): Buffer {
  const text = padded(Buffer.from(JSON.stringify(json)), 0x20)
  const binary = padded(data, 0)
  const header = (length: number, type: number): Buffer => {
    const buffer = Buffer.alloc(8)
    buffer.writeUInt32LE(length, 0)
    buffer.writeUInt32LE(type, 4)
    return buffer
  }
  const chunks = [header(text.length, JSON_CHUNK), text]
  if (binary.length > 0) chunks.push(header(binary.length, BINARY_CHUNK), binary)
  const start = Buffer.alloc(12)
  start.writeUInt32LE(MAGIC, 0)
  start.writeUInt32LE(2, 4)
  start.writeUInt32LE(12 + chunks.reduce((sum, chunk) => sum + chunk.length, 0), 8)
  return Buffer.concat([start, ...chunks])
}

/** Reads a `.glb` file, or a `.gltf` file with all files that belong to it. */
export async function readContainer(file: string): Promise<Container> {
  const input = await readFile(file)
  const isGlb = !file.endsWith('.gltf') || (input.length >= 4 && input.readUInt32LE(0) === MAGIC)
  const { json, data } = isGlb
    ? parseGlb(input)
    : { json: JSON.parse(input.toString().replace(/^\uFEFF/, '')) as GltfJson, data: undefined }
  if (!json.asset?.version?.startsWith('2')) throw new Error('only glTF 2 is supported')

  const parts: Uint8Array[] = [input]
  const resources = new Set<string>()
  let bytes = input.length
  const load = async (uri: string): Promise<Uint8Array> => {
    const [, encoding, content = ''] = /^data:[^,]*?(;base64)?,([\s\S]*)$/.exec(uri) ?? []
    if (uri.startsWith('data:')) {
      return Buffer.from(encoding ? content : decodeURIComponent(content), encoding ? 'base64' : 'utf8')
    }
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(uri)) throw new Error(`it loads ${uri} from another server`)
    const resource = path.resolve(path.dirname(file), decodeURIComponent(uri))
    const result = await readFile(resource).catch(() => {
      throw new Error(`the file ${uri} that belongs to it is missing`)
    })
    if (!resources.has(resource)) {
      resources.add(resource)
      bytes += result.length
      parts.push(result)
    }
    return result
  }
  const buffers = await Promise.all(
    (json.buffers ?? []).map(async ({ uri }, index) => (uri ? load(uri) : index === 0 ? data : undefined)),
  )
  const images = await Promise.all(
    (json.images ?? []).map(async ({ uri, bufferView }) => {
      if (uri) return load(uri)
      const view = json.bufferViews?.[bufferView ?? -1]
      const buffer = view && buffers[view.buffer]
      if (!buffer) throw new Error('a texture has no data')
      const start = view.byteOffset ?? 0
      return buffer.subarray(start, start + view.byteLength)
    }),
  )
  // Files arrive in any order, but the key must always be the same.
  const order = parts.slice(1).toSorted((a, b) => Buffer.compare(a, b))
  return { json, buffers, images, bytes, parts: [input, ...order], resources: [...resources] }
}

/**
 * Puts all data into one GLB, with new images. Everything else stays as it is, also what
 * the plugin does not know. `replaced` has the new data and type for some of the images.
 */
export function packContainer(
  { json: original, buffers, images }: Container,
  replaced: ReadonlyMap<number, { data: Uint8Array; mimeType: string }>,
  extensions: Record<string, string>,
): Buffer {
  const json = structuredClone(original)
  const chunks: Buffer[] = []
  let length = 0
  const append = (data: Uint8Array): { byteOffset: number; byteLength: number } => {
    // Data with 64 bits needs the largest alignment.
    const gap = (8 - (length % 8)) % 8
    chunks.push(Buffer.alloc(gap), bytesOf(data))
    const byteOffset = length + gap
    length = byteOffset + data.byteLength
    return { byteOffset, byteLength: data.byteLength }
  }
  const slice = (buffer: number, byteOffset = 0, byteLength = 0): Uint8Array =>
    buffers[buffer]!.subarray(byteOffset, byteOffset + byteLength)

  const imageViews = new Map<number, number>()
  for (const [index, { bufferView }] of (json.images ?? []).entries()) {
    if (bufferView !== undefined) imageViews.set(bufferView, index)
  }
  json.bufferViews ??= []
  const placeholders = new Map<number, number>()
  for (const [index, view] of json.bufferViews.entries()) {
    const image = imageViews.get(index)
    for (const compressed of Object.values(view.extensions ?? {})) {
      if (compressed.buffer === undefined) continue
      const part = slice(compressed.buffer, compressed.byteOffset, compressed.byteLength)
      Object.assign(compressed, { buffer: 0, ...append(part) })
    }
    if (buffers[view.buffer]) {
      const data = image === undefined ? undefined : replaced.get(image)?.data
      Object.assign(view, {
        buffer: 0,
        ...append(data ?? slice(view.buffer, view.byteOffset, view.byteLength)),
      })
    } else {
      // Triangles that are only there after an engine has decoded them.
      if (!placeholders.has(view.buffer)) placeholders.set(view.buffer, placeholders.size + 1)
      view.buffer = placeholders.get(view.buffer)!
    }
  }
  for (const [index, image] of (json.images ?? []).entries()) {
    const next = replaced.get(index)
    if (image.bufferView === undefined) {
      const view = { buffer: 0, ...append(next?.data ?? images[index]!) }
      image.bufferView = json.bufferViews.push(view) - 1
      image.mimeType = next?.mimeType ?? image.mimeType ?? sniffImage(images[index]!)
      // The name of the file is the only name that some textures have.
      if (image.uri && !image.uri.startsWith('data:')) {
        image.name ??= path.posix.parse(decodeURIComponent(image.uri)).name
      }
      delete image.uri
    } else if (next) image.mimeType = next.mimeType
  }
  if (json.bufferViews.length === 0) delete json.bufferViews

  const used = new Set<string>()
  for (const texture of json.textures ?? []) {
    const extension = texture.source === undefined ? undefined : replaced.get(texture.source)
    const name = extension && extensions[extension.mimeType]
    if (!name) continue
    texture.extensions = { ...texture.extensions, [name]: { source: texture.source! } }
    delete texture.source
    used.add(name)
  }
  // Extensions can refer to an image without a texture, such as the thumbnail of an avatar.
  for (const { mimeType } of replaced.values()) {
    if (extensions[mimeType]) used.add(extensions[mimeType])
  }
  if (used.size > 0) {
    json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), ...used])]
    json.extensionsRequired = [...new Set([...(json.extensionsRequired ?? []), ...used])]
  }
  const rest = [...placeholders.keys()].map((index) => original.buffers![index]!)
  json.buffers = length > 0 || rest.length > 0 ? [{ byteLength: length }, ...rest] : []
  if (json.buffers.length === 0) delete json.buffers
  return writeGlb(json, Buffer.concat(chunks))
}

/** The type of an image by its first bytes. */
export function sniffImage(data: Uint8Array): string {
  const start = bytesOf(data).toString('latin1', 0, 12)
  if (start.startsWith('\x89PNG')) return 'image/png'
  if (start.startsWith('\xff\xd8')) return 'image/jpeg'
  if (start.startsWith('RIFF') && start.endsWith('WEBP')) return 'image/webp'
  if (start.startsWith('\xabKTX 20')) return 'image/ktx2'
  if (start.slice(4, 8) === 'ftyp') return 'image/avif'
  return 'application/octet-stream'
}
