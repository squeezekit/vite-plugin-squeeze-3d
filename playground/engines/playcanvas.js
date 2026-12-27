import * as pc from 'playcanvas'
import { HEIGHT, TIME, WEBGPU, WIDTH, compare, wait } from '../compare.js'

const canvas = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT })
const settings = { antialias: false, preserveDrawingBuffer: true }
const app = new pc.Application(canvas, {
  graphicsDeviceOptions: settings,
  // PlayCanvas can only create a device for WebGPU before the application.
  ...(WEBGPU
    ? { graphicsDevice: await pc.createGraphicsDevice(canvas, { ...settings, deviceTypes: ['webgpu'] }) }
    : {}),
})
app.scene.ambientLight = new pc.Color(0.5, 0.5, 0.5)
app.setCanvasResolution(pc.RESOLUTION_FIXED, WIDTH, HEIGHT)
app.start()
const camera = new pc.Entity()
camera.addComponent('camera', { clearColor: new pc.Color(0.2, 0.27, 0.33), fov: 45 })
camera.setPosition(0.3, 1.6, 4.6)
camera.lookAt(0, 0.3, 0)
const sun = new pc.Entity()
sun.addComponent('light', { type: 'directional', intensity: 1.5 })
sun.setEulerAngles(40, 30, 0)
app.root.addChild(camera)
app.root.addChild(sun)

compare(app.graphicsDevice.isWebGPU, async (url) => {
  const asset = await new Promise((done, fail) => {
    app.assets.loadFromUrl(url, 'container', (error, result) =>
      error ? fail(new Error(error)) : done(result),
    )
  })
  const entity = asset.resource.instantiateRenderEntity()
  app.root.addChild(entity)
  entity.addComponent('anim', { activate: true, speed: 1 })
  entity.anim.assignAnimation('Idle', asset.resource.animations[0].resource)
  entity.anim.update(TIME)
  entity.anim.playing = false
  await wait(300)
  await new Promise((done) => app.once('frameend', () => app.once('frameend', done)))
  const picture = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT })
  picture.getContext('2d').drawImage(canvas, 0, 0)
  entity.destroy()
  return picture
})
