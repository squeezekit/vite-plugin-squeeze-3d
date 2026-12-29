import { describe, expect, it } from 'vite-plus/test'
import squeeze3D, { type ModelOptions } from '../src/index.ts'
import { resolveOptions } from '../src/options.ts'

const resolve = (options: unknown, env = {}) => resolveOptions(options as ModelOptions, env)

describe('options', () => {
  it('has defaults', () => {
    expect(resolve({})).toMatchObject({
      mode: 'safe',
      geometry: 'quantize',
      textures: 'webp',
      maxSize: 2048,
      far: 100,
      splats: 'auto',
      models: [],
      environments: [],
      engine: undefined,
      onError: 'fail',
      report: 'summary',
      disabled: false,
    })
    expect(resolve({ mode: undefined, textures: undefined })).toEqual(resolve({}))
    expect(resolve({ mode: 'full' })).toMatchObject({ geometry: 'meshopt', textures: 'ktx2' })
    expect(resolve({ mode: 'small' })).toMatchObject({ geometry: 'auto', textures: 'webp' })
    expect(resolve({ mode: 'full', textures: 'webp' })).toMatchObject({
      geometry: 'meshopt',
      textures: 'webp',
    })
  })

  it.each([
    [null, 'must be an object'],
    [{ texture: 'webp' }, 'Did you mean "textures"?'],
    [{ mode: 'best' }, '"mode" must be one of "safe", "small", "full"'],
    [{ geometry: 'draco' }, '"geometry" must be one of'],
    [{ textures: true }, '"textures" must be one of'],
    [{ maxSize: 0 }, '"maxSize" must be a positive whole number'],
    [{ far: true }, '"far" must be a positive whole number'],
    [{ models: { '*.glb': { far: 0 } } }, '"far" of "*.glb" must be a positive whole number'],
    [{ splats: 'sog' }, '"splats" must be one of "ply", "spz", "auto"'],
    [{ models: { '*.ply': { splats: true } } }, '"splats" of "*.ply" must be one of'],
    [{ engine: 'unity' }, '"engine" must be one of'],
    [{ models: { '*.glb': { encode: {} } } }, 'Unknown option for the models "*.glb" "encode"'],
    [{ models: { '*.glb': { maxSize: '1k' } } }, '"maxSize" of "*.glb" must be a positive whole number'],
    [{ environments: [] }, '"environments" must be an object'],
    [{ environments: { '*.hdr': 512 } }, '"environments" → "*.hdr" must be an object'],
    [
      { environments: { '*.hdr': { maxsize: 512 } } },
      'Unknown option for the environment maps "*.hdr" "maxsize". Did you mean "maxSize"?',
    ],
    [{ environments: { '*.hdr': { maxSize: 0.5 } } }, '"maxSize" of "*.hdr" must be a positive whole number'],
    [{ environments: { '*.hdr': { lossy: 1 } } }, '"lossy" of "*.hdr" must be'],
    [{ encode: { png: {} } }, 'Unknown format in "encode" "png"'],
    [{ onError: 'ignore' }, '"onError" must be one of'],
    [{ report: true }, '"report" must be one of'],
    [{ concurrency: 0 }, '"concurrency" must be a positive whole number'],
    [{ cacheDir: 1 }, '"cacheDir" must be a path'],
  ])('rejects %j', (options, message) => {
    expect(() => resolve(options)).toThrow(message)
  })

  it('passes the general settings on to models', () => {
    const { models } = resolve({
      maxSize: 1024,
      far: 60,
      textures: false,
      splats: 'ply',
      models: {
        'a.glb': { geometry: false },
        'b.glb': { mode: 'full' },
        'c.glb': { mode: 'safe', maxSize: 64, far: 20 },
        'd.ply': { splats: 'spz' },
        'e.ply': { mode: 'small' },
      },
    })
    expect(models.map(({ pattern }) => pattern)).toEqual(['a.glb', 'b.glb', 'c.glb', 'd.ply', 'e.ply'])
    expect(models.map(({ settings }) => settings)).toEqual([
      { geometry: false, textures: false, maxSize: 1024, far: 60, splats: 'ply', mode: 'safe' },
      { geometry: 'meshopt', textures: 'ktx2', maxSize: 1024, far: 60, splats: 'auto', mode: 'full' },
      { geometry: 'quantize', textures: 'webp', maxSize: 64, far: 20, splats: 'auto', mode: 'safe' },
      { geometry: 'quantize', textures: false, maxSize: 1024, far: 60, splats: 'spz', mode: 'safe' },
      { geometry: 'auto', textures: 'webp', maxSize: 1024, far: 60, splats: 'auto', mode: 'small' },
    ])
  })

  it('does not pass the size of textures on to environment maps', () => {
    const { environments } = resolve({
      maxSize: 512,
      environments: { 'a.hdr': {}, 'b.exr': { maxSize: 64, lossy: undefined }, '**': { lossy: true } },
    })
    expect(environments).toEqual([
      { pattern: 'a.hdr', settings: { maxSize: false, lossy: false } },
      { pattern: 'b.exr', settings: { maxSize: 64, lossy: false } },
      { pattern: '**', settings: { maxSize: false, lossy: true } },
    ])
  })

  it('remembers which settings of the encoder were chosen', () => {
    const { encode, chosen } = resolve({ encode: { webp: { quality: 50 } } })
    expect(encode.webp).toEqual({ quality: 50, effort: 5 })
    expect(chosen).toEqual({ webp: ['quality'], avif: [] })
  })

  it('reads environment variables', () => {
    const env = { SQUEEZEKIT_3D_MODE: 'full', SQUEEZEKIT_3D_CACHE_DIR: 'x', SQUEEZEKIT_3D_CONCURRENCY: '2' }
    expect(resolve({ mode: 'safe' }, env)).toMatchObject({ mode: 'full', cacheDir: 'x', concurrency: 2 })
    expect(() => resolve({}, { SQUEEZEKIT_3D_MODE: 'x' })).toThrow('SQUEEZEKIT_3D_MODE must be one of')
    expect(resolve({}, { SQUEEZEKIT_3D_DISABLE: '1' }).disabled).toBe(true)
  })

  it('returns four plugins', () => {
    expect(squeeze3D().map(({ name }) => name)).toEqual([
      '@squeezekit/vite-plugin-squeeze-3d',
      '@squeezekit/vite-plugin-squeeze-3d:decoders',
      '@squeezekit/vite-plugin-squeeze-3d:output',
      '@squeezekit/vite-plugin-squeeze-3d:workers',
    ])
  })
})
