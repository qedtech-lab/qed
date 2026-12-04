import { useEffect, useState, lazy, Suspense } from 'react'
import { createPortal } from 'react-dom'
import { get, sol, pct, dest, short, ago, mcapLamports, useSolUsd, usdOf } from './chain.js'
import { X_URL, CA, REPO, CLUSTER, solscan } from './config.js'
import { PlatformCoin, QedPage } from './PlatformCoin.jsx'
import { Flywheel } from './Flywheel.jsx'
import { Island } from './Island.jsx'
import proofs from './proofs.json'
import { Coins, CoinPage } from './Coin.jsx'
import { Launch } from './Launch.jsx'
import { Docs } from './Docs.jsx'
import { ConnectButton } from './wallet.jsx'

// --- tiny router: real paths, netlify sends every path to index.html ---
export const go = (to) => (e) => {
  if (e && (e.metaKey || e.ctrlKey || e.button === 1)) return
  e?.preventDefault()
  history.pushState({}, '', to)
  window.dispatchEvent(new Event('route'))
  window.scrollTo(0, 0)
}
export const A = ({ to, children, ...p }) => <a href={to} onClick={go(to)} {...p}>{children}</a>
function usePath() {
  const [p, set] = useState(location.pathname)
  useEffect(() => {
    const f = () => { set(location.pathname); document.documentElement.classList.toggle('sub', location.pathname !== '/') }
    window.addEventListener('popstate', f); window.addEventListener('route', f)
    return () => { window.removeEventListener('popstate', f); window.removeEventListener('route', f) }
  }, [])
  return p
}

export const XLogo = ({ s = 16 }) => (
  <svg width={s} height={s} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>
)

function NavExtras() {
  const [copied, setCopied] = useState(false)
  return (
    <>
      {CA && <button className="ca" onClick={() => { navigator.clipboard.writeText(CA); setCopied(true); setTimeout(() => setCopied(false), 1400) }}>
        {copied ? 'copied' : <>ca<span className="cas"> {short(CA)}</span></>}</button>}
      {X_URL && <a className="xl" href={X_URL} target="_blank" rel="noreferrer" aria-label="qed on x"><XLogo /></a>}
    </>
  )
}

function SubNav() {
  return (
    <div className="subnav"><nav className="nav">
      <A className="brand" to="/"><img src="/mark.svg" alt="" width="26" height="26" />qed</A>
      <A className="hide-s" to="/coins">coins</A><A className="hide-s" to="/flywheel">flywheel</A><A className="hide-s" to="/docs">docs</A><A to="/launch">launch</A>
      <NavExtras /><ConnectButton className="btn ghost sm" />
    </nav></div>
  )
}

const Field = lazy(() => import('./Field.jsx'))

/** fills the static hero: the webgl field, nav extras, real counters */
function HeroIslands({ stats }) {
  const field = document.getElementById('field'), navx = document.getElementById('navx')
  const [mountField, setMount] = useState(false)
  useEffect(() => {
    if (document.documentElement.classList.contains('rm')) return
    const t = (window.requestIdleCallback ?? setTimeout)(() => setMount(true), { timeout: 900 })
    return () => (window.cancelIdleCallback ?? clearTimeout)(t)
  }, [])
  useEffect(() => {
    // counters show only real launch numbers: test-network counts stay hidden
    if (!stats || CLUSTER !== 'mainnet') return
    const strip = document.getElementById('strip')
    const c = document.getElementById('s-coins'), p = document.getElementById('s-paid')
    if (stats.coins > 0) { c.firstChild.nodeType === 3 ? (c.firstChild.textContent = stats.coins) : c.prepend(String(stats.coins)); c.querySelector('small').textContent = stats.coins === 1 ? 'coin launched' : 'coins launched'; c.hidden = false; strip.hidden = false }
    if (BigInt(stats.totalPaidToHolders) > 0n) { const v = `${sol(stats.totalPaidToHolders, 3)} sol`; p.firstChild.nodeType === 3 ? (p.firstChild.textContent = v) : p.prepend(v); p.hidden = false; strip.hidden = false }
  }, [stats])
  return (
    <>
      {field && mountField && createPortal(<Suspense fallback={null}><Field host={field} /></Suspense>, field)}
      {navx && createPortal(<span className="navx"><NavExtras /></span>, navx)}
    </>
  )
}

function CoinRows({ coins, limit }) {
  const solUsd = useSolUsd()
  const list = limit ? coins.slice(0, limit) : coins
  return (
    <div className="rows">
      <div className="rh"><span>coin</span><span>fee</span><span>goes to</span><span className="r">market cap</span><span className="r hide-s">age</span></div>
      {list.map((c) => (
        <A key={c.curve} to={`/coin/${c.curve}`} className="rw">
          <span className="cn">{c.image ? <img src={c.image} alt="" width="36" height="36" loading="lazy" /> : null}<b>{c.name}</b><i>${c.symbol}</i></span>
          <span className="num">{pct(c.devBps)}</span>
          <span className="mu">{dest(c.devBps, c.devShareBps)}</span>
          <span className="r num">{usdOf(mcapLamports(c), solUsd)}</span>
          <span className="r mu hide-s">{ago(c.createdAt)}</span>
        </A>
      ))}
    </div>
  )
}

// the coin gallery: every coin is a card led by its image. a coin with no image (made by a script, never by the site,
// which requires one) does not render: no stand-in tiles.
function CoinGrid({ coins, limit }) {
  const solUsd = useSolUsd()
  const all = coins.filter((c) => c.image)
  const list = limit ? all.slice(0, limit) : all
  if (!list.length) return null
  return (
    <div className="cgal">
      {list.map((c) => (
        <A key={c.curve} to={`/coin/${c.curve}`} className="ccard glass">
          <div className="ccimg"><img src={c.image} alt="" loading="lazy" onError={(e) => { e.currentTarget.closest('.ccard').style.display = 'none' }} /></div>
          <div className="ccbody">
            <div className="ccname"><b>{c.name}</b><i>${c.symbol}</i></div>
            <div className="ccmc"><span>market cap</span><b className="num">{usdOf(mcapLamports(c), solUsd)}</b></div>
            <div className="cctags"><span>{pct(c.devBps)} fee</span><span>{dest(c.devBps, c.devShareBps)}</span><span className="mu">{ago(c.createdAt)}</span></div>
          </div>
        </A>
      ))}
    </div>
  )
}

function useCoins() {
  const [coins, set] = useState(null)
  useEffect(() => { let on = true; const f = () => get('/coins').then((d) => on && set(d.coins ?? d)).catch(() => on && set((x) => x ?? [])); f(); const t = setInterval(f, 15000); return () => { on = false; clearInterval(t) } }, [])
  return coins
}

/** the fee dial from comp 2: product ui, cycling through real settings */
function Payouts({ coins }) {
  const [rows, set] = useState(null)
  useEffect(() => {
    if (!coins?.length) return
    let on = true
    Promise.all(coins.slice(0, 6).map((c) => get(`/coin/${c.curve}`).then((d) => (d.activity ?? []).filter((a) => a.op === 'payHolder' && !a.err).map((a) => ({ ...a, sym: c.symbol }))).catch(() => [])))
      .then((all) => on && set(all.flat().sort((a, b) => (b.blockTime ?? 0) - (a.blockTime ?? 0)).slice(0, 5)))
    return () => { on = false }
  }, [coins])
  return (
    <div className="glass pays">
      <div className="sh"><span>holder payouts</span><span className="mu">every hour</span></div>
      {rows?.length ? rows.map((r) => (
        <a key={r.signature} className="sr" href={solscan('tx', r.signature)} target="_blank" rel="noreferrer">
          <span>${r.sym} <i className="mu">to {short(r.holder ?? r.signer ?? '')}</i></span><span className="num">+{sol(r.sol, 5)} sol</span>
        </a>)) : <p className="mu pad">payouts show up here as soon as the first round runs.</p>}
    </div>
  )
}

function Landing() {
  const coins = useCoins()
  return (
    <main className="land">
      <section className="sec live">
        <div className="dots" aria-hidden="true" />
        <PlatformCoin />
        <div className="sech"><h2>live coins{CLUSTER !== 'mainnet' && <span className="net">test network</span>}</h2><A className="more" to="/coins">all coins →</A></div>
        {coins === null ? <div className="cgal" aria-busy="true">{Array.from({ length: 4 }, (_, i) => <div key={i} className="ccard glass sk" />)}</div>
          : coins.some((c) => c.image) ? <CoinGrid coins={coins} limit={8} />
          : <div className="empty"><p>no coins yet. the first one could be yours.</p><A className="btn" to="/launch">launch a coin</A></div>}
      </section>
      <section className="sec how">
        <Island kind="pixels" className="howbg" />
        <h2>how it works</h2>
        <div className="step"><ol className="st steps3">
          <li><span className="n">1</span><div><h3>pick your fee</h3><p>0 to 5%, to your holders, to you, or both. it's set at launch and never changes.</p></div></li>
          <li><span className="n">2</span><div><h3>every trade pays it</h3><p>every buy and every sell, from the first block. no launch tax, no wallet caps.</p></div></li>
          <li><span className="n">3</span><div><h3>holders get paid</h3><p>every hour, split by how much each wallet holds. every payout is public.</p></div></li>
        </ol><Payouts coins={coins} /></div>
      </section>
      <section className="sec proofs">
        <Island kind="veil" className="proofbg" />
        <div className="pgrid">
          <div className="phead">
            <h2>every rule, checked by lean</h2>
            <p className="lede">if one of these rules broke, qed would not build.</p>
            <div className="pbig"><b className="num">{proofs.count}</b><span>rules checked<br />on every build</span></div>
            <A className="btn ghost" to="/docs#proofs">read the proofs</A>
          </div>
          <div className="win pwin" aria-label="the build">
            <div className="bar"><i /><i /><i /><span>lake build</span></div>
            <div className="log plog">
              <div className="l cmd">$ lake build Qed</div>
              {proofs.theorems.map((t) => <div key={t.name} className="l ok">✓ {t.plain}</div>)}
              <div className="l sum">{proofs.count} of {proofs.count} rules proven</div>
            </div>
          </div>
        </div>
      </section>
      <section className="sec end">
        <h2>pick a fee. launch. get paid.</h2>
        <p className="lede">your coin is live in one transaction. the fee you pick holds for as long as the coin trades.</p>
        <div className="row"><A className="btn" to="/launch">launch a coin</A><A className="btn ghost" to="/docs">read the docs</A></div>
      </section>
    </main>
  )
}

function Footer() {
  return (
    <footer className="foot"><div className="fin">
      <A className="brand" to="/"><img src="/mark.svg" alt="" width="22" height="22" />qed</A>
      <nav><A to="/coins">coins</A><A to="/launch">launch</A><A to="/flywheel">flywheel</A><A to="/docs">docs</A>{REPO && <a href={REPO} target="_blank" rel="noreferrer">source code</a>}{X_URL && <a className="xh" href={X_URL} target="_blank" rel="noreferrer" aria-label="qed on x"><XLogo s={14} />{X_URL.split('/').pop()}</a>}</nav>
      <p className="mu">qed is open source and written in lean. the rules on this site are checked on every build.</p>
    </div></footer>
  )
}

export default function App() {
  const path = usePath()
  const [stats, setStats] = useState(null)
  useEffect(() => { get('/stats').then(setStats).catch(() => {}) }, [])
  let page
  if (path === '/') page = <Landing />
  else if (path === '/coins') page = <Coins />
  else if (path.startsWith('/coin/')) page = <CoinPage curve={path.slice(6)} />
  else if (path === '/launch') page = <Launch />
  else if (path === '/docs') page = <Docs />
  else if (path === '/qed') page = <QedPage />
  else if (path === '/flywheel') page = <Flywheel />
  else page = <main className="page"><h1 className="ph">nothing here.</h1><p className="mu"><A className="u" to="/">back to qed</A></p></main>
  useEffect(() => {
    const t = { '/': 'qed | the first open-source solana launchpad, written in lean', '/coins': 'coins | qed', '/launch': 'launch a coin | qed', '/docs': 'docs | qed', '/qed': '$QED | qed', '/flywheel': 'the flywheel | qed' }
    document.title = t[path] ?? 'qed'
  }, [path])
  return (
    <>
      {path === '/' ? <HeroIslands stats={stats} /> : <><SubNav /><div className="pagebg"><Island kind="veil" /></div></>}
      {page}
      <Footer />
    </>
  )
}

export { CoinGrid, CoinRows, useCoins }
