import { readFile, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { parseGlb, writeGlb } from '../src/container.ts'
import { createIo, drawModel, glb } from './drawing.ts'
import { measureModel } from '../src/tools.ts'
import { fixture, page, problems, project, type Files } from './helpers.ts'

let model: Buffer
let gltf: Files
const small = { size: 32, detail: 10 }

beforeAll(async () => {
  model = await glb(drawModel(small))
  const io = await createIo()
  const { json, resources } = await io.writeJSON(await drawModel(small), { basename: 'robot' })
  gltf = { ...resources, 'robot.gltf': JSON.stringify(json) }
})

const inFolder = (folder: string, files: Files): Files =>
  Object.fromEntries(Object.entries(files).map(([name, content]) => [`${folder}/${name}`, content]))
const isSqueezed = (file: Uint8Array): boolean =>
  parseGlb(file).json.extensionsUsed?.includes('EXT_texture_webp') ?? false

describe('models from scripts', () => {
  it.each([
    ['an import', `import url from './robot.glb?url'; console.log(url)`],
    ['a dynamic import', `import('./robot.glb?url').then(console.log)`],
    ['new URL()', `console.log(new URL('./robot.glb', import.meta.url).href)`],
    [
      'new URL() with a name',
      'const n = location.hash; console.log(new URL(`./${n}.glb`, import.meta.url).href)',
    ],
    [
      'import.meta.glob',
      `console.log(import.meta.glob('./*.glb', { query: '?url', import: 'default', eager: true }))`,
    ],
  ])('makes models smaller that are loaded with %s', async (_, code) => {
    const { build } = await fixture({ 'index.html': page(), 'main.js': code, 'robot.glb': model })
    const { files, read, text } = await build()
    const models = files.filter((name) => name.endsWith('.glb'))
    expect(models).toHaveLength(1)
    expect(models[0]).toMatch(/^assets\/robot-[\w-]+\.glb$/)
    const built = await read(models[0]!)
    expect(isSqueezed(built)).toBe(true)
    expect(built.length).toBeLessThan(model.length)
    const scripts = files.filter((name) => name.endsWith('.js'))
    const codes = await Promise.all(scripts.map((name) => text(name)))
    expect(codes.some((script) => script.includes(path.basename(models[0]!)))).toBe(true)
  })

  it('works in a folder with spaces, with TypeScript and with an alias', async () => {
    const { root, build } = await fixture({
      'index.html': page('/my game/main.ts'),
      'my game/main.ts': `import url from '@/robot one.glb?url'\nconst b: string = new URL('./robot two.glb', import.meta.url).href\nconsole.log(url, b)`,
      'my game/robot one.glb': model,
      'my game/robot two.glb': await glb(drawModel({ size: 16, detail: 9 })),
    })
    const { files, read } = await build({ resolve: { alias: { '@': path.join(root, 'my game') } } })
    const models = files.filter((name) => name.endsWith('.glb'))
    expect(models.map((name) => name.replace(/-[\w-]{8}\.glb/, '')).toSorted()).toEqual([
      'assets/robot-one',
      'assets/robot-two',
    ])
    for (const name of models) expect(isSqueezed(await read(name))).toBe(true)
  })

  it('turns a .gltf file into one .glb file', async () => {
    const { build } = await fixture({
      'index.html': page(),
      'main.js': `import url from './robot/robot.gltf?url'; console.log(url)`,
      ...inFolder('robot', gltf),
    })
    const { files, read } = await build()
    expect(files.filter((name) => /\.(?:glb|gltf|bin|png|webp)$/.test(name))).toHaveLength(1)
    const built = await read(/\.glb$/)
    expect(isSqueezed(built)).toBe(true)
    expect(await problems(built)).toEqual([])
  })

  it('leaves other imports alone', async () => {
    const { build, root } = await fixture({
      'index.html': page(),
      'main.js': `import text from './robot.gltf?raw'\nimport own from './robot.glb?own'\nconsole.log(text.length, own)`,
      'robot.glb': model,
      ...gltf,
    })
    const { files, text } = await build({
      plugins: [{ name: 'own', load: (id) => (id.endsWith('?own') ? 'export default 42' : undefined) }],
    })
    expect(files.some((name) => name.endsWith('.glb'))).toBe(false)
    expect(await text(/\.js$/)).toContain('42')
    expect(await readdir(path.join(root, 'node_modules')).catch(() => [])).toEqual([])
  })

  it('leaves models alone that Vite puts into the script', async () => {
    const files = {
      'index.html': page(),
      'main.js': `import url from './robot.glb?url'; console.log(url, new URL('./robot.glb', import.meta.url))`,
      'robot.glb': model,
    }
    const { build } = await fixture(files)
    const inlined = await build({ build: { assetsInlineLimit: 1e6 } })
    expect(inlined.files.some((name) => name.endsWith('.glb'))).toBe(false)
    expect(await inlined.text(/\.js$/)).toContain(model.subarray(0, 300).toString('base64'))
    const chosen = await build({ build: { assetsInlineLimit: (file) => !file.endsWith('.glb') } })
    expect(isSqueezed(await chosen.read(/\.glb$/))).toBe(true)
  })

  it('gives a server the same URLs as the browser', async () => {
    const { build } = await fixture({
      'index.html': page(),
      'main.js': `import url from './robot.glb?url'; console.log(url)`,
      'robot.glb': model,
    })
    const client = await build()
    const server = await build({ build: { ssr: 'main.js', outDir: 'server' } })
    const name = client.files.find((file) => file.endsWith('.glb'))!
    expect(await server.text('main.mjs')).toContain(name)
  })

  it('makes models smaller that a library contains', async () => {
    const files = { 'main.js': `import url from './robot.glb?url'; export { url }`, 'robot.glb': model }
    const { build } = await fixture(files)
    const { text } = await build({ build: { lib: { entry: 'main.js', formats: ['es'], fileName: 'lib' } } })
    const [, data] = /base64,([\w+/=]+)/.exec(await text('lib.mjs'))!
    expect(isSqueezed(Buffer.from(data!, 'base64'))).toBe(true)
  })
})

describe('avatars', () => {
  /** The same model as a file of a VRM app. */
  const avatar = (extension: string): Buffer => {
    const { json, data } = parseGlb(model)
    json.extensionsUsed = [...(json.extensionsUsed ?? []), extension]
    json.extensions = { [extension]: { specVersion: '1.0', humanoid: { humanBones: { hips: { node: 6 } } } } }
    return writeGlb(json, data!)
  }
  const files = (): Files => ({
    'robot.vrm': avatar('VRMC_vrm'),
    'wave.vrma': avatar('VRMC_vrm_animation'),
  })
  const vrm = /\.vrma?$/

  it.each([
    ['imports', `import a from './robot.vrm?url'\nimport b from './wave.vrma?url'\nconsole.log(a, b)`],
    [
      'new URL()',
      `console.log(new URL('./robot.vrm', import.meta.url).href, new URL('./wave.vrma', import.meta.url).href)`,
    ],
    [
      'import.meta.glob',
      `console.log(import.meta.glob('./*.{vrm,vrma}', { query: '?url', import: 'default', eager: true }))`,
    ],
  ])('makes .vrm and .vrma files smaller that are loaded with %s', async (_, code) => {
    const { build, messages } = await fixture({ 'index.html': page(), 'main.js': code, ...files() })
    const { files: names, read, text } = await build()
    const models = names.filter((name) => vrm.test(name)).toSorted()
    expect(models).toHaveLength(2)
    expect(models[0]).toMatch(/^assets\/robot-[\w-]+\.vrm$/)
    expect(models[1]).toMatch(/^assets\/wave-[\w-]+\.vrma$/)
    for (const name of models) {
      const built = await read(name)
      expect(await problems(built)).toEqual([])
      // Its textures alone do not save that much.
      expect(built.length).toBeLessThan(model.length * 0.8)
      expect(parseGlb(built).json.extensions).toMatchObject({
        [name.endsWith('a') ? 'VRMC_vrm_animation' : 'VRMC_vrm']: { humanoid: {} },
      })
      expect(await text(/\.js$/)).toContain(path.basename(name))
    }
    expect(messages.join('\n')).toMatch(/2 models/)
  })

  it('makes them smaller in public/', async () => {
    const { build } = await fixture({ 'index.html': page(), 'main.js': '', ...inFolder('public/a', files()) })
    const { files: names, read } = await build()
    expect(names.filter((name) => vrm.test(name)).toSorted()).toEqual(['a/robot.vrm', 'a/wave.vrma'])
    expect(isSqueezed(await read('a/robot.vrm'))).toBe(true)
  })

  it('compresses their triangles when it knows the engine', async () => {
    const { build } = await fixture(
      { 'index.html': page(), 'main.js': '', 'public/robot.vrm': avatar('VRMC_vrm') },
      { mode: 'small', engine: 'three' },
    )
    const { json } = parseGlb(await (await build()).read('robot.vrm'))
    expect(json.extensionsRequired).toContain('EXT_meshopt_compression')
  })

  it('warns and keeps an avatar that it cannot read', async () => {
    const secret = 'encrypted by an app'
    const { build, messages } = await fixture({
      'index.html': page(),
      'main.js': `import url from './b.vrm?url'; console.log(url)`,
      'public/a.vrm': secret,
      'b.vrm': `${secret}${' '.repeat(5000)}`,
    })
    const { read, text } = await build()
    expect(await text('a.vrm')).toBe(secret)
    expect((await read(/b-.*\.vrm$/)).length).toBe(secret.length + 5000)
    expect(messages.join('\n')).toContain('Cannot change the model public/a.vrm: this is not a GLB file.')
  })

  it('works twice in one config', async () => {
    const all = {
      'index.html': page(),
      'main.js': `import a from './robot.vrm?url'; console.log(a)`,
      ...files(),
    }
    const once = await (await fixture(all)).build()
    const twice = await (await fixture(all, [{}, { cacheDir: 'other' }])).build()
    expect(twice.files).toEqual(once.files)
    expect((await twice.read(/\.vrm$/)).equals(await once.read(/\.vrm$/))).toBe(true)
  })
})

describe('models in public/', () => {
  it('replaces a .glb file', async () => {
    const { build } = await fixture({ 'index.html': page(), 'main.js': '', 'public/models/robot.glb': model })
    const { files, read } = await build()
    expect(files.filter((name) => name.endsWith('.glb'))).toEqual(['models/robot.glb'])
    expect(isSqueezed(await read('models/robot.glb'))).toBe(true)
  })

  it('keeps the URL of a .gltf file', async () => {
    const { build } = await fixture({ 'index.html': page(), 'main.js': '', ...inFolder('public/a', gltf) })
    const { files, read, text } = await build()
    const json = JSON.parse(await text('a/robot.gltf')) as { buffers: { uri: string }[] }
    expect(json.buffers).toHaveLength(1)
    expect(files).toContain(`a/${json.buffers[0]!.uri}`)
    expect(json.buffers[0]!.uri).toMatch(/^robot-\w{8}\.bin$/)
    const resource = async (uri: string) => new Uint8Array(await read(`a/${uri}`))
    expect(await problems(await read('a/robot.gltf'), resource)).toEqual([])
  })

  it('does nothing when the folder is not copied', async () => {
    const { build } = await fixture({ 'index.html': page(), 'main.js': '', 'public/robot.glb': model })
    const { files } = await build({ build: { copyPublicDir: false } })
    expect(files.some((name) => name.endsWith('.glb'))).toBe(false)
  })
})

describe('options', () => {
  const files = (): Files => ({
    'index.html': page(),
    'main.js': '',
    'public/a.glb': model,
    'public/b.glb': model,
  })
  const extensions = async (file: Promise<Buffer>): Promise<string[]> =>
    parseGlb(await file).json.extensionsUsed ?? []

  it('only changes models that match', async () => {
    const { build } = await fixture(files(), { exclude: 'public/b.glb' })
    const { read } = await build()
    expect(isSqueezed(await read('a.glb'))).toBe(true)
    expect((await read('b.glb')).equals(model)).toBe(true)
  })

  it('uses other settings for some models', async () => {
    const { build } = await fixture(files(), {
      engine: 'three',
      textures: false,
      models: { '**/a.glb': { mode: 'full' }, '**/b.glb': { geometry: false, textures: 'avif' } },
    })
    const { read } = await build()
    expect(await extensions(read('a.glb'))).toEqual(
      expect.arrayContaining(['EXT_meshopt_compression', 'KHR_texture_basisu']),
    )
    // Data is smaller as lossless WebP.
    expect((await extensions(read('b.glb'))).toSorted()).toEqual(['EXT_texture_avif', 'EXT_texture_webp'])
  })

  it('does nothing with SQUEEZEKIT_3D_DISABLE', async () => {
    process.env['SQUEEZEKIT_3D_DISABLE'] = '1'
    try {
      const { build } = await fixture(files())
      expect((await (await build()).read('a.glb')).equals(model)).toBe(true)
    } finally {
      delete process.env['SQUEEZEKIT_3D_DISABLE']
    }
  })
})

describe('errors', () => {
  const files = { 'index.html': page(), 'main.js': '', 'public/broken.glb': 'this is not a model at all' }

  it('stops with the name of the model', async () => {
    const { build } = await fixture(files)
    await expect(build()).rejects.toThrow(
      /Cannot change the model public\/broken\.glb: this is not a GLB file\./,
    )
  })

  it('warns and keeps the file with onError: warn', async () => {
    const { build, messages } = await fixture(files, { onError: 'warn' })
    expect(await (await build()).text('broken.glb')).toBe('this is not a model at all')
    expect(messages.join('\n')).toContain('Cannot change the model public/broken.glb')
  })

  it.each([
    [
      '{}',
      { mode: 'full' },
      /package\.json has no engine[\s\S]*"three", "babylon", "playcanvas", "pixi3d" or "model-viewer"/,
    ],
    ['{"dependencies":{"playcanvas":"2"}}', { textures: 'avif' }, /PlayCanvas cannot show AVIF/],
  ] as const)('explains engine problems (%s, %j)', async (json, options, message) => {
    const { build } = await fixture({ ...files, 'public/broken.glb': model, 'package.json': json }, options)
    await expect(build()).rejects.toThrow(message)
  })

  it('needs no engine without models', async () => {
    const { build } = await fixture({ 'index.html': page(), 'main.js': 'console.log(1)' }, { mode: 'full' })
    expect((await build()).files).toContain('index.html')
  })
})

describe('mode: small', () => {
  const files = { 'index.html': page(), 'main.js': '' }

  it.each([
    ['uses Meshopt with an engine that it knows', '{"dependencies":{"three":"0"}}', true],
    ['is the same as safe without one', '{}', false],
  ])('%s', async (_, json, meshopt) => {
    const all = { ...files, 'package.json': json, 'public/robot.glb': model }
    const { build } = await fixture(all, { mode: 'small' })
    const built = await (await build()).read('robot.glb')
    expect(isSqueezed(built)).toBe(true)
    const { extensionsUsed } = parseGlb(built).json
    expect(extensionsUsed!.includes('EXT_meshopt_compression')).toBe(meshopt)
    expect(await problems(built)).toEqual([])
  })
})

it('measures models in the output', async () => {
  const root = await project({ 'a.glb': model, ...inFolder('b', gltf) })
  const [a, b] = await Promise.all(
    ['a.glb', 'b/robot.gltf'].map((name) => measureModel(path.join(root, name))),
  )
  expect(a).toEqual(b)
  expect(a!.drawCalls).toBe(7)
  // Five textures with 32 x 32 pixels, four bytes for each, and a third for smaller versions.
  expect(a!.memory).toBeGreaterThan(5 * 32 * 32 * 4 * (4 / 3))
})

describe('builds', () => {
  const files = (): Files => ({
    'index.html': page(),
    'main.js': `import url from './robot.glb?url'; console.log(url)`,
    'robot.glb': model,
    'public/other.glb': model,
  })

  it('uses the cache, and prints what happened', async () => {
    const { build, messages, root } = await fixture(files())
    const first = await build()
    expect(messages.join('\n')).toMatch(
      /2 models, [\d.]+ kB -> [\d.]+ kB \(-\d+%\), graphics memory [\d.]+ kB -> [\d.]+ kB, 2 created, 0 from cache/,
    )
    messages.length = 0
    const second = await build()
    expect(messages.join('\n')).toMatch(/0 created, 2 from cache/)
    expect(second.files).toEqual(first.files)
    const cache = path.join(root, 'node_modules/.cache/squeezekit/3d')
    expect((await readdir(cache, { recursive: true })).filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('prints details with report: verbose', async () => {
    const { build, messages } = await fixture(
      { ...files(), 'public/big.glb': await glb(drawModel({ size: 64 })) },
      {
        report: 'verbose',
        maxSize: 32,
      },
    )
    await build()
    const text = messages.join('\n')
    expect(text).toMatch(/robot\.glb {2}[\d.]+ kB -> [\d.]+ kB, memory .+, \d+ triangles, 7 draw calls/)
    expect(text).toMatch(/public\/big\.glb {2}.+\n {4}5 of its textures had up to 64 pixels and now 32\./)
  })

  it('works twice in one config', async () => {
    const { build, messages, root } = await fixture(files(), [
      { report: 'verbose' },
      { cacheDir: 'other', report: 'verbose' },
    ])
    const { files: names, read } = await build()
    expect(names.filter((name) => name.endsWith('.glb'))).toHaveLength(2)
    expect(isSqueezed(await read(/robot-.+\.glb$/))).toBe(true)
    expect(messages.join('\n')).not.toContain('node_modules/.cache')
    expect(messages.join('\n')).not.toContain('other/')
    expect(root).toBeTruthy()
  })

  it('does not change a model in dev', async () => {
    const { default: squeeze3D } = await import('../src/index.ts')
    for (const plugin of squeeze3D()) expect(plugin.apply).toBe('build')
  })

  it('builds again when a model changes', async () => {
    const { build, root } = await fixture(files())
    const before = await build()
    await writeFile(path.join(root, 'robot.glb'), await glb(drawModel({ size: 16, detail: 6 })))
    const after = await build()
    const name = (names: string[]): string => names.find((file) => file.startsWith('assets/robot-'))!
    expect(name(after.files)).not.toBe(name(before.files))
    expect((await readFile(path.join(root, 'public/other.glb'))).equals(model)).toBe(true)
  })
})
