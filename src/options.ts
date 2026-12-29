import type { FilterPattern } from 'vite'
import type { AvifOptions, WebpOptions } from 'sharp'
import { OptionChecks, given, isOn, show } from '@squeezekit/core'

/** What the plugin may use. */
export type ModelMode = 'safe' | 'small' | 'full'

/** How triangles are stored. */
export type GeometryFormat = 'quantize' | 'meshopt' | 'auto'

/** How textures are stored. */
export type TextureFormat = 'webp' | 'avif' | 'ktx2'

/** How Gaussian splats are stored. */
export type SplatsFormat = 'ply' | 'spz' | 'auto'

export type EngineName = 'three' | 'babylon' | 'playcanvas' | 'pixi3d' | 'model-viewer'

export interface ModelSettings {
  /**
   * - `'safe'` makes files that every engine opens without any setup.
   * - `'small'` also uses Meshopt, for the smallest download. The plugin connects the decoder
   *   to your engine. Without an engine that it knows, this is the same as `'safe'`.
   * - `'full'` also uses Meshopt and KTX2. Models need much less memory on the graphics
   *   card, and the plugin connects the decoders to your engine.
   * @default 'safe'
   */
  mode?: ModelMode
  /**
   * How triangles are stored. `'auto'` is `'meshopt'` when the plugin knows your engine, and
   * `'quantize'` for others. `false` leaves them as they are.
   * @default 'quantize', 'auto' with `mode: 'small'`, or 'meshopt' with `mode: 'full'`
   */
  geometry?: GeometryFormat | false
  /**
   * How textures are stored. `false` leaves them as they are.
   * @default 'webp', or 'ktx2' with `mode: 'full'`
   */
  textures?: TextureFormat | false
  /**
   * The longest side that a texture may have, in pixels. `false` keeps every size.
   * @default 2048
   */
  maxSize?: number | false
  /**
   * The size for which `import url from './robot.glb?url&far'` creates a copy of a model: up to this many
   * pixels on the screen, for its longest side. The copy has fewer triangles and smaller textures, and
   * your code shows it far away. Larger numbers keep more triangles.
   * @default 100
   */
  far?: number
  /**
   * How Gaussian splats in `.ply` files are stored. `false` leaves them as they are.
   *
   * - `'ply'` is the compressed `.ply` format of PlayCanvas. Spark, Babylon.js, PlayCanvas and
   *   GaussianSplats3D read it like other `.ply` files.
   * - `'spz'` is smaller for splats with reflections. The URL then ends with `.spz`. Files in `public/`
   *   keep their name, so they become `.ply`.
   * - `'auto'` is `'ply'` when your `package.json` has one of these viewers. With `mode: 'small'` or
   *   `'full'` and only Spark, it is `'spz'`. Without a viewer that the plugin knows, nothing changes.
   * @default 'auto'
   */
  splats?: SplatsFormat | false
}

export interface EnvironmentSettings {
  /**
   * The longest side in pixels. For light, 1024 is enough, and 512 often is too. A map that people
   * see, as the background or in a mirror, gets blurry.
   * @default false
   */
  maxSize?: number | false
  /**
   * Rounds colors, so that they are easier to compress. On a screen, they change by 2 of 255
   * at most. Do not use it for files that contain other numbers than light.
   * @default false
   */
  lossy?: boolean
}

export interface EncodeOptions {
  /** Options of sharp for WebP. */
  webp?: WebpOptions
  /** Options of sharp for AVIF. */
  avif?: AvifOptions
}

export interface ModelOptions extends ModelSettings {
  /** Other settings for some models, by a glob such as `'**\/hero.glb'`. The first one that matches is used. */
  models?: Record<string, ModelSettings>
  /**
   * Settings for environment maps, by a glob such as `'**\/*.hdr'`. The first one that matches is
   * used. Without settings, `.hdr` and `.exr` files only get smaller when nothing is lost.
   */
  environments?: Record<string, EnvironmentSettings>
  /**
   * The engine that loads the models. `mode: 'full'` has to know it.
   * @default the engines in your `package.json`
   */
  engine?: EngineName | EngineName[]
  /** Settings of the encoders for textures with colors. */
  encode?: EncodeOptions
  /** Only change models, environment maps and splats that match. */
  include?: FilterPattern
  /** Never change models, environment maps and splats that match. */
  exclude?: FilterPattern
  /**
   * Where finished models are kept.
   * @default 'node_modules/.cache/squeezekit/3d'
   */
  cacheDir?: string
  /**
   * How many models and textures are created at the same time.
   * @default half of the processor cores, at most 8
   */
  concurrency?: number
  /**
   * What to do when a model cannot be read: stop the build, or print a warning and keep the file.
   * An avatar, an environment map or a `.ply` file never stops the build.
   * @default 'fail'
   */
  onError?: 'fail' | 'warn'
  /**
   * What to print after a build.
   * @default 'summary'
   */
  report?: 'summary' | 'verbose' | false
}

/** The settings that change a model. */
export interface ModelFormats {
  geometry: GeometryFormat | false
  textures: TextureFormat | false
  maxSize: number | false
}

export interface Settings extends ModelFormats {
  /** The size of copies for far away, in pixels on the screen. */
  far: number
  splats: SplatsFormat | false
  /** What `'auto'` may use for splats. */
  mode: ModelMode
}

export type ResolvedEnvironment = Required<EnvironmentSettings>

type EncodeFormat = keyof EncodeOptions

export interface ResolvedOptions extends Settings {
  models: { pattern: string; settings: Settings }[]
  environments: { pattern: string; settings: ResolvedEnvironment }[]
  engine: EngineName[] | undefined
  encode: Record<EncodeFormat, Record<string, unknown>>
  /** Names of settings that the user chose. The quality control must not change them. */
  chosen: Record<EncodeFormat, string[]>
  include: FilterPattern
  exclude: FilterPattern
  cacheDir: string | undefined
  concurrency: number | undefined
  onError: 'fail' | 'warn'
  report: 'summary' | 'verbose' | false
  disabled: boolean
}

export const NAME = '@squeezekit/vite-plugin-squeeze-3d'
const ENV = 'SQUEEZEKIT_3D_'

const MODES: readonly ModelMode[] = ['safe', 'small', 'full']
export const ENGINE_NAMES: readonly EngineName[] = [
  'three',
  'babylon',
  'playcanvas',
  'pixi3d',
  'model-viewer',
]

const BY_MODE: Record<ModelMode, Omit<ModelFormats, 'maxSize'>> = {
  safe: { geometry: 'quantize', textures: 'webp' },
  small: { geometry: 'auto', textures: 'webp' },
  full: { geometry: 'meshopt', textures: 'ktx2' },
}

const DEFAULT_ENCODE = {
  webp: { quality: 80, effort: 5 },
  avif: { quality: 60, effort: 4 },
}

const MODEL_KEYS = ['mode', 'geometry', 'textures', 'maxSize', 'far', 'splats'] as const
/** What happens to environment maps without settings. */
export const LOSSLESS: ResolvedEnvironment = { maxSize: false, lossy: false }
/** The names of all options. */
export const OPTION_NAMES: readonly string[] = [
  ...MODEL_KEYS,
  'models',
  'environments',
  'engine',
  'encode',
  'include',
  'exclude',
  'cacheDir',
  'concurrency',
  'onError',
  'report',
]

const check: OptionChecks = new OptionChecks(NAME)
export const optionError = (message: string): Error => check.error(message)

/** Checks the options that also exist for single models. `parent` has the settings for all others. */
function parseSettings(
  input: ModelSettings,
  mode: ModelMode,
  label: (key: string) => string,
  parent?: Settings,
): Settings {
  // A mode for one model wins over the formats for all models.
  const base: Settings = {
    maxSize: 2048,
    far: 100,
    splats: 'auto',
    mode,
    ...(parent && !input.mode ? parent : BY_MODE[mode]),
  }
  if (parent) Object.assign(base, { maxSize: parent.maxSize, far: parent.far })
  const { geometry, textures, maxSize, far, splats } = input
  const settings: Settings = { ...base, ...given({ geometry, textures, maxSize, far, splats }) }
  check.oneOf(settings.geometry, ['quantize', 'meshopt', 'auto', false], label('geometry'))
  check.oneOf(settings.textures, ['webp', 'avif', 'ktx2', false], label('textures'))
  if (settings.maxSize !== false) check.positiveInteger(settings.maxSize, label('maxSize'))
  check.positiveInteger(settings.far, label('far'))
  check.oneOf(settings.splats, ['ply', 'spz', 'auto', false], label('splats'))
  return settings
}

export function resolveOptions(
  input: ModelOptions = {},
  env: Record<string, string | undefined> = process.env,
): ResolvedOptions {
  check.object(input)
  check.keys(input, OPTION_NAMES)
  const envMode = env[`${ENV}MODE`]
  const mode = (envMode || input.mode) ?? 'safe'
  check.oneOf(mode, MODES, envMode ? `${ENV}MODE` : '"mode"')
  const settings = parseSettings(input, mode as ModelMode, (key) => `"${key}"`)

  const models: ResolvedOptions['models'] = []
  if (input.models !== undefined) {
    check.object(input.models, '"models"')
    for (const [pattern, own] of Object.entries(input.models)) {
      check.object(own, `"models" → "${pattern}"`)
      check.keys(own, MODEL_KEYS, `option for the models "${pattern}"`)
      if (own.mode !== undefined) check.oneOf(own.mode, MODES, `"mode" of "${pattern}"`)
      const label = (key: string): string => `"${key}" of "${pattern}"`
      models.push({ pattern, settings: parseSettings(own, own.mode ?? 'safe', label, settings) })
    }
  }

  const environments: ResolvedOptions['environments'] = []
  if (input.environments !== undefined) {
    check.object(input.environments, '"environments"')
    for (const [pattern, own] of Object.entries(input.environments)) {
      check.object(own, `"environments" → "${pattern}"`)
      check.keys(own, Object.keys(LOSSLESS), `option for the environment maps "${pattern}"`)
      const settings: ResolvedEnvironment = { ...LOSSLESS, ...given(own) }
      if (settings.maxSize !== false) check.positiveInteger(settings.maxSize, `"maxSize" of "${pattern}"`)
      check.flag(settings.lossy, `"lossy" of "${pattern}"`)
      environments.push({ pattern, settings })
    }
  }

  const engine = input.engine === undefined ? undefined : [input.engine].flat()
  for (const name of engine ?? []) check.oneOf(name, ENGINE_NAMES, '"engine"')

  const encode = input.encode ?? {}
  check.object(encode, '"encode"')
  check.keys(encode, Object.keys(DEFAULT_ENCODE), 'format in "encode"')
  const settingsFor = (format: EncodeFormat): Record<string, unknown> => {
    const own = encode[format] ?? {}
    check.object(own, `"encode" → "${format}"`)
    return { ...DEFAULT_ENCODE[format], ...own }
  }

  const onError = input.onError ?? 'fail'
  const report = input.report ?? 'summary'
  check.oneOf(onError, ['fail', 'warn'], '"onError"')
  check.oneOf(report, ['summary', 'verbose', false], '"report"')
  if (input.concurrency !== undefined) check.positiveInteger(input.concurrency, '"concurrency"')
  if (input.cacheDir !== undefined && typeof input.cacheDir !== 'string') {
    throw check.error(`"cacheDir" must be a path, got ${show(input.cacheDir)}.`)
  }
  const concurrency = env[`${ENV}CONCURRENCY`]
  return {
    ...settings,
    models,
    environments,
    engine,
    encode: { webp: settingsFor('webp'), avif: settingsFor('avif') },
    chosen: { webp: Object.keys(encode.webp ?? {}), avif: Object.keys(encode.avif ?? {}) },
    include: input.include ?? null,
    exclude: input.exclude ?? null,
    cacheDir: env[`${ENV}CACHE_DIR`] || input.cacheDir,
    concurrency: concurrency
      ? check.positiveInteger(Number(concurrency), `${ENV}CONCURRENCY`)
      : input.concurrency,
    onError,
    report,
    disabled: isOn(env[`${ENV}DISABLE`]),
  }
}
