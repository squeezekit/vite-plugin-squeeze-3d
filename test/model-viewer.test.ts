import path from 'node:path'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { parseGlb } from '../src/container.ts'
import type { ModelOptions } from '../src/index.ts'
import { createIo, drawModel, glb } from './drawing.ts'
import { fixture, page, type Files } from './helpers.ts'

let model: Buffer
let gltf: Files

beforeAll(async () => {
  model = await glb(drawModel({ size: 32, detail: 10 }))
  const io = await createIo()
  const { json, resources } = await io.writeJSON(await drawModel({ size: 32, detail: 11 }), {
    basename: 'car',
  })
  gltf = { ...resources, 'car.gltf': JSON.stringify(json) }
})

const html = (body: string): string => page().replace('<body>', `<body>${body}`)

describe('HTML', () => {
  it('gets smaller models', async () => {
    const { build } = await fixture({
      'index.html': html(
        '<model-viewer src="./robot.glb" alt="A robot" poster="robot.webp"></model-viewer><model-viewer src="car.gltf"></model-viewer>',
      ),
      'main.js': '',
      'robot.glb': model,
      ...gltf,
    })
    for (const base of ['/', './', '/shop/', 'https://cdn.example.com/x/']) {
      const { files, read, text } = await build({ base })
      const written = await text('index.html')
      expect(written).toMatch(
        /<model-viewer src="[^"]+\/robot-[\w-]{8}\.glb" alt="A robot" poster="robot\.webp">/,
      )
      for (const name of ['robot', 'car']) {
        const file = files.find((one) => path.basename(one).startsWith(`${name}-`))!
        expect(written).toContain(`src="${base}${file}"`)
        expect(parseGlb(await read(file)).json.extensionsUsed).toContain('EXT_texture_webp')
      }
    }
  })

  it.each([
    'https://example.com/a.glb',
    '/later/from-the-server.glb',
    'missing.glb',
    '/robot.glb',
    '{{ model.url }}',
  ])('keeps %s', async (src) => {
    const { build } = await fixture({
      'index.html': html(`<model-viewer src="${src}"></model-viewer>`),
      'main.js': '',
      'public/robot.glb': model,
    })
    const { text, files, read } = await build()
    expect(await text('index.html')).toContain(`<model-viewer src="${src}"></model-viewer>`)
    expect(files.filter((name) => name.endsWith('.glb'))).toEqual(['robot.glb'])
    expect((await read('robot.glb')).length).toBeLessThan(model.length)
  })

  it('works when the plugin is used twice, and with settings of the user', async () => {
    const files = {
      'index.html': html('<model-viewer src="robot.glb"></model-viewer>'),
      'main.js': '',
      'robot.glb': model,
    }
    const { build } = await fixture(files, [{}, {}])
    const once = await build()
    expect(once.files.filter((name) => name.endsWith('.glb'))).toHaveLength(1)
    const own = await build({
      html: { additionalAssetSources: { 'model-viewer': { srcAttributes: ['src'] } } },
    })
    expect(await own.text('index.html')).toBe(await once.text('index.html'))
  })
})

/** Only what the plugin uses of the real package, which needs another version of three.js. */
const element = `class ModelViewerElement {}\nexport { ModelViewerElement }\nwindow.element = ModelViewerElement`
const installed = (file: string): Files => ({
  'package.json': JSON.stringify({ dependencies: { '@google/model-viewer': '*' } }),
  'node_modules/@google/model-viewer/package.json': JSON.stringify({
    name: '@google/model-viewer',
    version: '4.4.0',
    type: 'module',
    main: 'dist/model-viewer.min.js',
    module: 'lib/model-viewer.js',
  }),
  [`node_modules/@google/model-viewer/${file}`]: element,
})

describe('decoders', () => {
  const built = async (
    options: ModelOptions,
    file = 'lib/model-viewer.js',
    id = '@google/model-viewer',
    base = '/',
  ) => {
    const { build } = await fixture(
      { 'index.html': page(), 'main.js': `import '${id}'`, ...installed(file) },
      options,
    )
    const { files, text } = await build({ base, build: { minify: false, assetsInlineLimit: 0 } })
    return { files, code: await text(/index-.+\.js$/) }
  }

  it.each([
    ['lib/model-viewer.js', '@google/model-viewer'],
    ['dist/model-viewer.min.js', '@google/model-viewer/dist/model-viewer.min.js'],
    ['dist/model-viewer-module.js', '@google/model-viewer/dist/model-viewer-module.js'],
  ])('come from the build with %s', async (file, id) => {
    const { files, code } = await built({ mode: 'full' }, file, id)
    expect(code).toMatch(/ModelViewerElement\.meshoptDecoderLocation = /)
    expect(code).toMatch(
      /ModelViewerElement\.ktx2TranscoderLocation = own\.ktx2TranscoderLocation \?\? new URL\("\.", new URL\(/,
    )
    const basis = files.filter((name) => /basis_transcoder/.test(name)).toSorted()
    expect(basis).toEqual([
      expect.stringMatching(/^assets\/basis-[\da-f]{8}\/basis_transcoder\.js$/),
      expect.stringMatching(/^assets\/basis-[\da-f]{8}\/basis_transcoder\.wasm$/),
    ])
    expect(code).toContain(basis[0])
  })

  it('are only added when models need them', async () => {
    const small = await built({ mode: 'small' })
    expect(small.code).toContain('meshoptDecoderLocation')
    expect(small.code).not.toContain('ktx2TranscoderLocation')
    const safe = await built({})
    expect(safe.files.filter((name) => /meshopt|basis/.test(name))).toEqual([])
  })
})
