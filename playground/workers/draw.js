import draw from 'virtual-worker'

self.onmessage = async ({ data: { url, WIDTH, HEIGHT, TIME } }) => {
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT)
  try {
    await draw(canvas, url, TIME)
    const picture = await createImageBitmap(canvas)
    self.postMessage({ picture }, [picture])
  } catch (error) {
    self.postMessage({ error: String(error?.stack ?? error) })
  }
}
