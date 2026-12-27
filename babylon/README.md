# KTX2 decoder of Babylon.js

These files turn KTX2 textures into a format that the graphics card knows. `@babylonjs/core` does not contain them, and loads them from the CDN of Babylon.js. The npm packages that have them also install all of Babylon.js, which is 215 MB, in every project. That is why this package brings them along.

They are unchanged copies from version 9.40.0 of two packages:

- `babylon.ktx2Decoder.js` from `babylonjs-ktx2decoder`
- All other `.js` and `.wasm` files from the folder `wasm` in `@babylonjs/ktx2decoder`

`test/engines.test.ts` compares them. To update them, update both packages and copy the files.

Copyright The Babylon.js team, [Babylon.js](https://github.com/BabylonJS/Babylon.js), under the Apache License 2.0. The text is in [LICENSE](LICENSE). The `.wasm` files contain code from The Khronos Group and others, see [NOTICE.md](NOTICE.md) and [LICENSE-WASM.md](LICENSE-WASM.md).
