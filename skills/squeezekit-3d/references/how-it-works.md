# How it works

1. **Find models.** The plugin sees `.glb` and `.gltf` files in imports with `?url`, in `import.meta.glob`, in `new URL('./robot.glb', import.meta.url)`, in `<model-viewer>` elements of HTML files, and in `public/`.
2. **Clean up.** It removes data that nothing uses, and data that is stored twice. Names, empty nodes, extras and materials stay, because your code can look for them.
3. **Shrink triangles.** Normals, tangents, texture coordinates, colors and weights get smaller numbers. Positions keep their size and place, so `model.nodes.Ring.geometry`, physics and instancing work as before.
4. **Shrink animations.** Keys that an engine can calculate from others are removed. The movement stays the same, also in engines that calculate rotations in a simpler way than glTF asks for.
5. **Encode textures.** What a material uses as colors may lose a little, and the quality goes up until details stay. Normal maps, roughness and other numbers stay exactly the same, except with KTX2.
6. **Write one file.** A `.gltf` file with its `.bin` file and textures becomes one `.glb` file. The result goes to a cache, so the next build is fast. A new file is only used when it is smaller, or needs much less memory.

Nothing changes in `vite dev`.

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

## What to know

**Size or memory.** A texture with 2048×2048 pixels needs 22 MB on the graphics card, no matter how small the PNG, WebP or AVIF file is. As KTX2 it needs 6 MB. The download is often larger, though. If the download matters most, use `mode: 'small'`.

**Time.** WebP and AVIF are fast. KTX2 is not: one texture with 2048×2048 pixels takes between 4 and 40 seconds, and several are created at the same time. This only happens once, because the result is in the cache. On a build server, keep `node_modules/.cache/squeezekit` between builds.

**Shared data.** When two meshes or materials with the same name are equal, only one stays. If your code changes one of them, for example its color, clone it first.

**URLs in scripts.** The plugin only finds files that Vite finds too. `loader.load('/robot.glb')` works for files in `public/`, because the file keeps its name.

**`<model-viewer>`.** Vite alone does not know this element, and does not copy its files. With this plugin, `<model-viewer src="./robot.glb">` works in an HTML file. Files in `poster`, `environment-image` and `skybox-image` work too, also when the model comes from a server. They are copied and get a name with a hash. [Light](#light-and-backgrounds) gets smaller, and posters stay as they are. `include` and `exclude` only decide what changes, and not what is copied. Files in `public/` keep their URL.

Write paths that are relative or start with `/`. Aliases such as `@/robot.glb` do not work in HTML files, and Vite does not use them for `<img>` either. With `vite-ignore`, an element stays as it is. In React, Vue and Svelte, import the files: `import robot from './robot.glb?url'`.

**`.gltf` files in `public/`.** They keep their URL and get a new `.bin` file. The files that they used before stay in the output, because something else may need them.

**Models that are only partly changed.** If triangles are already compressed with Draco or Meshopt, or a model uses an extension that the plugin does not know, such as VRM, only its textures change. The same is true when some nodes are in no scene. The report says so.

**Workers.** Models work in workers, but decoders are only connected in the page itself.

**Small models.** Vite puts files under 4 kB into the script. The plugin leaves them alone.

**Licenses of models.** The new files keep the copyright text of a model. Some licenses forbid changed files. Use [`exclude`](options.md#exclude) for these.
