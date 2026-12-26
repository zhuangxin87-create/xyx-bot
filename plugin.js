// Host entry that DSH loads. It stays thin on purpose: the name and the
// service declarations live in src/host/entry.js, and the real runtime is
// imported lazily inside apply() so that a broken runtime module fails this
// plugin's activation instead of breaking the host's module loading.
export { name, inject } from './src/host/entry.js'

export async function apply(ctx, config = {}) {
  const host = await import('./index.js')
  return host.apply(ctx, config)
}
