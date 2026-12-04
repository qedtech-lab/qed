import { Connection, PublicKey, Transaction, Keypair } from '@solana/web3.js'
import { useEffect, useState } from 'react'
import { API, PROGRAM_ID, CONFIG } from './config.js'
import * as q from '@qed'

export { q }
export const programId = new PublicKey(PROGRAM_ID)
export const configKey = new PublicKey(CONFIG)
// the browser never talks to an rpc directly: everything goes through the api's allowlisted proxy
export const conn = new Connection(`${API}/rpc`, { commitment: 'confirmed', disableRetryOnRateLimit: true })

export async function get(path) {
  const r = await fetch(`${API}${path}`)
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
}

export const LAMPORTS = 1_000_000_000
export const sol = (lamports, d = 2) => {
  const v = Number(lamports) / LAMPORTS
  if (v === 0) return '0'
  if (v < 0.01) return v.toLocaleString('en-US', { maximumSignificantDigits: 3 })
  return v.toLocaleString('en-US', { maximumFractionDigits: d })
}
export const tokens = (base) => {
  const v = Number(base) / 1e6
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'b'
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'm'
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'k'
  return v.toFixed(0)
}
export const pct = (bps) => `${(Number(bps) / 100).toLocaleString('en-US', { maximumFractionDigits: 1 })}%`
export const short = (k) => `${k.slice(0, 4)}…${k.slice(-4)}`
export const ago = (t) => {
  if (!t) return ''
  const s = Math.max(1, Math.floor(Date.now() / 1000 - t))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}
/** where the dev fee goes, in words */
export const dest = (devBps, share) => {
  if (Number(devBps) === 0) return 'no fee'
  const s = Number(share)
  if (s === 0) return 'holders'
  if (s === 10000) return 'dev'
  return `${100 - s / 100}% holders`
}
/** price of one whole token in lamports, from the curve's virtual reserves */
export const priceLamports = (c) => (Number(c.virtualSol) / Number(c.virtualTok)) * 1e6
export const mcapLamports = (c) => priceLamports(c) * 1e9

/** sign with the wallet (plus any local keypairs), send through the proxy, poll until confirmed */
export async function sendTx(wallet, ixs, extraSigners = []) {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash()
  const tx = new Transaction({ feePayer: wallet.publicKey, blockhash, lastValidBlockHeight }).add(...ixs)
  if (extraSigners.length) tx.partialSign(...extraSigners)
  const signed = await wallet.signTransaction(tx)
  const sig = await conn.sendRawTransaction(signed.serialize(), { skipPreflight: false })
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1000))
    const st = (await conn.getSignatureStatuses([sig])).value[0]
    if (st?.err) throw new Error('the transaction failed on chain')
    if (st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized')) return sig
  }
  throw new Error('not confirmed yet, check the explorer')
}

export { PublicKey, Keypair }

/** sol in usd from jupiter, shared by every component, refreshed every minute */
let solUsdCache = null, solUsdAt = 0, solUsdReq = null
async function fetchSolUsd() {
  if (solUsdCache && Date.now() - solUsdAt < 60_000) return solUsdCache
  solUsdReq ??= fetch('https://lite-api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112')
    .then((r) => r.json()).then((j) => { const v = Number(j?.So11111111111111111111111111111111111111112?.usdPrice); if (v > 0) { solUsdCache = v; solUsdAt = Date.now() } return solUsdCache })
    .catch(() => solUsdCache).finally(() => { solUsdReq = null })
  return solUsdReq
}
export function useSolUsd() {
  const [v, setV] = useState(solUsdCache)
  useEffect(() => { let on = true; const tick = () => fetchSolUsd().then((x) => on && x && setV(x)); tick(); const t = setInterval(tick, 60_000); return () => { on = false; clearInterval(t) } }, [])
  return v
}
/** lamports to a short usd string: $9.9k, $1.2m, $512 */
export const usdOf = (lamports, solUsd) => {
  if (!solUsd) return '…'
  const v = (Number(lamports) / LAMPORTS) * solUsd
  if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'b'
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'm'
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'k'
  return '$' + v.toFixed(v < 10 ? 2 : 0)
}
