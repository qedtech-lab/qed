import { useEffect, useState } from 'react'
import { CA } from './config.js'
import { go } from './App.jsx'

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
  return { price: +p.priceUsd, mcap: p.marketCap ?? p.fdv, change: p.priceChange?.h24, symbol: p.baseToken.symbol, name: p.baseToken.name, image: p.info?.imageUrl, chart: p.url,
    pair: p.pairAddress, liq: p.liquidity?.usd, vol: p.volume?.h24, buys: p.txns?.h24?.buys, sells: p.txns?.h24?.sells }
}

async function jupiter(mint) {
  const r = await fetch(`https://lite-api.jup.ag/tokens/v2/search?query=${mint}`)
  if (!r.ok) throw new Error('jupiter')
  const t = (await r.json()).find((x) => x.id === mint)
  if (!t) throw new Error('no token')
  return { price: t.usdPrice, mcap: t.mcap ?? t.fdv, change: t.stats24h?.priceChange, symbol: t.symbol, name: t.name, image: t.icon, holders: t.holderCount, liq: t.liquidity }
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
  if (z < 3) return `$${+n.toPrecision(4)}`
  return <>$0.0<sub>{z}</sub>{sig}</>
}

// one poll for the card and the page: dexscreener first (it reads the dbc pool), jupiter fills what it lacks (holders).
// before the pool exists both come back empty and every view shows the ca + trade link only. it goes live on its own.
export function useQed(ms = 30000) {
  const [d, set] = useState(null)
  useEffect(() => {
    if (!CA) return
    let on = true
    const f = () => Promise.all([dexscreener(CA).catch(() => null), jupiter(CA).catch(() => null)])
      .then(([a, b]) => on && set((old) => (a || b) ? { ...b, ...Object.fromEntries(Object.entries(a ?? {}).filter(([, v]) => v != null)) } : old ?? {}))
    f()
    const t = setInterval(f, ms)
    return () => { on = false; clearInterval(t) }
  }, [ms])
  return d
}

function useCopy() {
  const [copied, setCopied] = useState(false)
  return [copied, () => { navigator.clipboard.writeText(CA); setCopied(true); setTimeout(() => setCopied(false), 1400) }]
}

function Logo({ d, size }) {
  const [img, setImg] = useState(0)
  const u = srcs(d?.image)[img]
  const [ok, setOk] = useState(false)
  return u ? <img src={u} alt="" width={size} height={size} style={ok ? null : { display: 'none' }} onLoad={() => setOk(true)} onError={() => setImg((i) => i + 1)} /> : null
}

export function PlatformCoin() {
  const d = useQed()
  const [copied, copy] = useCopy()
  if (!CA) return null
  const sym = d?.symbol ?? 'QED'
  const price = d ? usd(d.price) : undefined
  const mcap = d ? usd(d.mcap) : undefined
  const ch = Number.isFinite(d?.change) ? d.change : null
  return (
    <section className="glass pcoin" aria-label="the platform coin">
      <div className="pc-id">
        <Logo d={d} size={52} />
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
        <a className="more" href="/qed" onClick={go('/qed')}>${sym} page →</a>
      </div>
    </section>
  )
}

const n0 = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : null)

/** /qed: the platform coin's own page. same data as the card, plus the chart, holders and every link. */
export function QedPage() {
  const d = useQed(20000)
  const [copied, copy] = useCopy()
  if (!CA) return <main className="page"><h1 className="ph">nothing here.</h1></main>
  const sym = d?.symbol ?? 'QED'
  const live = d && Number.isFinite(d.price)
  const ch = Number.isFinite(d?.change) ? d.change : null
  const stats = [
    ['price', usd(d?.price), ch !== null && <em className={ch < 0 ? 'dn' : 'up'}>{ch > 0 ? '+' : ''}{ch.toFixed(1)}%</em>],
    ['market cap', usd(d?.mcap)],
    ['liquidity', usd(d?.liq)],
    ['24h volume', usd(d?.vol)],
    ['holders', n0(d?.holders)],
    ['24h trades', Number.isFinite(d?.buys) ? <>{n0(d.buys)} <i>buys</i> {n0(d.sells)} <i>sells</i></> : null],
  ].filter(([, v]) => v !== null && v !== undefined)
  return (
    <main className="page qpage">
      <div className="qhead">
        <div className="pc-id"><Logo d={d} size={72} /><div><h1 className="ph">${sym}</h1><span>the platform coin <em>on meteora</em></span></div></div>
        <button className="pc-ca" onClick={copy} aria-label="copy the contract address"><span>ca</span><code>{CA.slice(0, 6)}…{CA.slice(-6)}</code><i aria-live="polite">{copied ? 'copied' : 'copy'}</i></button>
      </div>
      {d === null ? <div className="qstats">{Array.from({ length: 4 }, (_, i) => <div key={i} className="glass qs"><i className="sk" /></div>)}</div>
        : live ? <div className="qstats">{stats.map(([k, v, x]) => <div key={k} className="glass qs"><span>{k}</span><b className="num"><span>{v}</span>{x}</b></div>)}</div>
        : <div className="glass qs qwait"><span>price, market cap, holders and the chart</span><b>live here the moment trading opens</b></div>}
      <div className={`qgrid ${live && d.pair ? '' : 'solo'}`}>
        {live && d.pair ? <div className="glass qchart"><iframe title={`$${sym} chart`} src={`https://dexscreener.com/solana/${d.pair}?embed=1&theme=dark&info=0&trades=0`} loading="lazy" /></div> : null}
        <aside className="glass prev qside">
          <div className="sh"><span>trade ${sym}</span><span className="mu">sol pair</span></div>
          <a className="btn wide" href={`https://jup.ag/swap?sell=${SOL}&buy=${CA}`} target="_blank" rel="noreferrer">buy on jupiter</a>
          <div className="qlinks">
            {d?.chart && <a className="sr" href={d.chart} target="_blank" rel="noreferrer"><span>dexscreener</span><span className="mu">chart →</span></a>}
            <a className="sr" href={`https://solscan.io/token/${CA}`} target="_blank" rel="noreferrer"><span>solscan</span><span className="mu">token →</span></a>
            {d?.pair && <a className="sr" href={`https://solscan.io/account/${d.pair}`} target="_blank" rel="noreferrer"><span>pool</span><span className="mu">{d.pair.slice(0, 4)}…{d.pair.slice(-4)} →</span></a>}
          </div>
          <p className="note">$QED is qed's own coin. it trades on meteora, apart from the coins launched on qed.</p>
        </aside>
      </div>
    </main>
  )
}
