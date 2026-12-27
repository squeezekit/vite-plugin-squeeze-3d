# Changelog

This project follows [Semantic Versioning](https://semver.org).

## 0.3.0

The first version. It starts with 0.3.0, because all SqueezeKit packages start with the same number.

- Makes glTF models smaller for three.js, Babylon.js, PlayCanvas, PixiJS 3D and `<model-viewer>`
- Has three modes: `safe` without setup, `small` with Meshopt, and `full` with Meshopt and KTX2
- Connects decoders to the engine, without a CDN
- Reports size, memory on the graphics card, triangles and draw calls
