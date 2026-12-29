import { Messages, count, formatBytes, type ReportLevel } from '@squeezekit/core'
import type { Logger } from 'vite'
import type { EnvironmentStats } from './environment.ts'
import type { ModelStats } from './model.ts'
import { NAME } from './options.ts'
import type { SplatStats } from './splats.ts'

interface Entry {
  before: ModelStats
  after: ModelStats
  notes: string[]
}

interface CopyEntry extends Entry {
  cached: boolean
}

interface EnvironmentEntry {
  before: EnvironmentStats
  after: EnvironmentStats
  notes: string[]
  cached: boolean
}

interface SplatsEntry {
  before: SplatStats
  after: SplatStats
  notes: string[]
  cached: boolean
}

const thousands = (value: number): string =>
  value < 10_000
    ? String(value)
    : value < 1e6
      ? `${Math.round(value / 1000)}k`
      : `${(value / 1e6).toFixed(1)}M`

/** `10 kB -> 4 kB`, or only one number when nothing changed. */
const change = <Value>(before: Value, after: Value, format: (value: Value) => string): string =>
  format(before) === format(after) ? format(after) : `${format(before)} -> ${format(after)}`

/** `10 MB -> 7 MB (-30%)` */
const saving = (before: number, after: number): string => {
  const difference = Math.round((after / before - 1) * 100)
  return `${formatBytes(before)} -> ${formatBytes(after)} (${difference > 0 ? '+' : ''}${difference}%)`
}

const sizeOf = ({ width, height }: EnvironmentStats): string => `${width}x${height}`

/** Collects what happened during a build and prints it once at the end. */
export class Report extends Messages {
  readonly #models = new Map<string, Entry>()
  readonly #copies = new Map<string, CopyEntry>()
  readonly #environments = new Map<string, EnvironmentEntry>()
  readonly #splats = new Map<string, SplatsEntry>()

  constructor(root: string, logger: Pick<Logger, 'info' | 'warn'>, level: ReportLevel) {
    super(NAME, root, logger, level)
  }

  optimized(file: string, entry: Entry, title = ''): void {
    this.#models.set(`${this.relative(file)}${title}`, entry)
  }

  /** A copy that is shown far away. It is an additional file, so it saves no download. */
  copy(file: string, entry: CopyEntry, title = ''): void {
    this.#copies.set(`${this.relative(file)}${title}`, entry)
  }

  environment(file: string, entry: EnvironmentEntry): void {
    this.#environments.set(this.relative(file), entry)
  }

  splats(file: string, entry: SplatsEntry): void {
    this.#splats.set(this.relative(file), entry)
  }

  /** Adds a sentence to a file that is already in the report. */
  note(file: string, text: string): void {
    const name = this.relative(file)
    for (const entries of [this.#models, this.#copies, this.#splats] as Map<string, { notes: string[] }>[]) {
      const entry = entries.get(name)
      if (entry) entries.set(name, { ...entry, notes: [...new Set([...entry.notes, text])] })
    }
  }

  print(): void {
    const copies = [...this.#copies].toSorted(([a], [b]) => (a < b ? -1 : 1))
    const environments = [...this.#environments].toSorted(([a], [b]) => (a < b ? -1 : 1))
    const splats = [...this.#splats].toSorted(([a], [b]) => (a < b ? -1 : 1))
    const found = this.#models.size + copies.length + environments.length + splats.length
    if (this.level !== false && found + this.reasons.size > 0) {
      const entries = [...this.#models].toSorted(([a], [b]) => (a < b ? -1 : 1))
      const sum = (when: 'before' | 'after', key: keyof ModelStats): number =>
        entries.reduce((total, [, entry]) => total + entry[when][key], 0)
      const lines: string[] = []
      if (entries.length > 0) {
        const [before, after] = [sum('before', 'bytes'), sum('after', 'bytes')]
        const { created, cached } = this.counts
        lines.push(
          `${count(entries.length, 'model')}, ${saving(before, after)}, graphics memory ` +
            `${change(sum('before', 'memory'), sum('after', 'memory'), formatBytes)}, ` +
            `${created} created, ${cached} from cache`,
        )
      } else if (found === 0) lines.push('no models optimized')
      const verbose = this.level === 'verbose'
      for (const [file, { before, after, notes }] of entries) {
        if (!verbose && notes.length === 0) continue
        lines.push(
          verbose
            ? `  ${file}  ${change(before.bytes, after.bytes, formatBytes)}, ` +
                `memory ${change(before.memory, after.memory, formatBytes)}, ` +
                `${change(before.triangles, after.triangles, thousands)} triangles, ` +
                `${change(before.drawCalls, after.drawCalls, String)} draw calls`
            : `  ${file}`,
        )
        for (const note of notes) lines.push(`    ${note}`)
      }
      if (copies.length > 0) {
        const total = (when: 'before' | 'after', key: keyof ModelStats): number =>
          copies.reduce((sum, [, entry]) => sum + entry[when][key], 0)
        const cached = copies.filter(([, entry]) => entry.cached).length
        lines.push(
          `${lines.length > 0 ? '  ' : ''}${copies.length === 1 ? '1 copy' : `${copies.length} copies`} for far away, ` +
            `${formatBytes(total('after', 'bytes'))}, ` +
            `${change(total('before', 'triangles'), total('after', 'triangles'), thousands)} triangles, ` +
            `${copies.length - cached} created, ${cached} from cache`,
        )
      }
      for (const [file, { before, after, notes }] of copies) {
        if (!verbose && notes.length === 0) continue
        lines.push(
          verbose
            ? `  ${file}  ${formatBytes(after.bytes)}, ` +
                `memory ${change(before.memory, after.memory, formatBytes)}, ` +
                `${change(before.triangles, after.triangles, thousands)} triangles`
            : `  ${file}`,
        )
        for (const note of notes) lines.push(`    ${note}`)
      }
      const summary = (title: string, files: [string, EnvironmentEntry | SplatsEntry][]): void => {
        if (files.length === 0) return
        const total = (when: 'before' | 'after'): number =>
          files.reduce((bytes, [, entry]) => bytes + entry[when].bytes, 0)
        const cached = files.filter(([, entry]) => entry.cached).length
        lines.push(
          `${lines.length > 0 ? '  ' : ''}${title}, ${saving(total('before'), total('after'))}, ` +
            `${files.length - cached} created, ${cached} from cache`,
        )
      }
      summary(count(environments.length, 'environment map'), environments)
      for (const [file, { before, after, notes }] of environments) {
        if (!verbose && notes.length === 0) continue
        lines.push(
          verbose
            ? `  ${file}  ${change(before.bytes, after.bytes, formatBytes)}, ` +
                change(sizeOf(before), sizeOf(after), String)
            : `  ${file}`,
        )
        for (const note of notes) lines.push(`    ${note}`)
      }
      summary(`${count(splats.length, 'file')} with splats`, splats)
      for (const [file, { before, after, notes }] of splats) {
        if (!verbose && notes.length === 0) continue
        lines.push(
          verbose
            ? `  ${file}  ${change(before.bytes, after.bytes, formatBytes)}, ` +
                `${change(before.splats, after.splats, thousands)} splats`
            : `  ${file}`,
        )
        for (const note of notes) lines.push(`    ${note}`)
      }
      if (verbose) for (const [where, reason] of this.reasons) lines.push(`  skipped ${where}: ${reason}`)
      if (found > 0 || verbose) this.info(lines.join('\n'))
    }
    this.#models.clear()
    this.#copies.clear()
    this.#environments.clear()
    this.#splats.clear()
    this.clear()
  }
}
