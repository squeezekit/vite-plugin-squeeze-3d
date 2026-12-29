import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { digest, publicFiles } from '@squeezekit/core'
import type { Plugin } from 'vite'
import { FILE, decodersInCode, filesInCode, isServer, watched, type Place, type Shared } from './code.ts'
import { parseGlb } from './container.ts'
import { createContext } from './context.ts'
import { changeModelViewers, modelViewerConfig } from './html.ts'
import { NAME, resolveOptions, type ModelOptions } from './options.ts'
import { WebWorkers } from './web-workers.ts'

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

  // Both are known after `configResolved`.
  const shared = { options: resolved } as Shared
  /** Files of `<model-viewer>` in HTML, so that `vite build --watch` notices when they change. */
  const inHtml = new Set<string>()
  const page: Place = {
    isWorker: false,
    needs: () => shared.context.needs,
    engines: () => shared.context.engines,
    squeeze: (hook, file, far) => watched(hook, shared.context, file, { far }),
  }
  const workers = new WebWorkers(shared)

  const models: Plugin = {
    name: NAME,
    apply: 'build',
    enforce: 'pre',
    config: modelViewerConfig,
    configResolved(final) {
      shared.config = final
      shared.context = createContext(resolved, final)
    },
    buildStart() {
      // In watch mode, the models can change between two builds.
      if (this.meta.watchMode) shared.context = createContext(resolved, shared.config)
    },
    ...filesInCode(shared, page),
    transformIndexHtml: {
      order: 'pre',
      handler: (html, { filename }) =>
        changeModelViewers(shared.context, html, filename, (file) => inHtml.add(file)),
    },
    buildEnd() {
      // Vite gives us no way to do this while it reads the HTML.
      for (const file of inHtml) {
        for (const source of [file, ...shared.context.resources(file)]) this.addWatchFile(source)
      }
    },
  }

  const decoders: Plugin = {
    name: `${NAME}:decoders`,
    apply: 'build',
    enforce: 'pre',
    ...decodersInCode(shared, page),
  }

  const output: Plugin = {
    name: `${NAME}:output`,
    apply: 'build',
    enforce: 'post',
    async generateBundle(_, bundle) {
      if (isServer(this)) return
      const { config, context } = shared
      const files = this.environment.config.build.copyPublicDir ? await publicFiles(config, FILE) : []
      const decoders = await workers.finish(
        this,
        bundle,
        files.map(({ file }) => file),
      )
      await Promise.all(
        files.map(async ({ file, name }) => {
          const model = await watched(this, context, file, { keepName: true, decoders })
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
      shared.context.report.print()
      await shared.context.close()
    },
  }

  return [models, decoders, output, workers.plugin]
}

export default squeeze3D
