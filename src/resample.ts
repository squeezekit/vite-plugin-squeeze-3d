/**
 * Between two keys, some engines calculate rotations with a simpler formula than glTF asks for.
 * Both give the same picture as long as the keys are not further apart than this. It is an angle
 * between quaternions, so an object turns by twice as much.
 */
const MAX_ANGLE = Math.PI / 16
/** Half of the angle that a rotation may differ, in radians. */
const ROTATION_TOLERANCE = 1e-4
/** How much other values may differ, as a part of what they change during the animation. */
const TOLERANCE = 1e-4
/** Numbers with 32 bits are not more exact than this. */
const PRECISION = 1e-6
/** Comparing more keys at once would take too long. */
const MAX_KEYS = 128

type Fits = (from: number, to: number) => boolean

/** Whether engines calculate all rotations between two keys as they were. */
function rotations(times: Float32Array, values: Float32Array): Fits {
  const at = (key: number, i: number): number => values[key * 4 + i]!
  return (from, to) => {
    let dot = 0
    for (let i = 0; i < 4; i++) dot += at(from, i) * at(to, i)
    // The same rotation can be written with all signs turned around.
    const sign = dot < 0 ? -1 : 1
    const angle = Math.acos(Math.min(1, Math.abs(dot)))
    if (angle > MAX_ANGLE) return false
    const sine = Math.sin(angle)
    for (let key = from + 1; key < to; key++) {
      const t = (times[key]! - times[from]!) / (times[to]! - times[from]!)
      const [a, b] =
        angle < 1e-4 ? [1 - t, t] : [Math.sin((1 - t) * angle) / sine, Math.sin(t * angle) / sine]
      let [same, opposite] = [0, 0]
      for (let i = 0; i < 4; i++) {
        const expected = a * at(from, i) + b * sign * at(to, i)
        same += (at(key, i) - expected) ** 2
        opposite += (at(key, i) + expected) ** 2
      }
      if (Math.min(same, opposite) > ROTATION_TOLERANCE ** 2) return false
    }
    return true
  }
}

/** Whether all values lie on a line between two keys. */
function lines(times: Float32Array, values: Float32Array, size: number): Fits {
  const tolerances = Array.from({ length: size }, (_, i) => {
    let [min, max] = [Infinity, -Infinity]
    for (let k = i; k < values.length; k += size) {
      min = Math.min(min, values[k]!)
      max = Math.max(max, values[k]!)
    }
    return Math.max((max - min) * TOLERANCE, Math.max(Math.abs(min), Math.abs(max)) * PRECISION)
  })
  return (from, to) => {
    for (let key = from + 1; key < to; key++) {
      const t = (times[key]! - times[from]!) / (times[to]! - times[from]!)
      for (let i = 0; i < size; i++) {
        const expected = values[from * size + i]! * (1 - t) + values[to * size + i]! * t
        if (Math.abs(values[key * size + i]! - expected) > tolerances[i]!) return false
      }
    }
    return true
  }
}

/**
 * Removes the keys of an animation that engines can calculate from others. The first ones in both
 * lists are what is left, and the result is their number. glTF Transform calls it like its own function.
 */
export function removeKeys(
  times: Float32Array,
  values: Float32Array,
  interpolation: 'step' | 'lerp' | 'slerp',
): number {
  const count = times.length
  if (count < 3) return count
  const size = values.length / count
  const isSame = (a: number, b: number): boolean => {
    for (let i = 0; i < size; i++) if (values[a * size + i] !== values[b * size + i]) return false
    return true
  }
  const kept = [0]
  if (interpolation === 'step') {
    for (let key = 1; key < count - 1; key++) if (!isSame(key, key - 1)) kept.push(key)
  } else {
    let still = true
    for (let key = 1; key < count && still; key++) still = isSame(key, 0)
    const fits = interpolation === 'slerp' ? rotations(times, values) : lines(times, values, size)
    for (let from = 0, to = 1; to < count - 1 && !still; to++) {
      // Two keys at the same time are a jump.
      const jumps = times[to + 1]! <= times[to]! || times[to]! <= times[from]!
      if (!jumps && to - from < MAX_KEYS && fits(from, to + 1)) continue
      kept.push(to)
      from = to
    }
  }
  kept.push(count - 1)
  for (const [to, from] of kept.entries()) {
    times[to] = times[from]!
    values.copyWithin(to * size, from * size, (from + 1) * size)
  }
  return kept.length
}
