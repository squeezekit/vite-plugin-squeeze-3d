import * as pc from 'playcanvas'
import { HEIGHT, WEBGPU, WIDTH, compare, hdr, wait } from '../compare.js'

const canvas = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT })
const settings = { antialias: false, preserveDrawingBuffer: true }
const app = new pc.Application(canvas, {
  graphicsDeviceOptions: settings,
  ...(WEBGPU
    ? { graphicsDevice: await pc.createGraphicsDevice(canvas, { ...settings, deviceTypes: ['webgpu'] }) }
    : {}),
})
app.setCanvasResolution(pc.RESOLUTION_FIXED, WIDTH, HEIGHT)
app.start()
const camera = new pc.Entity()
camera.addComponent('camera', { fov: 50 })
camera.setPosition(0, 0, 4)
app.root.addChild(camera)
for (const [i, [metalness, gloss]] of [
  [1, 1],
  [1, 0.6],
  [0, 0],
].entries()) {
  const material = Object.assign(new pc.StandardMaterial(), { useMetalness: true, metalness, gloss })
  material.update()
  const ball = new pc.Entity()
  ball.addComponent('render', { type: 'sphere', material })
  ball.setLocalScale(1.4, 1.4, 1.4)
  ball.setPosition((i - 1) * 1.6, 0, 0)
  app.root.addChild(ball)
}

// PlayCanvas has no loader for `.exr` files.
compare(
  app.graphicsDevice.isWebGPU,
  async (url) => {
    const asset = await new Promise((done, fail) => {
      app.assets.loadFromUrl(url, 'texture', (error, result) =>
        error ? fail(new Error(error)) : done(result),
      )
    })
    app.scene.skybox = pc.EnvLighting.generateSkyboxCubemap(asset.resource)
    const lighting = pc.EnvLighting.generateLightingSource(asset.resource)
    app.scene.envAtlas = pc.EnvLighting.generateAtlas(lighting)
    await wait(300)
    await new Promise((done) => app.once('frameend', () => app.once('frameend', done)))
    const picture = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT })
    picture.getContext('2d').drawImage(canvas, 0, 0)
    return picture
  },
  hdr,
)
