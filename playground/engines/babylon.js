import * as BABYLON from '@babylonjs/core'
import '@babylonjs/loaders/glTF'
import { HEIGHT, TIME, WEBGPU, WIDTH, compare, wait } from '../compare.js'

const canvas = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT })
const engine = WEBGPU
  ? new BABYLON.WebGPUEngine(canvas, { stencil: true })
  : new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true, stencil: true })
if (WEBGPU) await engine.initAsync()

compare(engine.isWebGPU, async (url) => {
  const scene = new BABYLON.Scene(engine)
  scene.clearColor = new BABYLON.Color4(0.2, 0.27, 0.33, 1)
  const camera = new BABYLON.FreeCamera('camera', new BABYLON.Vector3(-0.3, 1.6, -4.6), scene)
  camera.setTarget(new BABYLON.Vector3(0, 0.3, 0))
  camera.fov = Math.PI / 4
  new BABYLON.HemisphericLight('sky', new BABYLON.Vector3(0, 1, 0), scene).intensity = 1.5
  new BABYLON.DirectionalLight('sun', new BABYLON.Vector3(-2, -4, 3), scene).intensity = 3
  const { animationGroups } = await BABYLON.ImportMeshAsync(url, scene)
  const [animation] = animationGroups
  animation.start(true)
  animation.pause()
  await scene.whenReadyAsync()
  await wait(300)
  animation.goToFrame(TIME * 60)
  engine.beginFrame()
  scene.render()
  engine.endFrame()
  setTimeout(() => scene.dispose(), 0)
  return canvas
})
