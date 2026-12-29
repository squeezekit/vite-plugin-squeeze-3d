import type { EngineName } from '../options.ts'

/** The decoders that models need. Others would only make the output larger. */
export interface DecoderNeeds {
  meshopt: boolean
  ktx2: boolean
}

/** Finds the files that a wrapper needs. */
export interface EngineTools {
  /** Resolves an import like the module that is wrapped. */
  resolve(id: string): Promise<string>
  /** Writes an import for the URL of a file. Vite copies the file to the output. */
  url(file: string, name?: string): Promise<string>
  /**
   * Writes the code for the URL of a folder with these files, which keep their names. Loaders that
   * add the names themselves need it.
   */
  folder(name: string, files: string[]): Promise<string>
  /** The folder of a package, from the project of the user or from this plugin. */
  packageDir(name: string): string
  /** A folder with decoders that this package brings along. */
  ownDir(name: 'babylon' | 'basis'): string
  needs: DecoderNeeds
  /** Whether the code runs in a worker. It has no `document` there. */
  isWorker: boolean
}

/** What the plugin has to know about an engine. */
export interface Engine {
  name: EngineName
  title: string
  /** The packages that show that a project uses the engine. */
  packages: string[]
  avif: boolean
  /** Shows transparent KTX2 textures too bright. */
  opaqueKtx2Only?: boolean
  /** Draws into an element, so nothing in a worker can use it. */
  onlyInPage?: boolean
  /** Loads a script from a CDN to open `.exr` files that use ZIP. */
  zipNeedsCdn?: boolean
  /** Stores light as half floats, and cuts off everything above 65,504. */
  halfFloatLight?: boolean
  /** Imports that can lead to a module that needs a decoder. Only a first check that is fast. */
  imports: RegExp
  /** The module that needs a decoder, by its path. */
  modules: RegExp
  /** Modules that need `wrap` in a worker even when no model needs a decoder. */
  alwaysInWorkers?: RegExp
  /** Writes a module that connects the decoders and then does the same as the original. */
  wrap(original: string, tools: EngineTools): Promise<string>
}

/** Leaves out the parts of a module that are not needed. */
export const lines = (...parts: (string | false)[]): string =>
  `${parts.filter((part) => part !== false).join('\n')}\n`

/** An import or path as text in code. */
export const quote = (id: string): string => JSON.stringify(id.replaceAll('\\', '/'))
