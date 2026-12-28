import path from 'node:path'
import { resolveFile } from '@squeezekit/core'
import { changeHtml, find } from '@squeezekit/core/markup'
import type { HtmlAssetSource, UserConfig } from 'vite'
import { ENVIRONMENT, type Context } from './context.ts'

const ELEMENT = 'model-viewer'
const MODEL = 'src'
const MODELS = { pattern: /\.(?:glb|gltf)$/, name: 'model' }
/** Attributes with other files. Vite copies them, and environment maps get smaller. */
const COPIED = ['poster', 'environment-image', 'skybox-image']
const ATTRIBUTES = [MODEL, ...COPIED]
/** What Vite has to do with a URL. Only the ones that this plugin wrote have it. */
const MARK = '?no-inline'
/** Values that never lead to a file of the project: words of the element, and whole URLs. */
const NO_FILE = /^(?:neutral|legacy|null)$|^(?:[a-z][a-z\d+.-]+:|\/\/)/i
const ANY_FILE = { pattern: /./, name: 'local' }

/**
 * Lets Vite copy the files of `<model-viewer>`, which it does not know. All other values stay
 * as they are, because a URL can also belong to a server.
 */
export function modelViewerConfig(config: UserConfig): UserConfig {
  // The user or another instance of this plugin can have settings for the element too.
  const own = config.html?.additionalAssetSources?.[ELEMENT]
  const added = ATTRIBUTES.filter((name) => !own?.srcAttributes?.includes(name))
  const source: HtmlAssetSource = {
    srcAttributes: added,
    filter: (data) =>
      data.value.endsWith(MARK) || (!added.includes(data.key) && (own?.filter?.(data) ?? true)),
  }
  return { html: { additionalAssetSources: { [ELEMENT]: source } } }
}

/** Uses the smaller files in the `<model-viewer>` elements of an HTML file, and lets Vite copy the rest. */
export function changeModelViewers(
  { config, report, squeeze }: Context,
  code: string,
  id: string,
  watch: (file: string) => void,
): Promise<string> {
  const from = path.dirname(id)
  return changeHtml({
    code,
    id,
    elements: [ELEMENT],
    types: MODELS,
    config,
    async change({ tag }, dialect, output) {
      if (find(tag, 'vite-ignore')) return
      for (const name of ATTRIBUTES) {
        const attribute = find(tag, name)
        const url = attribute?.value
        if (!url || (name !== MODEL && NO_FILE.test(url))) continue
        const resolved = await (name === MODEL
          ? dialect.resolve(url)
          : resolveFile({ url, from, config, types: ANY_FILE, html: true }))
        if (!('file' in resolved)) {
          const line = code.slice(0, tag.start).split('\n').length
          report.skipped(`${report.relative(id)}:${line}`, url, resolved.skip)
          continue
        }
        const { file } = resolved
        // Files in `public/` keep their URL. The smaller ones get the same name.
        if (config.publicDir && !path.relative(config.publicDir, file).startsWith('..')) continue
        const smaller = name === MODEL || ENVIRONMENT.test(file) ? await squeeze(file) : undefined
        output.update(attribute.start, attribute.end, dialect.file(name, smaller ?? file))
        watch(file)
      }
    },
  })
}
