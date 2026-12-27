import squeezeFonts from '@squeezekit/vite-plugin-squeeze-fonts'
import squeezeImages from '@squeezekit/vite-plugin-squeeze-images'
import { expect, it } from 'vite-plus/test'
import { parseGlb } from '../src/container.ts'
import { TEXTURES, draw, drawModel, glb } from './drawing.ts'
import { fixture } from './helpers.ts'

it('works together with the other SqueezeKit plugins', async () => {
  const { build, messages } = await fixture(
    {
      'index.html': `<!doctype html><html lang="en"><head><title>Test</title><link rel="stylesheet" href="/app.css"><script type="module" src="/main.js"></script></head><body><img src="/photo.png" alt=""></body></html>`,
      'app.css': `body { background: url('/photo.png') }`,
      'main.js': `import url from './robot.glb?url'; console.log(url, new URL('./robot.glb', import.meta.url).href)`,
      'photo.png': await draw(160, TEXTURES.color),
      'robot.glb': await glb(drawModel({ size: 32, detail: 10 })),
    },
    {},
    [squeezeImages(), squeezeFonts()],
  )
  const { files, read, text } = await build()
  const models = files.filter((name) => name.endsWith('.glb'))
  expect(models).toHaveLength(1)
  expect(parseGlb(await read(models[0]!)).json.extensionsUsed).toContain('EXT_texture_webp')
  expect(await text('index.html')).toContain('<picture>')
  expect(await text(/\.css$/)).toMatch(/\.(?:avif|webp)/)
  expect(messages.join('\n')).toMatch(/squeeze-3d\] 1 model,/)
  expect(messages.join('\n')).toMatch(/squeeze-images\] \d+ image/)
})
