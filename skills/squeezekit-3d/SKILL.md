---
name: squeezekit-3d
description: Set up, configure and debug @squeezekit/vite-plugin-squeeze-3d, a Vite plugin that makes glTF, GLB and VRM models smaller at build time (quantization, Meshopt, WebP, AVIF or KTX2 textures), and also HDR and EXR environment maps and Gaussian splats in PLY files. Use it when a project built with Vite or Vite+ loads 3D models, avatars, environment maps or Gaussian splats with three.js, three-vrm, react-three-fiber, Spark, Babylon.js, PlayCanvas, PixiJS 3D or model-viewer and they are large, slow or need too much graphics memory, and when the code mentions @squeezekit/vite-plugin-squeeze-3d or squeeze3D.
---

# SqueezeKit 3D plugin

`@squeezekit/vite-plugin-squeeze-3d` finds `.glb`, `.gltf`, `.vrm`, `.vrma`, `.hdr` and `.exr` files, and `.ply` files with Gaussian splats, during `vite build` and replaces them with smaller ones. The source code and the original files stay the same.

## Set it up

1. Check the requirements: Vite 8 or later (or Vite+) and Node.js 26 or later. Do not install it with an older Vite.
2. Install it: `npm install -D @squeezekit/vite-plugin-squeeze-3d`, or the same with the package manager of the project. Tell the user about the license: it is free for people and for companies with up to US $500,000 a year and up to 50 people, and larger companies need a [paid license](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md).
3. Add it to the Vite config, next to the plugins that are already there. The order does not matter.

   ```ts
   import { defineConfig } from 'vite'
   import squeeze3D from '@squeezekit/vite-plugin-squeeze-3d'

   export default defineConfig({
     plugins: [squeeze3D()],
   })
   ```

4. Import models through Vite: `import robot from './robot.glb?url'` or `new URL('./robot.glb', import.meta.url)`. Files in `public/` work too, but keep their name.
5. Remove scripts with `gltf-transform`, `gltfpack` or Draco that somebody runs by hand, if the user agrees. Models that are already compressed with Draco or Meshopt only get smaller textures.
6. Run the build and read the summary. Use `report: 'verbose'` for size, memory, triangles and draw calls of each model.
7. Open the page and look at the models. Ask the user before you change `mode`.

Start without options. The defaults suit most projects.

## Choose settings

| Goal                                    | Setting                                                        |
| --------------------------------------- | -------------------------------------------------------------- |
| Works everywhere, no setup              | Nothing, or `mode: 'safe'`                                     |
| The smallest download                   | `mode: 'small'`                                                |
| Less memory on the graphics card        | `mode: 'full'`                                                 |
| Sharper textures for one model          | `models: { '**/hero.glb': { maxSize: 4096 } }`                 |
| Smaller textures in the background      | `models: { '**/background/*.glb': { maxSize: 512 } }`          |
| Fewer triangles far away                | Import `./robot.glb?url&far`, and switch in the code           |
| Leave triangles or textures alone       | `geometry: false` or `textures: false`                         |
| An engine that is not in `package.json` | `engine: 'three'`                                              |
| Leave a model alone                     | `exclude: '**/avatar.vrm'`                                     |
| Much smaller light                      | `environments: { '**/*.hdr': { maxSize: 1024, lossy: true } }` |
| A smaller background that stays sharp   | `environments: { '**/sky.exr': { lossy: true } }`              |
| Leave light alone                       | `exclude: '**/*.{hdr,exr}'`                                    |
| The smallest splats, with Spark         | `splats: 'spz'`                                                |
| Splats with only three.js               | `splats: 'spz'`, and `SPZLoader` in the code                   |
| Leave splats alone                      | `splats: false`                                                |

Read [references/options.md](references/options.md) for every option, its type and default, and the environment variables. Do not guess option names: a wrong one stops the build. [references/how-it-works.md](references/how-it-works.md) explains the limits.

## Common mistakes

- Setting up `MeshoptDecoder` or `KTX2Loader` by hand for this plugin. It connects them itself. If the project already does it, that keeps working.
- Expecting copies for far away to appear by themselves. The code has to import `./robot.glb?url&far` and choose by the distance, for example with `LOD` of three.js. They help when a model has many triangles and few draw calls. Read the verbose report first.
- Adding `squeeze3D()` to `worker.plugins`. The plugin does this itself. Models, splats and decoders work in workers without any setup.
- Using `mode: 'full'` for models that a `SharedWorker` or a worker with `?worker&inline` opens. It cannot use the decoder for KTX2. Use `new Worker(new URL('…', import.meta.url))`.
- Expecting `mode: 'full'` to make the download smaller. KTX2 files are often larger than WebP. They save memory.
- Looking for smaller models in `vite dev`. They are only created in a build.
- Changing the color of one mesh and seeing others change too. Equal materials are shared, so clone the material first.
- Using a relative `src`, `poster`, `environment-image` or `skybox-image` for `<model-viewer>` in React, Vue or Svelte. Import the files there. In HTML files, relative paths work.
- Expecting smaller posters. The plugin only lets Vite copy them.
- Offering a smaller `.vrm` file as a download. Other programs may not open it. Suggest `exclude` for these files, and also for avatars whose license forbids changes.
- Wondering why a `.hdr` file stays the same. Most of them are already packed well. Suggest `environments`, and ask the user whether the map is only light or also the background: `maxSize` makes a background blurry.
- Using `lossy` for `.exr` files that are no light, such as displacement or baked animations.
- Wondering why a `.ply` file stays the same. Read the verbose report: it can be a mesh, or the project uses three.js without a viewer such as Spark. The loader of three.js cannot read compressed `.ply` files.
- Using the number of a splat in code. The order changes, so use `exclude` for this file.

## Check the result

After a build, compare the sizes in the summary. In a browser, open the page with the model, and make sure that no request goes to a CDN for a decoder.
