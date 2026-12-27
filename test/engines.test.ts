import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vite-plus/test'
import { detectEngines } from '../src/engines/index.ts'
import type { ModelOptions } from '../src/index.ts'
import { babylonKtx2 } from '../src/tools.ts'
import { fixture, page, project } from './helpers.ts'

const full: ModelOptions = { mode: 'full' }
const built = async (dependency: string, code: string, options: ModelOptions = full) => {
  const { build } = await fixture(
    {
      'package.json': JSON.stringify({ dependencies: { [dependency]: '*' } }),
      'index.html': page(),
      'main.js': code,
    },
    options,
  )
  // Without minification, the names of the settings can be found.
  const { files, text } = await build({ build: { minify: false, assetsInlineLimit: 0 } })
  const scripts = files.filter((name) => name.endsWith('.js'))
  const codes = await Promise.all(scripts.map((name) => text(name)))
  return { files, code: codes.join('\n') }
}
/** The name in the output without its hash. */
const plain = (files: string[]): string[] =>
  files
    .filter((name) => name.includes('.'))
    .map((name) => name.replace(/^assets\/(.+)-[\w-]{8}\.(\w+)$/, '$1.$2'))

const LOADER = `import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'; window.loader = new GLTFLoader()`

describe('decoders', () => {
  it('connects them to three.js', async () => {
    const { files, code } = await built('three', LOADER)
    expect(plain(files)).toEqual(expect.arrayContaining(['basis_transcoder.js', 'basis_transcoder.wasm']))
    expect(code).toContain('this.setMeshoptDecoder(MeshoptDecoder)')
    expect(code).toContain('this.setKTX2Loader(')
  })

  it.each([
    ['three/examples/jsm/loaders/GLTFLoader.js', 'GLTFLoader'],
    ['three/addons', 'GLTFLoader'],
    ['three-stdlib', 'GLTFLoader'],
  ])('finds the loader in %s', async (module, name) => {
    const { code } = await built(
      'three',
      `import { ${name} } from '${module}'; window.loader = new ${name}()`,
    )
    expect(code).toContain('this.setMeshoptDecoder(MeshoptDecoder)')
  })

  it('connects them to Babylon.js, without its CDN', async () => {
    const { files, code } = await built(
      '@babylonjs/core',
      `import '@babylonjs/loaders/glTF/2.0'\nimport { KhronosTextureContainer2 } from '@babylonjs/core/Misc/khronosTextureContainer2'\nwindow.textures = KhronosTextureContainer2`,
    )
    expect(plain(files)).toEqual(
      expect.arrayContaining([
        'meshopt_decoder.js',
        'babylon.ktx2Decoder.js',
        'uastc_astc.wasm',
        'zstddec.wasm',
      ]),
    )
    expect(code).toMatch(/MeshoptCompression\.Configuration\.decoder\.url = /)
    expect(code).toMatch(/Object\.assign\(KhronosTextureContainer2\.URLConfig, \{/)
  })

  it('connects them to PlayCanvas', async () => {
    const { files, code } = await built(
      'playcanvas',
      `import { Application } from 'playcanvas'; window.app = Application`,
    )
    expect(plain(files)).toEqual(expect.arrayContaining(['basis_transcoder.js', 'basis_transcoder.wasm']))
    expect(code).toMatch(/meshoptInitialize\(\{ decoder/)
    expect(code).toMatch(/basisInitialize\(\{/)
  })

  it('connects them to PixiJS 3D', async () => {
    const { files, code } = await built(
      '@pixi/3d',
      `import { Model3D } from '@pixi/3d'; window.model = Model3D`,
    )
    expect(plain(files)).toEqual(expect.arrayContaining(['libktx.js', 'libktx.wasm']))
    expect(code).toMatch(/setKTXTranscoderPath\(\{/)
  })

  it.each([
    ['three', LOADER, 'this.setMeshoptDecoder(MeshoptDecoder)', 'setKTX2Loader(('],
    [
      'playcanvas',
      `import { Application } from 'playcanvas'; window.app = Application`,
      'meshoptInitialize({ decoder',
      'basisInitialize({ glue',
    ],
  ])('only connects what %s needs with small', async (dependency, code, needed, other) => {
    const small = await built(dependency, code, { mode: 'small' })
    expect(small.code).toContain(needed)
    expect(small.code).not.toContain(other)
    expect(plain(small.files).filter((name) => /basis|ktx/.test(name))).toEqual([])
  })

  it('adds nothing in the safe mode, or when only another engine is chosen', async () => {
    const safe = await built('three', LOADER, {})
    const other = await built('three', LOADER, { mode: 'full', engine: 'playcanvas' })
    for (const { files, code } of [safe, other]) {
      expect(plain(files).filter((name) => /basis|meshopt/.test(name))).toEqual([])
      expect(code).not.toContain('this.setMeshoptDecoder(MeshoptDecoder)')
    }
  })

  it('adds them once when the plugin is used twice', async () => {
    const { build } = await fixture({ 'index.html': page(), 'main.js': LOADER }, [
      { mode: 'full', engine: 'three' },
      { mode: 'full', engine: 'three', cacheDir: 'other' },
    ])
    const { files, text } = await build({ build: { minify: false } })
    const code = await text(files.find((name) => /index-.+\.js$/.test(name))!)
    expect(code.match(/this\.setMeshoptDecoder\(MeshoptDecoder\)/g)).toHaveLength(1)
  })
})

it('finds the engines in package.json', async () => {
  const root = await project({
    'package.json': JSON.stringify({ dependencies: { three: '*' }, devDependencies: { '@pixi/3d': '*' } }),
    'app/index.html': '',
  })
  expect(detectEngines(path.join(root, 'app')).map(({ name }) => name)).toEqual(['three', 'pixi3d'])
})

it('finds the engines at the top of a monorepo', async () => {
  const root = await project({
    'package.json': JSON.stringify({ workspaces: ['games/*'], dependencies: { playcanvas: '*' } }),
    'games/one/package.json': JSON.stringify({ dependencies: { other: '*' } }),
  })
  expect(detectEngines(path.join(root, 'games/one')).map(({ name }) => name)).toEqual(['playcanvas'])
})

it('does not look above the project', async () => {
  const root = await project({
    'package.json': JSON.stringify({ dependencies: { three: '*' } }),
    'game/package.json': '{}',
  })
  expect(detectEngines(path.join(root, 'game'))).toEqual([])
})

describe('decoders in this package', () => {
  const root = path.join(import.meta.dirname, '..')
  const inPackages = path.join(root, 'node_modules')
  const wasm = '@babylonjs/ktx2decoder/wasm'

  it.each([
    ['basis', 'three/examples/jsm/libs/basis', /^basis_transcoder\./],
    ['babylon', 'babylonjs-ktx2decoder', /^babylon\.ktx2Decoder\.js$/],
    ['babylon', wasm, /^(?!babylon\.).+\.(?:js|wasm)$/],
  ])('has unchanged copies in %s from %s', async (own, original, pattern) => {
    const files = (await readdir(path.join(root, own))).filter((name) => pattern.test(name))
    expect(files.length).toBeGreaterThan(0)
    for (const name of files) {
      const [copy, source] = await Promise.all(
        [path.join(root, own), path.join(inPackages, original)].map((dir) => readFile(path.join(dir, name))),
      )
      expect(copy!.equals(source!), name).toBe(true)
    }
  })

  it('has every file that Babylon.js needs for KTX2, and no others', async () => {
    const files = (await readdir(path.join(root, 'babylon'))).filter((name) => /\.(?:js|wasm)$/.test(name))
    expect(
      Object.values(babylonKtx2())
        .map((file) => path.basename(file))
        .toSorted(),
    ).toEqual(files.toSorted())
  })

  it('does not install an engine', async () => {
    const { dependencies } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>
    }
    // `babylonjs-ktx2decoder` brings 215 MB along, and pnpm stops because of a script in it.
    expect(Object.keys(dependencies).filter((name) => /babylon|playcanvas|pixi|^three/.test(name))).toEqual(
      [],
    )
  })
})
