// the netlify blobs store behind the upload. getStore (site-wide) survives every deploy; getDeployStore would not.
import { getStore } from '@netlify/blobs'

export function blobStore() {
  const s = getStore({ name: 'qed-metadata', consistency: 'strong' })
  return {
    has: async (k) => (await s.getMetadata(k)) !== null,
    // onlyIfNew: a second write of the same key (same bytes, the key is their hash) is a no-op, never an overwrite
    put: (k, buf, type) => s.set(k, new Blob([buf], { type }), { metadata: { type }, onlyIfNew: true }),
    get: async (k) => { const b = await s.get(k, { type: 'arrayBuffer' }); return b ? Buffer.from(b) : null },
  }
}

// the uri goes into immutable on-chain metadata, so it is built from a fixed origin, never the request's host
export const ORIGIN = (process.env.QED_ORIGIN || 'https://qed.fun').replace(/\/$/, '')
