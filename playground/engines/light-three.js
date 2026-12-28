import * as THREE from 'three'
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js'
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js'
import { HEIGHT, WEBGPU, WIDTH, compare, exr, hdr } from '../compare.js'

const renderer = WEBGPU
  ? new (await import('three/webgpu')).WebGPURenderer()
  : new THREE.WebGLRenderer({ preserveDrawingBuffer: true })
if (WEBGPU) await renderer.init()
renderer.setSize(WIDTH, HEIGHT, false)
renderer.toneMapping = THREE.ACESFilmicToneMapping

const scene = new THREE.Scene()
const camera = new THREE.PerspectiveCamera(50, WIDTH / HEIGHT, 0.1, 100)
camera.position.set(0, 0, 4)
for (const [i, [metalness, roughness]] of [
  [1, 0],
  [1, 0.4],
  [0, 1],
].entries()) {
  const material = new THREE.MeshStandardMaterial({ color: 0xcccccc, metalness, roughness })
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.7, 64, 32), material)
  ball.position.x = (i - 1) * 1.6
  scene.add(ball)
}

compare(
  renderer.backend?.isWebGPUBackend === true,
  async (url) => {
    const texture = await (url.endsWith('.hdr') ? new HDRLoader() : new EXRLoader()).loadAsync(url)
    texture.mapping = THREE.EquirectangularReflectionMapping
    scene.environment = texture
    scene.background = texture
    renderer.render(scene, camera)
    return renderer.domElement
  },
  hdr,
  exr,
)
