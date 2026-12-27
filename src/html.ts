import path from 'node:path'
import { changeHtml, find } from '@squeezekit/core/markup'
import type { UserConfig } from 'vite'
import type { Context } from './context.ts'

const ELEMENT = 'model-viewer'
/** What Vite has to do with a URL. Only the ones that this plugin wrote have it. */
const MARK = '?no-inline'

/**
 * Lets Vite copy the files of `<model-viewer>`, which it does not know. All other values stay
 * as they are, because a URL can also belong to a server.
 */
export function modelViewerConfig(config: UserConfig): UserConfig | undefined {
  // The user or another instance of this plugin was faster.
  if (config.html?.additionalAssetSources?.[ELEMENT]) return undefined
  const source = { srcAttributes: ['src'], filter: ({ value }: { value: string }) => value.endsWith(MARK) }
  return { html: { additionalAssetSources: { [ELEMENT]: source } } }
}

/** Uses the smaller models in the `<model-viewer>` elements of an HTML file. */
export function changeModelViewers(
  { config, report, squeeze }: Context,
  code: string,
  id: string,
  pattern: RegExp,
  watch: (file: string) => void,
): Promise<string> {
  return changeHtml({
    code,
    id,
    elements: [ELEMENT],
    types: { pattern, name: 'model' },
    config,
    async change({ tag }, dialect, output) {
      const src = find(tag, 'src')
      if (!src?.value || find(tag, 'vite-ignore')) return
      const resolved = await dialect.resolve(src.value)
      if (!('file' in resolved)) {
        const line = code.slice(0, tag.start).split('\n').length
        report.skipped(`${report.relative(id)}:${line}`, src.value, resolved.skip)
        return
      }
      const { file } = resolved
      // Models in `public/` get smaller under the same name.
      if (config.publicDir && !path.relative(config.publicDir, file).startsWith('..')) return
      const model = await squeeze(file)
      output.update(src.start, src.end, dialect.file('src', model ?? file))
      watch(file)
    },
  })
}
