import { existsSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Pixels } from '@squeezekit/core/textures'
import type { Ktx2Job } from './ktx2-worker.ts'
import { Workers } from './workers.ts'

/** The encoder cannot read more pixels. */
export const MAX_PIXELS = 12 * 1024 * 1024

/** Finds the folder of a package. Many packages do not export their `package.json`. */
export function packageDir(name: string, from: string = import.meta.dirname): string {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const folder = path.join(dir, 'node_modules', name)
    if (existsSync(path.join(folder, 'package.json'))) return realpathSync(folder)
    if (dir === path.dirname(dir)) throw new Error(`the package ${name} is missing`)
  }
}

/** Finds a folder with decoders that this package brings along. */
export const ownDir = (name: 'babylon' | 'basis'): string => path.join(import.meta.dirname, '..', name)

export const versionOf = (dir: string): string =>
  (JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version: string }).version

/** Identifies the encoder. */
export const KTX2_TOOLS: string = `ktx2-encoder ${versionOf(packageDir('ktx2-encoder'))}`

/** Writes KTX2 files. The encoder uses one thread and takes seconds, so it runs in workers. */
export class Ktx2Encoder {
  // The encoder prints a lot, so its output does not go to the terminal.
  readonly #workers = new Workers<Ktx2Job, Uint8Array>('ktx2-worker', 'the KTX2 encoder', {
    stdout: true,
    stderr: true,
  })

  encode(job: Ktx2Job): Promise<Uint8Array> {
    return this.#workers.run(job)
  }

  close(): Promise<void> {
    return this.#workers.close()
  }
}

interface Ktx2File {
  getWidth(): number
  getHeight(): number
  startTranscoding(): boolean
  getImageTranscodedSizeInBytes(level: number, layer: number, face: number, format: number): number
  transcodeImage(
    output: Uint8Array,
    level: number,
    layer: number,
    face: number,
    format: number,
    flags: number,
    channel0: number,
    channel1: number,
  ): number
  close(): void
  delete(): void
}
interface Basis {
  KTX2File: new (file: Uint8Array) => Ktx2File
  initializeBasis(): void
}

const RGBA32 = 13
let basis: Promise<Basis> | undefined

/** Opens the first level of a KTX2 file, to compare it with the original. */
export async function decodeKtx2(input: Uint8Array): Promise<Pixels> {
  basis ??= (async () => {
    const file = path.join(packageDir('ktx2-encoder'), 'dist/basis/basis_encoder.js')
    const { default: create } = (await import(pathToFileURL(file).href)) as {
      default: (options: object) => Promise<Basis>
    }
    const loaded = await create({ print: () => {}, printErr: () => {} })
    loaded.initializeBasis()
    return loaded
  })()
  const { KTX2File } = await basis
  const file = new KTX2File(input)
  try {
    if (!file.startTranscoding()) throw new Error('the KTX2 file cannot be read')
    const data = new Uint8Array(file.getImageTranscodedSizeInBytes(0, 0, 0, RGBA32))
    if (!file.transcodeImage(data, 0, 0, 0, RGBA32, 0, -1, -1)) {
      throw new Error('the KTX2 file cannot be decoded')
    }
    return { data, width: file.getWidth(), height: file.getHeight(), channels: 4 }
  } finally {
    file.close()
    file.delete()
  }
}
