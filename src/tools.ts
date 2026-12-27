/**
 * What `@squeezekit/vite-plugin-squeeze` needs from this package. It can change in
 * every version, so do not use it in a project.
 */
import path from 'node:path'
import { readContainer } from './container.ts'
import { BABYLON_KTX2_FILES } from './engines/babylon.ts'
import { ownDir } from './ktx2.ts'
import { measure } from './measure.ts'
import { imageSlots } from './model.ts'
import { measureTexture } from './textures.ts'

export { findInstalled } from './engines/index.ts'
export { packageDir, versionOf } from './ktx2.ts'
export { measureTexture, type TextureMeasures } from './textures.ts'

/** The settings of Babylon.js for KTX2, with a file for each. */
export const babylonKtx2 = (): Record<keyof typeof BABYLON_KTX2_FILES, string> =>
  Object.fromEntries(
    Object.entries(BABYLON_KTX2_FILES).map(([setting, file]) => [
      setting,
      path.join(ownDir('babylon'), file),
    ]),
  ) as Record<keyof typeof BABYLON_KTX2_FILES, string>

export interface ModelMeasures {
  triangles: number
  drawCalls: number
  /** Bytes on the graphics card, for triangles and textures. */
  memory: number
}

/** Reads a `.glb` or `.gltf` file and counts what an engine does with it. */
export async function measureModel(file: string): Promise<ModelMeasures> {
  const { json, images } = await readContainer(file)
  const { triangles, drawCalls, geometry } = measure(json)
  // Images that no material uses never reach the graphics card.
  const visible = imageSlots(json)
  const textures = await Promise.all(images.filter((_, index) => visible.has(index)).map(measureTexture))
  return {
    triangles,
    drawCalls,
    memory: textures.reduce((sum, texture) => sum + (texture?.memory ?? 0), geometry),
  }
}
