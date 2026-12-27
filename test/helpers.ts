import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { Document } from '@gltf-transform/core'
import { validateBytes } from 'gltf-validator'
import { build, createLogger, type InlineConfig, type PluginOption } from 'vite'
import { readContainer } from '../src/container.ts'
import squeeze3D, { type ModelOptions } from '../src/index.ts'
import { Ktx2Encoder } from '../src/ktx2.ts'
import { squeezeModel, type SqueezedModel } from '../src/model.ts'
import { resolveOptions } from '../src/options.ts'
import { measureTexture, squeezeTexture } from '../src/textures.ts'
import { Cache } from '@squeezekit/core'
import { createIo } from './drawing.ts'

export const TMP = path.join(import.meta.dirname, '.tmp')

export type Files = Record<string, string | Uint8Array>

export async function project(files: Files): Promise<string> {
  const root = path.join(TMP, randomUUID().slice(0, 8))
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, name)), { recursive: true })
    await writeFile(path.join(root, name), content)
  }
  return root
}

/** Problems that the validator of the Khronos Group finds in a model. */
export async function problems(file: Uint8Array, resources?: (uri: string) => Promise<Uint8Array>) {
  const report = await validateBytes(new Uint8Array(file), {
    ignoredIssues: [
      // The validator does not know these extensions, and textures in new formats.
      'UNSUPPORTED_EXTENSION',
      'IMAGE_UNRECOGNIZED_FORMAT',
      'IMAGE_NON_ENABLED_MIME_TYPE',
      'VALUE_NOT_IN_LIST',
      // Most models leave the tangents for their normal maps to the engine.
      'MESH_PRIMITIVE_GENERATED_TANGENT_SPACE',
    ],
    ...(resources ? { externalResourceFunction: resources } : {}),
  })
  return report.issues.messages
    .filter(({ severity }) => severity <= 1)
    .map(({ code, pointer }) => `${code} ${pointer}`)
}

export interface Squeezed extends SqueezedModel {
  document: Document
}

/** Runs the steps for one model without Vite. */
export async function squeezeFile(files: Files, name: string, input: ModelOptions = {}): Promise<Squeezed> {
  const root = await project(files)
  const options = resolveOptions(input, {})
  const ktx2 = new Ktx2Encoder()
  const tools = { cache: new Cache({ dir: path.join(root, 'cache') }), options, ktx2, opaqueKtx2Only: false }
  const result = await squeezeModel(
    await readContainer(path.join(root, name)),
    options,
    (texture) => squeezeTexture(texture, options, tools),
    async (data) => (await measureTexture(data))?.memory ?? 0,
  )
  await ktx2.close()
  return { ...result, document: await (await createIo()).readBinary(new Uint8Array(result.data)) }
}

export interface Output {
  dir: string
  files: string[]
  read(match: string | RegExp): Promise<Buffer>
  text(match: string | RegExp): Promise<string>
}

export interface Fixture {
  root: string
  messages: string[]
  build(config?: InlineConfig): Promise<Output>
}

export async function fixture(
  files: Files,
  options: ModelOptions | ModelOptions[] = {},
  plugins: PluginOption[] = [],
): Promise<Fixture> {
  const root = await project({ 'package.json': '{}', ...files })
  const messages: string[] = []
  const logger = createLogger('info')
  logger.info = logger.warn = logger.warnOnce = logger.error = (message) => void messages.push(message)
  return {
    root,
    messages,
    async build(config = {}) {
      const dir = path.join(root, config.build?.outDir ?? 'dist')
      await build({
        root,
        configFile: false,
        cacheDir: path.join(root, 'node_modules/.vite'),
        customLogger: logger,
        logLevel: 'warn',
        ...config,
        plugins: [...plugins, ...[options].flat().map((one) => squeeze3D(one)), config.plugins],
        build: { outDir: dir, emptyOutDir: true, modulePreload: false, ...config.build },
      })
      const names = (await readdir(dir, { recursive: true })).map((name) => name.replaceAll('\\', '/'))
      const read = async (match: string | RegExp): Promise<Buffer> => {
        const name = names.find((file) => (typeof match === 'string' ? file === match : match.test(file)))
        if (!name) throw new Error(`no output file matches ${match} in ${names.join(', ')}`)
        return readFile(path.join(dir, name))
      }
      return { dir, files: names, read, text: async (match) => (await read(match)).toString() }
    },
  }
}

export const page = (script = '/main.js'): string =>
  `<!doctype html><html lang="en"><head><title>Test</title><script type="module" src="${script}"></script></head><body></body></html>`
