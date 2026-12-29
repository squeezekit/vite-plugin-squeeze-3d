// Sends each file to a worker, which draws it.
import { HEIGHT, TIME, WIDTH, compare } from '../compare.js'

const worker = new Worker(new URL('../workers/draw.js', import.meta.url), { type: 'module' })

compare(false, (url) => {
  const { promise, resolve, reject } = Promise.withResolvers()
  worker.onmessage = ({ data }) => (data.picture ? resolve(data.picture) : reject(new Error(data.error)))
  worker.onerror = ({ message }) => reject(new Error(message))
  worker.postMessage({ url: new URL(url, location.href).href, WIDTH, HEIGHT, TIME })
  return promise
})
