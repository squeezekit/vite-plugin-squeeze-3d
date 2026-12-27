import { DirectionalLight, Model3D, View3D } from '@pixi/3d'
import { Application, Assets } from 'pixi.js'
import { HEIGHT, TIME, WEBGPU, WIDTH, compare, wait } from '../compare.js'

const app = new Application()
await app.init({
  width: WIDTH,
  height: HEIGHT,
  background: '#334455',
  preserveDrawingBuffer: true,
  autoStart: false,
  preference: WEBGPU ? 'webgpu' : 'webgl',
})
const view = new View3D({ autoResize: true, environment: { skyColor: 0xc9d6ff, groundColor: 0x3a2f45 } })
const sun = new DirectionalLight({ intensity: 3 })
sun.rotation.set(-Math.PI / 4, Math.PI / 6, 0)
view.root.addChild(sun)
view.camera.fov = 45
view.camera.position.set(0.3, 1.6, 4.6)
view.camera.lookAt({ x: 0, y: 0.3, z: 0 })
app.stage.addChild(view)

compare(app.renderer.name === 'webgpu', async (url) => {
  const model = new Model3D(await Assets.load(url))
  view.root.addChild(model)
  const state = model.player.play(model.player.animationLabels[0])
  model.player.autoUpdate = false
  state.time = 0
  model.player.update({ deltaMS: TIME * 1000 })
  app.render()
  await wait(200)
  app.render()
  const picture = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT })
  picture.getContext('2d').drawImage(app.canvas, 0, 0)
  view.root.removeChild(model)
  return picture
})
