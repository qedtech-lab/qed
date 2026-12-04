// node --test netlify/test  (stub store; the live blobs store is checked with curl after deploy)
import test from 'node:test'
import assert from 'node:assert/strict'
import { upload, serve, MAX_IMAGE } from '../lib/core.mjs'

const mem = () => { const m = new Map(); let puts = 0; return { m, get puts() { return puts }, has: async (k) => m.has(k), put: async (k, b) => { puts++; m.set(k, b) }, get: async (k) => m.get(k) ?? null } }
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)])
const url = (b, label = 'png') => `data:image/${label};base64,${b.toString('base64')}`
const O = 'https://qed.fun'

test('stores image + json and returns permanent qed.fun uris', async () => {
  const s = mem()
  const r = await upload(s, { name: 'qed canary', symbol: 'qedc', description: 'hi', image: url(png) }, O)
  assert.equal(r.status, 200)
  assert.match(r.body.uri, /^https:\/\/qed\.fun\/m\/[a-f0-9]{40}\.json$/)
  assert.match(r.body.image, /^https:\/\/qed\.fun\/m\/[a-f0-9]{40}\.png$/)
  assert.ok(r.body.uri.length <= 200)
  const j = JSON.parse((await serve(s, r.body.uri.split('/').pop())).body)
  assert.deepEqual([j.name, j.symbol, j.image], ['qed canary', 'QEDC', r.body.image])
  const img = await serve(s, r.body.image.split('/').pop())
  assert.equal(img.headers['content-type'], 'image/png')
  assert.match(img.headers['cache-control'], /immutable/)
  assert.equal(img.headers['x-content-type-options'], 'nosniff')
})

test('same upload twice: same uri, never rewritten', async () => {
  const s = mem(), b = { name: 'a', symbol: 'A', image: url(png) }
  const a = await upload(s, b, O), c = await upload(s, b, O)
  assert.equal(a.body.uri, c.body.uri); assert.equal(s.puts, 2)
})

test('type comes from the bytes: svg, html and a mislabelled file are refused', async () => {
  const s = mem()
  for (const bad of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), Buffer.from('<html>hi</html>')]) {
    assert.equal((await upload(s, { name: 'x', symbol: 'X', image: url(bad, 'png') }, O)).status, 400)
  }
  assert.equal((await upload(s, { name: 'x', symbol: 'X', image: url(png, 'svg+xml') }, O)).status, 200) // label ignored, bytes are png
})

test('limits: size, name bytes, ticker, description, bad input', async () => {
  const s = mem(), ok = { name: 'x', symbol: 'X', image: url(png) }
  const big = Buffer.concat([png, Buffer.alloc(MAX_IMAGE)])
  assert.equal((await upload(s, { ...ok, image: url(big) }, O)).status, 400)
  assert.equal((await upload(s, { ...ok, name: '🚀'.repeat(9) }, O)).status, 400) // 36 bytes
  assert.equal((await upload(s, { ...ok, name: '' }, O)).status, 400)
  assert.equal((await upload(s, { ...ok, symbol: 'TOOLONGTICK' }, O)).status, 400)
  assert.equal((await upload(s, { ...ok, symbol: 'A-B' }, O)).status, 400)
  assert.equal((await upload(s, { ...ok, description: 'x'.repeat(1001) }, O)).status, 400)
  assert.equal((await upload(s, { ...ok, image: 'https://evil.example/a.png' }, O)).status, 400)
  assert.equal((await upload(s, null, O)).status, 400)
  assert.equal(s.puts, 0)
})

test('serve: only hash keys, 404 on unknown', async () => {
  const s = mem()
  assert.equal((await serve(s, '../secret')).status, 404)
  assert.equal((await serve(s, 'a'.repeat(40) + '.json')).status, 404)
  assert.equal((await serve(s, 'a'.repeat(40) + '.svg')).status, 404)
})
