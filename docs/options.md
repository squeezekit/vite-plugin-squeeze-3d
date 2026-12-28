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

It only chooses the values of [`geometry`](#geometry) and [`textures`](#textures). If you set them, your values are used.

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

### `models`

**Type:** `Record<string, ModelSettings>`\
**Default:** `{}`

Other settings for some models, by a glob. `mode`, `geometry`, `textures` and `maxSize` are possible. Everything else comes from the main options. The first glob that matches is used.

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

The engine that loads the models. Without it, the plugin looks for engines in your `package.json`, and in those of the folders above when it has none. Meshopt and KTX2 have to know it. For `.exr` files, it decides which compressions are possible.

### `include`

**Type:** `string | RegExp | (string | RegExp)[]`\
**Default:** `undefined`

Only change models and environment maps that match. Globs are resolved from the Vite root.

### `exclude`

**Type:** `string | RegExp | (string | RegExp)[]`\
**Default:** `undefined`

Never change models and environment maps that match. `exclude: '**/*.{hdr,exr}'` leaves all light alone, and `exclude: '**/*.{vrm,vrma}'` all avatars.

## Build

### `encode`

**Type:** `{ webp?: WebpOptions; avif?: AvifOptions }`\
**Default:** `{ webp: { quality: 80, effort: 5 }, avif: { quality: 60, effort: 4 } }`

Settings of [sharp](https://sharp.pixelplumbing.com/api-output) for textures with colors. The plugin raises the quality of a texture that would lose details. If you set `quality` yourself, it is used for all.

### `cacheDir`

**Type:** `string`\
**Default:** `undefined`

Where finished models, textures and environment maps are kept. Without it, this is `node_modules/.cache/squeezekit/3d`. The plugin never deletes files there.

### `concurrency`

**Type:** `number`\
**Default:** `undefined`

How many textures are created at the same time. Without it, this is half of the processor cores, and at most 8. All SqueezeKit plugins in a build share this limit.

### `onError`

**Type:** `'fail' | 'warn'`\
**Default:** `'fail'`

What to do when a model cannot be read: stop the build, or print a warning and keep the file. An avatar (`.vrm`, `.vrma`) or an environment map that the plugin cannot read never stops the build.

### `report`

**Type:** `'summary' | 'verbose' | false`\
**Default:** `'summary'`

What to print after a build. `'verbose'` lists every model with its size, its memory on the graphics card, its triangles and its draw calls. It also lists every environment map, and says why a file stayed as it is.

## Environment variables

They win over the options.

| Variable                    | Value                                                                   |
| --------------------------- | ----------------------------------------------------------------------- |
| `SQUEEZEKIT_3D_DISABLE`     | `1` turns the plugin off                                                |
| `SQUEEZEKIT_3D_MODE`        | [`mode`](#mode), but not for [`models`](#models-1) with their own value |
| `SQUEEZEKIT_3D_CACHE_DIR`   | [`cacheDir`](#cachedir)                                                 |
| `SQUEEZEKIT_3D_CONCURRENCY` | [`concurrency`](#concurrency)                                           |
