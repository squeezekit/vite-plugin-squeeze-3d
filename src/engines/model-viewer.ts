import path from 'node:path'
import { lines, quote, type Engine } from './engine.ts'

/** The element of Google. It has three.js inside, but sets its own places for decoders. */
export const modelViewer: Engine = {
  name: 'model-viewer',
  title: '<model-viewer>',
  packages: ['@google/model-viewer'],
  avif: true,
  halfFloatLight: true,
  onlyInPage: true,
  imports: /^@google\/model-viewer(?:\/|$)/,
  // The package has a version for bundlers, and others with three.js in the same file.
  modules: /\/@google\/model-viewer\/(?:lib\/model-viewer|dist\/model-viewer(?:-module)?(?:\.min)?)\.js$/,
  async wrap(original, { resolve, url, folder, packageDir, needs }) {
    // Servers do not send a file that ends with `.cjs` as a script.
    const meshopt = path.join(packageDir('meshoptimizer'), 'meshopt_decoder.cjs')
    const basis = 'three/examples/jsm/libs/basis/basis_transcoder'
    // The transcoder has to fit to the loader, so it comes from the same three.js.
    const files = needs.ktx2 ? await Promise.all([resolve(`${basis}.js`), resolve(`${basis}.wasm`)]) : []
    return lines(
      `import { ModelViewerElement } from ${quote(original)}`,
      needs.meshopt && `import meshoptUrl from ${quote(await url(meshopt, 'meshopt_decoder.js'))}`,
      `export * from ${quote(original)}`,
      // Pages can set their own places in this object before the element loads.
      'const own = globalThis.ModelViewerElement ?? {}',
      needs.meshopt && 'ModelViewerElement.meshoptDecoderLocation = own.meshoptDecoderLocation ?? meshoptUrl',
      needs.ktx2 &&
        `ModelViewerElement.ktx2TranscoderLocation = own.ktx2TranscoderLocation ?? ${await folder('basis', files)}`,
    )
  },
}
