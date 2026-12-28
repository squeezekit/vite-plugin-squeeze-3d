import { parentPort } from 'node:worker_threads'
import { encodeToKTX2 } from 'ktx2-encoder'
import type { Answer } from './workers.ts'

/** What the encoder has to do. The pixels have four channels. */
export interface Ktx2Job {
  pixels: Uint8Array
  width: number
  height: number
  /** ETC1S is small. UASTC needs more bytes, but keeps details. */
  codec: 'etc1s' | 'uastc'
  /** Tells people's eyes and numbers for a shader apart. */
  use: 'color' | 'data' | 'normal'
}

const port = parentPort!
const answer = (message: Answer<Uint8Array>): void => port.postMessage(message)
port.on('message', async (job: Ktx2Job) => {
  try {
    const { width, height, codec, use } = job
    const uastc = codec === 'uastc'
    const result = await encodeToKTX2(job.pixels, {
      isUASTC: uastc,
      generateMipmap: true,
      isPerceptual: use === 'color',
      isSetKTX2SRGBTransferFunc: use === 'color',
      isNormalMap: use === 'normal',
      // The highest quality for ETC1S. For UASTC, a small loss gives much smaller files.
      qualityLevel: 255,
      needSupercompression: uastc,
      enableRDO: uastc && use !== 'normal',
      rdoQualityLevel: 1,
      imageDecoder: async (data) => ({ data, width, height }),
    })
    answer({ result })
  } catch (error) {
    answer({ error: error instanceof Error ? error.message : String(error) })
  }
})
