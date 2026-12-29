import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { digest, fail, replaceAssetUrls, resolveReplaced } from '@squeezekit/core'
import type { Plugin, ResolvedConfig, Rolldown } from 'vite'
import type { Context, SqueezeOptions } from './context.ts'
import type { DecoderNeeds, Engine, EngineTools } from './engines/index.ts'
import { ownDir, packageDir } from './ktx2.ts'
import type { ResolvedOptions } from './options.ts'

/** Models, avatars, environment maps, and splats. */
export const FILE = /\.(?:glb|gltf|vrma?|hdr|exr|ply)$/
const FILE_ID = /\.(?:glb|gltf|vrma?|hdr|exr|ply)(?:$|\?)/
/** `./robot.glb?url&far` asks for the copy that is shown far away. */
const FAR = /(?<=[?&])far(?:=[^&]*)?(?:&|$)/
/** Modules of the plugin that connect the decoders. */
const WRAPPER = '\0squeeze-3d:'

/** Everything that code in a build shares. In watch mode, each build of the page has a new context. */
export interface Shared {
  options: ResolvedOptions
  config: ResolvedConfig
  context: Context
}

/** What is different in a page and in each of its workers. */
export interface Place {
  isWorker: boolean
  /** The decoders that models need, and that work there. */
  needs(): DecoderNeeds
  /** The engines that can run there. */
  engines(): readonly Engine[]
  /** Creates the smaller file, or with `far` the copy of a model that code shows far away. */
  squeeze(hook: Rolldown.PluginContext, file: string, far: boolean): Promise<string | undefined>
}

/** Creates the smaller file, and lets Vite build again when one of the original files changes. */
export async function watched(
  hook: Rolldown.PluginContext,
  context: Context,
  file: string,
  options?: SqueezeOptions,
): Promise<string | undefined> {
  const created = await context.squeeze(file, options)
  if (created) for (const source of [file, ...context.resources(file)]) hook.addWatchFile(source)
  return created
}

export const isServer = (hook: Rolldown.PluginContext): boolean =>
  hook.environment.config.consumer === 'server'

/** Splits the question for a copy from a URL. */
function splitFar(url: string): { url: string; far: boolean } {
  const far = FAR.test(url)
  return { url: far ? url.replace(FAR, '').replace(/[?&]$/, '') : url, far }
}

/** Replaces the files that scripts load, with an import or with `new URL()`. */
export function filesInCode(shared: Shared, place: Place): Pick<Required<Plugin>, 'resolveId' | 'transform'> {
  const inlines = (file: string): Promise<boolean> => shared.context.inlines(file)
  return {
    resolveId: {
      filter: { id: FILE_ID },
      async handler(id, importer, hookOptions) {
        const original = await this.resolve(id, importer, { ...hookOptions, skipSelf: true })
        // Another instance of the plugin can have answered already, and then the question is gone.
        if (!original || original.external) return original
        const { url, far } = splitFar(original.id)
        const asked = { ...original, id: url }
        const next = await resolveReplaced({ resolve: async () => asked }, [id, importer, hookOptions], {
          pattern: FILE,
          config: shared.config,
          inlines,
          replace: (file) => place.squeeze(this, file, far),
          fail: () => {},
        })
        return next === asked ? original : next
      },
    },
    transform: {
      filter: {
        id: { exclude: /[?&](?:raw|url)\b/ },
        code: /new\s+URL[\s\S]*\.(?:glb|gltf|vrma?|hdr|exr|ply)\b/,
      },
      handler(code, id) {
        const { options, config, context } = shared
        // On servers, Vite leaves these URLs alone. Only Vue needs the same code there.
        if (config.build.lib || (isServer(this) && !id.endsWith('.vue'))) return undefined
        return replaceAssetUrls(code, id, async (question, line) => {
          const { url, far } = splitFar(question)
          if (!FILE.test(url)) return undefined
          const found = url.startsWith('.') ? undefined : await this.resolve(url, id)
          const file = found ? found.id : path.resolve(path.dirname(id.split('?')[0]!), url)
          if (!path.isAbsolute(file) || !existsSync(file) || (await inlines(file))) return undefined
          try {
            return await place.squeeze(this, file, far)
          } catch (error) {
            fail(context.report, options.onError, error, id, line)
            return undefined
          }
        })
      },
    },
  }
}

/** Connects the decoders to the engines that scripts import. */
export function decodersInCode(shared: Shared, place: Place): Pick<Required<Plugin>, 'resolveId' | 'load'> {
  const { isWorker } = place
  /** The modules of an engine that have to change. */
  const modulesOf = ({ modules, alwaysInWorkers }: Engine): RegExp | undefined => {
    const { meshopt, ktx2 } = place.needs()
    return meshopt || ktx2 ? modules : isWorker ? alwaysInWorkers : undefined
  }
  return {
    resolveId: {
      // The engines are only known after `configResolved`, so this is what all of them need.
      filter: {
        id: /GLTFLoader|meshoptCompression|khronosTextureContainer2|^playcanvas|^@pixi\/3d$|^@google\/model-viewer/,
      },
      async handler(id, importer, hookOptions) {
        if (importer?.startsWith(WRAPPER) || id.startsWith('\0') || isServer(this)) return undefined
        const engine = place.engines().find(({ imports }) => imports.test(id))
        const modules = engine && modulesOf(engine)
        if (!modules) return undefined
        const original = await this.resolve(id, importer, { ...hookOptions, skipSelf: true })
        // Another instance of the plugin can be faster.
        if (!original || original.external || original.id.startsWith('\0')) return original
        if (!modules.test(original.id.replaceAll('\\', '/'))) return original
        return { id: WRAPPER + original.id, moduleSideEffects: true }
      },
    },
    load: {
      filter: { id: /^\0squeeze-3d:/ },
      async handler(id) {
        const original = id.slice(WRAPPER.length).replaceAll('\\', '/')
        const engine = place.engines().find(({ modules }) => modules.test(original))
        if (!engine) return undefined
        const { config, context } = shared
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
          needs: place.needs(),
          isWorker,
        }
        return { code: await engine.wrap(original, tools), moduleSideEffects: true, map: { mappings: '' } }
      },
    },
  }
}
