import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { MeshoptEncoder } from 'meshoptimizer'
import { build as viteBuild, createLogger, type InlineConfig, type Plugin, type Rolldown } from 'vite'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { parseGlb } from '../src/container.ts'
import squeeze3D, { type ModelOptions } from '../src/index.ts'
import { NAME } from '../src/options.ts'
import { drawCloud, writeCloud } from './cloud.ts'
import { drawModel, glb } from './drawing.ts'
import { fixture, page, type Files, type Output } from './helpers.ts'

let robot: Buffer
let car: Buffer

beforeAll(async () => {
  robot = await glb(drawModel({ size: 32, detail: 10 }))
  car = await glb(drawModel({ size: 32, detail: 11 }))
})

const STARTS = `new Worker(new URL('./viewer.js', import.meta.url), { type: 'module' })`
const INLINED = `import Viewer from './viewer.js?worker&inline'; window.viewer = new Viewer()`
const LOADER = `import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'; self.loader = new GLTFLoader()`
const packages = (...names: string[]): string =>
  JSON.stringify({ dependencies: Object.fromEntries(names.map((name) => [name, '*'])) })
/** Without minification, the names of the settings can be found. */
const readable: InlineConfig = { build: { minify: false, assetsInlineLimit: 0 } }
const formats: [string, InlineConfig][] = [
  ['iife', { ...readable, worker: { format: 'iife' } }],
  ['es', { ...readable, worker: { format: 'es' } }],
]
const full: ModelOptions = { mode: 'full' }

const extensionsOf = async ({ read }: Output, name: string | RegExp): Promise<string[]> =>
  (parseGlb(await read(name)).json.extensionsUsed ?? [])
    .filter((one) => /texture_|meshopt/.test(one))
    .toSorted()
const models = ({ files }: Output): string[] =>
  files.filter((name) => name.endsWith('.glb')).map((name) => name.replace(/^assets\/|-[\w-]{8}(?=\.)/g, ''))
const codeOf = ({ text }: Output): Promise<string> => text(/viewer-.*\.js$/)

describe('files in workers', () => {
  const files = (): Files => ({
    'package.json': packages('three'),
    'index.html': page(),
    'main.js': `import robot from './robot.glb?url'; console.log(robot); ${STARTS}`,
    'viewer.js': `${LOADER}
      import robot from './robot.glb?url'
      const all = import.meta.glob('./more/*.glb', { query: '?url', import: 'default', eager: true })
      console.log(robot, all, new URL('./far.glb', import.meta.url).href)`,
    'robot.glb': robot,
    'far.glb': car,
    'more/car.glb': car,
  })

  it.each(formats)('get smaller, and once for the page and a worker, with %s', async (_, config) => {
    const { build, messages } = await fixture(files())
    const output = await build(config)
    // `far.glb` and `car.glb` have the same content.
    expect(models(output)).toHaveLength(2)
    expect(await extensionsOf(output, /robot-|far-/)).toEqual(['EXT_texture_webp'])
    expect(await extensionsOf(output, /car-/)).toEqual(['EXT_texture_webp'])
    const code = await codeOf(output)
    for (const name of output.files.filter((one) => one.endsWith('.glb'))) {
      expect(code).toContain(path.basename(name))
    }
    expect(messages.join('\n')).toMatch(/squeeze-3d\] 3 models/)
    expect(messages.join('\n')).not.toContain('viewer.js')
  })

  it('reach workers of workers', async () => {
    const { build } = await fixture(
      {
        ...files(),
        'main.js': `new Worker(new URL('./outer.js', import.meta.url), { type: 'module' })`,
        'outer.js': STARTS,
      },
      full,
    )
    const output = await build(readable)
    expect(await extensionsOf(output, /robot-/)).toEqual(['EXT_meshopt_compression', 'KHR_texture_basisu'])
    expect(await codeOf(output)).toContain('this.setKTX2Loader(')
  })

  it('stay as they are with the plugin turned off, and in dev', () => {
    process.env['SQUEEZEKIT_3D_DISABLE'] = '1'
    try {
      expect(squeeze3D()).toEqual([])
    } finally {
      delete process.env['SQUEEZEKIT_3D_DISABLE']
    }
    for (const { apply } of squeeze3D()) expect(apply).toBe('build')
  })

  it('come with a hint when no engine is there', async () => {
    const code = `import robot from './robot.glb?url'; fetch(robot).then(console.log)`
    const { build, messages } = await fixture({ ...files(), 'viewer.js': code })
    await build()
    expect(messages.join('\n')).toMatch(/robot\.glb\n +viewer\.js loads it, but has no engine\..*"exclude"/)
    const splats = await fixture({
      ...files(),
      'package.json': packages('playcanvas'),
      'main.js': STARTS,
      'viewer.js': `import garden from './garden.ply?url'; fetch(garden).then(console.log)`,
      'garden.ply': writeCloud(drawCloud()),
    })
    const output = await splats.build()
    expect((await output.read(/garden-/)).toString('latin1')).toContain('packed_position')
    expect(splats.messages.join('\n')).toMatch(/garden\.ply\n +viewer\.js loads it/)
  })

  it('change with vite build --watch, and stay in the report', async () => {
    const { root, messages } = await fixture(files())
    const printed = async (): Promise<string> => {
      await expect.poll(() => messages.join('\n'), { timeout: 10_000 }).toContain('squeeze-3d] ')
      return messages.splice(0).join('\n')
    }
    const print = (message: string): void => void messages.push(message)
    const watcher = (await viteBuild({
      root,
      configFile: false,
      cacheDir: path.join(root, 'node_modules/.vite'),
      customLogger: { ...createLogger('info'), info: print, warn: print, error: print },
      plugins: [squeeze3D()],
      build: { watch: { buildDelay: 50 }, minify: false, reportCompressedSize: false },
    })) as Rolldown.RolldownWatcher
    try {
      expect(await printed()).toMatch(/squeeze-3d\] 3 models/)
      // Vite does not build the worker again.
      await writeFile(path.join(root, 'main.js'), `console.log('new'); ${STARTS}`)
      expect(await printed()).toMatch(/squeeze-3d\] 3 models.* 0 created/)
      await writeFile(path.join(root, 'more/car.glb'), robot)
      expect(await printed()).toMatch(/squeeze-3d\] 3 models/)
    } finally {
      await watcher.close()
    }
  })
})

describe('decoders in workers', () => {
  const built = async (dependency: string, code: string, options = full, config = readable) => {
    const { build, messages } = await fixture(
      {
        'package.json': packages(dependency),
        'index.html': page(),
        'main.js': STARTS,
        'viewer.js': code,
        'public/level.glb': robot,
      },
      options,
    )
    const output = await build(config)
    return { output, code: await codeOf(output), messages: messages.join('\n') }
  }

  it.each(formats)('work with three.js, in %s', async (_, config) => {
    const { output, code } = await built('three', LOADER, full, config)
    expect(code).toContain('this.setMeshoptDecoder(MeshoptDecoder)')
    // There is no document, so nobody may ask for one.
    expect(code).toMatch(/new OffscreenCanvas\(1, 1\)\.getContext\(["']webgl2["']\)/)
    expect(code).toMatch(/^\s*this\.setKTX2Loader\(/m)
    expect(output.files.filter((name) => name.includes('basis_transcoder'))).toHaveLength(2)
  })

  it('work with three-stdlib, also for images', async () => {
    const code = `import { GLTFLoader } from 'three-stdlib'; self.loader = new GLTFLoader()`
    for (const mode of ['safe', 'full'] as const) {
      const worker = await built('three', code, { mode })
      expect(worker.code).toMatch(/\["EXT_texture_webp", "EXT_texture_avif"\]\) this\.register\(/)
      expect(worker.code.includes('this.setMeshoptDecoder(MeshoptDecoder)')).toBe(mode === 'full')
    }
    const other = await built('three', LOADER, { mode: 'safe' })
    expect(other.code).not.toContain('class GLTFLoader extends')
  })

  it('work with Babylon.js, which cannot load its own one in module workers', async () => {
    await MeshoptEncoder.ready
    const numbers = new Uint8Array(Float32Array.from({ length: 300 }, (_, i) => Math.sin(i / 9)).buffer)
    const packed = MeshoptEncoder.encodeGltfBuffer(numbers, 100, 12, 'ATTRIBUTES')
    const { code } = await built(
      '@babylonjs/core',
      `import { MeshoptCompression } from '@babylonjs/core/Meshes/Compression/meshoptCompression'
      import { KhronosTextureContainer2 } from '@babylonjs/core/Misc/khronosTextureContainer2'
      self.decode = (...args) => MeshoptCompression.Default.decodeGltfBufferAsync(...args)
      self.files = KhronosTextureContainer2.URLConfig
      self.same = MeshoptCompression.Default === MeshoptCompression.Default`,
    )
    const self = {
      location: { href: 'https://example.com/assets/viewer.js' },
      URL,
      Uint8Array,
      atob,
      setTimeout,
      clearTimeout,
      console,
      importScripts: () => {
        throw new TypeError("Module scripts don't support importScripts().")
      },
    }
    const scope = vm.createContext(Object.assign(self, { self }))
    vm.runInContext(code, scope)
    const { decode, files, same } = self as unknown as {
      decode(...args: unknown[]): Promise<Uint8Array>
      files: Record<string, string>
      same: boolean
    }
    expect(Buffer.from(await decode(packed, 100, 12, 'ATTRIBUTES'))).toEqual(Buffer.from(numbers))
    expect(same).toBe(true)
    expect(files['jsDecoderModule']).toMatch(/^\/assets\/babylon\.ktx2Decoder-[\w-]{8}\.js$/)
  })

  it('work with PlayCanvas and PixiJS 3D', async () => {
    const playcanvas = await built(
      'playcanvas',
      `import { Application } from 'playcanvas'; self.app = Application`,
    )
    expect(playcanvas.code).toMatch(/meshoptInitialize\(\{ decoder/)
    expect(playcanvas.code).toMatch(/basisInitialize\(\{/)
    const pixi = await built('@pixi/3d', `import { Model3D } from '@pixi/3d'; self.model = Model3D`)
    expect(pixi.code).toMatch(/setKTXTranscoderPath\(\{/)
  })

  it('are only there once when the plugin is there twice', async () => {
    const files: Files = {
      'package.json': packages('three'),
      'index.html': page(),
      'main.js': STARTS,
      'viewer.js': `${LOADER}; import robot from './robot.glb?url'; console.log(robot)`,
      'robot.glb': robot,
    }
    const { build } = await fixture(files, [full, { ...full, cacheDir: 'other' }])
    // Before the plugin did this, people could only add it here.
    const own = await fixture(files, full)
    const outputs = [
      await build(readable),
      await own.build({ ...readable, worker: { plugins: () => [squeeze3D(full)] } }),
    ]
    for (const output of outputs) {
      expect((await codeOf(output)).match(/this\.setMeshoptDecoder\(MeshoptDecoder\)/g)).toHaveLength(1)
      expect(models(output)).toEqual(['robot.glb'])
    }
  })

  it('come from @squeezekit/vite-plugin-squeeze when it gives its own plugins to a worker', async () => {
    const seen: string[] = []
    const bundle: Plugin = {
      name: `${NAME}:worker`,
      configResolved: ({ plugins }) => void seen.push(...plugins.map(({ name }) => name)),
    }
    const { build } = await fixture(
      {
        'package.json': packages('three'),
        'index.html': page(),
        'main.js': STARTS,
        'viewer.js': `${LOADER}; import robot from './robot.glb?url'; console.log(robot)`,
        'robot.glb': robot,
      },
      full,
    )
    const output = await build({ ...readable, worker: { plugins: () => [bundle] } })
    expect(seen).toContain(`${NAME}:decoders-in-worker`)
    expect(await codeOf(output)).not.toContain('this.setMeshoptDecoder(MeshoptDecoder)')
    expect((await output.read(/robot-/)).equals(robot)).toBe(true)
  })

  it('are not used when only <model-viewer> could open the models', async () => {
    const { build, messages } = await fixture(
      {
        'package.json': packages('@google/model-viewer'),
        'index.html': page(),
        'main.js': `import robot from './robot.glb?url'; console.log(robot); ${STARTS}`,
        'viewer.js': `import robot from './robot.glb?url'; console.log(robot)`,
        'robot.glb': robot,
      },
      full,
    )
    const output = await build(readable)
    const found = await Promise.all(
      output.files.filter((name) => name.endsWith('.glb')).map((name) => extensionsOf(output, name)),
    )
    expect(found.toSorted()).toEqual([
      ['EXT_meshopt_compression', 'KHR_texture_basisu'],
      ['EXT_texture_webp'],
    ])
    expect(messages.join('\n')).toMatch(/2 models/)
  })
})

describe('workers inside of another script', () => {
  const files = (): Files => ({
    'package.json': packages('three'),
    'index.html': page(),
    'main.js': `import robot from './robot.glb?url'; console.log(robot); ${INLINED}`,
    'viewer.js': LOADER,
    'robot.glb': robot,
    'public/level.glb': robot,
    'public/car.glb': car,
  })

  it('cannot load files, so models in public/ get no KTX2 textures', async () => {
    const options: ModelOptions = { ...full, models: { '**/car.glb': { mode: 'small' } } }
    const { build, messages } = await fixture(files(), options)
    const output = await build({ ...readable, base: './' })
    for (const name of ['level.glb', 'car.glb']) {
      expect(await extensionsOf(output, name)).toEqual(['EXT_meshopt_compression', 'EXT_texture_webp'])
    }
    const code = await output.text(/index-.*\.js$/)
    expect(code).toContain('this.setMeshoptDecoder(MeshoptDecoder)')
    expect(output.files.filter((name) => name.includes('basis'))).toEqual([])
    const printed = messages.join('\n')
    expect(printed).toContain('viewer.js cannot use the decoder for KTX2')
    expect(printed).toContain(
      'have WebP textures: public/level.glb. It cannot open these models of the page: robot.glb.',
    )
  })

  it('are found in other workers too', async () => {
    const { build, messages } = await fixture(
      {
        ...files(),
        'main.js': `new Worker(new URL('./outer.js', import.meta.url), { type: 'module' })`,
        'outer.js': `import Inner from './inner.js?worker&inline'; new Inner()`,
        'inner.js': INLINED.replace('window', 'self'),
      },
      full,
    )
    const output = await build({ ...readable, base: './' })
    expect(await extensionsOf(output, 'level.glb')).toContain('EXT_texture_webp')
    expect(messages.join('\n')).toContain('viewer.js cannot use the decoder for KTX2')
  })

  it('say nothing when they open no models', async () => {
    const { build, messages } = await fixture({ ...files(), 'viewer.js': 'onmessage = console.log' }, full)
    const output = await build(readable)
    expect(await extensionsOf(output, 'level.glb')).toContain('KHR_texture_basisu')
    expect(messages.join('\n')).not.toContain('viewer.js')
  })

  it.each([
    `new SharedWorker(new URL('./viewer.js', import.meta.url), { type: 'module' })`,
    `new SharedWorker(\n  new URL("./viewer", import.meta.url),\n)`,
    `import Viewer from './viewer.js?sharedworker'; new Viewer()`,
  ])('are as limited as %s', async (code) => {
    const { build, messages } = await fixture({ ...files(), 'main.js': code }, full)
    const output = await build(readable)
    expect(await extensionsOf(output, 'level.glb')).toContain('EXT_texture_webp')
    expect(await codeOf(output)).not.toContain('this.setKTX2Loader(')
    expect(messages.join('\n')).toContain('KTX2, because a SharedWorker cannot start other workers')
  })

  it('can load files from a whole URL', async () => {
    const { build, messages } = await fixture(files(), full)
    const output = await build({ ...readable, base: 'https://cdn.example.com/x/' })
    expect(await extensionsOf(output, 'level.glb')).toContain('KHR_texture_basisu')
    expect(await output.text(/index-.*\.js$/)).toContain('basis_transcoder')
    expect(messages.join('\n')).not.toContain('viewer.js')
  })

  it('do not start with an error in Babylon.js', async () => {
    const code = `import { KhronosTextureContainer2 } from '@babylonjs/core/Misc/khronosTextureContainer2'
      self.textures = KhronosTextureContainer2`
    const { build } = await fixture(
      { ...files(), 'package.json': packages('@babylonjs/core'), 'viewer.js': code },
      full,
    )
    const output = await build({ ...readable, base: './' })
    expect(output.files.filter((name) => /ktx2|uastc|zstd/i.test(name))).toEqual([])
  })
})

it('leaves the scripts of other workers alone', async () => {
  const files: Files = { 'index.html': page(), 'main.js': STARTS, 'viewer.js': `console.log('hello')` }
  const { build, root } = await fixture(files, full)
  const output = await build()
  await viteBuild({
    root,
    configFile: false,
    logLevel: 'silent',
    build: { outDir: 'plain', modulePreload: false },
  })
  const name = output.files.find((one) => one.includes('viewer-'))!
  expect(await readFile(path.join(root, 'plain', name))).toEqual(await output.read(name))
})
