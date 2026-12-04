// GET /m/<sha>.json and /m/<sha>.<png|jpg|gif|webp>: the coin metadata and image, served forever with a long cache
import { serve } from '../lib/core.mjs'
import { blobStore } from '../lib/store.mjs'

export default async (req, context) => {
  const r = await serve(blobStore(), context.params?.file ?? new URL(req.url).pathname.split('/').pop())
  return new Response(r.body, { status: r.status, headers: r.headers })
}

export const config = { path: '/m/:file', method: ['GET', 'HEAD'] }
