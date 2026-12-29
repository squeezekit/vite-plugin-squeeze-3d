import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import type { GltfJson } from './container.ts'

/** Extensions that glTF Transform can read and write. */
const TRANSFORM = new Set<string>(ALL_EXTENSIONS.map(({ EXTENSION_NAME }) => EXTENSION_NAME))

/**
 * Extensions that refer to nodes, meshes, vertices, morph targets, materials, textures and accessors
 * by number, and to binary data only as `bufferView`. Nothing breaks as long as no number changes.
 * Read the schema of an extension before you add it. `EXT_mesh_manifold` and
 * `EXT_mesh_primitive_edge_visibility` are missing, because they count the corners of triangles, and
 * Meshopt can start a triangle at another corner.
 */
const NUMBERS = new Set([
  // Avatars. `VRM` is version 0.x, and the others belong to 1.0.
  'VRM',
  'VRMC_materials_hdr_emissiveMultiplier',
  'VRMC_materials_mtoon',
  'VRMC_node_constraint',
  'VRMC_springBone',
  'VRMC_springBone_extended_collider',
  'VRMC_springBone_limit',
  'VRMC_vrm',
  'VRMC_vrm_animation',
  // Games and scenes.
  'GODOT_single_root',
  'KHR_animation_pointer',
  'KHR_audio_emitter',
  'KHR_implicit_shapes',
  'KHR_interactivity',
  'KHR_node_hoverability',
  'KHR_node_selectability',
  'KHR_physics_rigid_bodies',
  'MSFT_lod',
  'OMI_audio_ogg_vorbis',
  'OMI_audio_opus',
  'OMI_collider',
  'OMI_environment_sky',
  'OMI_link',
  'OMI_personality',
  'OMI_physics_body',
  'OMI_physics_gravity',
  'OMI_physics_joint',
  'OMI_physics_shape',
  'OMI_seat',
  'OMI_spawn_point',
  'OMI_vehicle_body',
  'OMI_vehicle_hover_thruster',
  'OMI_vehicle_thruster',
  'OMI_vehicle_wheel',
  // Materials, light and technical models.
  'ADOBE_materials_clearcoat_specular',
  'ADOBE_materials_clearcoat_tint',
  'ADOBE_materials_thin_transparency',
  'AGI_articulations',
  'AGI_stk_metadata',
  'CESIUM_primitive_outline',
  'EXT_lights_ies',
  'EXT_lights_image_based',
  'KHR_materials_retroreflection',
  'MSFT_packing_normalRoughnessMetallic',
  'MSFT_packing_occlusionRoughnessMetallic',
])

const isKnown = (name: string): boolean => TRANSFORM.has(name) || NUMBERS.has(name)

/** Every extension in a model with its data, also those that the file does not announce. */
function* extensionsIn(value: unknown): Generator<[name: string, data: unknown]> {
  if (typeof value !== 'object' || value === null) return
  for (const [key, child] of Object.entries(value)) {
    // `extras` can have any content.
    if (key === 'extras') continue
    if (key === 'extensions' && typeof child === 'object' && child !== null) yield* Object.entries(child)
    yield* extensionsIn(child)
  }
}

/** The first extension that glTF Transform would lose. */
export const foreignExtension = ({ extensionsUsed = [] }: GltfJson): string | undefined =>
  extensionsUsed.find((name) => !TRANSFORM.has(name))

/** Whether glTF Transform would lose something of a model. */
export const isForeign = (json: GltfJson): boolean => foreignExtension(json) !== undefined

/** Whether a model has an extension for which all numbers have to stay the same. */
export const needsNumbers = ({ extensionsUsed = [] }: GltfJson): boolean =>
  extensionsUsed.some((name) => NUMBERS.has(name))

/** The first extension that nobody can say anything about here. */
export function unknownExtension(json: GltfJson): string | undefined {
  const found = Array.from(extensionsIn(json), ([name]) => name)
  return [...(json.extensionsUsed ?? []), ...found].find((name) => !isKnown(name))
}

/** Properties of `EXT_structural_metadata` with the number of a buffer view. */
const METADATA = ['values', 'arrayOffsets', 'stringOffsets']

/** The buffer views that images and extensions read themselves. They have to stay as they are. */
export function reservedViews(json: GltfJson): Set<number> {
  const views = new Set<number>()
  const collect = (value: unknown, names: readonly string[]): void => {
    if (typeof value !== 'object' || value === null) return
    for (const [name, child] of Object.entries(value)) {
      if (typeof child === 'number' && names.includes(name)) views.add(child)
      else collect(child, names)
    }
  }
  collect(json.images, ['bufferView'])
  for (const [name, data] of extensionsIn(json)) {
    collect(data, name === 'EXT_structural_metadata' ? METADATA : ['bufferView'])
  }
  return views
}
