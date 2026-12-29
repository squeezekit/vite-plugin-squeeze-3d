// Types for `import url from './robot.glb?url&far'`. `vite/client` only knows `?url`.
declare module '*?url&far' {
  const src: string
  export default src
}

declare module '*?far&url' {
  const src: string
  export default src
}
