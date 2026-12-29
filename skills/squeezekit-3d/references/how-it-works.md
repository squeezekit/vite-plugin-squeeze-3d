# How it works

1. **Find models.** The plugin sees `.glb`, `.gltf`, `.vrm` and `.vrma` files in imports with `?url`, in `import.meta.glob`, in `new URL('./robot.glb', import.meta.url)`, in `<model-viewer>` elements of HTML files, and in `public/`.
2. **Clean up.** It removes data that nothing uses, and data that is stored twice. Names, empty nodes, extras and materials stay, because your code can look for them. [Avatars](#avatars-and-other-extensions) keep all of their parts.
3. **Shrink triangles.** Normals, tangents, texture coordinates, colors and weights get smaller numbers. Positions keep their size and place, so `model.nodes.Ring.geometry`, physics and instancing work as before.
4. **Shrink animations.** Keys that an engine can calculate from others are removed. The movement stays the same, also in engines that calculate rotations in a simpler way than glTF asks for.
5. **Encode textures.** What a material uses as colors may lose a little, and the quality goes up until details stay. Normal maps, roughness and other numbers stay exactly the same, except with KTX2.
6. **Write one file.** A `.gltf` file with its `.bin` file and textures becomes one `.glb` file. The result goes to a cache, so the next build is fast. A new file is only used when it is smaller, or needs much less memory.

Nothing changes in `vite dev`.

## Copies for far away

A model that is small on the screen does not need all of its triangles. Add `far` to an import, and you get the URL of a second file with fewer triangles and smaller textures:

```js
import robotUrl from './robot.glb?url'
import robotFarUrl from './robot.glb?url&far'
```

Your code decides when to show which one. In three.js, `LOD` does this:

```js
import { Box3, LOD, MathUtils, Vector3 } from 'three'

const lod = new LOD()
scene.add(lod)

// The copy is small, so the game can start with it.
const far = await loader.loadAsync(robotFarUrl)
const size = Math.max(...new Box3().setFromObject(far.scene).getSize(new Vector3()).toArray())
// From here on, the model has less than 100 pixels on the screen.
const angle = MathUtils.degToRad(camera.fov / 2)
const distance = (size * renderer.domElement.height) / 100 / 2 / Math.tan(angle)
lod.addLevel(far.scene, distance)

const near = await loader.loadAsync(robotUrl)
lod.addLevel(near.scene, 0)
```

In Babylon.js, load both, and choose before each picture:

```js
scene.onBeforeRenderObservable.add(() => {
  const isFar = Vector3.Distance(camera.globalPosition, near.absolutePosition) > distance
  near.setEnabled(!isFar)
  far.setEnabled(isFar)
})
```

In PlayCanvas, do the same with `entity.enabled`. If a model never comes close, only import its copy.

**What it saves.** We measured five models with 23,000 to 96,000 triangles. Their copies have 74% to 94% fewer triangles, and the files are 69% to 94% smaller than the normal ones. Four of them need less than a fifth of the memory on the graphics card.

**What it does not save.** A copy has as many draw calls as the model. With 400 models on the screen, three.js on an Apple M5 needed 43% and 33% less time for two models with 7 and 3 draw calls. With 100 models that have 20 to 141 draw calls each, it needed 0% to 13% less, because the engine was busy with the draw calls. The [report](options.md#report) shows both numbers. Copies help most when a model has many triangles and few draw calls, or when the download or the memory matters.

**What stays.** Names, nodes, bones, morph targets, materials and animations are the same in both files. Elbows can still bend, and parts that touch each other stay together. If a model moves, play the same animation in both.

**The size.** A copy is made for up to 100 pixels on the screen, for the longest side of the whole model without an animation. The option [`far`](options.md#far) changes this, also for single models. Screens with a high resolution have more pixels, so use the height of the canvas and not of the page.

**Models that keep their triangles.** In [avatars](#avatars-and-other-extensions), in models with other extensions from the list there, and in models that are already compressed, only the textures get smaller. The same is true for `geometry: false`. Parts without normals, or with their own attributes such as `_BARYCENTRIC`, keep their triangles too. The report says so.

**Where it works.** In imports, in `import.meta.glob` with `query: '?url&far'`, in `new URL('./robot.glb?far', import.meta.url)`, and in workers. Files in `public/` get no copies. In `vite dev`, the URL opens the original. TypeScript needs these types, next to `vite/client`:

```ts
/// <reference types="@squeezekit/vite-plugin-squeeze-3d/client" />
```

**Copies in one file.** glTF has the extension `MSFT_lod` for this, and the plugin does not write it. three.js, PlayCanvas and `<model-viewer>` ignore it. Babylon.js uses it to show something early, and then always replaces it with the full model.

## Avatars and other extensions

VRM adds bones, expressions, spring bones and toon materials to a glTF file. It refers to nodes, vertices, morph targets, materials and textures by their number. So the plugin works in another way here: **every number stays**, and only the way to store the data changes.

- Nothing is removed, joined or sorted. An unused texture stays, too.
- Morph targets only store the vertices that move. This saves most in avatars, because a face often has more than 50 morph targets, and each moves a small part.
- Animations in `.vrma` files lose keys that an engine can calculate.
- Toon materials, outlines and the first-person view look the same, and spring bones swing in the same way.
- The thumbnail of an avatar becomes WebP, also with `mode: 'full'`, because pages show it as an image.

`three-vrm` opens the new files without any setup, and the plugin connects the decoders for `'small'` and `'full'`. VRM 0.x and 1.0 both work. An avatar that the plugin cannot read, for example because an app has encrypted it, stays as it is with a warning.

**Downloads.** Other programs may not open the new files, because they need WebP or Meshopt. If people can download an avatar from your page to use it somewhere else, use [`exclude`](options.md#exclude) for it.

**Other extensions.** The same way works for models with `KHR_animation_pointer`, `KHR_audio_emitter`, `KHR_interactivity`, `KHR_physics_rigid_bodies`, `MSFT_lod`, `CESIUM_primitive_outline`, and the extensions of OMI and Godot. Sounds and other data in the file stay exactly the same. If a model uses an extension that the plugin does not know, only its textures change, and the report names the extension. If you need one, please [open an issue](https://github.com/squeezekit/vite-plugin-squeeze-3d/issues).

## Light and backgrounds

Files that end with `.hdr` and `.exr` contain the light around a scene. The plugin finds them in the same places as models, and in `environment-image` and `skybox-image` of `<model-viewer>`. They keep their format and the end of their name, because your code chooses the loader. Every new file is opened again and compared before it is used. It has to be at least 3% smaller, or the original stays.

**`.hdr` files** are often packed well, and only change without settings when a program wrote them without compression.

**`.exr` files** get smaller without a loss:

- They use the better one of ZIP and PIZ. Babylon.js loads a script from a CDN to open ZIP. If you use it, or if the plugin does not know your engine, only files that already had ZIP can get it.
- Smaller copies of the picture inside the file, and channels that engines do not show, are removed. The report names the channels.
- Numbers with 32 bits are stored with 16 bits when they are exactly the same.
- Tiles become rows, so Babylon.js can open these files too.

Files with several parts, or with the compressions DWA, B44 and PXR24, stay as they are. The verbose report says why.

**When to use settings.** Light on matte and slightly shiny objects has no details, so [`maxSize`](options.md#environments) can be 1024 or 512. A new pixel is the average of the old ones, so a small bright sun gives as much light as before. For a background or a mirror, keep the size and use `lossy`. If you need both, use two files: a small one for the light, and a large one for the background.

**Hosts and compression.** Brotli makes `.hdr` files another 20% to 60% smaller, but many hosts do not use it for them. Check whether the answer of your server has `content-encoding`.

## Gaussian splats

Scans of real places are often saved as Gaussian splats: many small, soft ellipses with a color. Most programs write them into `.ply` files with 56 to 248 bytes for each splat. The plugin finds these files in imports, in `new URL()` and in `public/`, and writes them with 16 to 61 bytes.

| Viewer           | Compressed `.ply` | `.spz`                                 | `splats: 'auto'`                                    |
| ---------------- | ----------------- | -------------------------------------- | --------------------------------------------------- |
| Spark            | Yes               | Yes                                    | `.ply`, or `.spz` with `mode: 'small'` and `'full'` |
| Babylon.js       | Yes               | With a script that it loads from a CDN | `.ply`                                              |
| PlayCanvas       | Yes               | No                                     | `.ply`                                              |
| GaussianSplats3D | Yes               | Only an older version                  | `.ply`                                              |
| three.js alone   | No                | With its `SPZLoader`                   | Stays as it is                                      |

The plugin looks for these viewers in your `package.json`. If there are several, it uses what all of them read. For Babylon.js and PlayCanvas, [`engine`](options.md#engine) works too.

**What changes.** Every number is stored with fewer bits. This is hard to see: colors differ by about one step of 255 on average. Splats that nobody can see are removed, and the report counts them. The order of the splats also changes. If your code uses the number of a splat, for example to hide some of them, use [`exclude`](options.md#exclude).

**`.ply` or `.spz`.** Without reflections, both have the same size. Reflections are the numbers that change a color with the direction, also called spherical harmonics. With them, `.spz` is about a third smaller. It is always compressed with gzip, so a server cannot make it smaller.

**Splats far away.** A compressed `.ply` file stores positions in groups, and one splat far away would move its whole group. The plugin puts such splats into their own groups. Invisible splats fill these, so a viewer can count some more. When splats are too far away for `.spz`, they become `.ply`, and the report says so.

**three.js alone.** Its `GaussianSplatPLYLoader` cannot read compressed files. Set `splats: 'spz'`, import the file with `?url`, and open it with `SPZLoader`. In `vite dev`, the URL still ends with `.ply`, so choose the loader by the end of the URL.

**What stays.** Meshes, points and files that are already compressed (`.spz`, `.sog`, `.splat`, `.ksplat` and compressed `.ply`) stay as they are. The same is true for `.ply` files with numbers that other formats cannot store, such as movement. In a glTF file, splats with `KHR_gaussian_splatting` stay exactly the same. The verbose report says why a `.ply` file stayed.

**Memory.** PlayCanvas keeps compressed splats as they are on the graphics card. Without reflections, this needs half of the memory, and with all three degrees of them two thirds. With only the first degree, it needs a third more. Other viewers use their own format, and need as much as before.

## Decoders

`mode: 'small'` stores triangles with Meshopt, and `mode: 'full'` also stores textures as KTX2. Browsers cannot read them alone. The plugin adds the decoders to the engine during the build, and copies their files to your output. Nothing comes from a CDN, so games also start offline.

| Engine           | What the plugin connects                                                     |
| ---------------- | ---------------------------------------------------------------------------- |
| three.js         | `GLTFLoader` from `three/addons` and from `three-stdlib`                     |
| Babylon.js       | `@babylonjs/core`, but not the older package `babylonjs`                     |
| PlayCanvas       | `playcanvas`                                                                 |
| PixiJS 3D        | `@pixi/3d`. Transparent textures stay WebP, because it shows KTX2 too bright |
| `<model-viewer>` | `@google/model-viewer`, but not a version that a page loads from a CDN       |

If you set a decoder yourself, yours is used. In dev, your models are the originals and need no decoder.

The plugin never writes Draco. If your own models use it, set up its decoder as always.

## Workers

A game can draw in a worker with `OffscreenCanvas`, or load its models there, so that the page stays fast. The plugin also changes the files that the code of a worker loads, and connects the decoders there. You add nothing to `worker.plugins`. A file that the page and a worker use is created once.

This works with three.js, `three-stdlib`, Babylon.js, PlayCanvas and PixiJS 3D, in `new Worker(new URL('./game.js', import.meta.url), { type: 'module' })` and in `./game.js?worker`, with both values of `worker.format`. Files in `public/` work in the page and in workers at the same time.

**Two kinds of workers cannot use KTX2.** Meshopt works in both.

- An import that ends with `?worker&inline` puts the worker into another script. It has no address, so it cannot load the decoder, unless your [`base`](https://vite.dev/config/shared-options#base) is a whole URL.
- A `SharedWorker` cannot start other workers in Chrome and Edge, and the decoders need that.

If such a worker opens models, those that it imports and those in `public/` get WebP textures and not KTX2. The build prints a warning with their names. For models that the page imports and sends to the worker, set [`textures`](options.md#textures) to `'webp'`.

**Workers without an engine.** If your own code reads a model or a file with splats in a worker, it has to understand the new file. The report names such files. Use [`exclude`](options.md#exclude) for them. Nothing has to change when the worker only downloads a file and sends it to an engine in the page.

## What to know

**Size or memory.** A texture with 2048×2048 pixels needs 22 MB on the graphics card, no matter how small the PNG, WebP or AVIF file is. As KTX2 it needs 6 MB. The download is often larger, though. If the download matters most, use `mode: 'small'`.

**Time.** WebP and AVIF are fast. KTX2 is not: one texture with 2048×2048 pixels takes between 4 and 40 seconds, and several are created at the same time. This only happens once, because the result is in the cache. On a build server, keep `node_modules/.cache/squeezekit` between builds.

**Shared data.** When two meshes or materials with the same name are equal, only one stays. If your code changes one of them, for example its color, clone it first.

**URLs in scripts.** The plugin only finds files that Vite finds too. `loader.load('/robot.glb')` works for files in `public/`, because the file keeps its name.

**`<model-viewer>`.** Vite alone does not know this element, and does not copy its files. With this plugin, `<model-viewer src="./robot.glb">` works in an HTML file. Files in `poster`, `environment-image` and `skybox-image` work too, also when the model comes from a server. They are copied and get a name with a hash. [Light](#light-and-backgrounds) gets smaller, and posters stay as they are. `include` and `exclude` only decide what changes, and not what is copied. Files in `public/` keep their URL.

Write paths that are relative or start with `/`. Aliases such as `@/robot.glb` do not work in HTML files, and Vite does not use them for `<img>` either. With `vite-ignore`, an element stays as it is. In React, Vue and Svelte, import the files: `import robot from './robot.glb?url'`.

**`.gltf` files in `public/`.** They keep their URL and get a new `.bin` file. The files that they used before stay in the output, because something else may need them.

**Models that are only partly changed.** If triangles are already compressed with Draco or Meshopt, or a model uses an [extension](#avatars-and-other-extensions) that the plugin does not know, only its textures change. The same is true when some nodes are in no scene. The report says so.

**Small models.** Vite puts files under 4 kB into the script. The plugin leaves them alone.

**Licenses of models.** The new files keep the copyright text of a model. Some licenses forbid changed files. Avatars with VRM 1.0 say it in `modification` in their `meta`, and the plugin does not check it. Use [`exclude`](options.md#exclude) for these.
