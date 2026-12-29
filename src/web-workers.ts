import path from 'node:path'
import { originOf } from '@squeezekit/core'
import type { Plugin, Rolldown } from 'vite'
import { decodersInCode, filesInCode, watched, type Place, type Shared } from './code.ts'
import { ENVIRONMENT, MODEL } from './context.ts'
import { ENGINES, type DecoderNeeds, type Engine } from './engines/index.ts'
import { NAME } from './options.ts'
import { VIEWERS } from './viewers.ts'

/** How Vite recognizes imports such as `./viewer?worker&inline`. */
const WORKER = /[?&](?:shared)?worker(?:&|$)/
const SHARED = /[?&]sharedworker(?:&|$)/
const INLINE = /[?&]inline\b/
const NEW_SHARED = /\bnew\s+SharedWorker\s*\(\s*new\s+URL\s*\(\s*(['"`])([^'"`]+)\1\s*,\s*import\.meta\.url/g

/** Why a worker cannot use the decoders for KTX2. */
const IS_SHARED = 'a SharedWorker cannot start other workers in Chrome and Edge'
const IS_INLINED = '"?worker&inline" makes it a part of another script'

/** This package in the plugins of a worker: from the user, or from `@squeezekit/vite-plugin-squeeze`. */
const OTHERS = [NAME, `${NAME}:worker`]

/** The packages that open models or splats. */
const PROGRAMS = new Set([
  ...[...Object.values(ENGINES), ...VIEWERS].flatMap(({ packages }) => packages),
  'three-stdlib',
])

type Bundle = Rolldown.OutputBundle

/** What the page has to know about a worker after it was built. */
interface WorkerFacts {
  /** The path of the module that it starts with. */
  input: string
  /** Its first script in the output. An inlined worker has none there. */
  entry: string
  /** The workers that are a text in its scripts. */
  inlined: readonly string[]
  /** The originals of its files, and whether it uses the copy for far away. */
  files: ReadonlyMap<string, { file: string; far: boolean }>
  /** The decoders that work there. */
  decoders: DecoderNeeds
  /** Why it opens models, but cannot use the decoders for KTX2. */
  limit: string | undefined
  /** Whether it has any package that opens these files. */
  hasProgram: boolean
}

const pathOf = (id: string): string => id.split('?')[0]!

const isProgram = (id: string): boolean => {
  const [, name] = /.*[\\/]node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)/.exec(id) ?? []
  return name !== undefined && PROGRAMS.has(name.replace('\\', '/'))
}

/** Whether scripts with these modules open models. */
const opensModels = (engines: readonly Engine[], modules: readonly string[]): boolean =>
  modules.some((id) => engines.some((engine) => engine.modules.test(id.replaceAll('\\', '/'))))

/** The modules of the workers that these scripts contain as a text. */
const inlinedIn = (bundle: Bundle): string[] =>
  Object.values(bundle).flatMap((file) =>
    file.type === 'chunk'
      ? file.moduleIds.filter((id) => WORKER.test(id) && INLINE.test(id)).map((id) => pathOf(id))
      : [],
  )

/**
 * Changes the files in the code of workers, and connects the decoders there. Vite builds each worker alone,
 * before it writes the page, and only with the plugins in `worker.plugins`.
 */
export class WebWorkers {
  /** With `vite build --watch`, a worker is only built again when it changes, so this stays until then. */
  readonly #facts = new Map<string, WorkerFacts>()
  /** Why some workers cannot use the decoders for KTX2, by the paths of their modules. */
  readonly #limits = new Map<string, string>()
  readonly #shared: Shared

  constructor(shared: Shared) {
    this.#shared = shared
  }

  /** Sees the workers right before Vite builds them. A worker can start others. */
  get #finder(): Pick<Required<Plugin>, 'load' | 'transform'> {
    const limits = this.#limits
    // An inlined worker has no address, so it can only load files when their URL is a whole one.
    const hasServer = (): boolean => /^(?:https?:)?\/\//i.test(this.#shared.config.base)
    return {
      load: {
        filter: { id: WORKER },
        handler(id) {
          if (SHARED.test(id)) limits.set(pathOf(id), IS_SHARED)
          else if (INLINE.test(id) && !hasServer()) limits.set(pathOf(id), IS_INLINED)
          return undefined
        },
      },
      transform: {
        filter: { code: /\bnew\s+SharedWorker\b/ },
        async handler(code, id) {
          for (const [, , url = ''] of code.matchAll(NEW_SHARED)) {
            const file = await this.resolve(url, id)
            if (file) limits.set(pathOf(file.id), IS_SHARED)
          }
          return undefined
        },
      },
    }
  }

  /** The plugin for the page. */
  get plugin(): Plugin {
    return {
      name: `${NAME}:workers`,
      apply: 'build',
      enforce: 'pre',
      config: () => ({ worker: { plugins: () => this.#pluginsForWorker() } }),
      ...this.#finder,
    }
  }

  /** Vite asks for these once for each worker. */
  #pluginsForWorker(): Plugin[] {
    const shared = this.#shared
    const facts = this.#facts
    const limits = this.#limits
    const files = new Map<string, { file: string; far: boolean }>()
    let input = ''
    const engines = (): Engine[] => shared.context.engines.filter(({ onlyInPage }) => !onlyInPage)
    const decoders = (): DecoderNeeds => {
      // Without any engine, the plugin says what is missing.
      if (shared.context.engines.length > 0 && engines().length === 0) return { meshopt: false, ktx2: false }
      return { meshopt: true, ktx2: !limits.has(input) }
    }
    const place: Place = {
      isWorker: true,
      needs: () => {
        const [{ needs }, { meshopt, ktx2 }] = [shared.context, decoders()]
        return { meshopt: needs.meshopt && meshopt, ktx2: needs.ktx2 && ktx2 }
      },
      engines,
      squeeze: async (hook, file, far) => {
        const created = await watched(hook, shared.context, file, { decoders: decoders(), far })
        if (created) files.set(`${file}${far ? '?far' : ''}`, { file, far })
        return created
      },
    }
    const common = {
      enforce: 'pre',
      applyToEnvironment: (environment) =>
        !environment.getTopLevelConfig().plugins.some(({ name }) => OTHERS.includes(name)),
    } satisfies Partial<Plugin>
    return [
      {
        ...common,
        name: `${NAME}:files-in-worker`,
        buildStart(options) {
          input = pathOf(Object.values(options.input)[0] ?? '')
        },
        ...filesInCode(shared, place),
        generateBundle(_, bundle) {
          const modules = [...this.getModuleIds()]
          const entry = Object.values(bundle).find((file) => file.type === 'chunk' && file.isEntry)
          const one: WorkerFacts = {
            input,
            entry: entry?.fileName ?? '',
            inlined: inlinedIn(bundle),
            files,
            decoders: decoders(),
            limit: opensModels(engines(), modules) ? limits.get(input) : undefined,
            hasProgram: modules.some(isProgram),
          }
          // The build for a server can give the same worker another name.
          facts.set(`${input}\n${one.entry}`, one)
        },
      },
      { ...common, name: `${NAME}:decoders-in-worker`, ...decodersInCode(shared, place) },
      { ...common, name: `${NAME}:workers-in-worker`, ...this.#finder },
    ]
  }

  /** The workers in an output. Vite leaves out those that no code starts. */
  #in(bundle: Bundle): WorkerFacts[] {
    const all = [...this.#facts.values()].toReversed()
    const found = new Set(all.filter(({ entry }) => entry in bundle))
    const queue = [...inlinedIn(bundle), ...[...found].flatMap(({ inlined }) => inlined)]
    for (let input = queue.pop(); input !== undefined; input = queue.pop()) {
      const one = all.find((facts) => facts.input === input)
      if (!one || found.has(one)) continue
      found.add(one)
      queue.push(...one.inlined)
    }
    return [...found].toSorted((a, b) => (a.input < b.input ? -1 : 1))
  }

  /**
   * Prints what a user has to know about the workers of a page. Returns the decoders that its models in
   * `public/` can have, because nobody knows whether the page or a worker loads them.
   */
  async finish(hook: Rolldown.PluginContext, bundle: Bundle, inPublic: string[]): Promise<DecoderNeeds> {
    const { context, config } = this.#shared
    const { report } = context
    const workers = this.#in(bundle)
    for (const { input, files, decoders, hasProgram } of workers) {
      const name = report.relative(input)
      for (const { file, far } of files.values()) {
        // In watch mode, only the page may be new, and the report starts from the beginning.
        await watched(hook, context, file, { decoders, far })
        if (hasProgram || ENVIRONMENT.test(file)) continue
        report.note(
          file,
          `${name} loads it, but has no engine. If this code reads the file itself, add the file to "exclude".`,
        )
      }
    }

    const limited = workers.filter(({ limit }) => limit)
    if (limited.length === 0 || !context.needs.ktx2) return { meshopt: true, ktx2: true }
    const withKtx2 = (files: readonly string[]): string =>
      [...new Set(files)]
        .filter((file) => MODEL.test(file) && context.decodersOf(file).ktx2)
        .map((file) => report.relative(file))
        .toSorted()
        .join(', ')
    const modules = Object.values(bundle).flatMap((file) => (file.type === 'chunk' ? file.moduleIds : []))
    const originals = Object.values(bundle)
      .flatMap((file) => (file.type === 'asset' ? file.originalFileNames : []))
      .flatMap((name) => originOf(path.resolve(config.root, name)) ?? [])
    // A page without an engine can only send the URLs of its models to a worker.
    const sent = opensModels(context.engines, modules) ? '' : withKtx2(originals)
    for (const { input, limit, files } of limited) {
      const changed = withKtx2([...inPublic, ...Array.from(files.values(), ({ file }) => file)])
      if (!changed && !sent) continue
      report.warn(
        `${report.relative(input)} cannot use the decoder for KTX2, because ${limit}. ` +
          (changed && `So these models have WebP textures: ${changed}. `) +
          (sent && `It cannot open these models of the page: ${sent}. Set "textures" to "webp" for them. `) +
          "new Worker(new URL('…', import.meta.url)) has no such limit.",
      )
    }
    return { meshopt: true, ktx2: false }
  }
}
