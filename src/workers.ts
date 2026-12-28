import { Worker, type WorkerOptions } from 'node:worker_threads'

/** What a worker answers. */
export type Answer<Result> = { result: Result } | { error: string }

/** Runs jobs that take long in workers. Each worker does one job at a time. */
export class Workers<Job, Result> {
  readonly #file: string
  readonly #title: string
  readonly #options: WorkerOptions
  readonly #idle: Worker[] = []

  /** `file` is the name of a module in this folder, without its ending. */
  constructor(file: string, title: string, options: WorkerOptions = {}) {
    this.#file = file
    this.#title = title
    this.#options = options
  }

  async run(job: Job): Promise<Result> {
    const worker = this.#idle.pop() ?? this.#start()
    // Node.js must wait for a file, but not for a worker that has nothing to do.
    worker.ref()
    try {
      const result = await new Promise<Result>((done, fail) => {
        const stopped = (code: number): void => fail(new Error(`${this.#title} stopped with ${code}`))
        worker.once('error', fail)
        worker.once('exit', stopped)
        worker.once('message', (answer: Answer<Result>) => {
          worker.off('error', fail).off('exit', stopped)
          if ('result' in answer) done(answer.result)
          else fail(new Error(answer.error))
        })
        worker.postMessage(job)
      })
      worker.unref()
      this.#idle.push(worker)
      return result
    } catch (error) {
      // After an error, nobody knows what state the worker is in.
      void worker.terminate()
      throw error
    }
  }

  #start(): Worker {
    const name = `./${this.#file}.${import.meta.url.endsWith('.ts') ? 'ts' : 'js'}`
    const worker = new Worker(new URL(name, import.meta.url), this.#options)
    if (this.#options.stdout) worker.stdout.resume()
    if (this.#options.stderr) worker.stderr.resume()
    return worker
  }

  /** Stops the workers that have nothing to do. A later job starts new ones. */
  async close(): Promise<void> {
    await Promise.all(this.#idle.splice(0).map((worker) => worker.terminate()))
  }
}
