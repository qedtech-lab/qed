import { useState } from 'react'
import { useWallet } from '@solana/wallet-adapter-react'
import { q, programId, configKey, conn, sendTx, Keypair } from './chain.js'
import { UPLOAD, solscan } from './config.js'
import { A, go } from './App.jsx'
import { ConnectButton } from './wallet.jsx'

const MAX_IMG = 1_000_000

export function Launch() {
  const w = useWallet()
  const [img, setImg] = useState(null) // data url
  const [name, setName] = useState('')
  const [sym, setSym] = useState('')
  const [about, setAbout] = useState('')
  const [fee, setFee] = useState(2)          // percent, 0..5
  const [toHolders, setToHolders] = useState(100) // percent of the fee
  const [busy, setBusy] = useState(null)
  const [err, setErr] = useState(null)
  const [done, setDone] = useState(null)

  const pick = (f) => {
    setErr(null)
    if (!f) return
    if (!/^image\/(png|jpeg|gif|webp)$/.test(f.type)) return setErr('use a png, jpg, gif or webp')
    if (f.size > MAX_IMG) return setErr('keep the image under 1 mb')
    const r = new FileReader(); r.onload = () => setImg(r.result); r.readAsDataURL(f)
  }
  const ready = img && name.trim().length >= 1 && name.length <= 32 && /^[A-Za-z0-9]{1,10}$/.test(sym)
  const devBps = BigInt(Math.round(fee * 100))
  const devShareBps = BigInt(Math.round((100 - toHolders) * 100))
  const where = fee === 0 ? 'no fee' : toHolders === 100 ? 'all to holders' : toHolders === 0 ? 'all to you' : `${toHolders}% to holders, ${100 - toHolders}% to you`

  async function launch() {
    setErr(null)
    try {
      setBusy('saving the image')
      const r = await fetch(UPLOAD, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), symbol: sym.toUpperCase(), description: about.trim(), image: img }) })
      if (!r.ok) throw new Error('the image could not be saved, try again')
      const { uri } = await r.json()
      setBusy('confirm in your wallet')
      const curve = Keypair.generate(), mint = Keypair.generate()
      const ixs = await q.launchIxs(conn, programId, configKey, w.publicKey, curve, mint,
        { name: name.trim(), symbol: sym.toUpperCase(), uri }, devBps, devShareBps)
      const sig = await sendTx(w, ixs, [curve, mint])
      setDone({ sig, curve: curve.publicKey.toBase58() })
    } catch (e) { setErr(String(e.message ?? e).toLowerCase().slice(0, 160)) }
    setBusy(null)
  }

  if (done) return (
    <main className="page launch">
      <div className="glass lform done"><h1 className="ph">${sym.toUpperCase()} is live.</h1>
        <p className="mu">every trade now pays {fee}% {where === 'no fee' ? '' : `(${where})`} plus 1% to qed.</p>
        <div className="row"><a className="btn" href={`/coin/${done.curve}`} onClick={go(`/coin/${done.curve}`)}>open the coin</a><a className="btn ghost" href={solscan('tx', done.sig)} target="_blank" rel="noreferrer">view the transaction</a></div>
      </div>
    </main>
  )

  return (
    <main className="page launch">
      <div className="lwrap">
        <div className="lcopy"><h1 className="ph">launch a coin.</h1><p className="mu">1b supply, nothing kept back, nothing minted later. you pick the fee and where it goes. it's locked in at launch.</p>
          <Preview img={img} name={name.trim()} sym={sym.toUpperCase()} fee={fee} toHolders={toHolders} />
          <ol className="lsteps">
            <li><b>1</b><span>your coin goes live with 1b supply on its own curve.</span></li>
            <li><b>2</b><span>every buy and sell pays your fee, plus 1% to qed.</span></li>
            <li><b>3</b><span>the holders' share is paid out every hour, by how much each wallet holds.</span></li>
          </ol></div>
        <div className="glass lform">
          <label className={`drop ${img ? 'has' : ''}`}>
            {img ? <img src={img} alt="your coin" /> : <span>drop an image<br /><i className="mu">png, jpg, gif or webp, under 1 mb</i></span>}
            <input type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={(e) => pick(e.target.files?.[0])} />
          </label>
          <div className="f"><label htmlFor="n">name</label><input id="n" maxLength={32} value={name} onChange={(e) => setName(e.target.value)} placeholder="what it's called" autoComplete="off" /></div>
          <div className="f"><label htmlFor="t">ticker</label><input id="t" maxLength={10} value={sym} onChange={(e) => setSym(e.target.value.replace(/[^A-Za-z0-9]/g, ''))} placeholder="up to 10 letters" autoComplete="off" /></div>
          <div className="f"><label htmlFor="d">about</label><input id="d" maxLength={200} value={about} onChange={(e) => setAbout(e.target.value)} placeholder="one line, optional" autoComplete="off" /></div>
          <div className="f dialf">
            <label htmlFor="fee">fee</label>
            <div><div className="dv"><span className="big num">{fee.toFixed(1)}</span><span className="unit">%</span></div>
              <input id="fee" type="range" min="0" max="5" step="0.1" value={fee} onChange={(e) => setFee(Number(e.target.value))} style={{ '--p': `${fee * 20}%` }} />
              <div className="ticks"><span>0</span><span>5% max</span></div></div>
          </div>
          <div className={`f dialf ${fee === 0 ? 'off' : ''}`}>
            <label htmlFor="sp">goes to</label>
            <div><div className="splitlbl"><span>holders {toHolders}%</span><span>you {100 - toHolders}%</span></div>
              <input id="sp" type="range" min="0" max="100" step="5" value={toHolders} disabled={fee === 0} onChange={(e) => setToHolders(Number(e.target.value))} style={{ '--p': `${toHolders}%` }} />
              <div className="seg">{[[100, 'holders'], [50, 'both'], [0, 'you']].map(([v, l]) => <button key={l} className={toHolders === v ? 'on' : ''} disabled={fee === 0} onClick={() => setToHolders(v)}>{l}</button>)}</div></div>
          </div>
          <p className="sum mu">every buy and sell pays <b>{fee.toFixed(1)}%</b>{fee > 0 ? <> ({where})</> : null} + 1% to qed. launching costs about 0.02 sol in account rent and metadata fees.</p>
          {w.publicKey ? <button className="btn wide" disabled={!ready || !!busy} onClick={launch}>{busy ?? (ready ? `launch $${sym.toUpperCase()}` : 'add an image, a name and a ticker')}</button> : <ConnectButton className="btn wide" />}
          {err && <p className="note">✕ {err}</p>}
          <p className="mu small"><A className="u" to="/docs#launch">how a launch works</A></p>
        </div>
      </div>
    </main>
  )
}

/** what the coin will look like on qed, and what a 1 sol buy pays at these settings (the program's integer maths) */
function Preview({ img, name, sym, fee, toHolders }) {
  const amt = 1_000_000_000, dev = Math.floor(amt * Math.round(fee * 100) / 10000), plat = Math.floor(amt * 100 / 10000)
  const devPart = Math.floor(dev * (100 - toHolders) * 100 / 10000), hold = dev - devPart
  const f = (l) => (l / 1e9).toLocaleString('en-US', { maximumFractionDigits: 4 })
  return (
    <div className="glass prev" aria-live="polite">
      <div className="pv-top">
        {img ? <img src={img} alt="" width="64" height="64" /> : null}
        <div><b>{name || 'your coin'}</b>{sym ? <i>${sym}</i> : null}</div>
        <span className="pv-fee num">{fee.toFixed(1)}%</span>
      </div>
      <div className="sh"><span>1 sol buy</span><span className="mu">{fee === 0 ? 'no fee' : toHolders === 100 ? 'all to holders' : toHolders === 0 ? 'all to you' : `${toHolders}% to holders`}</span></div>
      <div className="sr"><span>buys the coin</span><span className="num">{f(amt - dev - plat)} sol</span></div>
      <div className="sr hold"><span>to holders</span><span className="num">{f(hold)} sol</span></div>
      <div className="sr"><span>to you</span><span className="num">{f(devPart)} sol</span></div>
      <div className="sr"><span>to qed</span><span className="num">{f(plat)} sol</span></div>
    </div>
  )
}
