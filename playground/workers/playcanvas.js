import * as pc from 'playcanvas'

export default async (canvas, url, time) => {
  const app = new pc.Application(canvas, {
    graphicsDeviceOptions: { antialias: false, preserveDrawingBuffer: true },
  })
  app.scene.ambientLight = new pc.Color(0.5, 0.5, 0.5)
  app.start()
  const camera = new pc.Entity()
  camera.addComponent('camera', { clearColor: new pc.Color(0.2, 0.27, 0.33), fov: 45 })
  camera.setPosition(0.3, 1.6, 4.6)
  camera.lookAt(0, 0.3, 0)
  app.root.addChild(camera)
  const asset = await new Promise((done, fail) => {
    app.assets.loadFromUrl(url, 'container', (error, result) =>
      error ? fail(new Error(error)) : done(result),
    )
  })
  const entity = asset.resource.instantiateRenderEntity()
  app.root.addChild(entity)
  entity.addComponent('anim', { activate: true, speed: 1 })
  entity.anim.assignAnimation('Idle', asset.resource.animations[0].resource)
  entity.anim.update(time)
  entity.anim.playing = false
  await new Promise((done) => app.once('frameend', () => app.once('frameend', done)))
}
