import { useEffect, useState } from 'react'
import { CA } from './config.js'

// $QED is the platform coin. it launched on meteora (dbc), not through the qed program, so it gets its own card,
// never a row in the qed coin list. price and market cap come from dexscreener (reads the dbc pool), jupiter as a fallback.
const SOL = 'So11111111111111111111111111111111111111112'
// public ipfs gateways rate-limit hard, so an ipfs logo gets a second gateway before it is dropped (never a stand-in)
const srcs = (u) => { const m = u?.match(/\/ipfs\/(.+)$/); return u ? (m ? [u, `https://gateway.pinata.cloud/ipfs/${m[1]}`] : [u]) : [] }

async function dexscreener(mint) {
  const r = await fetch(`https://api.dexscreener.com/tokens/v1/solana/${mint}`)
  if (!r.ok) throw new Error('dexscreener')
  const pairs = (await r.json()).filter((p) => p.baseToken?.address === mint)
  if (!pairs.length) throw new Error('no pair')
  const p = pairs.sort((a, b) => (b.liquidity?.usd ?? 0) - (a.liquidity?.usd ?? 0) || (b.volume?.h24 ?? 0) - (a.volume?.h24 ?? 0))[0]
  return { price: +p.priceUsd, mcap: p.marketCap ?? p.fdv, change: p.priceChange?.h24, symbol: p.baseToken.symbol, image: p.info?.imageUrl, chart: p.url }
}

async function jupiter(mint) {
  const r = await fetch(`https://lite-api.jup.ag/tokens/v2/search?query=${mint}`)
  if (!r.ok) throw new Error('jupiter')
  const t = (await r.json()).find((x) => x.id === mint)
  if (!t) throw new Error('no token')
  return { price: t.usdPrice, mcap: t.mcap ?? t.fdv, change: t.stats24h?.priceChange, symbol: t.symbol, image: t.icon }
}

function usd(n) {
  if (!Number.isFinite(n)) return null
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}b`
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}m`
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}k`
  if (n >= 1) return `$${n.toFixed(2)}`
  // small prices: $0.0₄4977 (the subscript counts the zeros after the point)
  const z = Math.max(0, -Math.floor(Math.log10(n)) - 1)
  const sig = Math.round(n * 10 ** (z + 4)).toString().slice(0, 4)
  if (z < 3) return `$${n.toFixed(z + 4)}`
  return <>$0.0<sub>{z}</sub>{sig}</>
}

export function PlatformCoin() {
  const [d, set] = useState(null)
  const [copied, setCopied] = useState(false)
  const [img, setImg] = useState(0)
  useEffect(() => {
    if (!CA) return
    let on = true
    const f = () => Promise.all([dexscreener(CA).catch(() => null), jupiter(CA).catch(() => null)])
      .then(([a, b]) => on && set((old) => (a || b) ? { ...b, ...Object.fromEntries(Object.entries(a ?? {}).filter(([, v]) => v != null)) } : old ?? {}))
    f()
    const t = setInterval(f, 30000)
    return () => { on = false; clearInterval(t) }
  }, [])
  if (!CA) return null
  const sym = d?.symbol ?? 'QED'
  const copy = () => { navigator.clipboard.writeText(CA); setCopied(true); setTimeout(() => setCopied(false), 1400) }
  const price = d ? usd(d.price) : undefined
  const mcap = d ? usd(d.mcap) : undefined
  const ch = Number.isFinite(d?.change) ? d.change : null
  return (
    <section className="glass pcoin" aria-label="the platform coin">
      <div className="pc-id">
        {srcs(d?.image)[img] ? <img src={srcs(d.image)[img]} alt="" width="52" height="52" onError={() => setImg((i) => i + 1)} /> : null}
        <div><b>${sym}</b><span>the platform coin <em>on meteora</em></span></div>
      </div>
      {price === null && mcap === null && <div className="pc-n pc-wait"><span>price and market cap</span><b>live here once trading opens</b></div>}
      {price !== null && <div className="pc-n"><span>price</span>{price === undefined ? <i className="sk" /> : <b className="num"><span>{price}</span>{ch !== null && <em className={ch < 0 ? 'dn' : 'up'}>{ch > 0 ? '+' : ''}{ch.toFixed(1)}%</em>}</b>}</div>}
      {mcap !== null && <div className="pc-n"><span>market cap</span>{mcap === undefined ? <i className="sk" /> : <b className="num"><span>{mcap}</span></b>}</div>}
      <button className="pc-ca" onClick={copy} aria-label="copy the contract address">
        <span>ca</span><code>{CA.slice(0, 6)}…{CA.slice(-6)}</code><i aria-live="polite">{copied ? 'copied' : 'copy'}</i>
      </button>
      <div className="pc-go">
        <a className="btn" href={`https://jup.ag/swap?sell=${SOL}&buy=${CA}`} target="_blank" rel="noreferrer">trade ${sym}</a>
        {d?.chart && <a className="more" href={d.chart} target="_blank" rel="noreferrer">chart →</a>}
      </div>
    </section>
  )
}
