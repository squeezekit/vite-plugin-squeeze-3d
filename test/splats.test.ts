import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { EngineStore } from '@babylonjs/core/Engines/engineStore.js'
import { GaussianSplattingMesh } from '@babylonjs/core/Meshes/GaussianSplatting/gaussianSplattingMesh.js'
import { ParseSpz } from '@babylonjs/loaders/SPLAT/spz.js'
import { GaussianSplatPLYLoader } from 'three/addons/loaders/GaussianSplatPLYLoader.js'
import { SPZLoader } from 'three/addons/loaders/SPZLoader.js'
import { describe, expect, it } from 'vite-plus/test'
import { PlyParser } from '../node_modules/playcanvas/build/playcanvas/src/framework/parsers/ply.js'
import type { ModelOptions } from '../src/index.ts'
import { openSplats, squeezeSplats, type SplatFormat, type SqueezedSplats } from '../src/splats.ts'
import { detectViewers } from '../src/viewers.ts'
import { C0, drawCloud, MESH, NAMES, randomFrom, writeCloud, type Cloud, type PlySettings } from './cloud.ts'
import { drawModel, glb } from './drawing.ts'
import { fixture, page, project, type Files } from './helpers.ts'

const plain = (file: Uint8Array): ArrayBuffer => new Uint8Array(file).buffer

/** Creates a file and runs the steps without Vite. */
async function run(file: Uint8Array, format: SplatFormat = 'ply', otherwisePly = true) {
  const root = await project({ 'a.ply': file })
  return squeezeSplats({ ...(await openSplats(path.join(root, 'a.ply'))), format, otherwisePly })
}

async function squeezed(...parameters: Parameters<typeof run>): Promise<SqueezedSplats> {
  const result = await run(...parameters)
  if ('kept' in result) throw new Error(result.kept)
  return result
}

/** What a viewer knows about a file, with one entry for each splat. */
interface Splat {
  center: number[]
  size: number[]
  /** W, X, Y and Z, with a positive W. */
  rotation: number[]
  color: number[]
  opacity: number
  rest: number[]
}

/** The numbers of the original, as every viewer understands them. */
function original({ count, numbers }: Cloud): Splat[] {
  const rest = Object.keys(numbers).filter((name) => name.startsWith('f_rest_')).length
  const at = (names: string[], i: number): number[] => names.map((name) => numbers[name]![i]!)
  return Array.from({ length: count }, (_, i) => {
    const rotation = at(['rot_0', 'rot_1', 'rot_2', 'rot_3'], i)
    const factor = Math.sign(rotation[0]!) / Math.hypot(...rotation)
    return {
      center: at(['x', 'y', 'z'], i),
      size: at(['scale_0', 'scale_1', 'scale_2'], i).map(Math.exp),
      rotation: rotation.map((value) => value * factor),
      color: at(['f_dc_0', 'f_dc_1', 'f_dc_2'], i).map((value) => value * C0 + 0.5),
      opacity: 1 / (1 + Math.exp(-numbers['opacity']![i]!)),
      rest: at(
        Array.from({ length: rest }, (_, j) => `f_rest_${j}`),
        i,
      ),
    }
  })
}

/** What PlayCanvas gets from a compressed `.ply` file. */
async function inPlayCanvas(file: Uint8Array, rest = 0): Promise<{ splats: Splat[]; antiAliased: boolean }> {
  let data: any
  const asset = {
    file: { contents: new Response(plain(file)) },
    data: {},
    fire: (event: string, value: unknown) => event === 'load:data' && (data = value),
  }
  const app = { graphicsDevice: {}, scene: { gsplatCentersEnabled: false } }
  await new Promise<void>((done) => {
    // Without a graphics card, it fails after it has read everything.
    void new PlyParser(app as never).load({ load: '', original: '' }, () => done(), asset as never)
  })
  expect(data.isCompressed).toBe(true)
  const loose = data.decompress()
  const names = [...NAMES, ...Array.from({ length: rest }, (_, i) => `f_rest_${i}`)]
  const cloud = {
    count: loose.numSplats,
    numbers: Object.fromEntries(
      // It always has room for 15 numbers of each color.
      names.map((name, i) => {
        const j = i - NAMES.length
        const place = `f_rest_${Math.floor(j / (rest / 3)) * 15 + (j % (rest / 3))}`
        return [name, loose.getProp(j < 0 ? name : place)]
      }),
    ),
  }
  return { splats: original(cloud), antiAliased: data.comments.includes('SplatRenderMode: mip') }
}

/** What Babylon.js puts into the memory of the graphics card, with colors in 8 bits. */
function fromBabylon(buffer: ArrayBuffer, sh?: Uint8Array[]): Splat[] {
  const [floats, bytes] = [new Float32Array(buffer), new Uint8Array(buffer)]
  const count = buffer.byteLength / 32
  return Array.from({ length: count }, (_, i) => {
    const quaternion = [...bytes.subarray(i * 32 + 28, i * 32 + 32)].map((value) => (value - 127.5) / 127.5)
    const sign = Math.sign(quaternion[0]!)
    return {
      center: [...floats.subarray(i * 8, i * 8 + 3)],
      size: [...floats.subarray(i * 8 + 3, i * 8 + 6)],
      rotation: quaternion.map((value) => value * sign),
      color: [...bytes.subarray(i * 32 + 24, i * 32 + 27)].map((value) => value / 255),
      opacity: bytes[i * 32 + 27]! / 255,
      rest: (sh ?? []).flatMap((texture) => [...texture.subarray(i * 16, i * 16 + 16)]),
    }
  })
}

const inBabylon = async (file: Uint8Array): Promise<Splat[]> => {
  const { buffer, sh } = (await GaussianSplattingMesh.ConvertPLYWithSHToSplatAsync(plain(file))) as {
    buffer: ArrayBuffer
    sh?: Uint8Array[]
  }
  return fromBabylon(buffer, sh)
}

/** All that Babylon.js needs of an engine to read reflections. */
const engine = { getCaps: () => ({ maxTextureSize: 4096 }) }
const scene = { getEngine: () => engine }
EngineStore.Instances.push(engine as never)

/** Its own code for `.spz`, without the script from the CDN. */
const spzInBabylon = async (file: Uint8Array): Promise<Splat[]> => {
  const { data, sh } = await ParseSpz(plain(gunzipSync(file)), scene as never, {})
  return fromBabylon(data as ArrayBuffer, sh as Uint8Array[] | undefined)
}

const cell = ({ center }: Splat): string => center.map(Math.round).join()

/** The largest differences between two lists of splats, which can have another order. */
function differences(expected: Splat[], actual: Splat[]) {
  const found = new Map(actual.map((splat) => [cell(splat), splat]))
  expect(found.size).toBe(expected.length)
  const most = { center: 0, size: 0, rotation: 0, color: 0, opacity: 0, rest: 0 }
  for (const one of expected) {
    const other = found.get(cell(one))!
    const compare = (key: 'center' | 'size' | 'rotation' | 'color' | 'rest', relative = false): void => {
      expect(other[key].length).toBe(one[key].length)
      for (const [i, value] of one[key].entries()) {
        const difference = Math.abs(value - other[key][i]!) / (relative ? value : 1)
        // With a W close to zero, the sign is not clear.
        if (key === 'rotation' && Math.abs(one.rotation[0]!) < 0.01) continue
        most[key] = Math.max(most[key], difference)
      }
    }
    for (const key of ['center', 'rotation', 'color', 'rest'] as const) compare(key)
    compare('size', true)
    most.opacity = Math.max(most.opacity, Math.abs(one.opacity - other.opacity))
  }
  return most
}

describe('compressed .ply files', () => {
  it.each([0, 9, 24, 45])('say the same as the original, with %i numbers for reflections', async (rest) => {
    const cloud = drawCloud({ rest })
    const file = writeCloud(cloud)
    const { data, format, before, after, notes } = await squeezed(file)
    expect([format, notes]).toEqual(['ply', []])
    expect([before, after]).toEqual([
      { splats: 1000, bytes: file.length },
      { splats: 1000, bytes: data.length },
    ])
    expect(data.length).toBeLessThan(file.length * 0.42)
    const { splats } = await inPlayCanvas(data, rest)
    const most = differences(original(cloud), splats)
    expect(most.center).toBeLessThan(10 / 1023 / 2)
    expect(most.size).toBeLessThan(0.005)
    expect(most.rotation).toBeLessThan(0.002)
    expect(most.color).toBeLessThan(0.0021)
    expect(most.opacity).toBeLessThan(0.0021)
    expect(most.rest).toBeLessThan(0.0162)
  })

  it('look the same to Babylon.js', async () => {
    const file = writeCloud(drawCloud({ rest: 45 }))
    const most = differences(await inBabylon(file), await inBabylon((await squeezed(file)).data))
    expect(most.center).toBeLessThan(10 / 1023 / 2)
    expect(most.size).toBeLessThan(0.005)
    // These have 8 bits.
    expect(most.rotation).toBeLessThan(0.012)
    expect(most.color).toBeLessThan(0.006)
    expect(most.opacity).toBeLessThan(0.006)
    expect(most.rest).toBeLessThanOrEqual(3)
  })

  it('do not get a tint from numbers that are zero', async () => {
    const cloud = drawCloud({ rest: 9 })
    for (let i = 0; i < 9; i++) cloud.numbers[`f_rest_${i}`]!.fill(0)
    const { splats } = await inPlayCanvas((await squeezed(writeCloud(cloud))).data, 9)
    const sums = Array.from({ length: 9 }, (_, i) => splats.reduce((sum, { rest }) => sum + rest[i]!, 0))
    for (const sum of sums) expect(Math.abs(sum / 1000)).toBeLessThan(0.0005)
  })

  it('keep comments, because some of them change how splats are drawn', async () => {
    const comments = ['SplatRenderMode: mip', 'made by hand']
    const { data } = await squeezed(writeCloud(drawCloud(), { comments }))
    expect(Buffer.from(data).toString('latin1')).toContain(
      comments.map((text) => `comment ${text}\n`).join(''),
    )
    expect((await inPlayCanvas(data)).antiAliased).toBe(true)
  })

  it('have the same bytes for the same splats, wherever a block of the file ends', async () => {
    const cloud = drawCloud({ count: 40_000 })
    const file = writeCloud(cloud)
    // The file is read in parts of 4 MB.
    expect(file.length).toBeGreaterThan(2 ** 21)
    const normals = Object.fromEntries(
      ['nx', 'ny', 'nz', 'x', 'y', 'z'].map((name) => [
        name,
        cloud.numbers[name] ?? new Float32Array(40_000),
      ]),
    )
    const wide = writeCloud({ count: 40_000, numbers: { ...normals, ...cloud.numbers } })
    const [first, second, other] = [await squeezed(file), await squeezed(file), await squeezed(wide)]
    expect(Buffer.from(first.data).equals(second.data)).toBe(true)
    // Nobody reads the normals, so they are gone.
    expect(Buffer.from(first.data).equals(other.data)).toBe(true)
  })
})

describe('.spz files', () => {
  it.each([0, 9, 24, 45])('say the same as the original, with %i numbers for reflections', async (rest) => {
    const cloud = drawCloud({ rest })
    const file = writeCloud(cloud)
    const { data, format } = await squeezed(file, 'spz')
    expect(format).toBe('spz')
    expect(data.length).toBeLessThan(file.length * 0.42)
    const most = differences(await inBabylon(file), await spzInBabylon(data))
    expect(most.center).toBeLessThan(0.001)
    expect(most.size).toBeLessThan(0.033)
    expect(most.rotation).toBeLessThan(0.012)
    expect(most.color).toBeLessThan(0.012)
    expect(most.opacity).toBeLessThan(0.006)
    // Five bits are steps of 8.
    expect(most.rest).toBeLessThanOrEqual(5)
  })

  it('open in three.js like the original', async () => {
    const file = writeCloud(drawCloud({ rest: 45 }))
    const { data } = await squeezed(file, 'spz')
    const [old, now] = await Promise.all([
      new GaussianSplatPLYLoader().parse(plain(file)),
      new Promise<ReturnType<GaussianSplatPLYLoader['parse']>>((done, fail) =>
        new SPZLoader().parse(plain(data), done, fail),
      ),
    ])
    expect(Object.keys(now.attributes)).toEqual(Object.keys(old.attributes))
    const order = (geometry: typeof old): Map<string, number> =>
      new Map(
        Array.from({ length: 1000 }, (_, i) => {
          const { array } = geometry.attributes['position']!
          return [Array.from(array.slice(i * 3, i * 3 + 3), Math.round).join(), i]
        }),
      )
    const [before, after] = [order(old), order(now)]
    expect(after.size).toBe(1000)
    const { array: expected, itemSize } = old.attributes['covariance']!
    const actual = now.attributes['covariance']!.array
    for (const [key, i] of before) {
      const j = after.get(key)!
      const size = Math.max(...expected.slice(i * itemSize, (i + 1) * itemSize).map(Math.abs))
      for (let k = 0; k < itemSize; k++) {
        const difference = Math.abs(expected[i * itemSize + k]! - actual[j * itemSize + k]!)
        expect(difference / size).toBeLessThan(0.08)
      }
    }
  })

  it('become .ply when some splats are too far away', async () => {
    const cloud = drawCloud()
    for (const name of ['scale_0', 'scale_1', 'scale_2']) cloud.numbers[name]!.fill(-6)
    const { x } = cloud.numbers
    x![0] = 4000
    const near = await squeezed(writeCloud(cloud), 'spz')
    expect([near.format, near.notes]).toEqual(['spz', []])
    x![0] = 100_000
    const far = await squeezed(writeCloud(cloud), 'spz')
    const reason = 'some of its splats are too far away for .spz'
    expect([far.format, far.notes]).toEqual(['ply', [`This is a compressed .ply file, because ${reason}.`]])
    expect((await squeezed(writeCloud(cloud))).data).toEqual(far.data)
    expect(await run(writeCloud(cloud), 'spz', false)).toEqual({ kept: reason, impossible: true })
  })
})

describe('splats that are far away', () => {
  it('do not move the others', async () => {
    const cloud = drawCloud({ count: 3000 })
    const random = randomFrom(1)
    const far = 5
    for (const name of ['x', 'y', 'z']) {
      for (let i = 0; i < far; i++) cloud.numbers[name]![i * 500] = 50_000 * (random() - 0.5)
    }
    const { data, after } = await squeezed(writeCloud(cloud))
    expect(after.splats).toBe(3000)
    const { splats } = await inPlayCanvas(data)
    const visible = splats.filter(({ opacity }) => opacity > 0.001)
    // The others only fill the groups of the format.
    expect(splats.length - visible.length).toBeGreaterThan(0)
    expect(splats.length - visible.length).toBeLessThan(256 * far)
    const near = ({ center }: Splat): boolean => Math.max(...center.map(Math.abs)) < 20
    const expected = original(cloud).filter(near)
    expect(expected).toHaveLength(3000 - far)
    expect(differences(expected, visible.filter(near)).center).toBeLessThan(0.02)
  })
})

describe('splats that nobody can see', () => {
  it('are gone, and the others stay', async () => {
    const cloud = drawCloud({ rest: 9 })
    const { opacity, x, scale_1, rot_0, rot_1, rot_2, rot_3, f_dc_2, f_rest_4 } = cloud.numbers
    // Less than half a step of 255.
    opacity![0] = -6.3
    opacity![1] = -Infinity
    opacity![2] = NaN
    x![3] = NaN
    scale_1![4] = Infinity
    for (const values of [rot_0, rot_1, rot_2, rot_3]) values![5] = 0
    f_dc_2![6] = -Infinity
    // These can be seen: flat ones, and one without a reflection.
    scale_1![7] = -Infinity
    f_rest_4![8] = NaN
    opacity![9] = -6.2
    opacity![10] = Infinity
    for (const format of ['ply', 'spz'] as const) {
      const { after, notes, data } = await squeezed(writeCloud(cloud), format)
      expect(after.splats).toBe(993)
      expect(notes).toEqual(['7 of 1000 splats were invisible and are gone.'])
      const read = format === 'ply' ? (await inPlayCanvas(data, 9)).splats : await spzInBabylon(data)
      const cells = new Set(read.map(cell))
      const expected = original(cloud)
      expect(expected.map((splat, i) => (cells.has(cell(splat)) ? -1 : i)).filter((i) => i >= 0)).toEqual([
        0, 1, 2, 3, 4, 5, 6,
      ])
      const flat = read.find((splat) => cell(splat) === cell(expected[7]!))!
      expect(flat.size[1]).toBeLessThan(0.0001)
      const numbers = read.flatMap(({ center, size, color, rest }) => [...center, ...size, ...color, ...rest])
      expect(numbers.every(Number.isFinite)).toBe(true)
    }
  })

  it('do not lead to a file without splats', async () => {
    const cloud = drawCloud()
    cloud.numbers['opacity']!.fill(-20)
    expect(await run(writeCloud(cloud))).toEqual({ kept: 'nobody can see any of its splats' })
  })
})

describe('files that stay as they are', () => {
  const cloud = drawCloud({ count: 20 })
  const without = (name: string): Cloud => {
    const { [name]: _, ...numbers } = cloud.numbers
    return { ...cloud, numbers }
  }
  const withAlso = (...names: string[]): Cloud => ({
    ...cloud,
    numbers: { ...cloud.numbers, ...Object.fromEntries(names.map((name) => [name, new Float32Array(20)])) },
  })
  const write = (settings: PlySettings): Buffer => writeCloud(cloud, settings)
  it.each<[string, Uint8Array, string]>([
    ['a mesh', MESH, 'it has a mesh or points, and no splats'],
    ['points', writeCloud(without('scale_1')), 'it has a mesh or points, and no splats'],
    ['something else', Buffer.from('solid cube\n'), 'it has no header that the plugin can read'],
    ['an empty file', Buffer.alloc(0), 'it has no header that the plugin can read'],
    ['lines that it does not know', write({ extra: ['obj_info 3'] }), 'it has no header'],
    ['text', write({ format: 'ascii' }), 'its numbers are stored as ascii'],
    ['the other order of bytes', write({ format: 'binary_big_endian' }), 'stored as binary_big_endian'],
    ['other numbers', write({ type: 'double' }), '"x" is stored as double, and not as float'],
    ['faces', write({ extra: ['element face 0'] }), 'it also has "face", which other formats cannot store'],
    ['time', writeCloud(withAlso('motion_0')), 'its splats also have "motion_0", which other formats'],
    ['half of the reflections', writeCloud(withAlso('f_rest_0')), 'have 1 numbers for reflections'],
    ['no splats', writeCloud(drawCloud({ count: 0 })), 'it has no splats'],
    ['a part that is missing', writeCloud(cloud).subarray(0, -1), 'it is not complete'],
    ['something at the end', write({ claimed: 19 }), 'it has more data than its header says'],
  ])('%s', async (_, file, reason) => {
    await expect(run(file)).rejects.toThrow(reason)
  })

  it('new files of this plugin', async () => {
    const { data } = await squeezed(writeCloud(drawCloud()))
    await expect(run(data)).rejects.toThrow('its splats are compressed already')
  })

  it('files that are too small to win anything', async () => {
    expect(await run(writeCloud(drawCloud({ count: 2 })))).toEqual({ kept: 'it cannot get much smaller' })
  })
})

describe('viewers', () => {
  const detect = async (dependencies: string[], engines?: Parameters<typeof detectViewers>[1]) => {
    const text = JSON.stringify({ dependencies: Object.fromEntries(dependencies.map((name) => [name, '*'])) })
    return detectViewers(await project({ 'package.json': text }), engines).map(({ title }) => title)
  }
  it('come from the package.json and from `engine`', async () => {
    expect(await detect(['three', '@sparkjsdev/spark'])).toEqual(['Spark'])
    expect(await detect(['three', '@google/model-viewer', '@pixi/3d'], ['three'])).toEqual([])
    expect(await detect(['three', '@mkkellogg/gaussian-splats-3d'])).toEqual(['GaussianSplats3D'])
    expect(await detect(['@babylonjs/core'])).toEqual(['Babylon.js'])
    expect(await detect(['@sparkjsdev/spark'], ['playcanvas', 'babylon'])).toEqual([
      'Spark',
      'Babylon.js',
      'PlayCanvas',
    ])
  })
})

describe('in a build', () => {
  const dependencies = (...names: string[]): Files => ({
    'package.json': JSON.stringify({ dependencies: Object.fromEntries(names.map((name) => [name, '*'])) }),
  })
  const spark = dependencies('three', '@sparkjsdev/spark')
  const [first, second, third] = [900, 950, 1000].map((count) => writeCloud(drawCloud({ count, rest: 9 })))
  const files: Files = {
    'index.html': page(),
    'main.js': `import a from './scans/imported.ply?url'
      const all = import.meta.glob('./scans/globbed.*', { query: '?url', import: 'default', eager: true })
      console.log(a, all, new URL('./scans/url.ply', import.meta.url).href)`,
    'scans/imported.ply': first!,
    'scans/globbed.ply': second!,
    'scans/url.ply': third!,
    'public/scans/public.ply': first!,
    'public/mesh.ply': MESH,
  }
  const names = (written: string[]): string[] =>
    written
      .filter((name) => /\.(?:ply|spz)$/.test(name))
      .map((name) => name.replace(/-[\w-]{8}\./, '.'))
      .toSorted()
  const contentsOf = async ({
    files: written,
    read,
  }: Awaited<ReturnType<Awaited<ReturnType<typeof fixture>>['build']>>): Promise<Map<string, Buffer>> => {
    const entries = written
      .filter((name) => /\.\w+$/.test(name))
      .toSorted()
      .map(async (name) => [name, await read(name)] as const)
    return new Map(await Promise.all(entries))
  }

  it('get smaller under the same name, wherever they are used', async () => {
    const { build, messages, root } = await fixture({ ...files, ...spark }, { report: 'verbose' })
    const { files: written, read, text } = await build()
    expect(names(written)).toEqual([
      'assets/globbed.ply',
      'assets/imported.ply',
      'assets/url.ply',
      'mesh.ply',
      'scans/public.ply',
    ])
    expect(await read('mesh.ply')).toEqual(MESH)
    const expected = { globbed: second, imported: first, url: third, public: first }
    for (const [name, file] of Object.entries(expected)) {
      const now = await read(new RegExp(`${name}.*\\.ply$`))
      expect(now.equals((await squeezed(file!)).data)).toBe(true)
      const url = path.basename(written.find((one) => one.includes(name))!)
      if (name !== 'public') expect(await text(/index-.+\.js$/)).toContain(url)
    }
    const report = messages.splice(0).join('\n')
    expect(report).toMatch(
      /squeeze-3d\] 4 files with splats, [\d.]+ kB -> [\d.]+ kB \(-72%\), \d created, \d from cache\n/,
    )
    expect(report).toMatch(/^ {2}scans\/url\.ply {2}[\d.]+ kB -> [\d.]+ kB, 1000 splats$/m)
    expect(report).toContain('skipped splats public/mesh.ply: it has a mesh or points, and no splats')
    expect(await readFile(path.join(root, 'public/scans/public.ply'))).toEqual(first)

    const again = await build()
    expect(again.files).toEqual(written)
    expect(messages.join('\n')).toContain('0 created, 4 from cache')
  })

  it('stay as they are without a viewer that the plugin knows', async () => {
    for (const [name, reason] of [
      [
        'three',
        'three.js cannot read compressed .ply files. Its SPZLoader opens what "splats": "spz" creates',
      ],
      ['gsplat', 'your package.json has no viewer for splats that the plugin knows.'],
    ] as const) {
      const { build, messages } = await fixture({ ...files, ...dependencies(name) }, { report: 'verbose' })
      const { read } = await build()
      expect(first!.equals(await read(/imported/))).toBe(true)
      expect(first!.equals(await read('scans/public.ply'))).toBe(true)
      expect(messages.join('\n')).toContain(`skipped splats scans/url.ply: ${reason}`)
    }
  })

  it.each<[string, Files, ModelOptions, string[]]>([
    ['Spark', spark, { mode: 'small' }, ['spz', 'ply']],
    ['Babylon.js', dependencies('@babylonjs/core'), { mode: 'small' }, ['ply', 'ply']],
    ['PlayCanvas', dependencies('playcanvas'), { mode: 'full' }, ['ply', 'ply']],
    ['two viewers', spark, { mode: 'small', engine: 'babylon' }, ['ply', 'ply']],
    ['settings for one file', spark, { models: { '**/url.ply': { mode: 'small' } } }, ['spz', 'ply']],
    ['`splats`', dependencies('three'), { splats: 'spz' }, ['spz', 'original']],
    ['`splats` in all places', dependencies('three'), { splats: 'ply' }, ['ply', 'ply']],
    ['`splats` against the mode', spark, { mode: 'small', splats: 'ply' }, ['ply', 'ply']],
    ['no splats', spark, { splats: false }, ['original', 'original']],
    ['`exclude`', spark, { exclude: '**/*.ply' }, ['original', 'original']],
  ])('choose a format for %s', async (_, project, options, expected) => {
    const { build } = await fixture({ ...files, ...project }, options)
    const { files: written, read, text } = await build()
    const formats = [/url-.*\.(?:ply|spz)$/, 'scans/public.ply'].map(async (name) => {
      const file = await read(name)
      if (file[0] === 0x1f) return gunzipSync(file).toString('latin1', 0, 4) === 'NGSP' ? 'spz' : 'broken'
      return file.includes('element chunk') ? 'ply' : 'original'
    })
    expect(await Promise.all(formats)).toEqual(expected)
    const name = path.basename(written.find((one) => /\/url-/.test(one))!)
    expect(path.extname(name)).toBe(expected[0] === 'spz' ? '.spz' : '.ply')
    expect(await text(/index-.+\.js$/)).toContain(name)
  })

  it('keep the name in `public/`, even when a script imports the same file', async () => {
    const main = `import a from './public/scans/public.ply?url'\nconsole.log(a)`
    const { build } = await fixture({ ...files, ...spark, 'main.js': main }, { mode: 'small' })
    const { read } = await build()
    expect((await read('scans/public.ply')).toString('latin1', 0, 4)).toBe('ply\n')
    expect((await read(/public-.*\.spz$/)).subarray(0, 2)).toEqual(Buffer.from([0x1f, 0x8b]))
  })

  it('says when a viewer cannot read a format', async () => {
    const { build } = await fixture({ ...files, ...dependencies('playcanvas') }, { splats: 'spz' })
    await expect(build()).rejects.toThrow('PlayCanvas cannot read the .spz files that the plugin writes.')
  })

  it('only warns when the chosen format does not work', async () => {
    const cloud = drawCloud()
    for (const name of ['scale_0', 'scale_1', 'scale_2']) cloud.numbers[name]!.fill(-6)
    cloud.numbers['y']![0] = 1e6
    const far = writeCloud(cloud)
    const { build, messages } = await fixture({ ...files, ...spark, 'scans/url.ply': far }, { splats: 'spz' })
    expect(await (await build()).read(/url-/)).toEqual(far)
    expect(messages.join('\n')).toContain(
      'scans/url.ply stays as it is, because some of its splats are too far away for .spz.',
    )
  })

  it('never stops because of a file with splats', async () => {
    // A file, where the folder for the cache should be.
    const { build, messages } = await fixture({ ...files, ...spark, cache: '' }, { cacheDir: 'cache' })
    const { read } = await build()
    expect(first!.equals(await read('scans/public.ply'))).toBe(true)
    expect(messages.join('\n')).toContain('Cannot change the file with splats public/scans/public.ply: ')
  })

  it('does not change them twice', async () => {
    const options: ModelOptions = { mode: 'small' }
    const one = await fixture({ ...files, ...spark }, options)
    const two = await fixture({ ...files, ...spark }, [options, options])
    const [once, twice] = [await contentsOf(await one.build()), await contentsOf(await two.build())]
    expect([...twice.keys()]).toEqual([...once.keys()])
    for (const [name, content] of once) expect([name, twice.get(name)!.equals(content)]).toEqual([name, true])
  })

  it('does not include decoders or change the names of models', async () => {
    const model = await glb(drawModel({ size: 32, detail: 10 }))
    const scene: Files = {
      'index.html': page(),
      'main.js': `import a from './a.glb?url'\nconsole.log(a)`,
      'a.glb': model,
    }
    const cached = async (options: ModelOptions): Promise<string[]> => {
      const { build, root } = await fixture(scene, options)
      await build()
      const dir = path.join(root, 'node_modules/.cache/squeezekit/3d')
      return (await readdir(dir, { recursive: true })).filter((name) => name.includes('a.glb')).toSorted()
    }
    const expected = await cached({})
    expect(expected).toHaveLength(1)
    expect(await cached({ splats: false })).toEqual(expected)
    expect(await cached({ splats: 'ply', models: { '*.ply': { splats: 'spz' } } })).toEqual(expected)
  })

  it('works for servers, where the files of the client count', async () => {
    const { build } = await fixture({
      ...files,
      ...spark,
      'server.js': `import a from './scans/imported.ply?url'\nexport default a`,
    })
    const client = await build()
    const server = await build({ build: { ssr: 'server.js', outDir: 'server' } })
    const name = path.basename(client.files.find((one) => one.includes('imported'))!)
    expect(await server.text(/server\.mjs$/)).toContain(name)
    expect(server.files.filter((one) => one.includes('imported'))).toEqual([])
  })
})
