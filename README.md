<img src="https://raw.githubusercontent.com/squeezekit/vite-plugin-squeeze-3d/main/.github/brand/banner.png" width="100%" alt="Squeeze 3D: smaller glTF models at build time" />

# @squeezekit/vite-plugin-squeeze-3d

Makes the glTF models of a Vite project smaller. You load your models as always, and the build does the rest.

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
- **Packs `.gltf` files.** A model with many files becomes one `.glb` file.
- **Tells you what a model costs.** Size, memory on the graphics card, triangles and draw calls.

It works with `?url`, `import.meta.glob`, `new URL(…, import.meta.url)`, `<model-viewer>` in HTML, and files in `public/`. `vite dev` uses the original models.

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

Ideas for the next versions. They have no dates yet, and the order can change. If you need one of them, or something else, please [open an issue](https://github.com/squeezekit/vite-plugin-squeeze-3d/issues).

- **Light and backgrounds.** Make `.hdr` and `.exr` files smaller.
- **Fewer triangles far away.** Create simpler copies of a model for when it is small on the screen (LOD).
- **Gaussian splats.** Make these files smaller too.
- **More of `<model-viewer>`.** Files in `poster`, `environment-image` and `skybox-image` should work without `public/`.
- **VRM and other extensions.** Today, only the textures of such models get smaller.
- **Workers.** Connect the decoders there too, and not only in the page.

## Contributing

Bug reports and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

The source code is public under the [Business Source License 1.1](LICENSE):

- **Free** for you and for companies with up to US $500,000 a year and up to 50 people.
- **Larger companies** need a [license](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md#prices), from US $49 a month. The [bundle](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md#prices) with all SqueezeKit packages costs as much as two of them.
- You cannot offer the plugin, or a copy of it, as a competing product.
- Each version changes to the MIT license four years after its release.

[The license in simple words](https://github.com/squeezekit/vite-plugin-squeeze-images/blob/main/docs/license.md). The folders `basis/` and `babylon/` contain the [Basis Universal](basis/README.md) transcoder and the [KTX2 decoder of Babylon.js](babylon/README.md) under the Apache License 2.0.
