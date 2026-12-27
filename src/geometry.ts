import { Primitive, PropertyType, type Accessor, type Document } from '@gltf-transform/core'
import { EXTMeshoptCompression, KHRMeshQuantization } from '@gltf-transform/extensions'
import { dedup, prune, quantize, reorder, resample, weldPrimitive } from '@gltf-transform/functions'
import { MeshoptEncoder } from 'meshoptimizer'
import type { GeometryFormat } from './options.ts'
import { removeKeys } from './resample.ts'

/** Positions get a grid with this many steps along the longest side of a mesh. */
const POSITION_STEPS = 2 ** 16
/** Rotations are numbers between -1 and 1. */
const ROTATION_STEP = 2 ** -15

/**
 * Removes what is stored twice and what nothing uses. Code can look up parts by their name,
 * so parts with different names stay apart, and empty nodes and unused texture coordinates stay.
 */
export async function clean(document: Document): Promise<void> {
  const { ACCESSOR, TEXTURE, MESH, MATERIAL, SKIN } = PropertyType
  await document.transform(
    dedup({ propertyTypes: [ACCESSOR, TEXTURE], keepUniqueNames: false }),
    dedup({ propertyTypes: [MATERIAL, MESH, SKIN], keepUniqueNames: true }),
    prune({
      keepLeaves: true,
      keepAttributes: true,
      keepIndices: true,
      keepSolidTextures: true,
      keepExtras: true,
    }),
  )
}

/** Rounds numbers to a multiple of a power of two. What is left has many zeros, which compress well. */
function snap(accessor: Accessor, step: number): void {
  const array = accessor.getArray()
  if (!(array instanceof Float32Array)) return
  accessor.setArray(array.map((value) => Math.round(value / step) * step))
}

function stepOf(accessor: Accessor): number {
  const [min, max] = [accessor.getMin([]), accessor.getMax([])]
  const longest = Math.max(...max.map((value, i) => value - min[i]!))
  return longest > 0 ? 2 ** Math.ceil(Math.log2(longest)) / POSITION_STEPS : 0
}

/** Rounds positions and animations so finely that nobody can see it. */
function snapAll(document: Document): void {
  const seen = new Set<Accessor>()
  const once = (accessor: Accessor | null, step?: number): void => {
    if (!accessor || seen.has(accessor)) return
    seen.add(accessor)
    const size = step ?? stepOf(accessor)
    if (size > 0) snap(accessor, size)
  }
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const position = primitive.getAttribute('POSITION')
      if (!position) continue
      // The changes of a morph target need the same grid as the shape itself.
      const step = stepOf(position)
      once(position, step)
      for (const target of primitive.listTargets()) once(target.getAttribute('POSITION'), step)
    }
  }
  for (const animation of document.getRoot().listAnimations()) {
    for (const channel of animation.listChannels()) {
      const output = channel.getSampler()?.getOutput() ?? null
      const path = channel.getTargetPath()
      if (path === 'rotation') once(output, ROTATION_STEP)
      else if (path === 'translation') once(output)
    }
  }
}

/** glTF allows small numbers for texture coordinates, colors and weights, but not for directions. */
const isQuantized = (document: Document): boolean =>
  document
    .getRoot()
    .listMeshes()
    .flatMap((mesh) => mesh.listPrimitives())
    .flatMap((primitive) => [primitive.getAttribute('NORMAL'), primitive.getAttribute('TANGENT')])
    .some((accessor) => accessor && !(accessor.getArray() instanceof Float32Array))

/**
 * Stores triangles and animations with fewer bytes.
 *
 * Positions stay in the space of their mesh. Quantized ones would need another scale at each
 * node, and code that uses the geometry of a mesh by itself would show it in the wrong size.
 * Morph targets stay floating point numbers, because PixiJS 3D cannot read others.
 */
export async function squeezeGeometry(document: Document, format: GeometryFormat): Promise<void> {
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      // Without normals, engines draw flat triangles, and for that no corners may be shared.
      if (primitive.getMode() === Primitive.Mode.TRIANGLES && primitive.getAttribute('NORMAL')) {
        weldPrimitive(primitive)
      }
    }
  }
  await document.transform(resample({ resample: removeKeys, cleanup: false }))
  const meshopt = format === 'meshopt'
  if (meshopt) {
    await MeshoptEncoder.ready
    await document.transform(reorder({ encoder: MeshoptEncoder, target: 'size', cleanup: false }))
    snapAll(document)
  }
  await document.transform(
    quantize({
      pattern: /^(?:NORMAL|TANGENT|TEXCOORD_\d+|COLOR_\d+|JOINTS_\d+|WEIGHTS_\d+)$/,
      patternTargets: /^$/,
      // Numbers with 16 bits take the same space with all of their bits. Meshopt is better with fewer.
      quantizeNormal: meshopt ? 10 : 16,
      quantizeTexcoord: meshopt ? 14 : 16,
      quantizeColor: meshopt ? 8 : 16,
      cleanup: false,
    }),
  )
  // glTF Transform 4.5 only looks at the positions to decide about this extension.
  if (isQuantized(document)) document.createExtension(KHRMeshQuantization).setRequired(true)
  if (meshopt && document.getRoot().listAccessors().length > 0) {
    document
      .createExtension(EXTMeshoptCompression)
      .setRequired(true)
      .setEncoderOptions({ method: EXTMeshoptCompression.EncoderMethod.QUANTIZE })
  }
}
