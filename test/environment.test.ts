import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { ReadExrDataAsync } from '@babylonjs/core/Materials/Textures/Loaders/exrTextureLoader.js'
import { RGBE_ReadHeader, RGBE_ReadPixels } from '@babylonjs/core/Misc/HighDynamicRange/hdr.js'
import squeezeImages from '@squeezekit/vite-plugin-squeeze-images'
import { FloatType } from 'three'
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import { describe, expect, it } from 'vite-plus/test'
import { squeezeEnvironment, type EnvironmentFormat, type EnvironmentJob } from '../src/environment.ts'
import type { ModelOptions } from '../src/index.ts'
import { TEXTURES, draw, drawModel, glb } from './drawing.ts'
import { fixture, page, type Files } from './helpers.ts'
import { channelsOf, sky, writeExrLike, writeHdr, type ExrChannels, type ExrSettings } from './light.ts'

/** Without the rest of a larger buffer, because loaders read all of it. */
const plain = (file: Uint8Array): ArrayBuffer => new Uint8Array(file).buffer

interface Picture {
  width: number
  height: number
  data: ArrayLike<number>
}

/** What three.js gets, with all 32 bits. */
function inThree(file: Uint8Array, format: EnvironmentFormat): Picture {
  const loader = format === 'hdr' ? new HDRLoader() : new EXRLoader()
  const { width, height, data } = loader.setDataType(FloatType).parse(plain(file))
  return { width, height, data }
}

async function inBabylon(file: Uint8Array, format: EnvironmentFormat): Promise<Picture> {
  if (format === 'exr') {
    const { width, height, data } = await ReadExrDataAsync(plain(file))
    return { width, height, data: data! }
  }
  const bytes = new Uint8Array(file)
  const info = RGBE_ReadHeader(bytes)
  return { width: info.width, height: info.height, data: RGBE_ReadPixels(bytes, info) }
}

/** Compares without `toEqual`, which needs seconds for this many numbers. */
function expectSame(actual: Picture, expected: Picture): void {
  expect([actual.width, actual.height, actual.data.length]).toEqual([
    expected.width,
    expected.height,
    expected.data.length,
  ])
  const wrong = Array.from(expected.data).findIndex((value, i) => !Object.is(actual.data[i], value))
  expect(wrong).toBe(-1)
}

const run = (
  file: Uint8Array,
  format: EnvironmentFormat,
  { zip = true, cut = false, ...settings }: Partial<EnvironmentJob & EnvironmentJob['settings']> = {},
) => squeezeEnvironment({ file, format, settings: { maxSize: false, lossy: false, ...settings }, zip, cut })

function squeezed(...parameters: Parameters<typeof run>) {
  const result = run(...parameters)
  if ('kept' in result) throw new Error(result.kept)
  return result
}

const COMPRESSIONS = ['none', 'RLE', 'ZIPS', 'ZIP', 'PIZ', 'PXR24', 'B44', 'B44A', 'DWAA', 'DWAB']
/** The compression in the header of an `.exr` file. */
const compressionOf = (file: Uint8Array): string => {
  const name = 'compression\0compression\0'
  return COMPRESSIONS[file[Buffer.from(file).indexOf(name) + name.length + 4]!]!
}

const light = sky(128)
const count = light.width * light.height
const half = channelsOf(light, Float16Array)
const float = channelsOf(light, Float32Array)
const exr = (channels: ExrChannels = half, settings?: ExrSettings): Buffer =>
  writeExrLike(light, channels, settings)
/** Numbers of half floats that are stored with 32 bits. */
const wide = Object.fromEntries(Object.entries(half).map(([name, data]) => [name, new Float32Array(data)]))

describe('.hdr files', () => {
  it('get smaller without a loss', async () => {
    const file = writeHdr(light, { flat: true })
    const { data, before, after, notes } = squeezed(file, 'hdr')
    expect(data.length).toBeLessThan(file.length * 0.85)
    expect([before, after]).toEqual([
      { width: 128, height: 64, bytes: file.length },
      { width: 128, height: 64, bytes: data.length },
    ])
    expect(notes).toEqual([])
    expectSame(inThree(data, 'hdr'), inThree(file, 'hdr'))
    expectSame(await inBabylon(data, 'hdr'), await inBabylon(file, 'hdr'))
  })

  it('keep what else is in the header', () => {
    const header = '#?RADIANCE\n# Made by hand\nEXPOSURE=2.0\nFORMAT=32-bit_rle_rgbe\n'
    const { data } = squeezed(writeHdr(light, { flat: true, header }), 'hdr')
    expect(Buffer.from(data).toString('latin1', 0, header.length)).toBe(header)
  })

  it('stay when a new file saves almost nothing', () => {
    expect(run(writeHdr(light), 'hdr')).toEqual({
      kept: 'it cannot get much smaller without a loss. "environments" has settings that change more',
    })
  })

  it('change by one step at most with `lossy`', () => {
    const file = writeHdr(light)
    const { data } = squeezed(file, 'hdr', { lossy: true })
    const lossless = squeezed(writeHdr(light, { flat: true }), 'hdr').data
    expect(data.length).toBeLessThan(lossless.length * 0.96)
    const [old, now] = [inThree(file, 'hdr').data, inThree(data, 'hdr').data]
    let [changed, largest] = [0, 0]
    for (let i = 0; i < old.length; i += 4) {
      // The brightest color of a pixel uses at least 128 of 255 steps.
      const step = Math.max(old[i]!, old[i + 1]!, old[i + 2]!) / 128
      for (let channel = 0; channel < 3; channel++) {
        const difference = Math.abs(old[i + channel]! - now[i + channel]!)
        if (difference > 0) changed++
        largest = Math.max(largest, difference / step)
      }
    }
    expect(changed).toBeGreaterThan(count / 10)
    expect(largest).toBeLessThanOrEqual(1.0001)
  })
})

describe('.exr files', () => {
  it.each<[string, ExrSettings]>([
    ['no compression', { compression: 'none' }],
    ['RLE', { compression: 'RLE' }],
    ['tiles and smaller copies', { compression: 'ZIP', tile: 32 }],
    ['a picture that starts somewhere else', { compression: 'none', left: -7, top: 100 }],
  ])('get smaller without a loss from %s', async (_, settings) => {
    const file = exr(half, settings)
    for (const zip of [true, false]) {
      const { data } = squeezed(file, 'exr', { zip })
      expect(data.length).toBeLessThan(file.length * 0.85)
      expectSame(inThree(data, 'exr'), inThree(file, 'exr'))
    }
  })

  it('only use ZIP when that needs nothing new', async () => {
    // Babylon.js loads a script from its CDN for ZIP, and there is no such script in this test.
    const { data } = squeezed(exr(half, { compression: 'RLE' }), 'exr', { zip: false })
    expect(compressionOf(data)).toBe('PIZ')
    expectSame(await inBabylon(data, 'exr'), await inBabylon(exr(half, { compression: 'none' }), 'exr'))

    // Gray without noise is much smaller with ZIP.
    const gray = new Float16Array(count).map((_, i) => ((i >> 9) % 5) / 8)
    const simple = { R: gray, G: gray, B: gray }
    const compressions = (['none', 'ZIPS'] as const).flatMap((compression) =>
      [true, false].map((zip) => compressionOf(squeezed(exr(simple, { compression }), 'exr', { zip }).data)),
    )
    expect(compressions).toEqual(['ZIP', 'PIZ', 'ZIP', 'ZIP'])
  })

  it('store half floats with 16 bits, and keep all other numbers', () => {
    const file = exr(wide, { compression: 'none' })
    const { data } = squeezed(file, 'exr')
    expect(data).toEqual(squeezed(exr(half, { compression: 'none' }), 'exr').data)
    expectSame(inThree(data, 'exr'), inThree(file, 'exr'))

    const exact = exr(float, { compression: 'none', tile: 32 })
    expectSame(inThree(squeezed(exact, 'exr').data, 'exr'), inThree(exact, 'exr'))
  })

  it('do not use PIZ for exact numbers of 32 bits, because it opens slowly', () => {
    const file = exr(float, { compression: 'none', tile: 32 })
    expect(compressionOf(squeezed(file, 'exr').data)).toBe('ZIP')
    expect(run(file, 'exr', { zip: false })).toEqual({
      kept: expect.stringContaining('"environments" has settings that change more'),
    })
    expect(compressionOf(squeezed(file, 'exr', { zip: false, lossy: true }).data)).toBe('PIZ')
    // Small files open fast, also with a sun that is too bright for half floats.
    const hot = exr({ ...float, R: float.R!.map((value) => value * 1e6) }, { compression: 'none' })
    expect(squeezed(hot, 'exr', { zip: false, maxSize: 64 }).after.width).toBe(64)
  })

  it('keep infinite numbers, and numbers that are none', () => {
    const special = [Infinity, -Infinity, NaN, -0, -3, 65_504, 6e-8]
    // The first row of the file is the last one in three.js.
    const first = (file: Uint8Array): number[] =>
      special.map((_, i) => inThree(file, 'exr').data[(count - light.width + i) * 4]!)
    for (const from of [half, wide, float]) {
      const file = exr(
        { ...from, R: from.R!.map((value, i) => special[i] ?? value) },
        { compression: 'none', tile: 32 },
      )
      expect(first(squeezed(file, 'exr').data)).toEqual(first(file))
      const lossy = first(squeezed(file, 'exr', { lossy: true }).data)
      expect(lossy.slice(0, 5)).toEqual(special.slice(0, 5))
      // As a half float, rounding up would make it infinite.
      expect(lossy[5]).toBe(from === half ? 65_280 : 65_536)
    }
  })

  it('lose transparency only when there is none', () => {
    const opaque = new Float16Array(count).fill(1)
    const file = exr({ ...half, A: opaque }, { compression: 'none' })
    const { data, notes } = squeezed(file, 'exr')
    expect(data).toEqual(squeezed(exr(half, { compression: 'none' }), 'exr').data)
    expect(notes).toEqual([])
    expectSame(inThree(data, 'exr'), inThree(file, 'exr'))

    const clear = exr({ ...half, A: opaque.map((_, i) => (i % 3) / 2.7) }, { compression: 'none' })
    const alphas = ({ data }: Picture): number[] => Array.from(data).filter((_, i) => i % 4 === 3)
    expectSame(inThree(squeezed(clear, 'exr').data, 'exr'), inThree(clear, 'exr'))
    // Rounding would make edges visible.
    expect(alphas(inThree(squeezed(clear, 'exr', { lossy: true }).data, 'exr'))).toEqual(
      alphas(inThree(clear, 'exr')),
    )
  })

  it('lose channels that engines do not show, with a note', () => {
    const file = exr({ ...half, 'depth.Z': float.R!, N: half.G!, a: half.G!, b: half.G!, c: half.G! })
    const { data, notes } = squeezed(file, 'exr')
    expect(notes).toEqual(['Channels that engines do not show were removed: N, a, b, c and 1 more.'])
    expectSame(inThree(data, 'exr'), inThree(exr(), 'exr'))
  })

  it('keep what else is in the header', () => {
    const [name, value] = ['a name that is longer than the 31 letters of old files', Buffer.from('Enes')]
    const { data } = squeezed(
      exr(half, { compression: 'none', attributes: [[name, 'string', value]] }),
      'exr',
    )
    expect(
      Buffer.from(data).includes(Buffer.concat([Buffer.from(`${name}\0string\0\x04\0\0\0`), value])),
    ).toBe(true)
    // The flag for long names.
    expect(data[5]).toBe(4)
  })

  it('are as exact as a .hdr file with `lossy`', () => {
    for (const from of [half, float]) {
      const file = exr(from)
      const { data } = squeezed(file, 'exr', { lossy: true })
      expect(data.length).toBeLessThan(file.length * 0.8)
      const [old, now] = [inThree(file, 'exr').data, inThree(data, 'exr').data]
      const largest = Array.from(old).reduce(
        (most, value, i) => Math.max(most, Math.abs(now[i]! / value - 1)),
        0,
      )
      expect(largest).toBeGreaterThan(0)
      expect(largest).toBeLessThanOrEqual(1 / 256 + 1 / 2048)
    }
  })
})

describe('`maxSize`', () => {
  const average = ({ data }: Picture): number =>
    Array.from(data).reduce((sum, value, i) => (i % 4 === 3 ? sum : sum + value), 0) / data.length

  it.each([
    ['hdr', writeHdr(light)],
    ['exr', exr(float)],
  ] as const)('keeps the light of an .%s file', (format, file) => {
    for (const [maxSize, height] of [
      [64, 32],
      [50, 25],
    ] as const) {
      const { data, after } = squeezed(file, format, { maxSize })
      expect(after).toEqual({ width: maxSize, height, bytes: data.length })
      const small = inThree(data, format)
      expect([small.width, small.height]).toEqual([maxSize, height])
      // The sun gives most of the light, and only covers some pixels.
      expect(average(small) / average(inThree(file, format))).toBeCloseTo(1, 2)
    }
    expect(data(format, file, 128)).toEqual(data(format, file, false))
  })
  const data = (format: EnvironmentFormat, file: Uint8Array, maxSize: number | false) =>
    run(file, format, { maxSize, lossy: true })

  it('cuts off the sun first when the engine does it too', () => {
    const hot = sky(128, 1e6)
    const seen = (value: number): number => Math.min(value, 65_504)
    const visible = (file: Uint8Array, format: EnvironmentFormat): number => {
      const { data, ...size } = inThree(file, format)
      return average({ ...size, data: Array.from(data, seen) })
    }
    for (const [format, file] of [
      ['hdr', writeHdr(hot)],
      ['exr', writeExrLike(hot, channelsOf(hot, Float32Array))],
    ] as const) {
      const [real, cut] = [false, true].map((one) => squeezed(file, format, { maxSize: 32, cut: one }).data)
      expect(average(inThree(real!, format)) / average(inThree(file, format))).toBeCloseTo(1, 1)
      expect(visible(cut!, format) / visible(file, format)).toBeCloseTo(1, 1)
      expect(visible(real!, format) / visible(file, format)).toBeGreaterThan(1.5)
    }
  })

  it('does not spread numbers that are none', () => {
    const bad = exr({
      ...half,
      R: half.R!.map((value, i) => (i === 500 ? NaN : i === 900 ? Infinity : value)),
    })
    const { data } = squeezed(bad, 'exr', { maxSize: 64 })
    expect(Array.from(inThree(data, 'exr').data).every(Number.isFinite)).toBe(true)
  })
})

describe('files that the plugin cannot read', () => {
  const changed = (file: Buffer, change: (copy: Buffer) => void): Buffer => {
    const copy = Buffer.from(file)
    change(copy)
    return copy
  }
  const replaced = (file: Buffer, from: string, to: string): Buffer =>
    Buffer.from(file.toString('latin1').replace(from, to), 'latin1')
  const compression = (file: Buffer): number => file.indexOf('compression\0compression\0') + 28
  const hdr = writeHdr(light)

  it.each<[string, EnvironmentFormat, Buffer]>([
    ['it is not a Radiance file', 'hdr', Buffer.from('ENVI\nsamples = 3')],
    ['its colors are not stored as RGBE', 'hdr', replaced(hdr, 'rle_rgbe', 'rle_xyze')],
    ['its rows do not go from top to bottom', 'hdr', replaced(hdr, '-Y 64', '+Y 64')],
    ['its data is broken', 'hdr', hdr.subarray(0, -100)],
    ['its data is broken', 'hdr', replaced(hdr, '-Y 64 +X 128', '-Y 99999999 +X 128')],
    ['it is not an OpenEXR file', 'exr', Buffer.from('nothing')],
    ['it has several parts', 'exr', changed(exr(), (copy) => void (copy[5] = 16))],
    ['it has several values for each pixel', 'exr', changed(exr(), (copy) => void (copy[5] = 8))],
    ['its compression is DWAA', 'exr', changed(exr(), (copy) => void (copy[compression(copy)] = 8))],
    ['its data is broken', 'exr', exr().subarray(0, -100)],
    // Two channels with the same name.
    ['its data is broken', 'exr', replaced(exr(), 'G\0', 'B\0')],
    ['its channels have types that engines do not read', 'exr', exr({ ...half, G: float.G! })],
    ['it has no channels that engines show', 'exr', exr({ Z: half.R! })],
  ])('stay, because %s (.%s)', (reason, format, file) => {
    expect(run(file, format)).toEqual({ kept: expect.stringContaining(reason), unreadable: true })
  })
})

describe('in a build', () => {
  const flat = writeHdr(light, { flat: true })
  const big = exr(half, { compression: 'none' })
  /** Vite writes files with the same content only once. */
  const other = exr({ ...half, R: half.B! }, { compression: 'none' })
  const names = (files: string[]): string[] =>
    files
      .filter((name) => /\.(?:hdr|exr|glb)$/.test(name))
      .map((name) => name.replace(/-[\w-]{8}\./, '.'))
      .toSorted()
  const files: Files = {
    'index.html': page(),
    'main.js': `import a from './light/imported.hdr?url'
      const all = import.meta.glob('./light/globbed.*', { query: '?url', import: 'default', eager: true })
      console.log(a, all, new URL('./light/url.exr', import.meta.url).href)`,
    'light/imported.hdr': flat,
    'light/globbed.exr': other,
    'light/url.exr': big,
    'public/sky/public.exr': big,
    'public/public.hdr': flat,
  }
  const three = { 'package.json': JSON.stringify({ dependencies: { three: '*' } }) }

  it('makes them smaller wherever they are used', async () => {
    const { build, messages } = await fixture({ ...files, ...three })
    const { files: written, read, text } = await build()
    expect(names(written)).toEqual(
      [
        'assets/globbed.exr',
        'assets/imported.hdr',
        'public.hdr',
        'sky/public.exr',
        'assets/url.exr',
      ].toSorted(),
    )
    for (const name of written.filter((one) => /\.(?:hdr|exr)$/.test(one))) {
      const format = path.extname(name).slice(1) as EnvironmentFormat
      const file = await read(name)
      const original = format === 'hdr' ? flat : name.includes('globbed') ? other : big
      expect(file.length).toBeLessThan(original.length * 0.85)
      expectSame(inThree(file, format), inThree(original, format))
      if (name.startsWith('assets/')) expect(await text(/index-.+\.js$/)).toContain(path.basename(name))
    }
    expect(messages.join('\n')).toMatch(
      /squeeze-3d\] 5 environment maps, [\d.]+ kB -> [\d.]+ kB \(-\d+%\), \d created, \d from cache$/,
    )
  })

  it('uses the cache in the next build, also for files that stay', async () => {
    const { build, messages, root } = await fixture(
      { ...files, 'public/same.hdr': writeHdr(light), 'public/other.hdr': 'ENVI' },
      { report: 'verbose' },
    )
    const first = await build()
    const contents = await Promise.all(first.files.filter((name) => name.includes('.')).map(first.read))
    const report = messages.splice(0).join('\n')
    expect(report).toContain('light/imported.hdr  ')
    expect(report).toMatch(/ kB, 128x64$/m)
    expect(report).toContain('skipped environment map public/same.hdr: it cannot get much smaller')
    expect(report).toContain('skipped environment map public/other.hdr: it is not a Radiance file')

    const second = await build()
    expect(second.files).toEqual(first.files)
    expect(await Promise.all(second.files.filter((name) => name.includes('.')).map(second.read))).toEqual(
      contents,
    )
    expect(messages.join('\n')).toContain('0 created, 5 from cache')
    expect(messages.join('\n')).toContain('public/same.hdr: it cannot get much smaller')
    expect(await readFile(path.join(root, 'public/public.hdr'))).toEqual(flat)
  })

  it('uses the first settings that match', async () => {
    const { build, messages } = await fixture(
      { ...files, ...three, 'public/public.hdr': writeHdr(light) },
      {
        report: 'verbose',
        maxSize: 32,
        environments: { '**/public.*': { maxSize: 64, lossy: true }, 'light/**': { lossy: true } },
      },
    )
    const { read } = await build()
    expect(inThree(await read('public.hdr'), 'hdr').width).toBe(64)
    expect(inThree(await read(/globbed/), 'exr').width).toBe(128)
    expect((await read(/globbed/)).length).toBeLessThan(squeezed(other, 'exr').data.length * 0.8)
    expect(messages.join('\n')).toMatch(/public\/public\.hdr  [\d.]+ kB -> [\d.]+ kB, 128x64 -> 64x32$/m)
  })

  it('leaves them alone with `exclude`', async () => {
    const { build } = await fixture(files, { exclude: '**/*.{hdr,exr}' })
    const { read } = await build()
    expect(await read('public.hdr')).toEqual(flat)
    expect(await read(/globbed/)).toEqual(other)
  })

  it('only warns about broken files with settings', async () => {
    const broken = { 'index.html': page(), 'main.js': '', 'public/a.hdr': 'ENVI', 'public/b.exr': 'no' }
    const { build, messages } = await fixture(broken, { environments: { '**/*.exr': { lossy: true } } })
    expect(await (await build()).text('a.hdr')).toBe('ENVI')
    expect(messages.join('\n')).toContain('public/b.exr stays as it is, because it is not an OpenEXR file.')
    expect(messages.join('\n')).not.toContain('a.hdr')
  })

  it.each<[string, Files, ModelOptions, string]>([
    ['Babylon.js', { 'package.json': '{"dependencies":{"@babylonjs/core":"*"}}' }, {}, 'PIZ'],
    ['three.js', three, {}, 'ZIP'],
    ['two engines', three, { engine: ['three', 'babylon'] }, 'PIZ'],
    ['no known engine', {}, {}, 'PIZ'],
  ])('chooses a compression that works for %s', async (_, project, options, expected) => {
    const gray = new Float16Array(count).map((_, i) => ((i >> 9) % 5) / 8)
    const file = exr({ R: gray, G: gray, B: gray }, { compression: 'none' })
    const { build } = await fixture(
      { 'index.html': page(), 'main.js': '', 'public/a.exr': file, ...project },
      options,
    )
    expect(compressionOf(await (await build()).read('a.exr'))).toBe(expected)
  })

  it('makes those of <model-viewer> smaller', async () => {
    const element = (hdr: string, exrFile: string): string =>
      `<model-viewer src="a.glb" environment-image="${hdr}" skybox-image="${exrFile}"></model-viewer>`
    const { build, messages } = await fixture({
      ...files,
      'index.html': page().replace('<body>', `<body>${element('light/imported.hdr', './light/url.exr')}`),
      'main.js': '',
      'a.glb': await glb(drawModel({ size: 32, detail: 10 })),
    })
    const { files: written, read, text } = await build()
    const find = (name: string): string => written.find((one) => one.includes(name))!
    expect(await text('index.html')).toContain(
      `environment-image="/${find('imported-')}" skybox-image="/${find('url-')}"`,
    )
    expect(find('imported-')).toMatch(/\.hdr$/)
    expect((await read(/imported-/)).length).toBeLessThan(flat.length * 0.85)
    expect((await read(/url-/)).length).toBeLessThan(big.length * 0.85)
    // The line about models is the same as without environment maps.
    expect(messages.join('\n')).toMatch(
      /\] 1 model, .+, graphics memory .+, \d created, \d from cache\n  4 environment maps, .+ from cache$/,
    )
  })

  it('does not change them twice', async () => {
    const twice = async (options: ModelOptions | ModelOptions[]) => {
      const { build, messages } = await fixture({ ...files, ...three }, options, [squeezeImages()])
      const { files: written, read } = await build()
      return {
        messages,
        contents: new Map(
          await Promise.all(
            written
              .filter((name) => name.includes('.'))
              .map(async (name) => [name, await read(name)] as const),
          ),
        ),
      }
    }
    const settings: ModelOptions = { environments: { '**': { maxSize: 64 } } }
    const once = await twice(settings)
    const again = await twice([settings, settings])
    expect([...again.contents.keys()].filter((name) => /\.(?:hdr|exr)$/.test(name))).toHaveLength(5)
    for (const [name, content] of once.contents)
      expect([name, again.contents.get(name)]).toEqual([name, content])
  })

  it('leaves the files of another instance alone', async () => {
    const attributes = 'environment-image="light/imported.hdr" skybox-image="light/url.exr"'
    const sizes = [64, 50]
    const { build } = await fixture(
      {
        ...files,
        'index.html': page().replace('<body>', `<body><model-viewer ${attributes}></model-viewer>`),
      },
      sizes.map((maxSize) => ({ environments: { '**': { maxSize } } })),
    )
    const { files: written, read } = await build()
    // A file that both changed would be different from all of these.
    const once = [flat, big, other].flatMap((file) =>
      sizes.map((maxSize) => squeezed(file, file === flat ? 'hdr' : 'exr', { zip: false, maxSize }).data),
    )
    const names = written.filter((name) => /\.(?:hdr|exr)$/.test(name))
    expect(names.length).toBeGreaterThanOrEqual(5)
    for (const name of names) {
      const file = await read(name)
      expect([name, once.some((data) => file.equals(data))]).toEqual([name, true])
    }
  })

  it('cuts off light only when all engines do', async () => {
    const hot = writeHdr(sky(128, 1e6))
    const brightest = async (engine: ModelOptions['engine']): Promise<number> => {
      const { build } = await fixture(
        { 'index.html': page(), 'main.js': '', 'public/hot.hdr': hot },
        { ...(engine ? { engine } : {}), environments: { '**': { maxSize: 64 } } },
      )
      const { data } = inThree(await (await build()).read('hot.hdr'), 'hdr')
      return Array.from(data).reduce((most, value) => Math.max(most, value), 0)
    }
    expect(await brightest(['three', 'model-viewer'])).toBeLessThanOrEqual(65_536)
    for (const engine of [['three', 'babylon'], undefined] as const) {
      expect(await brightest(engine && [...engine])).toBeGreaterThan(100_000)
    }
  })

  it('works next to photos of the plugin for images', async () => {
    const { build } = await fixture(
      {
        ...files,
        'index.html': page().replace('<body>', '<body><img src="a.png" alt="">'),
        'a.png': await draw(160, TEXTURES.color),
      },
      {},
      [squeezeImages({ app: true })],
    )
    const { files: written } = await build()
    expect(names(written)).toHaveLength(5)
  })
})
