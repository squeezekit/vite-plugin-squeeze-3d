import { readFile } from 'node:fs/promises'
import { digest, fingerprint, safeStem, type Cache } from '@squeezekit/core'
import {
  GOAL,
  QUALITY_VERSION,
  TEXTURE_TOOLS,
  decodeTexture,
  encodeTexture,
  fitTexture,
  inspectTexture,
  similarity,
  sizeOfTexture,
  toPlanes,
  type Size,
} from '@squeezekit/core/textures'
import { sniffImage } from './container.ts'
import { KTX2_TOOLS, MAX_PIXELS, decodeKtx2, type Ktx2Encoder } from './ktx2.ts'
import type { ResolvedOptions, ModelFormats, TextureFormat } from './options.ts'

/** Raise this when the same options and tools give other textures than before. */
const VERSION = 1

/** The picture that shows an avatar in a list. Pages use it as an image, and not on the graphics card. */
export const THUMBNAIL = 'thumbnail'

/** Textures that people see as colors, by their name in a glTF material. */
const COLORS = new Set([
  'baseColorTexture',
  'diffuseTexture',
  'diffuseTransmissionColorTexture',
  'emissiveTexture',
  'matcapTexture',
  'rimMultiplyTexture',
  'shadeMultiplyTexture',
  'sheenColorTexture',
  'specularColorTexture',
  'specularGlossinessTexture',
  THUMBNAIL,
])

/** Textures with numbers for a shader. */
const DATA = new Set([
  'anisotropyTexture',
  'clearcoatNormalTexture',
  'clearcoatRoughnessTexture',
  'clearcoatTexture',
  'diffuseTransmissionTexture',
  'iridescenceTexture',
  'iridescenceThicknessTexture',
  'metallicRoughnessTexture',
  'normalTexture',
  'occlusionTexture',
  'outlineWidthMultiplyTexture',
  'shadingShiftTexture',
  'sheenRoughnessTexture',
  'specularTexture',
  'thicknessTexture',
  'transmissionTexture',
  'uvAnimationMaskTexture',
])

export const MIME: Record<TextureFormat | 'jpeg', string> = {
  webp: 'image/webp',
  avif: 'image/avif',
  ktx2: 'image/ktx2',
  jpeg: 'image/jpeg',
}
const EXTENSION = { webp: 'webp', avif: 'avif', ktx2: 'ktx2', jpeg: 'jpg' }

/** The glTF extension that allows a type of texture. PNG and JPEG do not need one. */
export const TEXTURE_EXTENSIONS: Record<string, string> = {
  'image/webp': 'EXT_texture_webp',
  'image/avif': 'EXT_texture_avif',
  'image/ktx2': 'KHR_texture_basisu',
}

/** What a texture is for, or nothing when a material uses it in an unknown way. */
export function useOf(slots: Iterable<string>): 'color' | 'data' | 'normal' | undefined {
  const names = [...new Set(slots)]
  if (names.length === 0 || names.some((name) => !COLORS.has(name) && !DATA.has(name))) return undefined
  if (names.every((name) => /normalTexture$/i.test(name))) return 'normal'
  return names.some((name) => DATA.has(name)) ? 'data' : 'color'
}

export interface TextureInput {
  data: Uint8Array
  name: string
  /** Where materials use it, such as `baseColorTexture`. */
  slots: string[]
}

export interface TextureResult extends Size {
  data: Uint8Array
  mimeType: string
  /** Why it is still the original file. */
  reason?: string
  /** The size before it was reduced. */
  from?: Size
}

/** Bytes on the graphics card, with all smaller versions that engines add. */
export const memoryOf = ({ width, height, mimeType }: Size & { mimeType: string }): number =>
  Math.round((width * height * (mimeType === MIME.ktx2 ? 1 : 4) * 4) / 3)

/** Width and height from the start of a KTX2 file. */
function ktx2Size(data: Uint8Array): Size {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  return { width: view.getUint32(20, true), height: view.getUint32(24, true) || 1 }
}

export interface TextureMeasures extends Size {
  mimeType: string
  /** Bytes on the graphics card, with all smaller versions that engines add. */
  memory: number
}

/** Reads the size of a texture. Returns nothing for a format that nobody can read here. */
export async function measureTexture(data: Uint8Array): Promise<TextureMeasures | undefined> {
  const mimeType = sniffImage(data)
  const size = mimeType === MIME.ktx2 ? ktx2Size(data) : await sizeOfTexture(data)
  if (!size) return undefined
  const { width, height } = size
  return { width, height, mimeType, memory: memoryOf({ width, height, mimeType }) }
}

export interface TextureTools {
  cache: Cache
  options: Pick<ResolvedOptions, 'encode' | 'chosen'>
  ktx2: Ktx2Encoder
  /** The engine shows transparent KTX2 textures too bright. */
  opaqueKtx2Only: boolean
}

/** Makes a texture smaller, or returns the original with a reason. */
export async function squeezeTexture(
  { data, name, slots }: TextureInput,
  settings: ModelFormats,
  { cache, options, ktx2, opaqueKtx2Only }: TextureTools,
): Promise<TextureResult> {
  const mimeType = sniffImage(data)
  if (mimeType === MIME.ktx2) return { data, mimeType, ...ktx2Size(data) }
  const info = await inspectTexture(data)
  const original = { data, mimeType, width: info?.width ?? 0, height: info?.height ?? 0 }
  if (!settings.textures) return original
  if (!info) return { ...original, reason: 'unknown format' }
  if (info.turned) return { ...original, reason: 'it is turned by its metadata' }
  const use = useOf(slots)
  if (!use) return { ...original, reason: 'its use is unknown' }

  let format: TextureFormat | 'jpeg' = settings.textures
  // Browsers cannot show KTX2 as an image.
  if (format === 'ktx2' && slots.includes(THUMBNAIL)) format = 'webp'
  let size = fitTexture(info, settings.maxSize)
  if (format === 'ktx2') {
    const fitted = fitTexture(info, settings.maxSize, 4)
    const tiny = Math.min(info.width, info.height) < 16
    if (tiny || fitted.width * fitted.height > MAX_PIXELS || (opaqueKtx2Only && info.transparent)) {
      format = 'webp'
    } else size = fitted
  }
  // Without any loss, AVIF files are larger than WebP files.
  if (format === 'avif' && use !== 'color') format = 'webp'
  const smaller = size.width < info.width || size.height < info.height
  if (format !== 'ktx2') {
    if (!smaller && (info.format === 'webp' || info.format === 'avif')) return original
    // Without any loss, a JPEG would grow a lot. It is not exact anyway.
    if (info.lossy && use !== 'color') {
      if (!smaller) return original
      format = 'jpeg'
    }
  }

  const tools = format === 'ktx2' ? KTX2_TOOLS : TEXTURE_TOOLS
  const own = format === 'webp' || format === 'avif' ? options.encode[format] : {}
  const chosen = format === 'webp' || format === 'avif' ? options.chosen[format] : []
  const key = digest(data, fingerprint([VERSION, QUALITY_VERSION, tools, format, size, use, own, chosen]))
  const variant = await cache.store(
    key,
    `${safeStem(`${name}.x`, 'texture')}.${EXTENSION[format]}`,
    async () => {
      if (format !== 'ktx2') {
        const kind = use === 'color' ? 'color' : 'data'
        return encodeTexture({ input: data, format, kind, size, settings: own, chosen })
      }
      const pixels = await decodeTexture(data, size, info.transparent)
      const job = { pixels: pixels.data, ...size, use }
      if (use === 'color') {
        const small = await ktx2.encode({ ...job, codec: 'etc1s' })
        // The small format is fine for soft textures, and shows blocks in detailed ones.
        if (similarity(toPlanes(pixels), toPlanes(await decodeKtx2(small))) >= GOAL) return small
      }
      return ktx2.encode({ ...job, codec: 'uastc' })
    },
  )
  if (format !== 'ktx2' && !smaller && variant.bytes >= data.byteLength) return original
  return {
    data: await readFile(variant.file),
    mimeType: MIME[format],
    ...size,
    ...(smaller ? { from: { width: info.width, height: info.height } } : {}),
  }
}
