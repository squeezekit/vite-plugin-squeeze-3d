import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  Cache,
  defaultCacheDir,
  digest,
  fingerprint,
  inSlot,
  isInlined,
  safeStem,
  setOrigin,
  type Slots,
  type Variant,
} from '@squeezekit/core'
import { QUALITY_VERSION, TEXTURE_TOOLS } from '@squeezekit/core/textures'
import { createFilter, type ResolvedConfig } from 'vite'
import { readContainer } from './container.ts'
import { detectEngines, ENGINES, type DecoderNeeds, type Engine } from './engines/index.ts'
import type {
  EnvironmentFormat,
  EnvironmentJob,
  KeptEnvironment,
  SqueezedEnvironment,
} from './environment.ts'
import { needsNumbers } from './extensions.ts'
import { KTX2_TOOLS, Ktx2Encoder, packageDir, versionOf } from './ktx2.ts'
import { squeezeModel, type ModelStats } from './model.ts'
import { LOSSLESS, NAME, optionError, type ResolvedOptions, type Settings } from './options.ts'
import { Unsupported } from './pixels.ts'
import { Report } from './report.ts'
import {
  openSplats,
  type KeptSplats,
  type SplatFile,
  type SplatFormat,
  type SplatJob,
  type SqueezedSplats,
} from './splats.ts'
import { measureTexture, squeezeTexture } from './textures.ts'
import { detectViewers } from './viewers.ts'
import { Workers } from './workers.ts'

/** Raise this when the same options and tools give other models than before. */
const VERSION = 1
/** The same for models that change in place, because of an extension such as VRM. */
const IN_PLACE_VERSION = 1
/** The same for copies that are shown far away. */
const FAR_VERSION = 1
/** The same for environment maps. */
const ENVIRONMENT_VERSION = 1
/** The same for Gaussian splats. */
const SPLATS_VERSION = 1

export const MODEL = /\.(?:glb|gltf|vrma?)$/
export const ENVIRONMENT = /\.(?:hdr|exr)$/
/** Gaussian splats, but also many other things. */
const PLY = /\.ply$/
/** Avatars, and animations for them. They are `.glb` files with another name. */
const AVATAR = /\.vrma?$/

const TOOLS = [
  ...['@gltf-transform/core', '@gltf-transform/extensions', '@gltf-transform/functions', 'meshoptimizer'].map(
    (name) => `${name} ${versionOf(packageDir(name))}`,
  ),
  TEXTURE_TOOLS,
  KTX2_TOOLS,
]

/** What the cache keeps about a model, next to its file. */
interface Summary {
  before: ModelStats
  after: ModelStats
  notes: string[]
}

/** The same for an environment map. Without a new file, it only says why. */
type EnvironmentSummary = KeptEnvironment | Omit<SqueezedEnvironment, 'data'>

/** The same for splats. */
type SplatsSummary = KeptSplats | Omit<SqueezedSplats, 'data'>

/**
 * Files that this plugin created. Somebody can use the plugin twice in one config, and an
 * instance must not change what another one made.
 */
const created = new Set<string>()

export interface SqueezeOptions {
  /** The new file gets the same URL, so it needs a format that everybody expects there. */
  keepName?: boolean
  /** The decoders that work where the model is used. Without this, all of them do. */
  decoders?: DecoderNeeds
  /** Creates a copy of a model that code shows far away. */
  far?: boolean
}

/** Everything that the steps of one build share. */
export interface Context {
  config: ResolvedConfig
  report: Report
  cache: Cache
  /** The engines of the project. */
  engines: Engine[]
  /** The decoders that models need. */
  needs: DecoderNeeds
  /** Creates a smaller model, environment map or file with splats. Without one, the original stays. */
  squeeze(file: string, options?: SqueezeOptions): Promise<string | undefined>
  /** The decoders that a model needs in a page. */
  decodersOf(file: string): DecoderNeeds
  /** Whether Vite puts a file into the script that uses it. */
  inlines(file: string): Promise<boolean>
  /** The files next to a `.gltf` file that it needs. */
  resources(file: string): readonly string[]
  close(): Promise<void>
}

/** Which decoders the models need. */
const needsOf = (settings: Settings[]): DecoderNeeds => ({
  meshopt: settings.some(({ geometry }) => geometry === 'meshopt'),
  ktx2: settings.some(({ textures }) => textures === 'ktx2'),
})

/** The same settings, without the decoders that do not work where a model is used. */
const settingsWith = (settings: Settings, { meshopt, ktx2 }: DecoderNeeds): Settings => ({
  ...settings,
  ...(!meshopt && settings.geometry === 'meshopt' && { geometry: 'quantize' }),
  ...(!ktx2 && settings.textures === 'ktx2' && { textures: 'webp' }),
})

/** A copy that is shown far away. Two pixels of a texture for each on the screen are enough. */
const settingsForFar = (settings: Settings): Settings => ({
  ...settings,
  maxSize: Math.min(settings.maxSize || Infinity, 2 ** Math.ceil(Math.log2(settings.far * 2))),
})

/** Nobody can open these models. This is only an error when there are any. */
function missingEngine(): Error {
  const names = Object.keys(ENGINES).map((name) => `"${name}"`)
  return new Error(
    `Meshopt and KTX2 need a decoder, and your package.json has no engine that the plugin knows. ` +
      `Set "engine" to ${names.slice(0, -1).join(', ')} or ${names.at(-1)}, or use "mode": "safe"`,
  )
}

/** The hash of a file that can be too large for the memory. */
async function hashFile(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const part of createReadStream(file)) hash.update(part as Buffer)
  return hash.digest('hex')
}

export function createContext(options: ResolvedOptions, config: ResolvedConfig): Context {
  const { root } = config
  const dir = options.cacheDir ? path.resolve(root, options.cacheDir) : defaultCacheDir(config, '3d')
  const cache = new Cache({ dir, concurrency: options.concurrency })
  const report = new Report(root, config.logger, options.report)
  const engines = options.engine?.map((name) => ENGINES[name]) ?? detectEngines(root)
  /** `'auto'` only uses Meshopt when the plugin can connect its decoder. */
  const known = (settings: Settings): Settings =>
    settings.geometry === 'auto'
      ? { ...settings, geometry: engines.length > 0 ? 'meshopt' : 'quantize' }
      : settings
  const opaqueKtx2Only = engines.some((engine) => engine.opaqueKtx2Only)
  const ktx2 = new Ktx2Encoder()

  const environments = new Workers<EnvironmentJob, SqueezedEnvironment | KeptEnvironment>(
    'environment-worker',
    'the encoder for environment maps',
  )
  const every = (fact: 'zipNeedsCdn' | 'halfFloatLight', value: boolean): boolean =>
    engines.length > 0 && engines.every((engine) => (engine[fact] ?? false) === value)
  // Without a known engine, nothing may need more than before.
  const abilities = { zip: every('zipNeedsCdn', false), cut: every('halfFloatLight', true) }

  const accepts = createFilter(options.include, options.exclude, { resolve: root })
  const special = options.models.map(({ pattern, settings }) => ({
    matches: createFilter(pattern, null, { resolve: root }),
    settings: known(settings),
  }))
  const light = options.environments.map(({ pattern, settings }) => ({
    matches: createFilter(pattern, null, { resolve: root }),
    settings,
  }))
  const { geometry, textures, maxSize, far, splats, mode } = known(options)
  const general: Settings = { geometry, textures, maxSize, far, splats, mode }
  const settingsFor = (file: string): Settings =>
    special.find(({ matches }) => matches(file))?.settings ?? general
  const all = [general, ...special.map(({ settings }) => settings)]
  const needs = needsOf(all)
  const blind = engines.find(({ avif }) => !avif)
  if (blind && all.some((settings) => settings.textures === 'avif')) {
    throw optionError(
      `${blind.title} cannot show AVIF textures in models. Set "textures" to "webp" or "ktx2".`,
    )
  }

  const viewers = detectViewers(root, options.engine)
  const unable = viewers.find(({ spz }) => spz === 'no')
  if (unable && all.some((settings) => settings.splats === 'spz')) {
    throw optionError(
      `${unable.title} cannot read the .spz files that the plugin writes. Set "splats" to "ply".`,
    )
  }
  /** `'auto'` only uses what the viewers of the project read without anything else. */
  const splatFormat = (settings: Settings, keepName: boolean): SplatFormat | undefined => {
    if (settings.splats === 'spz' && !keepName) return 'spz'
    if (settings.splats !== 'ply' && viewers.length === 0) return undefined
    const small = settings.splats === 'auto' && settings.mode !== 'safe' && !keepName
    return small && viewers.every(({ spz }) => spz === 'yes') ? 'spz' : 'ply'
  }
  const splatWorkers = new Workers<SplatJob, SqueezedSplats | KeptSplats>(
    'splats-worker',
    'the encoder for splats',
  )
  // Files with splats can have more than a gigabyte.
  const splatSlots: Slots = { limit: 2, active: 0, waiting: [] }

  // Models can be large, so only some of them are in memory at the same time.
  const slots: Slots = { limit: 4, active: 0, waiting: [] }
  const models = new Map<string, Promise<string | undefined>>()
  const resources = new Map<string, string[]>()

  /** `title` is the end of the name in the report. */
  const run = async (
    file: string,
    own: Settings,
    title: string,
    isFar: boolean,
  ): Promise<string | undefined> => {
    const container = await readContainer(file)
    resources.set(file, container.resources)
    // Only what changes a model may change the name of its file in the cache.
    const { splats: _splats, mode: _mode, far: pixels, ...settings } = own
    if (engines.length === 0 && (settings.geometry === 'meshopt' || settings.textures === 'ktx2')) {
      throw missingEngine()
    }
    const { encode, chosen } = options
    const key = digest(
      ...container.parts,
      fingerprint([VERSION, QUALITY_VERSION, TOOLS, settings, encode, chosen, opaqueKtx2Only]),
      ...(needsNumbers(container.json) ? [fingerprint(['numbers', IN_PLACE_VERSION])] : []),
      ...(isFar ? [fingerprint(['far', FAR_VERSION, pixels])] : []),
    )
    const name = `${safeStem(file, 'model')}${AVATAR.test(file) ? path.extname(file) : '.glb'}`
    const [known, about] = await Promise.all([cache.find(key, name), cache.find(key, 'about.json')])
    let model: Variant
    let summary: Summary
    if (known && about) {
      model = known
      summary = JSON.parse(await readFile(about.file, 'utf8')) as Summary
    } else {
      const tools = { cache, options, ktx2, opaqueKtx2Only }
      const result = await squeezeModel(
        container,
        settings,
        (input) => squeezeTexture(input, settings, tools),
        async (data) => (await measureTexture(data))?.memory ?? 0,
        isFar ? pixels : undefined,
      )
      summary = { before: result.before, after: result.after, notes: result.notes }
      model = await cache.store(key, name, async () => result.data)
      await cache.store(key, 'about.json', async () => Buffer.from(JSON.stringify(summary)))
    }
    created.add(path.normalize(model.file))
    setOrigin(model.file, file)
    if (isFar) {
      report.copy(file, { ...summary, cached: model.cached }, title)
      return model.file
    }
    report.variant(model.file, model.cached)
    // KTX2 can need more bytes, but much less memory. A `.gltf` file only works in one piece.
    const better =
      model.bytes < summary.before.bytes ||
      summary.after.memory < summary.before.memory * 0.9 ||
      container.resources.length > 0
    if (!better) {
      report.optimized(file, { before: summary.before, after: summary.before, notes: [] }, title)
      report.skipped(report.relative(file), '', 'it cannot get smaller')
      return undefined
    }
    report.optimized(file, summary, title)
    return model.file
  }

  const runEnvironment = async (file: string): Promise<string | undefined> => {
    const chosen = light.find(({ matches }) => matches(file))?.settings
    const settings = chosen ?? LOSSLESS
    const content = await readFile(file)
    const key = digest(content, fingerprint(['environment', ENVIRONMENT_VERSION, settings, abilities]))
    const format = path.extname(file).slice(1) as EnvironmentFormat
    const name = `${safeStem(file, 'light')}.${format}`
    const [known, about] = await Promise.all([cache.find(key, name), cache.find(key, 'about.json')])
    let summary = about && (JSON.parse(await readFile(about.file, 'utf8')) as EnvironmentSummary)
    let result: Variant | undefined = known
    if (!summary || (!('kept' in summary) && !known)) {
      const squeezed = await environments.run({ file: content, format, settings, ...abilities })
      if ('kept' in squeezed) summary = squeezed
      else {
        const { data, ...rest } = squeezed
        summary = rest
        result = await cache.store(key, name, async () => data)
      }
      const text = JSON.stringify(summary)
      await cache.store(key, 'about.json', async () => Buffer.from(text))
    }
    if ('kept' in summary || !result) {
      const { kept, unreadable } = summary as KeptEnvironment
      // Nobody asked for a smaller file, so this must not stop a build.
      if (unreadable && chosen) report.warn(`${report.relative(file)} stays as it is, because ${kept}.`)
      else report.skipped('environment map', report.relative(file), kept)
      return undefined
    }
    created.add(path.normalize(result.file))
    setOrigin(result.file, file)
    report.environment(file, { ...summary, cached: result.cached })
    return result.file
  }

  const runSplats = async (file: string, keepName: boolean): Promise<string | undefined> => {
    const settings = settingsFor(file)
    if (settings.splats === false) return undefined
    const keep = (reason: string): undefined => {
      report.skipped('splats', report.relative(file), reason)
      return undefined
    }
    let original: SplatFile
    try {
      original = await openSplats(file)
    } catch (error) {
      if (error instanceof Unsupported) return keep(error.message)
      throw error
    }
    const wanted = splatFormat(settings, keepName)
    if (!wanted) {
      const isThree = engines.some(({ name }) => name === 'three')
      return keep(
        isThree
          ? 'three.js cannot read compressed .ply files. Its SPZLoader opens what "splats": "spz" creates'
          : 'your package.json has no viewer for splats that the plugin knows. Set "splats" to a format that yours reads',
      )
    }
    const otherwisePly = settings.splats !== 'spz'
    const key = digest(
      await hashFile(file),
      fingerprint(['splats', SPLATS_VERSION, wanted, ...(wanted === 'spz' ? [otherwisePly] : [])]),
    )
    const nameOf = (format: SplatFormat): string => `${safeStem(file, 'splats')}.${format}`
    const about = await cache.find(key, 'about.json')
    let summary = about && (JSON.parse(await readFile(about.file, 'utf8')) as SplatsSummary)
    let result = summary && 'format' in summary ? await cache.find(key, nameOf(summary.format)) : undefined
    if (!summary || ('format' in summary && !result)) {
      const squeezed = await splatWorkers.run({ ...original, format: wanted, otherwisePly })
      if ('kept' in squeezed) summary = squeezed
      else {
        const { data, ...rest } = squeezed
        summary = rest
        result = await cache.store(key, nameOf(rest.format), async () => Buffer.from(data.buffer))
      }
      const text = JSON.stringify(summary)
      await cache.store(key, 'about.json', async () => Buffer.from(text))
    }
    if ('kept' in summary || !result) {
      const { kept, impossible } = summary as KeptSplats
      if (!impossible) return keep(kept)
      report.warn(`${report.relative(file)} stays as it is, because ${kept}.`)
      return undefined
    }
    created.add(path.normalize(result.file))
    setOrigin(result.file, file)
    report.splats(file, { ...summary, cached: result.cached })
    return result.file
  }

  return {
    config,
    report,
    cache,
    engines,
    needs,
    squeeze(file, { keepName = false, decoders, far = false } = {}) {
      if (created.has(path.normalize(file)) || !accepts(file)) return Promise.resolve(undefined)
      const isPly = PLY.test(file)
      const isLight = ENVIRONMENT.test(file)
      const isFar = far && MODEL.test(file)
      const settings = isFar ? settingsForFar(settingsFor(file)) : settingsFor(file)
      const own = decoders ? settingsWith(settings, decoders) : settings
      const isOther =
        MODEL.test(file) && (own.geometry !== settings.geometry || own.textures !== settings.textures)
      const id =
        (isPly && keepName ? `${file}?` : isOther ? `${file}?${own.geometry}-${own.textures}` : file) +
        (isFar ? '?far' : '')
      let model = models.get(id)
      if (!model) {
        // The page can use the same model with a decoder.
        const title = isOther && !keepName ? ' for a worker' : ''
        const start = (): Promise<string | undefined> =>
          isPly ? runSplats(file, keepName) : isLight ? runEnvironment(file) : run(file, own, title, isFar)
        model = inSlot(isPly ? splatSlots : slots, start).catch((error: unknown) => {
          const reason = error instanceof Error ? error.message : String(error)
          const what = isPly ? 'file with splats' : isLight ? 'environment map' : 'model'
          const message = `Cannot change the ${what} ${report.relative(file)}: ${reason}.`
          // Avatars can be encrypted for one app, and nobody asked for smaller ones or for smaller splats.
          if (options.onError === 'fail' && !AVATAR.test(file) && !isPly) {
            throw Object.assign(new Error(message, { cause: error }), { id: file, plugin: NAME })
          }
          report.warn(message)
          return undefined
        })
        models.set(id, model)
      }
      return model
    },
    decodersOf: (file) => needsOf([settingsFor(file)]),
    async inlines(file) {
      // Without its other files, a `.gltf` file is worth nothing inside of a script.
      if (file.endsWith('.gltf')) return false
      return isInlined(config, file)
    },
    resources: (file) => resources.get(file) ?? [],
    close: async () => {
      await Promise.all([ktx2.close(), environments.close(), splatWorkers.close()])
    },
  }
}
