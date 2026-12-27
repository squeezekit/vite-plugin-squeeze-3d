import path from 'node:path'
import { lines, quote, type Engine } from './engine.ts'

export const playcanvas: Engine = {
  name: 'playcanvas',
  title: 'PlayCanvas',
  packages: ['playcanvas'],
  avif: false,
  imports: /^playcanvas(?:\/debug)?$/,
  modules: /\/playcanvas\/build\/playcanvas(?:\.dbg)?\/src\/index\.js$/,
  async wrap(original, { url, packageDir, ownDir, needs }) {
    const meshopt = path.join(packageDir('meshoptimizer'), 'meshopt_decoder.mjs')
    const [glue, wasm] = needs.ktx2
      ? await Promise.all(
          ['basis_transcoder.js', 'basis_transcoder.wasm'].map((file) =>
            url(path.join(ownDir('basis'), file)),
          ),
        )
      : []
    return lines(
      `import { basisInitialize, meshoptInitialize } from ${quote(original)}`,
      needs.meshopt && `import { MeshoptDecoder as decoder } from ${quote(meshopt)}`,
      needs.ktx2 && `import glueUrl from ${quote(glue!)}\nimport wasmUrl from ${quote(wasm!)}`,
      `export * from ${quote(original)}`,
      needs.meshopt && 'meshoptInitialize({ decoder })',
      needs.ktx2 && 'basisInitialize({ glueUrl, wasmUrl, fallbackUrl: glueUrl, lazyInit: true })',
    )
  },
}
