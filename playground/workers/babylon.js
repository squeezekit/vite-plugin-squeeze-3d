import {
  Color4,
  Engine,
  FreeCamera,
  HemisphericLight,
  ImportMeshAsync,
  Scene,
  Vector3,
} from '@babylonjs/core'
import '@babylonjs/loaders/glTF'

export default async (canvas, url, time) => {
  const engine = new Engine(canvas, false, { preserveDrawingBuffer: true, stencil: true })
  const scene = new Scene(engine)
  scene.clearColor = new Color4(0.2, 0.27, 0.33, 1)
  const camera = new FreeCamera('camera', new Vector3(-0.3, 1.6, -4.6), scene)
  camera.setTarget(new Vector3(0, 0.3, 0))
  camera.fov = Math.PI / 4
  new HemisphericLight('sky', new Vector3(0, 1, 0), scene)
  const { animationGroups } = await ImportMeshAsync(url, scene)
  const [animation] = animationGroups
  animation.start(true)
  animation.pause()
  await scene.whenReadyAsync()
  animation.goToFrame(time * 60)
  engine.beginFrame()
  scene.render()
  engine.endFrame()
}
