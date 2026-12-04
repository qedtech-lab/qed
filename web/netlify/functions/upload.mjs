// POST /api/upload { name, symbol, description, image: data url ≤ 1 mb png/jpg/gif/webp } → { uri, image }
import { upload } from '../lib/core.mjs'
import { blobStore, ORIGIN } from '../lib/store.mjs'

export default async (req) => {
  if (req.method !== 'POST') return Response.json({ error: 'post only' }, { status: 405, headers: { allow: 'POST' } })
  if (Number(req.headers.get('content-length') || 0) > 1_600_000) return Response.json({ error: 'keep the image under 1 mb' }, { status: 413 })
  let body
  try { body = await req.json() } catch { return Response.json({ error: 'send json' }, { status: 400 }) }
  try {
    const r = await upload(blobStore(), body, ORIGIN)
    return Response.json(r.body, { status: r.status, headers: { 'cache-control': 'no-store' } })
  } catch (e) {
    console.error('upload failed', e)
    return Response.json({ error: 'could not save, try again' }, { status: 500 })
  }
}

export const config = {
  path: '/api/upload',
  method: 'POST',
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ['ip', 'domain'] },
}
