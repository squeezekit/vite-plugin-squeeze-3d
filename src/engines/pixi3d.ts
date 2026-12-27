import path from 'node:path'
import { quote, type Engine } from './engine.ts'

export const pixi3d: Engine = {
  name: 'pixi3d',
  title: 'PixiJS 3D',
  packages: ['@pixi/3d'],
  avif: true,
  opaqueKtx2Only: true,
  imports: /^@pixi\/3d$/,
  modules: /\/@pixi\/3d\/dist\/index\.mjs$/,
  async wrap(original, { resolve, url, packageDir, needs }) {
    // It brings the decoder for Meshopt along.
    if (!needs.ktx2) return `export * from ${quote(original)}\n`
    const [textures, pixi] = await Promise.all([resolve('pixi.js/ktx2'), resolve('pixi.js')])
    const files = path.join(packageDir('pixi.js'), 'transcoders/ktx')
    const [script, wasm] = await Promise.all(
      ['libktx.js', 'libktx.wasm'].map((file) => url(path.join(files, file))),
    )
    return `import ${quote(textures)}
import { setKTXTranscoderPath } from ${quote(pixi)}
import jsUrl from ${quote(script!)}
import wasmUrl from ${quote(wasm!)}
export * from ${quote(original)}
setKTXTranscoderPath({ jsUrl, wasmUrl })
`
  },
}
