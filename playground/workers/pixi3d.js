import { DirectionalLight, Model3D, View3D } from '@pixi/3d'
import { Application, Assets, DOMAdapter, WebWorkerAdapter } from 'pixi.js'

DOMAdapter.set(WebWorkerAdapter)

export default async (canvas, url, time) => {
  const app = new Application()
  const { width, height } = canvas
  await app.init({
    canvas,
    width,
    height,
    background: '#334455',
    preserveDrawingBuffer: true,
    autoStart: false,
  })
  const view = new View3D({ autoResize: true, environment: { skyColor: 0xc9d6ff, groundColor: 0x3a2f45 } })
  const sun = new DirectionalLight({ intensity: 3 })
  sun.rotation.set(-Math.PI / 4, Math.PI / 6, 0)
  view.root.addChild(sun)
  view.camera.position.set(0.3, 1.6, 4.6)
  view.camera.lookAt({ x: 0, y: 0.3, z: 0 })
  app.stage.addChild(view)
  const model = new Model3D(await Assets.load(url))
  view.root.addChild(model)
  const state = model.player.play(model.player.animationLabels[0])
  model.player.autoUpdate = false
  state.time = 0
  model.player.update({ deltaMS: time * 1000 })
  app.render()
  await new Promise((done) => setTimeout(done, 200))
  app.render()
}
