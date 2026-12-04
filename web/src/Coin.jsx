import { useEffect, useMemo, useState } from 'react'
import { useWallet } from '@solana/wallet-adapter-react'
import { get, sol, tokens, pct, dest, short, ago, mcapLamports, priceLamports, useSolUsd, usdOf, q, programId, PublicKey, sendTx, conn } from './chain.js'
import { solscan } from './config.js'
import { A, CoinGrid, useCoins } from './App.jsx'
import { ConnectButton } from './wallet.jsx'
import { PlatformCoin } from './PlatformCoin.jsx'

function LaunchCard() {
  return (
    <aside className="glass prev lcard">
      <div className="sh"><span>launch yours</span><span className="mu">one transaction</span></div>
      <div className="sr"><span>pick a fee</span><span className="num">0 to 5%</span></div>
      <div className="sr"><span>send it to</span><span className="num">holders, you, or both</span></div>
      <div className="sr"><span>holders paid</span><span className="num">every hour</span></div>
      <div className="sr"><span>qed takes</span><span className="num">1%</span></div>
      <A className="btn wide" to="/launch">launch a coin</A>
    </aside>
  )
}

export function Coins() {
  const coins = useCoins()
  const [f, setF] = useState('')
  const list = useMemo(() => {
    if (!coins) return null
    const s = f.trim().toLowerCase().replace(/^\$/, '')
    return s ? coins.filter((c) => [c.name, c.symbol, c.mint, c.curve].some((v) => v?.toLowerCase().includes(s))) : coins
  }, [coins, f])
  return (
    <main className="page">
      <div className="sech"><h1 className="ph">coins</h1><A className="btn" to="/launch">launch a coin</A></div>
      <PlatformCoin />
      <input className="search" placeholder="search by name or ticker" value={f} onChange={(e) => setF(e.target.value)} aria-label="search coins" />
      {list === null ? <div className="cgal" aria-busy="true">{Array.from({ length: 8 }, (_, i) => <div key={i} className="ccard glass sk" />)}</div>
        : list.some((c) => c.image) ? <CoinGrid coins={list} />
        : <div className="empty"><p>{coins.some((c) => c.image) ? 'no coin matches that.' : 'no coins yet. the first one could be yours.'}</p><A className="btn" to="/launch">launch a coin</A></div>}
    </main>
  )
}

function TradeBox({ c, onDone }) {
  const w = useWallet()
  const [side, setSide] = useState('buy')
  const [amt, setAmt] = useState('')
  const [bal, setBal] = useState(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState(null)
  const curve = useMemo(() => ({ ...c, virtualSol: BigInt(c.virtualSol), virtualTok: BigInt(c.virtualTok), devBps: BigInt(c.devBps) }), [c])
  const mint = new PublicKey(c.mint)
  useEffect(() => {
    if (!w.publicKey) return setBal(null)
    const ata = q.getAssociatedTokenAddressSync(mint, w.publicKey)
    conn.getTokenAccountBalance(ata).then((r) => setBal(BigInt(r.value.amount))).catch(() => setBal(0n))
  }, [w.publicKey, c.mint, msg])
  const n = Number(amt)
  let quote = null
  if (n > 0) {
    if (side === 'buy') { const r = q.quoteBuy(curve, BigInt(Math.floor(n * 1e9))); quote = { get: `${tokens(r.tokensOut)} $${c.symbol}`, fee: r.devFee + r.platFee } }
    else { const r = q.quoteSell(curve, BigInt(Math.floor(n * 1e6))); quote = { get: `${sol(r.net, 4)} sol`, fee: r.devFee + r.platFee } }
  }
  async function trade() {
    setBusy(true); setMsg(null)
    try {
      const owner = w.publicKey, curveKey = new PublicKey(c.curve)
      let ixs
      if (side === 'buy') {
        const lam = BigInt(Math.floor(n * 1e9)), r = q.quoteBuy(curve, lam)
        ixs = [q.createAssociatedTokenAccountIdempotentInstruction(owner, q.getAssociatedTokenAddressSync(mint, owner), owner, mint),
          q.ixBuy(programId, owner, curveKey, mint, lam, (r.tokensOut * 98n) / 100n)]
      } else {
        const t = BigInt(Math.floor(n * 1e6)), r = q.quoteSell(curve, t)
        ixs = [q.ixSell(programId, owner, curveKey, mint, t, (r.net * 98n) / 100n)]
      }
      const sig = await sendTx(w, ixs)
      setMsg({ ok: true, sig }); setAmt(''); onDone?.()
    } catch (e) { setMsg({ ok: false, t: String(e.message ?? e).toLowerCase().slice(0, 140) }) }
    setBusy(false)
  }
  return (
    <div className="glass trade">
      <div className="seg two">{['buy', 'sell'].map((s) => <button key={s} className={s === side ? 'on' : ''} onClick={() => { setSide(s); setAmt('') }}>{s}</button>)}</div>
      <label className="amt"><input inputMode="decimal" placeholder="0.0" value={amt} onChange={(e) => setAmt(e.target.value.replace(/[^0-9.]/g, ''))} aria-label="amount" /><span>{side === 'buy' ? 'sol' : `$${c.symbol}`}</span></label>
      {side === 'sell' && bal !== null && <button className="max mu" onClick={() => setAmt(String(Number(bal) / 1e6))}>you hold {tokens(bal)}. sell all</button>}
      <div className="qt"><span className="mu">you get</span><span className="num">{quote ? quote.get : '–'}</span></div>
      <div className="qt"><span className="mu">fees ({Number(c.devBps) ? `${pct(c.devBps)} coin + 1% qed` : '1% qed'})</span><span className="num">{quote ? `${sol(quote.fee, 5)} sol` : '–'}</span></div>
      {w.publicKey ? <button className="btn wide" disabled={busy || !(n > 0)} onClick={trade}>{busy ? 'confirm in your wallet…' : `${side} $${c.symbol}`}</button> : <ConnectButton className="btn wide" />}
      {msg && (msg.ok ? <a className="note u" href={solscan('tx', msg.sig)} target="_blank" rel="noreferrer">done. view the transaction</a> : <p className="note">✕ {msg.t}</p>)}
    </div>
  )
}

function FeeCard({ c }) {
  const amt = 1_000_000_000, devBps = Number(c.devBps), share = Number(c.devShareBps)
  const dev = Math.floor(amt * devBps / 10000), plat = Math.floor(amt / 100), toDev = Math.floor(dev * share / 10000), hold = dev - toDev
  const f = (l) => (l / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 })
  return (
    <div className="glass prev fee">
      <div className="sh"><span>where 1 sol of buys goes</span></div>
      <div className="sr"><span>buys the coin</span><span className="num">{f(amt - dev - plat)} sol</span></div>
      {hold > 0 && <div className="sr hold"><span>to holders</span><span className="num">{f(hold)} sol</span></div>}
      {toDev > 0 && <div className="sr"><span>to the dev</span><span className="num">{f(toDev)} sol</span></div>}
      <div className="sr"><span>to qed</span><span className="num">{f(plat)} sol</span></div>
      <p className="mu small">the fee was set at launch and stays the same forever.</p>
    </div>
  )
}

const OPS = { create: 'launched', buy: 'buy', sell: 'sell', claimDev: 'dev claimed', claimPlatform: 'platform claimed', payHolder: 'holder paid', startRound: 'payout round' }

export function CoinPage({ curve }) {
  const solUsd = useSolUsd()
  const [c, setC] = useState(null)
  const [hs, setHs] = useState(null)
  const [err, setErr] = useState(false)
  const [tab, setTab] = useState('activity')
  const load = () => {
    get(`/coin/${curve}`).then(setC).catch(() => setErr(true))
    get(`/coin/${curve}/holders`).then((d) => setHs(d.holders ?? d)).catch(() => setHs([]))
  }
  useEffect(() => { load(); const t = setInterval(load, 20000); return () => clearInterval(t) }, [curve])
  if (err) return <main className="page"><h1 className="ph">no qed coin here.</h1><p className="mu"><A className="u" to="/coins">see every coin</A></p></main>
  if (!c) return <main className="page"><div className="coinhead sk" style={{ height: 120 }} /></main>
  const paidHolders = (c.activity ?? []).filter((a) => a.op === 'payHolder' && !a.err).reduce((s, a) => s + BigInt(a.sol ?? 0), 0n)
  return (
    <main className="page coin">
      <div className="coinhead">
        {c.image && <img className="cimg" src={c.image} alt="" width="88" height="88" />}
        <div><h1 className="ph">{c.name}</h1><p className="mu mono">${c.symbol} <button className="copybtn" onClick={() => navigator.clipboard.writeText(c.mint)}>{short(c.mint)} ⧉</button></p></div>
      </div>
      <div className="cgrid">
        <div className="ckv">
          <div className="kv">
            <div><small>price, 1m tokens</small><b className="num">{sol(priceLamports(c) * 1e6, 4)} <i>sol</i></b></div>
            <div><small>market cap</small><b className="num">{usdOf(mcapLamports(c), solUsd)}</b></div>
            <div><small>fee</small><b className="num">{pct(c.devBps)}</b><em>{dest(c.devBps, c.devShareBps)}</em></div>
            <div><small>waiting for holders</small><b className="num">{sol(c.accHold, 4)} <i>sol</i></b></div>
            <div><small>paid to holders</small><b className="num">{sol(paidHolders, 4)} <i>sol</i></b></div>
            <div><small>holders</small><b className="num">{hs ? hs.length : '–'}</b></div>
          </div>
        </div>
        <div className="side"><TradeBox c={c} onDone={load} /><FeeCard c={c} /></div>
        <div className="cact">
          <div className="tabs">{['activity', 'holders'].map((t) => <button key={t} className={t === tab ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>)}</div>
          {tab === 'activity' ? (
            <div className="rows act">
              <div className="rh"><span>what</span><span>wallet</span><span className="r">sol</span><span className="r hide-s">tokens</span><span className="r">when</span></div>
              {(c.activity ?? []).filter((a) => a.op && !a.err).map((a) => (
                <a key={a.signature} className="rw" href={solscan('tx', a.signature)} target="_blank" rel="noreferrer">
                  <span className={`op ${a.op}`}>{OPS[a.op] ?? a.op}</span>
                  <span className="mu mono">{short(a.holder ?? a.signer ?? '')}</span>
                  <span className="r num">{a.sol ? `${sol(a.sol, 5)} sol` : ''}</span>
                  <span className="r num hide-s">{a.tokens ? tokens(a.tokens) : ''}</span>
                  <span className="r mu">{ago(a.blockTime)}</span>
                </a>))}
            </div>
          ) : (
            <div className="rows act hold">
              <div className="rh"><span>wallet</span><span className="r">tokens</span><span className="r">share</span></div>
              {(hs ?? []).map((h) => (
                <a key={h.tokenAccount ?? h.owner} className="rw" href={solscan('account', h.owner)} target="_blank" rel="noreferrer">
                  <span className="mono">{short(h.owner)}</span><span className="r num">{tokens(h.amount)}</span><span className="r mu">{(Number(h.share) * 100).toFixed(2)}%</span>
                </a>))}
            </div>
          )}
        </div>
      </div>
    </main>
  )
}
