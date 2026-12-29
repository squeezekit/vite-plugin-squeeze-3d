// Builds one page for each engine, and serves them. Every page draws the same model with all
// settings and compares the pictures: `node playground/build.mjs`, or with the names of engines.
// `--es` uses this format for workers.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { build, preview } from 'vite'
import squeeze3D from '../dist/index.js'
import { parseGlb, writeGlb } from '../src/container.ts'
import { drawModel, glb } from '../test/drawing.ts'
import { channelsOf, sky, writeExrLike, writeHdr } from '../test/light.ts'

const root = import.meta.dirname
const ENGINES = {
  three: 'three',
  'three-stdlib': 'three',
  babylon: 'babylon',
  playcanvas: 'playcanvas',
  pixi3d: 'pixi3d',
  // These draw environment maps.
  'light-three': 'three',
  'light-babylon': 'babylon',
  'light-playcanvas': 'playcanvas',
  // These draw in a worker, always with WebGL.
  'worker-three': 'three',
  'worker-three-stdlib': 'three',
  'worker-babylon': 'babylon',
  'worker-playcanvas': 'playcanvas',
  'worker-pixi3d': 'pixi3d',
}
const chosen = process.argv.slice(2).filter((name) => name !== '--es')
const names = chosen.length > 0 ? chosen : Object.keys(ENGINES)

const drawing = await drawModel({ size: 512, detail: 64 })
for (const mesh of drawing.getRoot().listMeshes()) {
  for (const target of mesh.listPrimitives().flatMap((primitive) => primitive.listTargets())) {
    // Most vertices of a face do not move, and the plugin does not store these for avatars.
    const accessor = target.getAttribute('POSITION')
    accessor.setArray(accessor.getArray().map((value, i) => (i % 12 < 9 ? 0 : value * 2)))
  }
}
const model = await glb(drawing)
await mkdir(path.join(root, 'models'), { recursive: true })
for (const name of ['original', 'safe', 'avif', 'meshopt', 'full']) {
  await writeFile(path.join(root, `models/${name}.glb`), model)
}
const { json, data } = parseGlb(model)
const withExtension = (name) =>
  writeGlb({ ...json, extensionsUsed: [...(json.extensionsUsed ?? []), name] }, data)
await writeFile(path.join(root, 'models/unknown-extension.glb'), withExtension('EXAMPLE_unknown'))
// Everything keeps its number in these.
for (const name of ['avatar', 'avatar-meshopt']) {
  await writeFile(path.join(root, `models/${name}.glb`), withExtension('VRMC_vrm'))
}

const light = sky(2048)
const files = {
  hdr: writeHdr(light, { flat: true }),
  // Babylon.js would load a script from its CDN to open ZIP.
  exr: writeExrLike(light, channelsOf(light, Float32Array), { compression: 'RLE' }),
}
await mkdir(path.join(root, 'light'), { recursive: true })
for (const [format, file] of Object.entries(files)) {
  for (const name of ['original', 'lossless', 'lossy', 'small']) {
    await writeFile(path.join(root, `light/${name}.${format}`), file)
  }
}

for (const name of names) {
  await build({
    root,
    base: './',
    mode: name,
    configFile: false,
    logLevel: 'info',
    resolve: {
      alias: {
        'virtual-engine': path.join(root, `engines/${name.replace(/^worker-.+/, 'in-worker')}.js`),
        'virtual-worker': path.join(root, `workers/${name.replace('worker-', '')}.js`),
      },
    },
    worker: { format: process.argv.includes('--es') ? 'es' : 'iife' },
    build: {
      outDir: `dist/${name}`,
      target: 'esnext',
      chunkSizeWarningLimit: 10_000,
      reportCompressedSize: false,
    },
    plugins: [
      squeeze3D({
        engine: ENGINES[name],
        exclude: '**/original.*',
        report: 'verbose',
        cacheDir: 'dist/cache',
        environments: { '**/lossy.*': { lossy: true }, '**/small.*': { maxSize: 1024 } },
        models: {
          '**/avif.glb': { textures: ENGINES[name] === 'playcanvas' ? 'webp' : 'avif' },
          '**/{meshopt,avatar-meshopt}.glb': { geometry: 'meshopt' },
          '**/avatar.glb': { geometry: 'quantize' },
          '**/full.glb': { mode: 'full' },
        },
      }),
    ],
  })
}
const server = await preview({
  root,
  configFile: false,
  appType: 'mpa',
  build: { outDir: 'dist' },
  preview: { port: 4803, host: '127.0.0.1' },
})
const { port } = server.httpServer.address()
for (const name of names) console.log(`http://127.0.0.1:${port}/${name}/index.html (or with ?webgpu)`)
