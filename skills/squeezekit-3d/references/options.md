# Options

All options are optional. Your editor completes them and shows these descriptions. A misspelled option stops the build with a suggestion.

## Models

### `mode`

**Type:** `'safe' | 'small' | 'full'`\
**Default:** `'safe'`

What the plugin may use.

- `'safe'` makes files that every engine opens without any setup.
- `'small'` also uses Meshopt for triangles. This gives the smallest download. The plugin [connects the decoder](how-it-works.md#decoders) to your engine. Without an engine that it knows, this is the same as `'safe'`.
- `'full'` uses Meshopt and KTX2. Models need much less memory on the graphics card, and need decoders for both.

It only chooses the values of [`geometry`](#geometry) and [`textures`](#textures), and what `'auto'` does for [`splats`](#splats). If you set them, your values are used.

### `geometry`

**Type:** `'quantize' | 'meshopt' | 'auto' | false`\
**Default:** `'quantize'`

How triangles and animations are stored. With `mode: 'small'`, the default is `'auto'`, and with `mode: 'full'` it is `'meshopt'`.

- `'quantize'` uses smaller numbers for everything except positions.
- `'meshopt'` also compresses all numbers. It gives the smallest files, and engines need a decoder.
- `'auto'` is `'meshopt'` when the plugin knows your engine, and `'quantize'` for others.
- `false` leaves triangles and animations as they are.

### `textures`

**Type:** `'webp' | 'avif' | 'ktx2' | false`\
**Default:** `'webp'`

How textures are stored. With `mode: 'full'`, the default is `'ktx2'`.

- `'webp'` works in every engine.
- `'avif'` makes textures with colors smaller. PlayCanvas cannot show it.
- `'ktx2'` stays compressed on the graphics card, and needs about a quarter of the memory. The files are often larger than WebP, and engines need a decoder.
- `false` leaves textures as they are.

Normal maps and other textures with numbers never lose anything with `'webp'` and `'avif'`. Both store them as lossless WebP.

### `maxSize`

**Type:** `number | false`\
**Default:** `2048`

The longest side that a texture may have, in pixels. `false` keeps every size. The report lists models with textures that became smaller.

### `far`

**Type:** `number`\
**Default:** `100`

The size of [copies for far away](how-it-works.md#copies-for-far-away), which you import with `./robot.glb?url&far`. It is the longest side of the model on the screen, in pixels. Up to this size, a copy looks like the model. Larger numbers keep more triangles and larger textures. Without such an import, this option does nothing.

### `splats`

**Type:** `'ply' | 'spz' | 'auto' | false`\
**Default:** `'auto'`

How [Gaussian splats](how-it-works.md#gaussian-splats) in `.ply` files are stored. Meshes and points in `.ply` files never change.

- `'ply'` is the compressed `.ply` format of PlayCanvas. Spark, Babylon.js, PlayCanvas and GaussianSplats3D read it like other `.ply` files.
- `'spz'` is smaller for splats with reflections. The URL then ends with `.spz`. Files in `public/` keep their name, so they become compressed `.ply` files.
- `'auto'` is `'ply'` when your `package.json` has one of these viewers. With `mode: 'small'` or `'full'` and only Spark, it is `'spz'`. Without a viewer that the plugin knows, nothing changes.
- `false` leaves splats as they are.

### `models`

**Type:** `Record<string, ModelSettings>`\
**Default:** `{}`

Other settings for some models, by a glob. `mode`, `geometry`, `textures`, `maxSize`, `far` and `splats` are possible. Everything else comes from the main options. The first glob that matches is used.

```ts
import squeeze3D from '@squeezekit/vite-plugin-squeeze-3d'

squeeze3D({
  models: {
    '**/hero.glb': { maxSize: 4096 },
    '**/background/*.glb': { maxSize: 512 },
  },
})
```

### `environments`

**Type:** `Record<string, EnvironmentSettings>`\
**Default:** `{}`

Settings for `.hdr` and `.exr` files, by a glob. The first glob that matches is used. Without settings, these files only get smaller when nothing is lost.

- `maxSize` is the longest side in pixels. The default is `false`, which keeps every size. For light, 1024 is enough, and 512 often is too. A map that people see, as the background or in a mirror, gets blurry.
- `lossy: true` rounds colors, so that they are easier to compress. On a screen, they change by 2 of 255 at most. Do not use it for files that contain other numbers than light, such as displacement or animations. The default is `false`.

```ts
import squeeze3D from '@squeezekit/vite-plugin-squeeze-3d'

squeeze3D({
  environments: {
    '**/background.hdr': { lossy: true },
    '**/*.{hdr,exr}': { maxSize: 1024, lossy: true },
  },
})
```

[`maxSize`](#maxsize) of the main options is only for textures of models. [How it works](how-it-works.md#light-and-backgrounds) explains more.

### `engine`

**Type:** `'three' | 'babylon' | 'playcanvas' | 'pixi3d' | 'model-viewer'`, or a list of them\
**Default:** `undefined`

The engine that loads the models. Without it, the plugin looks for engines in your `package.json`, and in those of the folders above when it has none. Meshopt and KTX2 have to know it. For `.exr` files, it decides which compressions are possible, and for [splats](#splats) which formats.

### `include`

**Type:** `string | RegExp | (string | RegExp)[]`\
**Default:** `undefined`

Only change models, environment maps and splats that match. Globs are resolved from the Vite root.

### `exclude`

**Type:** `string | RegExp | (string | RegExp)[]`\
**Default:** `undefined`

Never change models, environment maps and splats that match. `exclude: '**/*.{hdr,exr}'` leaves all light alone, `exclude: '**/*.{vrm,vrma}'` all avatars, and `exclude: '**/*.ply'` all splats.

## Build

### `encode`

**Type:** `{ webp?: WebpOptions; avif?: AvifOptions }`\
**Default:** `{ webp: { quality: 80, effort: 5 }, avif: { quality: 60, effort: 4 } }`

Settings of [sharp](https://sharp.pixelplumbing.com/api-output) for textures with colors. The plugin raises the quality of a texture that would lose details. If you set `quality` yourself, it is used for all.

### `cacheDir`

**Type:** `string`\
**Default:** `undefined`

Where finished models, textures, environment maps and splats are kept. Without it, this is `node_modules/.cache/squeezekit/3d`. The plugin never deletes files there.

### `concurrency`

**Type:** `number`\
**Default:** `undefined`

How many textures are created at the same time. Without it, this is half of the processor cores, and at most 8. All SqueezeKit plugins in a build share this limit.

### `onError`

**Type:** `'fail' | 'warn'`\
**Default:** `'fail'`

What to do when a model cannot be read: stop the build, or print a warning and keep the file. An avatar (`.vrm`, `.vrma`), an environment map or a `.ply` file that the plugin cannot read never stops the build.

### `report`

**Type:** `'summary' | 'verbose' | false`\
**Default:** `'summary'`

What to print after a build. `'verbose'` lists every model with its size, its memory on the graphics card, its triangles and its draw calls. It also lists every environment map and every file with splats, and says why a file stayed as it is.

## Environment variables

They win over the options.

| Variable                    | Value                                                                   |
| --------------------------- | ----------------------------------------------------------------------- |
| `SQUEEZEKIT_3D_DISABLE`     | `1` turns the plugin off                                                |
| `SQUEEZEKIT_3D_MODE`        | [`mode`](#mode), but not for [`models`](#models-1) with their own value |
| `SQUEEZEKIT_3D_CACHE_DIR`   | [`cacheDir`](#cachedir)                                                 |
| `SQUEEZEKIT_3D_CONCURRENCY` | [`concurrency`](#concurrency)                                           |
