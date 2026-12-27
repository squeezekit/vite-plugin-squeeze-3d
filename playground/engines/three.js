import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { HEIGHT, TIME, WEBGPU, WIDTH, compare } from '../compare.js'

export async function start(Loader) {
  const renderer = WEBGPU
    ? new (await import('three/webgpu')).WebGPURenderer()
    : new THREE.WebGLRenderer({ preserveDrawingBuffer: true })
  if (WEBGPU) await renderer.init()
  renderer.setSize(WIDTH, HEIGHT, false)
  const loader = new Loader()
  return compare(renderer.backend?.isWebGPUBackend === true, async (url) => {
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x334455)
    const sun = new THREE.DirectionalLight(0xffffff, 3)
    sun.position.set(2, 4, 3)
    scene.add(new THREE.HemisphereLight(0xffffff, 0x443322, 2), sun)
    const camera = new THREE.PerspectiveCamera(45, WIDTH / HEIGHT, 0.1, 100)
    camera.position.set(0.3, 1.6, 4.6)
    camera.lookAt(0, 0.3, 0)
    const model = await loader.loadAsync(url)
    scene.add(model.scene)
    const mixer = new THREE.AnimationMixer(model.scene)
    mixer.clipAction(model.animations[0]).play()
    mixer.setTime(TIME)
    renderer.render(scene, camera)
    return renderer.domElement
  })
}

// `three-stdlib.js` brings its own loader.
if (import.meta.env.MODE === 'three') start(GLTFLoader)
