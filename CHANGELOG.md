# Changelog

This project follows [Semantic Versioning](https://semver.org).

## Unreleased

- Makes `.vrm` avatars and `.vrma` animations smaller, in imports, `new URL()` and `public/`. Use `exclude: '**/*.{vrm,vrma}'` to leave them alone. See [how it works](docs/how-it-works.md#avatars-and-other-extensions)
- Models with VRM, physics, sound and other known extensions also get smaller triangles and animations. Before, only their textures changed
- Knows what the textures of MToon materials are for, so more of them get smaller
- Makes `.hdr` and `.exr` files smaller, in imports, `new URL()`, `public/`, and `environment-image` and `skybox-image` of `<model-viewer>`. Without settings, their light stays exactly the same. Use `exclude: '**/*.{hdr,exr}'` to leave them alone. See [how it works](docs/how-it-works.md#light-and-backgrounds)
- Adds the option [`environments`](docs/options.md#environments) with `maxSize` and `lossy` for these files
- Makes `.ply` files with Gaussian splats about 70% smaller for Spark, Babylon.js, PlayCanvas and GaussianSplats3D, in imports, `new URL()` and `public/`. They keep their name. With `mode: 'small'` and Spark, imports become `.spz` files, which are even smaller when a scan has reflections. Meshes and points in `.ply` files stay as they are. Use `splats: false` to leave all of them alone. See [how it works](docs/how-it-works.md#gaussian-splats)
- Adds the option [`splats`](docs/options.md#splats) with the formats `'ply'` and `'spz'`
- Creates copies of models with fewer triangles and smaller textures, for when they are small on the screen. Import them with `./robot.glb?url&far`. See [how it works](docs/how-it-works.md#copies-for-far-away)
- Adds the option [`far`](docs/options.md#far) for the size of these copies, and `@squeezekit/vite-plugin-squeeze-3d/client` with types for such imports
- Also makes the files smaller that the code of workers loads, and connects the decoders there. This works with three.js, Babylon.js, PlayCanvas and PixiJS 3D, and you add nothing to `worker.plugins`. Before, these files stayed as they were. Use `exclude` for files that your own code reads in a worker, without an engine. See [how it works](docs/how-it-works.md#workers)
- Fixes models in `public/` that a worker could not open with `mode: 'small'` and `'full'`
- Files in `poster`, `environment-image` and `skybox-image` of `<model-viewer>` work in HTML files without `public/`. Vite copies them, gives them a name with a hash and adds your `base`. See [how it works](docs/how-it-works.md#what-to-know)
- Fixes broken URLs of models when your Vite config has its own [`html.additionalAssetSources`](https://vite.dev/config/shared-options#html-additionalassetsources) for `<model-viewer>`, but without `src` or with a `filter`

## 0.3.0

The first version. It starts with 0.3.0, because all SqueezeKit packages start with the same number.

- Makes glTF models smaller for three.js, Babylon.js, PlayCanvas, PixiJS 3D and `<model-viewer>`
- Has three modes: `safe` without setup, `small` with Meshopt, and `full` with Meshopt and KTX2
- Connects decoders to the engine, without a CDN
- Reports size, memory on the graphics card, triangles and draw calls
