import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'

export const drawWith = (Loader) => async (canvas, url, time) => {
  const renderer = new THREE.WebGLRenderer({ canvas, preserveDrawingBuffer: true })
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(0x334455)
  scene.add(new THREE.HemisphereLight(0xffffff, 0x443322, 4))
  const camera = new THREE.PerspectiveCamera(45, canvas.width / canvas.height, 0.1, 100)
  camera.position.set(0.3, 1.6, 4.6)
  camera.lookAt(0, 0.3, 0)
  const model = await new Loader().loadAsync(url)
  scene.add(model.scene)
  const mixer = new THREE.AnimationMixer(model.scene)
  mixer.clipAction(model.animations[0]).play()
  mixer.setTime(time)
  renderer.render(scene, camera)
}

export default drawWith(GLTFLoader)
