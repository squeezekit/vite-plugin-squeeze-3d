import { findInstalled } from './engines/index.ts'
import type { EngineName } from './options.ts'

/** What the plugin has to know about a program that draws splats. All of them read compressed `.ply`. */
export interface Viewer {
  title: string
  packages: string[]
  /** The name of the engine that it is a part of. */
  engine?: EngineName
  /** Whether it reads version 3 of `.spz`: with its own code, only with a script from a CDN, or not at all. */
  spz: 'yes' | 'cdn' | 'no'
}

/** `three` is missing here, because its own loader cannot read compressed `.ply` files. */
export const VIEWERS: readonly Viewer[] = [
  { title: 'Spark', packages: ['@sparkjsdev/spark'], spz: 'yes' },
  { title: 'Babylon.js', packages: ['@babylonjs/core'], engine: 'babylon', spz: 'cdn' },
  { title: 'PlayCanvas', packages: ['playcanvas'], engine: 'playcanvas', spz: 'no' },
  { title: 'GaussianSplats3D', packages: ['@mkkellogg/gaussian-splats-3d'], spz: 'no' },
]

/** The viewers in the `package.json` of a project, and the engines that the user chose. */
export function detectViewers(root: string, engines: readonly EngineName[] = []): Viewer[] {
  const names = findInstalled(
    root,
    VIEWERS.flatMap(({ packages }) => packages),
  )
  return VIEWERS.filter(
    ({ packages, engine }) =>
      packages.some((name) => names.includes(name)) || (engine !== undefined && engines.includes(engine)),
  )
}
