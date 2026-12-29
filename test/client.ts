/// <reference types="../types/client.d.ts" />
// `npm run check` reads this file, but nothing runs it.
import far from './robot.glb?url&far'
import other from './robot.glb?far&url'

export const urls: string[] = [far, other]
