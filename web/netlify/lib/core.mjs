// pure logic for the launch upload: validate, hash, store write-once, serve. the functions wrap it with a netlify blobs store;
// tests wrap it with a map. metadata is immutable on chain, so every uri this returns must live forever at the same address.
import { createHash } from 'node:crypto'

export const MAX_IMAGE = 1024 * 1024 // decoded bytes
const enc = new TextEncoder()

// type from the bytes, never from the data url's label. svg is refused (it can carry script on our origin).
export function sniff(b) {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return ['png', 'image/png']
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return ['jpg', 'image/jpeg']
  if (b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return ['gif', 'image/gif']
  if (b.length > 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return ['webp', 'image/webp']
  return null
}

const hash = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 40)
const bad = (msg) => ({ status: 400, body: { error: msg } })

/** body = { name, symbol, description, image: data url }. returns { status, body } */
export async function upload(store, body, origin) {
  if (!body || typeof body !== 'object') return bad('send json')
  const name = typeof body.name === 'string' ? body.name.trim() : ''
  const symbol = typeof body.symbol === 'string' ? body.symbol.trim().toUpperCase() : ''
  const description = typeof body.description === 'string' ? body.description.trim() : ''
  // metaplex limits: name 32 bytes, symbol 10 bytes (our launch form allows letters and digits only)
  if (!name || enc.encode(name).length > 32) return bad('name must be 1 to 32 bytes')
  if (!/^[A-Z0-9]{1,10}$/.test(symbol)) return bad('ticker must be 1 to 10 letters or digits')
  if (enc.encode(description).length > 1000) return bad('keep the description under 1000 bytes')
  if (/[\u0000-\u001f\u007f]/.test(name + description)) return bad('no control characters')
  const m = typeof body.image === 'string' && /^data:image\/[a-z+.-]+;base64,([A-Za-z0-9+/]+={0,2})$/.exec(body.image)
  if (!m) return bad('image must be a base64 data url')
  if (m[1].length > Math.ceil(MAX_IMAGE / 3) * 4) return bad('keep the image under 1 mb')
  const img = Buffer.from(m[1], 'base64')
  if (!img.length || img.length > MAX_IMAGE) return bad('keep the image under 1 mb')
  const t = sniff(img)
  if (!t) return bad('use a png, jpg, gif or webp')

  const imgKey = `${hash(img)}.${t[0]}`
  const image = `${origin}/m/${imgKey}`
  const meta = { name, symbol, description, image, properties: { files: [{ uri: image, type: t[1] }], category: 'image' } }
  const json = Buffer.from(JSON.stringify(meta))
  const jsonKey = `${hash(json)}.json`
  // write once: a key that exists already holds these exact bytes (the key is their hash), so never overwrite
  if (!(await store.has(imgKey))) await store.put(imgKey, img, t[1])
  if (!(await store.has(jsonKey))) await store.put(jsonKey, json, 'application/json')
  const uri = `${origin}/m/${jsonKey}`
  return { status: 200, body: { uri, image } }
}

const TYPES = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', json: 'application/json' }

/** GET /m/<key>. returns { status, headers, body } */
export async function serve(store, key) {
  const m = /^([a-f0-9]{40})\.(png|jpg|gif|webp|json)$/.exec(key || '')
  if (!m) return { status: 404, headers: { 'content-type': 'text/plain' }, body: 'not found' }
  const data = await store.get(key)
  if (!data) return { status: 404, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' }, body: 'not found' }
  return {
    status: 200,
    body: data,
    headers: {
      'content-type': TYPES[m[2]],
      'cache-control': 'public, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'access-control-allow-origin': '*',
    },
  }
}
