import { parentPort } from 'node:worker_threads'
import { squeezeSplats, type KeptSplats, type SplatJob, type SqueezedSplats } from './splats.ts'
import type { Answer } from './workers.ts'

const port = parentPort!
port.on('message', (job: SplatJob) => {
  let answer: Answer<SqueezedSplats | KeptSplats>
  const buffers: ArrayBuffer[] = []
  try {
    const result = squeezeSplats(job)
    // Files with splats are large, so nobody should copy them.
    if ('data' in result) buffers.push(result.data.buffer)
    answer = { result }
  } catch (error) {
    answer = { error: error instanceof Error ? error.message : String(error) }
  }
  port.postMessage(answer, buffers)
})
