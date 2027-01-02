# Working on this repository

`@squeezekit/vite-plugin-squeeze-3d` is a Vite plugin that makes glTF models, environment maps and Gaussian splats smaller. This file is for people and AI agents who change it. To use it, read [README.md](README.md).

## Commands

```bash
npm install
npm test                                     # all tests
npx vp test run test/model.test.ts           # one file
npm run check                                # formatting, lint and types
npm run fix                                  # fix formatting and lint
npm run build                                # dist/, with tsdown
node playground/build.mjs                    # compares pictures in all engines, after npm run build
```

Run `npm run check` and `npm test` before you say that something is done. After changes to geometry, textures, animations, engines or light, also open the pages of the playground, with WebGL and with `?webgpu`. `window.report` has the numbers.

## Code

| File                        | Task                                                                            |
| --------------------------- | ------------------------------------------------------------------------------- |
| `src/index.ts`              | Entry. Returns four Vite plugins: models, decoders, output and workers          |
| `src/code.ts`               | Replaces files in scripts, and connects decoders, in a page and in its workers  |
| `src/web-workers.ts`        | Gives plugins to the builds of workers, and remembers what the page has to know |
| `src/options.ts`            | Option types with their editor documentation, defaults and checks               |
| `src/context.ts`            | What the steps share in one build, the cache, and when an original stays        |
| `src/model.ts`              | The steps for one model                                                         |
| `src/container.ts`          | Reads and writes GLB files, and replaces only their textures                    |
| `types/client.d.ts`         | Types for imports with `?url&far`, published as it is                           |
| `src/simplify.ts`           | Removes triangles for copies that are shown far away                            |
| `src/geometry.ts`           | Removes unused data, and shrinks triangles and animations                       |
| `src/extensions.ts`         | Which extensions are known, and which data of a file belongs to them            |
| `src/in-place.ts`           | Shrinks avatars and others in which every number has to stay                    |
| `src/accessors.ts`          | Reads and writes accessors and buffer views for `src/in-place.ts`               |
| `src/resample.ts`           | Removes keys of animations                                                      |
| `src/textures.ts`           | What a texture is for, and how it is encoded                                    |
| `src/ktx2.ts`               | Writes and reads KTX2 files                                                     |
| `src/ktx2-worker.ts`        | The KTX2 encoder, in a worker                                                   |
| `src/environment.ts`        | The steps for one `.hdr` or `.exr` file                                         |
| `src/environment-worker.ts` | The same, in a worker                                                           |
| `src/radiance.ts`           | Reads and writes `.hdr` files                                                   |
| `src/exr.ts`                | Reads and writes `.exr` files                                                   |
| `src/piz.ts`                | The PIZ compression of `.exr` files                                             |
| `src/pixels.ts`             | Makes a picture with light smaller                                              |
| `src/ply.ts`                | Reads the header of `.ply` files, and finds out whether they have splats        |
| `src/splats.ts`             | Reads splats, orders them, and writes compressed `.ply` and `.spz` files        |
| `src/splats-worker.ts`      | The same, in a worker                                                           |
| `src/viewers.ts`            | Which programs draw splats, and which formats they read                         |
| `src/workers.ts`            | Starts workers of Node.js for the encoders, and gives them work                 |
| `src/measure.ts`            | Counts triangles, draw calls and memory                                         |
| `src/tools.ts`              | What `@squeezekit/vite-plugin-squeeze` uses from this package                   |
| `src/html.ts`               | Uses the smaller files in `<model-viewer>`, and lets Vite copy the rest         |
| `src/engines/`              | One file for each engine. Writes a module that connects the decoders            |
| `src/report.ts`             | What is printed after a build                                                   |
| `basis/`                    | The Basis transcoder for PlayCanvas, an unchanged copy                          |
| `babylon/`                  | The KTX2 decoder of Babylon.js, unchanged copies                                |
| `playground/`               | Draws a model and light with all settings in all engines, and compares pictures |

## Rules

- The license is BUSL-1.1, see [the license in simple words](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md). Do not call the project open source. Do not copy code from other projects, because company licenses are sold.
- Do not change the terms in `LICENSE` below the parameters. The Business Source License forbids it.
- `mode: 'safe'` must work in every engine without setup.
- Names, nodes and the space of positions stay as they are. Code of users depends on them.
- When a model has something that is not understood, only change its textures, and say why in the report.
- Only add dependencies that are maintained and have a permissive license, such as MIT or Apache 2.0.
- Extensions such as VRM refer to nodes, vertices, morph targets and accessors by number. For models with an extension in `NUMBERS` of `src/extensions.ts`, no number may change. Read the schema of an extension before you add it there.
- `.vrm` and `.vrma` files must never stop a build. Some apps encrypt them.
- An environment map that nobody has settings for must stay exactly the same light, and must never stop a build. Many files that end with `.hdr` are something else.
- A `.ply` file can be anything. It must never stop a build, and only files in which every property is understood may change.
- Never delete files from the cache of a user.
- Write short sentences in simple English.

## Things that are easy to get wrong

- Positions are not quantized. glTF Transform would scale nodes and add new ones to make up for it, and `nodes.Ring.geometry` would have another size. `snap` in `src/geometry.ts` rounds them instead, which costs only 9% with Meshopt.
- Morph targets have to be floating point numbers. PixiJS 3D 0.2 shows others in their base shape.
- PlayCanvas and others interpolate rotations with a simple formula instead of the one in glTF. `MAX_ANGLE` in `src/resample.ts` keeps keys so close that nobody sees it. `resample` of glTF Transform does not know this.
- glTF Transform 4.5 only looks at positions to decide whether a model needs `KHR_mesh_quantization`, so `squeezeGeometry` adds it.
- Models without normals are drawn flat. Their corners must not be shared.
- glTF Transform gives new numbers to accessors, splits meshes that share vertices, and drops extensions that it does not know. `src/in-place.ts` edits the JSON instead. With glTF Transform, the morph targets of a face would exist once for each material, and the triangles of an avatar would hardly get smaller.
- Meshopt can start a triangle at another corner. That is why extensions that count the corners of triangles are not in `NUMBERS`.
- `three-vrm` reads the arrays of `JOINTS_0` and `WEIGHTS_0` without their stride, and looks for weights above zero to hide the head in the first-person view. So never store them together with other data, and never round a weight down to zero.
- Sparse morph targets need at least one vertex. PixiJS 3D 0.2 stops with an error when an accessor has no data.
- Transparent parts of an avatar are drawn in the order of their triangles. Do not sort them. For avatars, sorting saves less than 1%.
- `test/in-place.test.ts` has no real avatar, because their licenses are strict. After changes, try `three-vrm` in an own folder: expressions, moved bones, spring bones, outlines and the first-person view.
- Textures with numbers have to be lossless, and color profiles have to be ignored, as engines do. AVIF is larger than WebP without loss.
- PixiJS 3D shows transparent KTX2 textures too bright, and PlayCanvas cannot read AVIF. `src/engines/` has these facts.
- three.js calls `load` or `parse` of its KTX2 loader, and older or newer versions may differ. That is why the wrapper detects formats when somebody reads `workerConfig`.
- `?url&far` has to stay in the id until the first instance of the plugin answers. Core functions do not know this question, so `src/code.ts` removes it before it calls them.
- meshoptimizer only looks at a model without movement. A straight arm has no curves, and would lose the corners at its elbow. That is why `src/simplify.ts` also compares bones and morph targets. The tests bend and change models, and measure the distance between both surfaces.
- In `src/simplify.ts`, everything is measured in pixels of the whole model, and never in parts of a mesh. A corner at an open edge that touches another part never goes away, or there would be a gap.
- Raise `FAR_VERSION` in `src/context.ts` when `src/simplify.ts` gives other files. Look at pictures of real characters first. With an error of one pixel, skin shows through clothes.
- Vite builds each worker alone, before it writes the page, and only with the plugins in `worker.plugins`. They share the context of the page, so each file is created and reported once. With `vite build --watch`, a worker that did not change is not built again.
- A worker with `?worker&inline` has no address. A URL of the build throws an error before its first line runs. A `SharedWorker` cannot start other workers in Chrome. So both get no decoder for KTX2, and their models get another texture format.
- The wrapper of an engine can be different in a worker, see `isWorker`. three.js needs `OffscreenCanvas` there, Babylon.js cannot use `importScripts()` in module workers, and `three-stdlib` asks an `<img>` element about WebP, also with `mode: 'safe'`. After changes, open the `worker-` pages of the playground, which draw in a worker. `--es` builds them with the other `worker.format`.
- `@squeezekit/vite-plugin-squeeze` can give our plugins to workers itself, under names that end with `:worker`. Then ours do nothing there, or files and decoders would be there twice.
- `<model-viewer>` adds the names of the files to the place of its KTX2 transcoder. `folder` in `src/code.ts` keeps these names. The package needs another version of three.js than our tests, so `test/model-viewer.test.ts` uses a small copy of its entry. Try the real one in an own folder after changes.
- Vite only takes over URLs of `<model-viewer>` that end with `?no-inline`. All others can belong to a server, and would stop the build.
- `<model-viewer>` only opens a file as HDR when its URL ends with `.hdr`. A `data:` URL does not, so small files have to stay files too.
- Babylon.js loads a script from a CDN for `.exr` files with ZIP, and cannot open tiles. `zipNeedsCdn` in `src/engines/` keeps new files away from that.
- three.js and Babylon.js read PIZ with 32-bit arithmetic, so codes with more than 24 bits would break. `MAX_CODE_BITS` in `src/piz.ts` prevents them.
- PIZ with exact 32-bit numbers opens six times slower than ZIP in three.js, so large files never get it.
- three.js cuts off light above 65,504. `halfFloatLight` does the same before a picture gets smaller, or a very bright sun would give more light than before.
- Smaller pictures of light need averages. Sharper filters give negative light around a sun.
- `lossy` only changes numbers from 64 to 254 in `.hdr` files. One step of a smaller number is a large part of it.
- Raise `ENVIRONMENT_VERSION` in `src/context.ts` when the same settings give other `.hdr` or `.exr` files.
- `test/light.ts` writes its own files, and the tests read the results with the loaders of three.js and Babylon.js. Do not use the code of the plugin for either, or both sides can have the same mistake.
- `GaussianSplatPLYLoader` of three.js cannot read compressed `.ply` files. That is why splats only change when `src/viewers.ts` knows a viewer of the project, and why `three` is not in it.
- Viewers use the coordinates of `.spz` files as they are, although its documentation names other axes. Do not turn anything, or a scan is upside down.
- A compressed `.ply` file stores positions as a part of the box around 256 splats. One splat far away makes this box so large that all others move by more than their size. `Groups` in `src/splats.ts` cuts such groups, and fills them with splats that have no opacity.
- Zero is no step of 255 in the reflections of compressed `.ply` files. If all splats round it to the same side, the scan gets a tint.
- `.spz` has 8 bits for each reflection, but `src/splats.ts` only uses 6 and 5 of them. With 5 and 4, as other programs do, large flat areas get spots of color.
- The order of splats with the same distance depends on their order in the file. So a few pixels differ in PlayCanvas and GaussianSplats3D, even when only the order changes.
- `test/cloud.ts` writes its own files with splats, and the tests read the results with the loaders of Babylon.js, PlayCanvas and three.js. Spark and GaussianSplats3D are not installed. Try them in an own folder after changes, and compare pictures from the same place.
- Raise `SPLATS_VERSION` in `src/context.ts` when the same settings give other files with splats.
- `splats` and `mode` in `Settings` must not be a part of the cache key of a model, or all users encode their models again.
- The user can have settings for `<model-viewer>` in `html.additionalAssetSources`. Vite would then ignore attributes that are only in ours, so `modelViewerConfig` combines both.
- Never depend on `babylonjs-ktx2decoder` or `@babylonjs/ktx2decoder`. They install all of Babylon.js for every user, and pnpm stops with an error because of a script in it. `babylon/` has copies of the files until [this report](https://forum.babylonjs.com/t/babylonjs-ktx2decoder-installs-all-of-babylonjs-115-mb-but-the-decoder-does-not-use-it/65426) is fixed.
- Babylon.js only knows `EXT_meshopt_compression`, not the newer `KHR_meshopt_compression`.
- The KTX2 encoder prints a lot, needs one thread and takes seconds. It gives the same bytes on every run, and that must stay so.
- Raise `VERSION` in `src/context.ts` or `src/textures.ts` when the same options give other files, and `IN_PLACE_VERSION` when only avatars change. While you work on it, delete the cache of the playground (`playground/dist/cache`), or you look at old files.
- `sideEffects: false` in `package.json` also counts for files in this folder. The playground has its own `package.json`, or its pages would be empty.
- `resolveId` replaces imports, `import.meta.glob` and URLs with `${…}`, because Vite asks for all of them. Only `new URL('…', import.meta.url)` needs a change of the code.
- On servers, Vite leaves `new URL()` alone. `.vue` files are the exception in `transform`, because Vue names scoped styles by the code of a component.
- Somebody can use the plugin twice. `created` in `src/context.ts` knows the files of all instances.
- Import only types from `vite` in `@squeezekit/core`. While you develop, it can be a link, and would load a second copy of Vite.

`docs/options.md` has to match `src/options.ts`. `test/docs.test.ts` checks this, and also examples and links in the documents.
