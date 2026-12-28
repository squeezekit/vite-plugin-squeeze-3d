import path from 'node:path'
import { lines, quote, type Engine } from './engine.ts'

const TEXTURES = `
// The loader wants a renderer, but only asks which formats the graphics card knows.
// It looks at this property before it reads a file, no matter which method was called.
class Textures extends KTX2Loader {
  constructor() {
    super()
    let config = null
    Object.defineProperty(this, 'workerConfig', {
      set: (value) => void (config = value),
      get: () => {
        if (config === null) {
          const context = document.createElement('canvas').getContext('webgl2')
          const get = (name) => context?.getExtension(name) ?? null
          this.detectSupport({ extensions: { get, has: (name) => get(name) !== null } })
          get('WEBGL_lose_context')?.loseContext()
        }
        return config
      },
    })
  }
}
let textures
`

/** Also works for `three-stdlib`, which React Three Fiber and Drei use. */
export const three: Engine = {
  name: 'three',
  title: 'three.js',
  packages: ['three'],
  avif: true,
  halfFloatLight: true,
  imports: /GLTFLoader/,
  modules: /\/(?:three\/examples\/jsm|three-stdlib)\/loaders\/GLTFLoader\.js$/,
  async wrap(original, { resolve, needs }) {
    const three = original.includes('/three-stdlib/')
      ? path.posix.dirname(await resolve('three/examples/jsm/loaders/KTX2Loader.js'))
      : path.posix.dirname(original)
    return lines(
      `import { GLTFLoader as Original } from ${quote(original)}`,
      needs.ktx2 && `import { KTX2Loader } from ${quote(`${three}/KTX2Loader.js`)}`,
      needs.meshopt &&
        `import { MeshoptDecoder } from ${quote(path.posix.join(three, '../libs/meshopt_decoder.module.js'))}`,
      `export * from ${quote(original)}`,
      needs.ktx2 && TEXTURES,
      'export class GLTFLoader extends Original {',
      '  constructor(manager) {',
      '    super(manager)',
      needs.meshopt && '    this.setMeshoptDecoder(MeshoptDecoder)',
      needs.ktx2 &&
        "    if (typeof document !== 'undefined') this.setKTX2Loader((textures ??= new Textures()))",
      '  }',
      '}',
    )
  },
}
