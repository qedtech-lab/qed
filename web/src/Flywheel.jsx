import { useEffect, useState } from 'react'
import { CA } from './config.js'
import { get, short } from './chain.js'
import { A } from './App.jsx'

// /flywheel: $QED fees buy $QED back, and every bought coin is burned.
// burned = 1b minus the live supply on chain (every real burn counts). the log is read from the dev wallets' own txs.
const SOL = 'So11111111111111111111111111111111111111112'

function useFly(ms = 30000) {
  const [d, set] = useState(undefined)
  useEffect(() => {
    let on = true
    const tick = () => get('/flywheel').then((x) => on && set(x)).catch(() => on && set((p) => p ?? null))
    tick(); const t = setInterval(tick, ms)
    return () => { on = false; clearInterval(t) }
  }, [ms])
  return d
}

const whole = (base, dec) => Number(BigInt(base || '0') / 10n ** BigInt(dec)) + Number(BigInt(base || '0') % 10n ** BigInt(dec)) / 10 ** dec
const big = (v) => v >= 1e9 ? (v / 1e9).toFixed(2) + 'b' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'm' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'k' : v.toLocaleString('en-US', { maximumFractionDigits: 0 })
const solOf = (lam) => (Number(lam) / 1e9).toLocaleString('en-US', { maximumFractionDigits: 2 })
const miami = (t) => t ? new Date(t * 1000).toLocaleString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).toLowerCase() : ''

export function Flywheel() {
  const d = useFly()
  if (!CA) return <main className="page"><h1 className="ph">nothing here.</h1></main>
  const dec = d?.decimals ?? 6
  const burned = d ? whole(d.burned, dec) : 0
  const pct = d ? Number(d.burnedBps) / 100 : 0
  const log = d?.log ?? []
  return (
    <main className="page fly">
      <div className="fhead">
        <h1 className="ph">the flywheel.</h1>
        <p className="mu">$QED fees buy $QED back. every coin bought back is burned for good.</p>
      </div>

      <div className="floop" aria-label="fees, then buy $QED, then burn it">
        <div className="glass fstep"><b>1</b><span>trading fees come in</span></div>
        <i aria-hidden="true" />
        <div className="glass fstep"><b>2</b><span>they buy $QED</span></div>
        <i aria-hidden="true" />
        <div className="glass fstep"><b>3</b><span>it gets burned</span></div>
      </div>

      <div className="glass fburn">
        <span>$QED burned</span>
        {d === undefined ? <i className="sk" /> : <b className="num">{big(burned)}</b>}
        <div className="fbar"><i style={{ transform: `scaleX(${Math.min(pct / 100, 1)})` }} /></div>
        <em className="num">{d ? `${pct.toLocaleString('en-US', { maximumFractionDigits: 2 })}% of the 1b supply, gone forever` : ''}</em>
      </div>

      <div className="qstats">
        <div className="glass qs"><span>sol spent buying back</span><b className="num">{d ? solOf(d.solSpent) : <i className="sk" />}<i>{d ? 'sol' : ''}</i></b></div>
        <div className="glass qs"><span>$QED bought back</span><b className="num">{d ? big(whole(d.qedBought, dec)) : <i className="sk" />}</b></div>
        <div className="glass qs"><span>buybacks</span><b className="num">{d ? d.buys : <i className="sk" />}</b></div>
        <div className="glass qs"><span>burns</span><b className="num">{d ? d.burns : <i className="sk" />}</b></div>
      </div>

      <section className="glass flog">
        <div className="sh"><span>every buyback and burn</span><span className="mu">miami time</span></div>
        {d === null && <p className="mu fempty">couldn't load the log right now. it refreshes every 30 seconds.</p>}
        {d && !log.length && <p className="mu fempty">no buybacks or burns yet. the first one shows up here within a minute.</p>}
        {log.length > 0 && <div className="frows">
          {log.map((a) => (
            <a key={a.sig + a.kind} className="frow" href={`https://solscan.io/tx/${a.sig}`} target="_blank" rel="noreferrer">
              <span className={`fk ${a.kind}`}>{a.kind === 'burn' ? 'burned' : 'bought'}</span>
              <span className="num">{big(whole(a.qed, dec))} $QED</span>
              <span className="num mu">{a.kind === 'buy' ? `${solOf(a.sol)} sol` : ''}</span>
              <span className="mu hide-s">{short(a.wallet)}</span>
              <span className="mu r">{miami(a.time)}</span>
            </a>
          ))}
        </div>}
      </section>

      <div className="fcta">
        <a className="btn" href={`https://jup.ag/swap?sell=${SOL}&buy=${CA}`} target="_blank" rel="noreferrer">buy $QED</a>
        <A className="btn ghost" to="/qed">$QED page</A>
      </div>
    </main>
  )
}
