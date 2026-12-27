// Builds one page for each engine, and serves them. Every page draws the same model with all
// settings and compares the pictures: `node playground/build.mjs`, or with the names of engines.
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { build, preview } from 'vite'
import squeeze3D from '../dist/index.js'
import { parseGlb, writeGlb } from '../src/container.ts'
import { drawModel, glb } from '../test/drawing.ts'

const root = import.meta.dirname
const ENGINES = {
  three: 'three',
  'three-stdlib': 'three',
  babylon: 'babylon',
  playcanvas: 'playcanvas',
  pixi3d: 'pixi3d',
}
const chosen = process.argv.slice(2)
const names = chosen.length > 0 ? chosen : Object.keys(ENGINES)

const model = await glb(drawModel({ size: 512, detail: 64 }))
await mkdir(path.join(root, 'models'), { recursive: true })
for (const name of ['original', 'safe', 'avif', 'meshopt', 'full']) {
  await writeFile(path.join(root, `models/${name}.glb`), model)
}
const { json, data } = parseGlb(model)
json.extensionsUsed = [...(json.extensionsUsed ?? []), 'EXAMPLE_unknown']
await writeFile(path.join(root, 'models/unknown-extension.glb'), writeGlb(json, data))

for (const name of names) {
  await build({
    root,
    base: './',
    mode: name,
    configFile: false,
    logLevel: 'info',
    resolve: { alias: { 'virtual-engine': path.join(root, `engines/${name}.js`) } },
    build: {
      outDir: `dist/${name}`,
      target: 'esnext',
      chunkSizeWarningLimit: 10_000,
      reportCompressedSize: false,
    },
    plugins: [
      squeeze3D({
        engine: ENGINES[name],
        exclude: '**/original.glb',
        report: 'verbose',
        cacheDir: 'dist/cache',
        models: {
          '**/avif.glb': { textures: name === 'playcanvas' ? 'webp' : 'avif' },
          '**/meshopt.glb': { geometry: 'meshopt' },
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
