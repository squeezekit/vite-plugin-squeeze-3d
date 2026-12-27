import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { searchForWorkspaceRoot } from 'vite'
import type { EngineName } from '../options.ts'
import { babylon } from './babylon.ts'
import type { Engine } from './engine.ts'
import { modelViewer } from './model-viewer.ts'
import { pixi3d } from './pixi3d.ts'
import { playcanvas } from './playcanvas.ts'
import { three } from './three.ts'

export type { DecoderNeeds, Engine, EngineTools } from './engine.ts'

export const ENGINES: Record<EngineName, Engine> = {
  three,
  babylon,
  playcanvas,
  pixi3d,
  'model-viewer': modelViewer,
}

/**
 * Which of these packages a project uses, by the nearest `package.json` that has any of them.
 * In a monorepo, that can be the one at the top.
 */
export function findInstalled(root: string, names: readonly string[]): string[] {
  const top = searchForWorkspaceRoot(root)
  for (let dir = root; ; dir = path.dirname(dir)) {
    const file = path.join(dir, 'package.json')
    if (existsSync(file)) {
      const { dependencies, devDependencies, peerDependencies } = JSON.parse(
        readFileSync(file, 'utf8'),
      ) as Record<string, Record<string, string> | undefined>
      const installed = { ...peerDependencies, ...devDependencies, ...dependencies }
      const found = names.filter((name) => name in installed)
      if (found.length > 0) return found
    }
    if (dir === top || dir === path.dirname(dir)) return []
  }
}

export function detectEngines(root: string): Engine[] {
  const engines = Object.values(ENGINES)
  const names = findInstalled(
    root,
    engines.flatMap(({ packages }) => packages),
  )
  return engines.filter(({ packages }) => packages.some((name) => names.includes(name)))
}
