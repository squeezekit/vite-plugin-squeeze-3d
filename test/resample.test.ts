import { expect, it } from 'vite-plus/test'
import { removeKeys } from '../src/resample.ts'

type Quaternion = [number, number, number, number]
const range = <T>(count: number, at: (i: number) => T): T[] => Array.from({ length: count }, (_, i) => at(i))
const turn = (angle: number): Quaternion => [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)]

/** Removes keys and returns what is left. */
function run(times: number[], values: number[][], interpolation: 'step' | 'lerp' | 'slerp') {
  const [t, v] = [new Float32Array(times), new Float32Array(values.flat())]
  const count = removeKeys(t, v, interpolation)
  const size = values[0]!.length
  return {
    times: Array.from(t.slice(0, count)),
    values: range(count, (i) => Array.from(v.slice(i * size, (i + 1) * size))),
  }
}

/** The simple formula that some engines use for rotations. */
function simple(keys: { times: number[]; values: number[][] }, time: number): number[] {
  const to = Math.max(
    1,
    keys.times.findIndex((key) => key >= time),
  )
  const [a, b] = [keys.values[to - 1]!, keys.values[to]!]
  const t = (time - keys.times[to - 1]!) / (keys.times[to]! - keys.times[to - 1]!)
  const sign = a.reduce((sum, value, i) => sum + value * b[i]!, 0) < 0 ? -1 : 1
  const mixed = a.map((value, i) => value * (1 - t) + sign * b[i]! * t)
  return mixed.map((value) => value / Math.hypot(...mixed))
}

it('keeps two keys of something that does not move', () => {
  const times = range(5000, (i) => i / 30)
  expect(
    run(
      times,
      times.map(() => [1, 2, 3]),
      'lerp',
    ).times,
  ).toHaveLength(2)
  expect(
    run(
      times,
      times.map(() => turn(1)),
      'slerp',
    ).times,
  ).toHaveLength(2)
  expect(
    run(
      times,
      times.map(() => [1]),
      'step',
    ).times,
  ).toHaveLength(2)
})

it('keeps the corners of a movement', () => {
  const times = range(61, (i) => i)
  const values = times.map((i) => [Math.min(i, 20), i > 40 ? i * 3 - 120 : 0])
  expect(run(times, values, 'lerp').times).toEqual([0, 20, 40, 60])
})

it('does not let small errors add up', () => {
  const times = range(200, (i) => i / 100)
  const values = times.map((time) => [Math.sin(time)])
  const kept = run(times, values, 'lerp')
  expect(kept.times.length).toBeLessThan(80)
  for (const [i, time] of times.entries()) {
    const to = Math.max(
      1,
      kept.times.findIndex((key) => key >= Math.fround(time)),
    )
    const [a, b] = [kept.times[to - 1]!, kept.times[to]!]
    const t = (time - a) / (b - a)
    const value = kept.values[to - 1]![0]! * (1 - t) + kept.values[to]![0]! * t
    expect(Math.abs(value - values[i]![0]!)).toBeLessThan(0.00011)
  }
})

it('looks the same in engines that calculate rotations in a simple way', () => {
  const times = range(121, (i) => i / 30)
  // Two full turns, with the signs turned around in the middle.
  const values = times.map((time, i) => turn(time * Math.PI).map((value) => (i > 60 ? -value : value)))
  const kept = run(times, values, 'slerp')
  expect(kept.times.length).toBeLessThan(45)
  for (const [i, time] of times.entries()) {
    const value = simple(kept, Math.fround(time))
    const dot = Math.abs(value.reduce((sum, part, k) => sum + part * values[i]![k]!, 0))
    // A fiftieth of a degree.
    expect(2 * Math.acos(Math.min(1, dot))).toBeLessThan((0.05 * Math.PI) / 180)
  }
})

it('keeps jumps', () => {
  expect(run([0, 1, 1, 2, 3], [[0], [0], [5], [5], [5]], 'lerp').values.flat()).toEqual([0, 0, 5, 5])
  const steps = run([0, 1, 2, 3, 4], [[0], [0], [5], [5], [5]], 'step')
  expect(steps).toEqual({ times: [0, 2, 4], values: [[0], [5], [5]] })
})
