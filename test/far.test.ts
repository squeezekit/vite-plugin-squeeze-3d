import path from 'node:path'
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { createServer, type InlineConfig } from 'vite'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { parseGlb, writeGlb } from '../src/container.ts'
import squeeze3D, { type ModelOptions } from '../src/index.ts'
import { measure } from '../src/measure.ts'
import { measureModel } from '../src/tools.ts'
import { drawCloud, writeCloud } from './cloud.ts'
import { drawModel, glb } from './drawing.ts'
import { fixture, page, problems, type Files, type Output } from './helpers.ts'

let robot: Buffer

beforeAll(async () => {
  robot = await glb(drawModel({ size: 512, detail: 40 }))
})

const dependencies = JSON.stringify({ dependencies: { three: '*' } })
const files = (code: string): Files => ({
  'package.json': dependencies,
  'index.html': page(),
  'main.js': code,
  'robot.glb': robot,
})
const BOTH = `import near from './robot.glb?url'; import far from './robot.glb?url&far'; console.log(near, far)`
const separate: InlineConfig = { build: { assetsInlineLimit: 0, minify: false } }

interface Model {
  name: string
  data: Buffer
  triangles: number
  memory: number
  bytes: number
  extensions: string[]
  /** The longest side of the largest texture. */
  texture: number
}

/** The models of an output, the smallest first. */
async function modelsIn({ files: names, read, dir }: Output): Promise<Model[]> {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS)
  const models = names
    .filter((name) => /\.(?:glb|vrm)$/.test(name))
    .map(async (name) => {
      const data = await read(name)
      const { triangles, memory } = await measureModel(path.join(dir, name))
      const { json } = parseGlb(data)
      const extensions = (json.extensionsUsed ?? []).filter((one) => /texture_|meshopt/.test(one)).toSorted()
      const textures = extensions.includes('EXT_meshopt_compression')
        ? []
        : (await io.readBinary(new Uint8Array(data))).getRoot().listTextures()
      const texture = Math.max(0, ...textures.flatMap((one) => one.getSize() ?? []))
      return { name, data, triangles, memory, bytes: data.length, extensions, texture }
    })
  return (await Promise.all(models)).toSorted((a, b) => a.bytes - b.bytes)
}

describe('copies for far away', () => {
  it('are additional files with fewer triangles and smaller textures', async () => {
    const plain = await fixture(files(`import near from './robot.glb?url'; console.log(near)`))
    const [only] = await modelsIn(await plain.build(separate))
    const { build, messages } = await fixture(files(BOTH), { report: 'verbose' })
    const [far, near, ...others] = await modelsIn(await build(separate))
    expect(others).toEqual([])
    expect(near!.name).toBe(only!.name)
    expect(near!.data.equals(only!.data)).toBe(true)
    expect(far!.triangles).toBeLessThan(near!.triangles / 5)
    expect([far!.texture, near!.texture]).toEqual([256, 512])
    expect(far!.bytes).toBeLessThan(near!.bytes / 3)
    expect(await problems(far!.data)).toEqual([])
    const printed = messages.join('\n')
    expect(printed).toMatch(/squeeze-3d\] 1 model, .* 1 created, 0 from cache/)
    expect(printed).toMatch(/\n {2}1 copy for far away, [\d.]+ kB, \d+k? -> \d+ triangles, 1 created, 0 from/)
    messages.length = 0
    await build(separate)
    expect(messages.join('\n')).toMatch(/1 copy for far away, .* 0 created, 1 from cache/)
  })

  it.each([
    [`import far from './robot.glb?far&url'; console.log(far)`],
    [`console.log(import.meta.glob('./*.glb', { query: '?url&far', import: 'default', eager: true }))`],
    [`console.log(new URL('./robot.glb?far', import.meta.url).href)`],
  ])('work with %s', async (code) => {
    const expected = await modelsIn(await (await fixture(files(BOTH))).build(separate))
    const output = await (await fixture(files(code))).build(separate)
    const found = await modelsIn(output)
    expect(found.map(({ name }) => name)).toEqual([expected[0]!.name])
    expect(await output.text(/\.js$/)).toContain(path.basename(expected[0]!.name))
  })

  it('and the model itself work with new URL() in one file', async () => {
    const code = `console.log(new URL('./robot.glb', import.meta.url), new URL('./robot.glb?far', import.meta.url))`
    const [far, near] = await modelsIn(await (await fixture(files(code))).build(separate))
    expect(far!.triangles).toBeLessThan(near!.triangles / 5)
  })

  it('have the size that the options say, and never larger textures than the model', async () => {
    const build = async (options: ModelOptions): Promise<Model> => {
      const one = await fixture(files(`import far from './robot.glb?url&far'; console.log(far)`), options)
      return (await modelsIn(await one.build(separate)))[0]!
    }
    const [normal, larger, own, limited, kept] = await Promise.all([
      build({}),
      build({ far: 200 }),
      build({ far: 200, models: { '**/robot.glb': { far: 30 } } }),
      build({ far: 200, maxSize: 64 }),
      build({ geometry: false, maxSize: false }),
    ])
    expect(larger.triangles).toBeGreaterThan(normal.triangles)
    expect(own.triangles).toBeLessThan(normal.triangles)
    expect([normal, larger, own, limited, kept].map(({ texture }) => texture)).toEqual([
      256, 512, 64, 64, 256,
    ])
    expect(kept.triangles).toBe(measure(parseGlb(robot).json).triangles)
  })

  it('have their own place in the cache', async () => {
    const { root, build } = await fixture(files(BOTH), { maxSize: 64 })
    const [far, near] = await modelsIn(await build(separate))
    expect(far!.triangles).toBeLessThan(near!.triangles / 5)
    const again = async (one: number): Promise<number> => {
      const other = await fixture(files(BOTH), { maxSize: 64, far: one, cacheDir: path.join(root, 'cache') })
      return (await modelsIn(await other.build(separate)))[0]!.triangles
    }
    expect(await again(200)).toBeGreaterThan(await again(100))
  })

  it.each(['small', 'full'] as const)('use the formats of mode "%s"', async (mode) => {
    const { build } = await fixture(files(BOTH), { mode })
    const [far, near] = await modelsIn(await build(separate))
    expect(far!.extensions).toEqual(near!.extensions)
    expect(far!.extensions).toContain('EXT_meshopt_compression')
    expect(far!.bytes).toBeLessThan(near!.bytes / 2)
    expect(await problems(far!.data)).toEqual([])
  })

  it('keep all triangles when the plugin cannot change them, and say so', async () => {
    const { json, data } = parseGlb(robot)
    json.extensionsUsed = [...(json.extensionsUsed ?? []), 'VRM']
    json.extensions = { VRM: { specVersion: '0.0' } }
    const { build, messages } = await fixture({
      ...files(BOTH.replaceAll('robot.glb', 'avatar.vrm')),
      'avatar.vrm': writeGlb(json, data!),
    })
    const [far, near] = await modelsIn(await build(separate))
    expect(far!.triangles).toBe(near!.triangles)
    expect(far!.memory).toBeLessThan(near!.memory / 1.5)
    expect(messages.join('\n')).toMatch(/avatar\.vrm\n +It kept all triangles, because it uses VRM\./)
  })

  it('are only for models', async () => {
    const { build, messages } = await fixture({
      ...files(`import a from './garden.ply?url'; import b from './garden.ply?url&far'; console.log(a, b)`),
      'package.json': JSON.stringify({ dependencies: { playcanvas: '*' } }),
      'garden.ply': writeCloud(drawCloud()),
    })
    const output = await build(separate)
    expect(output.files.filter((name) => name.endsWith('.ply'))).toHaveLength(1)
    expect(messages.join('\n')).not.toContain('far away')
  })

  it('do not exist when the plugin must not change a model', async () => {
    const { build } = await fixture(files(BOTH), { exclude: '**/robot.glb' })
    const output = await build(separate)
    expect((await modelsIn(output)).map(({ data }) => data.equals(robot))).toEqual([true])
    // Vite writes the same without the plugin.
    expect(await output.text(/\.js$/)).toMatch(/"\/assets\/(robot-[\w-]{8}\.glb)", "\/assets\/\1\?far"/)
  })

  it('are created once when the plugin is there twice', async () => {
    const [expected] = await modelsIn(await (await fixture(files(BOTH))).build(separate))
    const { build } = await fixture(files(BOTH), [{}, { cacheDir: 'other' }])
    const found = await modelsIn(await build(separate))
    expect(found).toHaveLength(2)
    expect(found[0]!.data.equals(expected!.data)).toBe(true)
  })

  it('work in workers, with a decoder that works there', async () => {
    const code = `import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
      import far from './robot.glb?url&far'; self.start = () => new GLTFLoader().loadAsync(far)`
    const { build, messages } = await fixture(
      {
        ...files(`import far from './robot.glb?url&far'; import Viewer from './viewer.js?worker&inline'
          console.log(far, new Viewer())`),
        'viewer.js': code,
      },
      { mode: 'full' },
    )
    const found = await modelsIn(await build(separate))
    expect(found.map(({ extensions }) => extensions).toSorted()).toEqual([
      ['EXT_meshopt_compression', 'EXT_texture_webp'],
      ['EXT_meshopt_compression', 'KHR_texture_basisu'],
    ])
    expect(new Set(found.map(({ triangles }) => triangles)).size).toBe(1)
    expect(messages.join('\n')).toMatch(/2 copies for far away/)
  })

  it('are the original in dev', async () => {
    const { root } = await fixture(files(`${BOTH}\nexport { near, far }`))
    const server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      cacheDir: path.join(root, 'node_modules/.vite'),
      server: { middlewareMode: true, ws: false },
      plugins: [squeeze3D()],
    })
    try {
      const { near, far } = await server.ssrLoadModule('/main.js')
      expect(near).toBe('/robot.glb')
      expect(String(far).split('?')[0]).toBe('/robot.glb')
    } finally {
      await server.close()
    }
  })
})
