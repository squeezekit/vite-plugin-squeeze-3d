import path from 'node:path'
import { lines, quote, type Engine } from './engine.ts'

/** Without a renderer, this is the only way to ask the graphics card. */
const IN_PAGE = `document.createElement('canvas').getContext('webgl2')`
const IN_WORKER = `self.OffscreenCanvas && new OffscreenCanvas(1, 1).getContext('webgl2')`

const textures = (context: string): string => `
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
          const context = ${context}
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

/** `three-stdlib` asks an `<img>` element which formats a browser knows. A worker has none, and knows both. */
const IMAGES = `
const images = (name) => (parser) => ({
  name,
  loadTexture(index) {
    const source = parser.json.textures[index].extensions?.[name]?.source
    return source === undefined ? null : parser.loadTextureImage(index, source, parser.textureLoader)
  },
})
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
  alwaysInWorkers: /\/three-stdlib\/loaders\/GLTFLoader\.js$/,
  async wrap(original, { resolve, needs, isWorker }) {
    const isStdlib = original.includes('/three-stdlib/')
    const three = isStdlib
      ? path.posix.dirname(await resolve('three/examples/jsm/loaders/KTX2Loader.js'))
      : path.posix.dirname(original)
    return lines(
      `import { GLTFLoader as Original } from ${quote(original)}`,
      needs.ktx2 && `import { KTX2Loader } from ${quote(`${three}/KTX2Loader.js`)}`,
      needs.meshopt &&
        `import { MeshoptDecoder } from ${quote(path.posix.join(three, '../libs/meshopt_decoder.module.js'))}`,
      `export * from ${quote(original)}`,
      needs.ktx2 && textures(isWorker ? IN_WORKER : IN_PAGE),
      isWorker && isStdlib && IMAGES,
      'export class GLTFLoader extends Original {',
      '  constructor(manager) {',
      '    super(manager)',
      needs.meshopt && '    this.setMeshoptDecoder(MeshoptDecoder)',
      needs.ktx2 &&
        `    ${isWorker ? '' : "if (typeof document !== 'undefined') "}this.setKTX2Loader((textures ??= new Textures()))`,
      isWorker &&
        isStdlib &&
        "    for (const name of ['EXT_texture_webp', 'EXT_texture_avif']) this.register(images(name))",
      '  }',
      '}',
    )
  },
}
