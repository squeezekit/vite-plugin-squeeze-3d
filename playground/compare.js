// Draws every file with one engine, and compares each with the original in the same engine.
const byName = (files) =>
  Object.fromEntries(Object.entries(files).map(([file, url]) => [file.replace(/^.+\/|\.glb$/g, ''), url]))
const models = byName(import.meta.glob('./models/*.glb', { query: '?url', import: 'default', eager: true }))
/** Environment maps. Not every engine reads both formats. */
export const hdr = byName(
  import.meta.glob('./light/*.hdr', { query: '?url', import: 'default', eager: true }),
)
export const exr = byName(
  import.meta.glob('./light/*.exr', { query: '?url', import: 'default', eager: true }),
)
const isOriginal = (name) => name.startsWith('original')

/** The moment of the animation in seconds, and the size of the pictures. */
export const TIME = 0.7
export const [WIDTH, HEIGHT] = [640, 400]

/** `?webgpu` at the end of the address uses WebGPU. */
export const WEBGPU = location.search === '?webgpu'

export const wait = (ms) => new Promise((done) => setTimeout(done, ms))

function copy(canvas) {
  const picture = Object.assign(document.createElement('canvas'), { width: WIDTH, height: HEIGHT })
  const context = picture.getContext('2d', { willReadFrequently: true })
  context.drawImage(canvas, 0, 0, WIDTH, HEIGHT)
  return { picture, pixels: context.getImageData(0, 0, WIDTH, HEIGHT).data }
}

/** The average difference of the colors, and how many percent of the pixels are clearly different. */
function difference(a, b) {
  let [sum, large] = [0, 0]
  for (let i = 0; i < a.length; i += 4) {
    const most = Math.max(...[0, 1, 2].map((k) => Math.abs(a[i + k] - b[i + k])))
    sum += most
    if (most > 24) large++
  }
  const count = a.length / 4
  return { average: Number((sum / count).toFixed(3)), large: Number(((large / count) * 100).toFixed(3)) }
}

/**
 * `render` loads a file and returns the canvas with its picture. The result is in `window.report`.
 * `isWebGPU` is what the engine says, because some of them silently use WebGL instead.
 */
export async function compare(isWebGPU, render, ...groups) {
  const errors = []
  const { error } = console
  console.error = (...args) => {
    errors.push(args.join(' '))
    error(...args)
  }
  const rows = []
  let original
  const files = (groups.length > 0 ? groups : [models]).flatMap((group) =>
    Object.entries(group).toSorted(([a], [b]) => isOriginal(b) - isOriginal(a)),
  )
  for (const [name, url] of files) {
    errors.length = 0
    const row = { name }
    try {
      const { picture, pixels } = copy(await Promise.race([render(url), wait(15_000)]))
      if (isOriginal(name)) original = pixels
      Object.assign(row, difference(pixels, original))
      const figure = document.createElement('div')
      figure.append(`${name}: ${row.average}, ${row.large}%`, picture)
      document.body.append(figure)
    } catch (reason) {
      errors.push(String(reason?.stack ?? reason))
    }
    if (errors.length > 0) row.errors = [...new Set(errors)]
    rows.push(row)
  }
  const requests = performance.getEntriesByType('resource').map((entry) => entry.name)
  // Nothing may come from a CDN.
  const outside = requests.filter((url) => /^https?:/.test(url) && !url.startsWith(location.origin))
  window.report = { device: isWebGPU ? 'WebGPU' : 'WebGL', rows, outside }
  document.title = 'done'
}
