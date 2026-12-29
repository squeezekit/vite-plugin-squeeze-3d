<img src="https://raw.githubusercontent.com/squeezekit/vite-plugin-squeeze-3d/main/.github/brand/banner.png" width="100%" alt="Squeeze 3D: smaller glTF models at build time" />

# @squeezekit/vite-plugin-squeeze-3d

Makes the glTF models, VRM avatars, environment maps and Gaussian splats of a Vite project smaller. You load your files as always, and the build does the rest.

_Part of [SqueezeKit](https://github.com/squeezekit), a family of Vite plugins that make websites lighter._

**Free for personal projects and small companies.** Companies with more than US $500,000 a year or more than 50 people [need a license](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md).

## Install

```bash
npm install -D @squeezekit/vite-plugin-squeeze-3d
```

Then add the plugin to your Vite config:

```ts
import { defineConfig } from 'vite'
import squeeze3D from '@squeezekit/vite-plugin-squeeze-3d'

export default defineConfig({
  plugins: [squeeze3D()],
})
```

It needs Vite 8 or later (or Vite+) and Node.js 26 or later.

## What it does

- **Works in every engine.** The default needs no setup in three.js, Babylon.js, PlayCanvas, PixiJS 3D and `<model-viewer>`.
- **Keeps your code working.** Names, positions, empty nodes and extras stay, so your code finds everything where it was.
- **Knows textures.** Colors become WebP, and the quality goes up until details stay. Normal maps and roughness stay exactly the same.
- **Makes avatars smaller.** `.vrm` and `.vrma` files keep their bones, expressions, spring bones and materials, and work with [`three-vrm`](https://github.com/pixiv/three-vrm) as before.
- **Packs `.gltf` files.** A model with many files becomes one `.glb` file.
- **Makes light smaller too.** `.hdr` and `.exr` files keep their format, so your loader still opens them. Without any setup, nothing in the light changes.
- **Makes Gaussian splats smaller.** A scan in a `.ply` file gets about 70% smaller, and keeps its name. Spark, Babylon.js, PlayCanvas and GaussianSplats3D open it as before.
- **Creates copies for far away.** `./robot.glb?url&far` is a second file with [fewer triangles and smaller textures](docs/how-it-works.md#copies-for-far-away). You show it when the model is small on the screen.
- **Tells you what a model costs.** Size, memory on the graphics card, triangles and draw calls.

It works with `?url`, `import.meta.glob`, `new URL(…, import.meta.url)`, `<model-viewer>` in HTML, and files in `public/`, also [in workers](docs/how-it-works.md#workers). The poster, light and background of `<model-viewer>` can also be next to your page. `vite dev` uses the original files.

## Three modes

| `mode`             | Triangles | Textures | Engines need                                      |
| ------------------ | --------- | -------- | ------------------------------------------------- |
| `'safe'` (default) | Quantized | WebP     | Nothing                                           |
| `'small'`          | Meshopt   | WebP     | A decoder, which the plugin connects              |
| `'full'`           | Meshopt   | KTX2     | Decoders, which the plugin connects without a CDN |

```ts
import squeeze3D from '@squeezekit/vite-plugin-squeeze-3d'

squeeze3D({
  mode: 'full',
  models: { '**/hero.glb': { maxSize: 4096 } },
})
```

## Results

Measured with a model that code draws: 41,000 triangles, a skeleton, a morph target, an animation, and five textures with 512×512 pixels. It has unused and repeated data, as many exported models do.

| Settings        | File    | Memory on the graphics card |
| --------------- | ------- | --------------------------- |
| Original        | 1.56 MB | 9.27 MB                     |
| `mode: 'safe'`  | 698 kB  | 7.57 MB                     |
| `mode: 'small'` | 297 kB  | 7.57 MB                     |
| `mode: 'full'`  | 538 kB  | 2.33 MB                     |

The pictures look the same in all four engines, with WebGL and WebGPU. On a scale from 0 to 255, colors differ by 0.2 on average with `'safe'`, and by 0.6 with `'full'`.

### Avatars

Measured with two `.vrm` files from VRoid Studio with 16.4 and 16.9 MB, and four `.vrma` animations with 555 kB together.

| Settings        | Avatars             | Animations  | Memory on the graphics card |
| --------------- | ------------------- | ----------- | --------------------------- |
| `mode: 'safe'`  | 76% and 81% smaller | 57% smaller | The same                    |
| `mode: 'small'` | 82% and 84% smaller | 63% smaller | The same                    |
| `mode: 'full'`  | 66% and 68% smaller | 63% smaller | 73% less                    |

With `three-vrm`, the pictures look the same before and after, also with expressions, moving bones and swinging hair. [How it works](docs/how-it-works.md#avatars-and-other-extensions) has the details.

### Light and backgrounds

Measured with seven `.exr` files with 2048×1024 pixels, which other programs made. They have 46 MB together.

| Settings                                          | `.exr` files                                              |
| ------------------------------------------------- | --------------------------------------------------------- |
| None                                              | 19% to 40% smaller, with exactly the same light           |
| `environments: { '**/*.exr': { lossy: true } }`   | 51% to 79% smaller, and colors change by 2 of 255 at most |
| `environments: { '**/*.exr': { maxSize: 1024 } }` | 71% to 82% smaller, for light                             |

Most `.hdr` files are already packed well, and stay as they are without settings. `lossy` makes them 10% to 60% smaller, and half the size saves about 75%. [How it works](docs/how-it-works.md#light-and-backgrounds) says when to use which.

### Gaussian splats

Measured with two scans in `.ply` files, drawn with Spark from the same places.

| Settings        | 345,000 splats with one color each | 68,000 splats with reflections |
| --------------- | ---------------------------------- | ------------------------------ |
| Original        | 19.3 MB                            | 16.0 MB                        |
| `mode: 'safe'`  | 5.6 MB                             | 4.1 MB                         |
| `mode: 'small'` | 5.5 MB                             | 2.7 MB                         |

On a scale from 0 to 255, colors differ by 0.4 and 1.2 on average with `'safe'`, and by 0.9 and 1.4 with `'small'`. [How it works](docs/how-it-works.md#gaussian-splats) says which viewers read which format.

## Documentation

- [All options](docs/options.md)
- [How it works, and its limits](docs/how-it-works.md)
- [Changelog](CHANGELOG.md)

### For AI assistants

The package contains a skill that teaches your coding assistant to set up and configure the plugin. Run this once after you install the package:

```bash
npx skills sync --include @squeezekit/vite-plugin-squeeze-3d
```

There is also an [llms.txt](llms.txt) with a short summary and links to all documentation.

## Roadmap

Everything that was planned here is done. If you need something else, please [open an issue](https://github.com/squeezekit/vite-plugin-squeeze-3d/issues).

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The source code is public under the [Business Source License 1.1](LICENSE):

- **Free** for you and for companies with up to US $500,000 a year and up to 50 people.
- **Larger companies** need a [license](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md#prices), from US $49 a month. The [bundle](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md#prices) with all SqueezeKit packages costs as much as two of them.
- You cannot offer the plugin, or a copy of it, as a competing product.
- Each version changes to the MIT license four years after its release.

[The license in simple words](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md). The folders `basis/` and `babylon/` contain the [Basis Universal](basis/README.md) transcoder and the [KTX2 decoder of Babylon.js](babylon/README.md) under the Apache License 2.0.
