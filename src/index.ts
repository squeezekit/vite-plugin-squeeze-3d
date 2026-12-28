import { readFile } from 'node:fs/promises'
import path from 'node:path'
import {
  digest,
  fail,
  publicFiles,
  resolveReplaced,
  transformReplaced,
  type AssetReplacer,
} from '@squeezekit/core'
import type { Plugin, ResolvedConfig, Rolldown } from 'vite'
import { parseGlb } from './container.ts'
import { createContext, type Context } from './context.ts'
import type { EngineTools } from './engines/index.ts'
import { changeModelViewers, modelViewerConfig } from './html.ts'
import { ownDir, packageDir } from './ktx2.ts'
import { NAME, resolveOptions, type ModelOptions } from './options.ts'

export type {
  EncodeOptions,
  EngineName,
  EnvironmentSettings,
  GeometryFormat,
  ModelMode,
  ModelOptions,
  ModelSettings,
  SplatsFormat,
  TextureFormat,
} from './options.ts'

/** Models, avatars, environment maps, and splats. */
const FILE = /\.(?:glb|gltf|vrma?|hdr|exr|ply)$/
const FILE_ID = /\.(?:glb|gltf|vrma?|hdr|exr|ply)(?:$|\?)/
/** Modules of the plugin that connect the decoders. */
const WRAPPER = '\0squeeze-3d:'

/** Splits a GLB into a `.gltf` file and its data, for URLs that end with `.gltf`. */
function splitGlb(file: Uint8Array, name: string): { text: string; data: Uint8Array; dataName: string } {
  const { json, data = new Uint8Array() } = parseGlb(file)
  const { dir, name: stem } = path.posix.parse(name)
  const dataFile = `${stem}-${digest(data).slice(0, 8)}.bin`
  if (json.buffers?.[0]) json.buffers[0].uri = encodeURIComponent(dataFile)
  return { text: JSON.stringify(json), data, dataName: path.posix.join(dir, dataFile) }
}

/**
 * Makes glTF models, environment maps and Gaussian splats smaller at build time. Works with the URLs you already
 * use: imports with `?url`, `import.meta.glob`, `new URL(…, import.meta.url)`, `<model-viewer>` in
 * HTML, and files in `public/`.
 * Nothing changes in dev.
 *
 * @example
 * import { defineConfig } from 'vite'
 * import squeeze3D from '@squeezekit/vite-plugin-squeeze-3d'
 *
 * export default defineConfig({
 *   plugins: [squeeze3D()],
 * })
 */
export function squeeze3D(options: ModelOptions = {}): Plugin[] {
  const resolved = resolveOptions(options)
  if (resolved.disabled) return []

  let config: ResolvedConfig
  let context: Context
  /** Files of `<model-viewer>` in HTML, so that `vite build --watch` notices when they change. */
  const inHtml = new Set<string>()

  const isServer = (hook: Rolldown.PluginContext): boolean => hook.environment.config.consumer === 'server'

  /** Creates the file, and lets Vite build again when one of the original files changes. */
  const squeeze = async (
    hook: Rolldown.PluginContext,
    file: string,
    keepName = false,
  ): Promise<string | undefined> => {
    const model = await context.squeeze(file, keepName)
    if (model) for (const source of [file, ...context.resources(file)]) hook.addWatchFile(source)
    return model
  }

  const replacer = (hook: Rolldown.PluginContext): AssetReplacer => ({
    pattern: FILE,
    config,
    inlines: (file) => context.inlines(file),
    replace: (file) => squeeze(hook, file),
    fail: (error, id, line) => fail(context.report, resolved.onError, error, id, line),
  })

  const models: Plugin = {
    name: NAME,
    apply: 'build',
    enforce: 'pre',
    config: modelViewerConfig,
    configResolved(final) {
      config = final
      context = createContext(resolved, final)
    },
    buildStart() {
      // In watch mode, the models can change between two builds.
      if (this.meta.watchMode) context = createContext(resolved, config)
    },
    resolveId: {
      filter: { id: FILE_ID },
      handler(id, importer, hookOptions) {
        return resolveReplaced(this, [id, importer, hookOptions], replacer(this))
      },
    },
    transform: {
      filter: {
        id: { exclude: /[?&](?:raw|url)\b/ },
        code: /new\s+URL[\s\S]*\.(?:glb|gltf|vrma?|hdr|exr|ply)\b/,
      },
      handler(code, id) {
        return transformReplaced(this, code, id, replacer(this))
      },
    },
    transformIndexHtml: {
      order: 'pre',
      handler: (html, { filename }) =>
        changeModelViewers(context, html, filename, (file) => inHtml.add(file)),
    },
    buildEnd() {
      // Vite gives us no way to do this while it reads the HTML.
      for (const file of inHtml) {
        for (const source of [file, ...context.resources(file)]) this.addWatchFile(source)
      }
    },
  }

  const decoders: Plugin = {
    name: `${NAME}:decoders`,
    apply: 'build',
    enforce: 'pre',
    resolveId: {
      // The engines are only known after `configResolved`, so this is what all of them need.
      filter: {
        id: /GLTFLoader|meshoptCompression|khronosTextureContainer2|^playcanvas|^@pixi\/3d$|^@google\/model-viewer/,
      },
      async handler(id, importer, hookOptions) {
        if (importer?.startsWith(WRAPPER) || id.startsWith('\0') || isServer(this)) return undefined
        const engine = context.engines.find(({ imports }) => imports.test(id))
        if (!engine) return undefined
        const original = await this.resolve(id, importer, { ...hookOptions, skipSelf: true })
        // Another instance of the plugin can be faster.
        if (!original || original.external || original.id.startsWith('\0')) return original
        if (!engine.modules.test(original.id.replaceAll('\\', '/'))) return original
        return { id: WRAPPER + original.id, moduleSideEffects: true }
      },
    },
    load: {
      filter: { id: /^\0squeeze-3d:/ },
      async handler(id) {
        const original = id.slice(WRAPPER.length).replaceAll('\\', '/')
        const engine = context.engines.find(({ modules }) => modules.test(original))
        if (!engine) return undefined
        const tools: EngineTools = {
          resolve: async (module) => {
            const found = await this.resolve(module, original)
            if (!found)
              throw new Error(`${engine.title} needs ${module} for its decoders, but it is missing.`)
            return found.id.replaceAll('\\', '/')
          },
          url: async (file, name) => {
            if (!name) return `${file}?url&no-inline`
            const content = await readFile(file)
            const copy = await context.cache.store(digest(content), name, async () => content)
            return `${copy.file}?url&no-inline`
          },
          folder: async (name, files) => {
            const contents = await Promise.all(files.map((file) => readFile(file)))
            const { assetsDir } = this.environment.config.build
            const dir = path.posix.join(assetsDir, `${name}-${digest(...contents).slice(0, 8)}`)
            const [reference] = contents.map((source, i) =>
              this.emitFile({ type: 'asset', fileName: `${dir}/${path.basename(files[i]!)}`, source }),
            )
            // With an absolute `base`, Vite writes a path here, and not a whole URL.
            return `new URL('.', new URL(import.meta.ROLLUP_FILE_URL_${reference}, location.href)).href`
          },
          packageDir: (name) => {
            try {
              return packageDir(name, config.root)
            } catch {
              return packageDir(name)
            }
          },
          ownDir,
          needs: context.needs,
        }
        return { code: await engine.wrap(original, tools), moduleSideEffects: true, map: { mappings: '' } }
      },
    },
  }

  const output: Plugin = {
    name: `${NAME}:output`,
    apply: 'build',
    enforce: 'post',
    async generateBundle() {
      if (isServer(this) || !this.environment.config.build.copyPublicDir) return
      const files = await publicFiles(config, FILE)
      await Promise.all(
        files.map(async ({ file, name }) => {
          const model = await squeeze(this, file, true)
          if (!model) return
          // A file with the same name replaces the copy of the original.
          const emit = (fileName: string, source: string | Uint8Array): void =>
            void this.emitFile({ type: 'asset', fileName, source })
          const source = await readFile(model)
          if (!name.endsWith('.gltf')) return emit(name, source)
          const { text, data, dataName } = splitGlb(source, name)
          emit(name, text)
          emit(dataName, data)
        }),
      )
    },
    async closeBundle() {
      context.report.print()
      await context.close()
    },
  }

  return [models, decoders, output]
}

export default squeeze3D
