import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import squeezeImages from '@squeezekit/vite-plugin-squeeze-images'
import { build as viteBuild, type Rolldown } from 'vite'
import { beforeAll, describe, expect, it } from 'vite-plus/test'
import { parseGlb } from '../src/container.ts'
import squeeze3D, { type ModelOptions } from '../src/index.ts'
import { TEXTURES, createIo, draw, drawModel, glb } from './drawing.ts'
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
    const written = await once.text('index.html')
    expect(once.files.filter((name) => name.endsWith('.glb'))).toHaveLength(1)
    const own = await build({
      html: { additionalAssetSources: { 'model-viewer': { srcAttributes: ['src'] } } },
    })
    expect(await own.text('index.html')).toBe(written)
  })
})

describe('other files', () => {
  // Small enough for a `data:` URL, which `<model-viewer>` would not open as HDR.
  const light = {
    'poster.png': Buffer.alloc(300, 1),
    'light/room.hdr': Buffer.alloc(300, 2),
    'light/sky.exr': Buffer.alloc(300, 3),
  }
  const attributes = 'poster="./poster.png" environment-image="light/room.hdr" skybox-image="/light/sky.exr"'
  /** The names in the output without folders and hashes. */
  const names = (files: string[]): string[] =>
    files
      .filter((name) => /^assets\/.+\.(?!js$)\w+$/.test(name))
      .map((name) => path.basename(name).replace(/-[\w-]{8}\./, '.'))
      .toSorted()

  it('are copied as they are when they cannot get smaller', async () => {
    const { build } = await fixture({
      'index.html': html(`<model-viewer src="robot.glb" ${attributes}></model-viewer>`),
      'main.js': '',
      'robot.glb': model,
      ...light,
    })
    for (const base of ['/', './', '/shop/', 'https://cdn.example.com/x/']) {
      const { files, read, text } = await build({ base })
      expect(names(files)).toEqual(['poster.png', 'robot.glb', 'room.hdr', 'sky.exr'])
      const written = await text('index.html')
      for (const [attribute, name, content] of [
        ['poster', 'poster.png', light['poster.png']],
        ['environment-image', 'room.hdr', light['light/room.hdr']],
        ['skybox-image', 'sky.exr', light['light/sky.exr']],
      ] as const) {
        const { name: stem, ext } = path.parse(name)
        const file = files.find((one) => one.startsWith(`assets/${stem}-`) && one.endsWith(ext))!
        expect(written).toContain(` ${attribute}="${base}${file}"`)
        expect(await read(file)).toEqual(content)
      }
    }
  })

  it('work without a local model, and in other folders', async () => {
    const { build } = await fixture({
      'pages/index.html': html(
        '<model-viewer src="https://example.com/a.glb" poster="../poster.png"></model-viewer><model-viewer skybox-image="sky.jpg"></model-viewer>',
      ),
      'pages/sky.jpg': 'sky',
      'main.js': '',
      ...light,
    })
    const { files, text } = await build({ build: { rolldownOptions: { input: 'pages/index.html' } } })
    expect(names(files)).toEqual(['poster.png', 'sky.jpg'])
    expect(await text('pages/index.html')).toMatch(
      /<model-viewer src="https:\/\/example\.com\/a\.glb" poster="\/assets\/poster-[\w-]{8}\.png"><\/model-viewer><model-viewer skybox-image="\/assets\/sky-[\w-]{8}\.jpg">/,
    )
  })

  it('stay when they are something else', async () => {
    const kept = [
      'environment-image="neutral" skybox-image="legacy"',
      'environment-image="legacy" skybox-image="null"',
      'poster="data:image/gif;base64,R0lGODlhAQABAAAAACw=" environment-image="" skybox-image',
      'poster="https://example.com/a.png" environment-image="//example.com/a.hdr"',
      'poster="/public.png" environment-image="/public.hdr"',
    ]
    const { build, messages } = await fixture(
      {
        'index.html': html(kept.map((one) => `<model-viewer ${one}></model-viewer>`).join('')),
        'main.js': '',
        'public/public.png': 'png',
        'public/public.hdr': 'hdr',
        // A folder with the name of a word must not get in the way.
        'neutral/a.hdr': 'hdr',
      },
      { report: 'verbose' },
    )
    const { files, text } = await build({ base: '/shop/' })
    const written = await text('index.html')
    for (const one of kept) expect(written).toContain(`<model-viewer ${one}></model-viewer>`)
    expect(names(files)).toEqual([])
    expect(messages.join('\n')).not.toContain('skipped index.html')
  })

  it('are in the report when they are missing', async () => {
    const element = '<model-viewer poster="missing.png" environment-image="/missing.hdr"></model-viewer>'
    const { build, messages } = await fixture(
      { 'index.html': html(element), 'main.js': '' },
      { report: 'verbose' },
    )
    expect(await (await build()).text('index.html')).toContain(element)
    expect(messages.join('\n')).toContain('skipped index.html:1 missing.png: file not found')
    expect(messages.join('\n')).toContain('skipped index.html:1 /missing.hdr: file not found')
  })

  it('stay with vite-ignore', async () => {
    const { build } = await fixture({
      'index.html': html(`<model-viewer src="robot.glb" ${attributes} vite-ignore></model-viewer>`),
      'main.js': '',
      'robot.glb': model,
      ...light,
    })
    const { files, text } = await build()
    expect(await text('index.html')).toContain(`src="robot.glb" ${attributes}`)
    expect(names(files)).toEqual([])
  })

  it('do not depend on include and exclude', async () => {
    const { build } = await fixture(
      {
        'index.html': html(`<model-viewer src="robot.glb" ${attributes}></model-viewer>`),
        'main.js': '',
        'robot.glb': model,
        ...light,
      },
      { include: '**/*.gltf', exclude: '**' },
    )
    const { files, read } = await build()
    expect(names(files)).toEqual(['poster.png', 'robot.glb', 'room.hdr', 'sky.exr'])
    expect(await read(/robot-.+\.glb$/)).toEqual(model)
  })

  it('work when the plugin is used twice, and with settings of the user', async () => {
    const files = {
      'index.html': html(
        `<model-viewer src="robot.glb" ${attributes} data-lut="lut.png" data-other="lut.png"></model-viewer>`,
      ),
      'main.js': '',
      'robot.glb': model,
      'lut.png': Buffer.alloc(5000, 4),
      ...light,
    }
    const { build } = await fixture(files, [{}, {}])
    const once = await build()
    expect(names(once.files)).toEqual(['poster.png', 'robot.glb', 'room.hdr', 'sky.exr'])
    const written = await once.text('index.html')
    expect(written).toContain('data-lut="lut.png"')

    const source = {
      srcAttributes: ['src', 'data-lut', 'data-other'],
      filter: ({ key }: { key: string }) => key === 'data-lut',
    }
    const own = await build({ html: { additionalAssetSources: { 'model-viewer': source } } })
    expect(names(own.files)).toEqual(['lut.png', ...names(once.files)])
    const changed = await own.text('index.html')
    expect(changed).toContain('data-lut="/assets/lut-')
    expect(changed.replace(/\/assets\/lut-[\w-]{8}/, 'lut')).toBe(written)
  })

  it('are not changed by the plugin for images', async () => {
    const photo = Buffer.from(await draw(160, TEXTURES.color))
    const { build } = await fixture(
      {
        'index.html': html('<img src="photo.png" alt=""><model-viewer poster="photo.png"></model-viewer>'),
        'main.js': '',
        'photo.png': photo,
      },
      {},
      // With `app`, it removes originals that nothing uses.
      [squeezeImages({ app: true })],
    )
    const { files, read, text } = await build()
    const [poster, ...others] = files.filter((name) => name.endsWith('.png'))
    expect(others).toEqual([])
    expect(await text('index.html')).toContain(`<model-viewer poster="/${poster}"></model-viewer>`)
    expect(await text('index.html')).not.toMatch(/<img[^>]+\.png/)
    expect(await read(poster!)).toEqual(photo)
  })

  it('start a new build in watch mode', async () => {
    const { root } = await fixture({
      'index.html': html(`<model-viewer ${attributes}></model-viewer>`),
      'main.js': '',
      ...light,
    })
    const watcher = (await viteBuild({
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [squeeze3D()],
      build: { watch: {} },
    })) as Rolldown.RolldownWatcher
    const built = (): Promise<void> =>
      new Promise((resolve, reject) => {
        // A listener that is added during an event can still get that event.
        let started = false
        watcher.on('event', (event) => {
          if (event.code === 'START') started = true
          if (event.code === 'END' && started) resolve()
          if (event.code === 'ERROR') reject(event.error)
        })
      })
    const page = (): Promise<string> => readFile(path.join(root, 'dist/index.html'), 'utf8')
    try {
      await built()
      let before = await page()
      for (const name of Object.keys(light)) {
        const again = built()
        await writeFile(path.join(root, name), `new ${name}`)
        await again
        const after = await page()
        expect([name, after]).not.toEqual([name, before])
        before = after
      }
    } finally {
      await watcher.close()
    }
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
