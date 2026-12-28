import * as BABYLON from '@babylonjs/core'
import { HEIGHT, WEBGPU, WIDTH, compare, exr, hdr, wait } from '../compare.js'

const canvas = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT })
const engine = WEBGPU
  ? new BABYLON.WebGPUEngine(canvas, { stencil: true })
  : new BABYLON.Engine(canvas, false, { preserveDrawingBuffer: true, stencil: true })
if (WEBGPU) await engine.initAsync()

compare(
  engine.isWebGPU,
  async (url) => {
    const scene = new BABYLON.Scene(engine)
    const camera = new BABYLON.FreeCamera('camera', new BABYLON.Vector3(0, 0, -4), scene)
    camera.fov = 0.87
    const Texture = url.endsWith('.hdr') ? BABYLON.HDRCubeTexture : BABYLON.EXRCubeTexture
    const texture = new Texture(url, scene, 256, false, true, false, true)
    scene.environmentTexture = texture
    scene.createDefaultSkybox(texture, true, 100, 0)
    for (const [i, [metallic, roughness]] of [
      [1, 0],
      [1, 0.4],
      [0, 1],
    ].entries()) {
      const ball = BABYLON.MeshBuilder.CreateSphere('ball', { diameter: 1.4, segments: 32 }, scene)
      ball.position.x = (i - 1) * 1.6
      const material = new BABYLON.PBRMaterial('material', scene)
      ball.material = Object.assign(material, { metallic, roughness })
    }
    await scene.whenReadyAsync()
    await wait(500)
    engine.beginFrame()
    scene.render()
    engine.endFrame()
    setTimeout(() => scene.dispose(), 0)
    return canvas
  },
  hdr,
  exr,
)
