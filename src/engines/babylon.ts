import path from 'node:path'
import { quote, type Engine } from './engine.ts'

/**
 * The settings of Babylon.js for KTX2, and the files in `babylon/` for them. Without them, it loads
 * all from its CDN.
 */
export const BABYLON_KTX2_FILES = {
  jsDecoderModule: 'babylon.ktx2Decoder.js',
  wasmUASTCToASTC: 'uastc_astc.wasm',
  wasmUASTCToBC7: 'uastc_bc7.wasm',
  wasmUASTCToRGBA_UNORM: 'uastc_rgba8_unorm_v2.wasm',
  wasmUASTCToRGBA_SRGB: 'uastc_rgba8_srgb_v2.wasm',
  wasmUASTCToR8_UNORM: 'uastc_r8_unorm.wasm',
  wasmUASTCToRG8_UNORM: 'uastc_rg8_unorm.wasm',
  jsMSCTranscoder: 'msc_basis_transcoder.js',
  wasmMSCTranscoder: 'msc_basis_transcoder.wasm',
  wasmZSTDDecoder: 'zstddec.wasm',
}

export const babylon: Engine = {
  name: 'babylon',
  title: 'Babylon.js',
  packages: ['@babylonjs/core'],
  avif: true,
  zipNeedsCdn: true,
  imports: /(?:meshoptCompression|khronosTextureContainer2)(?:\.js)?$/,
  modules:
    /\/@babylonjs\/core\/(?:Meshes\/Compression\/meshoptCompression|Misc\/khronosTextureContainer2)\.js$/,
  async wrap(original, { url, packageDir, ownDir }) {
    if (original.endsWith('meshoptCompression.js')) {
      const decoder = path.join(packageDir('meshoptimizer'), 'meshopt_decoder.cjs')
      // Servers do not send a file that ends with `.cjs` as a script.
      return `import { MeshoptCompression } from ${quote(original)}
import decoder from ${quote(await url(decoder, 'meshopt_decoder.js'))}
export * from ${quote(original)}
MeshoptCompression.Configuration.decoder.url = decoder
`
    }
    const files = Object.entries(BABYLON_KTX2_FILES)
    const urls = await Promise.all(files.map(([, file]) => url(path.join(ownDir('babylon'), file))))
    return `import { KhronosTextureContainer2 } from ${quote(original)}
${files.map(([name], i) => `import ${name} from ${quote(urls[i]!)}`).join('\n')}
export * from ${quote(original)}
Object.assign(KhronosTextureContainer2.URLConfig, { ${files.map(([name]) => name).join(', ')} })
`
  },
}
