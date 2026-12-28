import { parentPort } from 'node:worker_threads'
import {
  squeezeEnvironment,
  type EnvironmentJob,
  type KeptEnvironment,
  type SqueezedEnvironment,
} from './environment.ts'
import type { Answer } from './workers.ts'

const port = parentPort!
const answer = (message: Answer<SqueezedEnvironment | KeptEnvironment>): void => port.postMessage(message)
port.on('message', (job: EnvironmentJob) => {
  try {
    answer({ result: squeezeEnvironment(job) })
  } catch (error) {
    answer({ error: error instanceof Error ? error.message : String(error) })
  }
})
