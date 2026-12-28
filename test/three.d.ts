// The package has no types. This is what the tests use.
interface PictureLoader {
  setDataType(type: number): this
  parse(file: ArrayBuffer): { width: number; height: number; data: ArrayLike<number> }
}

declare module 'three' {
  export const FloatType: number
}

declare module 'three/addons/loaders/EXRLoader.js' {
  export const EXRLoader: new () => PictureLoader
}

declare module 'three/addons/loaders/HDRLoader.js' {
  export const HDRLoader: new () => PictureLoader
}
