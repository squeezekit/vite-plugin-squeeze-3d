# Basis Universal transcoder

`basis_transcoder.js` and `basis_transcoder.wasm` turn KTX2 textures into a format that the graphics card knows. PlayCanvas needs them, and no npm package offers only these two files.

They are unchanged copies from `three/examples/jsm/libs/basis` in three.js 0.188. `test/engines.test.ts` compares them. To update them, update `three` and copy both files.

Copyright Binomial LLC, [Basis Universal](https://github.com/BinomialLLC/basis_universal), under the Apache License 2.0. The text is in [LICENSE](LICENSE).
