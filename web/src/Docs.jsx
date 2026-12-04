import { useEffect } from 'react'
import proofs from './proofs.json'
import { PROGRAM_ID, CONFIG, ADMIN, REPO, X_URL, CLUSTER, CA, solscan } from './config.js'
import { A, XLogo } from './App.jsx'

const S = [
  ['what', 'what qed is'],
  ['launch', 'launching a coin'],
  ['fees', 'fees'],
  ['payouts', 'holder payouts'],
  ['curve', 'the curve'],
  ['proofs', 'the proofs'],
  ['program', 'the program'],
  ['addresses', 'addresses'],
  ['verify', 'check it yourself'],
  ['qed', '$QED'],
  ['faq', 'faq'],
]

// $QED lives on mainnet (meteora) whatever cluster this build points at, so its link never carries ?cluster
const Addr = ({ k, kind = 'account' }) => <a className="addr" href={k === CA ? `https://solscan.io/${kind}/${k}` : solscan(kind, k)} target="_blank" rel="noreferrer">{k}</a>
const src = (line) => (REPO ? `${REPO}/blob/main/program/Qed/Launchpad.lean#L${line}` : null)

export function Docs() {
  useEffect(() => { const h = location.hash.slice(1); if (h) document.getElementById(h)?.scrollIntoView() }, [])
  return (
    <main className="page docs">
      <aside className="dnav"><nav>{S.map(([id, t]) => <a key={id} href={`#${id}`}>{t}</a>)}</nav></aside>
      <aside className="drail"><div className="glass rail">
        <div className="sh"><span>the addresses</span><span className="mu">{CLUSTER}</span></div>
        <div className="ra"><small>program</small><Addr k={PROGRAM_ID} /></div>
        <div className="ra"><small>config</small><Addr k={CONFIG} /></div>
        <div className="ra"><small>admin + platform fee</small><Addr k={ADMIN} /></div>
        {REPO && <div className="ra"><small>source code</small><a className="addr" href={REPO} target="_blank" rel="noreferrer">{REPO.replace('https://', '')}</a></div>}
        <a className="btn ghost wide" href="#verify">check it yourself</a>
      </div></aside>
      <article className="dbody">
        <h1 className="ph">docs</h1>
        <p className="lede">qed is an open-source launchpad on solana, written in lean 4 and compiled with lean-svm. this page covers how it works, every fee, every address and how to check all of it yourself.{REPO && <> the full source code is public: <a className="u" href={REPO} target="_blank" rel="noreferrer">{REPO.replace('https://', '')}</a>.</>}</p>

        <h2 id="what">what qed is</h2>
        <p>anyone can launch a coin on qed. the person who launches it (the dev) picks a fee from 0 to 5% and decides where it goes: to the coin's holders, to themselves, or split between the two. every buy and every sell pays that fee, plus a 1% platform fee to qed.</p>
        <p>there is no tax on the first block and no wallet cap. anyone can buy from the first second, the dev included, on the same terms.</p>
        <p>the program is written in lean, a language where rules can be proven, not just tested. {proofs.count} rules about the fees, the curve and the payouts are proven in the source and checked by the lean kernel every time the program is built. if one of them stopped being true, the program would not build.</p>

        <h2 id="launch">launching a coin</h2>
        <ol>
          <li><b>pick an image, a name and a ticker.</b> the image and a small json file with the name, ticker and image are stored at qed.fun and linked from the coin's metadata.</li>
          <li><b>set the fee</b> from 0 to 5%, in steps of 0.1%.</li>
          <li><b>set where it goes:</b> any split between holders and you, in steps of 5%.</li>
          <li><b>sign one transaction.</b> it makes the coin, writes its metadata, hands the right to mint new tokens to the coin's curve, and opens trading. all of it happens in that one transaction, so a coin either launches complete or not at all.</li>
        </ol>
        <p>every coin has a fixed supply of 1,000,000,000 tokens with 6 decimals. nothing is minted up front and nothing is kept back for the dev: tokens are minted only when someone buys and burned when someone sells. the metadata is locked at launch, so the name, ticker and image can't be changed later. the coin has no freeze authority, so no wallet can ever be frozen.</p>
        <p>launching costs about 0.02 sol: rent for the curve and mint accounts, and the metadata program's own fee.</p>

        <h2 id="fees">fees</h2>
        <p>two fees, both taken from the sol side of every trade:</p>
        <ul>
          <li><b>the dev fee</b>, 0 to 5%, set at launch, stored in the coin's curve and impossible to change afterwards. it splits between holders and the dev in the proportion set at launch.</li>
          <li><b>the platform fee</b>, 1%, on every buy and sell, to qed.</li>
        </ul>
        <h3>a worked buy</h3>
        <p>a 1 sol buy on a coin with a 3% fee, split half and half: 0.03 sol is the dev fee (0.015 to holders, 0.015 to the dev), 0.01 sol goes to qed, and 0.96 sol buys tokens on the curve. a sell works the same way on the sol it pays out.</p>
        <h3>where the fees sit</h3>
        <p>fees stay inside the coin's curve account, in three counters (dev, holders, platform), until they are claimed or paid out. the dev claims their part whenever they like, from the coin page. the platform part is claimed by qed's admin wallet. the holders' part is paid out in rounds (below). the program only moves sol out of a curve in four ways: a sell, the dev's claim, the platform's claim, and a holder payout, and each one is capped by its own counter.</p>

        <h2 id="payouts">holder payouts</h2>
        <p>the holders' share is paid in rounds by an open-source keeper, about once an hour per coin:</p>
        <ol>
          <li><b>the round starts.</b> the keeper calls <code>startRound</code>, which writes down the holders' pot and the coin's supply at that moment.</li>
          <li><b>everyone is paid their share.</b> the keeper reads every token account of the coin and calls <code>payHolder</code> for each, with the amount <code>pot × balance ÷ supply</code>.</li>
          <li><b>the program checks every payout.</b> it refuses any payout above the holder's share of the round, and any payout that would take the round past its pot. those two checks are proven rules, not just code.</li>
        </ol>
        <p>payouts below the cost of the transaction are skipped and roll into the next round. the keeper's own wallet is never paid as a holder, and the curve is never paid. every payout is a public transaction, listed on the coin's page.</p>

        <h2 id="curve">the curve</h2>
        <p>every coin trades on its own constant-product curve with sol on one side. it starts with 30 virtual sol and 1,000,000,000 virtual tokens, so the first token costs 0.00000003 sol and the starting market cap is 30 sol.</p>
        <ul>
          <li>a buy adds sol and mints tokens: <code>tokens = sol_in × virtual_tokens ÷ (virtual_sol + sol_in)</code>, after fees.</li>
          <li>a sell burns tokens and pays sol: <code>sol_out = tokens × virtual_sol ÷ (virtual_tokens + tokens)</code>, before fees.</li>
          <li>supply plus virtual tokens always equals 1b, so supply can get close to 1b but never reach it, and the curve can always sell another token.</li>
          <li>coins trade on their curve for their whole life. the price is set only by buys and sells.</li>
        </ul>

        <h2 id="proofs">the proofs</h2>
        <p>{proofs.count} theorems, {proofs.sorry} <code>sorry</code> (lean's word for a skipped proof). each one is a statement about the program's own maths, checked by the lean kernel on every build.</p>
        <div className="ptable">
          {proofs.theorems.map((t) => (
            <div key={t.name} className="pt">
              <div><span className="ck">✓</span><b>{t.plain}</b></div>
              <div className="mu">{t.doc}</div>
              <div className="mono small">{src(t.line) ? <a className="u" href={src(t.line)} target="_blank" rel="noreferrer">{t.name}, line {t.line}</a> : <>{t.name}, line {t.line}</>}</div>
            </div>
          ))}
        </div>
        <p>the program is {proofs.sourceLines} lines of lean and compiles to a {proofs.soBytes?.toLocaleString('en-US')} byte solana program (sbpf v3) with lean-svm, toly's lean-to-solana compiler.</p>

        <h2 id="program">the program</h2>
        <p>eight instructions. the first byte of the instruction data picks one.</p>
        <div className="itable">
          {[
            ['0', 'initConfig', 'admin (signer), config', 'one time: writes the admin wallet into the config account.'],
            ['1', 'create', 'creator (signer), curve, mint, config, token program', 'opens a coin. checks the mint is a plain 82-byte mint with zero supply, 6 decimals, no freeze authority, and that its mint authority is already the curve\'s address ["curv", curve, bump]. data: bump, dev fee (bps), dev share (bps).'],
            ['2', 'buy', 'buyer (signer), curve, curve authority, mint, buyer token account, token program, system program', 'takes sol, pays the fees into the curve, mints tokens. data: sol in, minimum tokens out.'],
            ['3', 'sell', 'seller (signer), curve, mint, seller token account, token program', 'burns tokens, pays sol minus fees. data: tokens in, minimum sol out.'],
            ['4', 'claimDev', 'creator (signer), curve', 'pays the dev their part of the fees.'],
            ['5', 'claimPlatform', 'admin (signer), curve', 'pays qed the 1% platform fee.'],
            ['6', 'payHolder', 'admin (signer), curve, holder, holder token account, token program', 'pays one holder, capped by their share of the round and by the round\'s pot. data: amount.'],
            ['7', 'startRound', 'admin (signer), curve', 'starts a payout round: records the holders\' pot and the supply.'],
          ].map(([n, name, acc, what]) => (
            <div key={n} className="it"><code className="op">{n} {name}</code><div><p>{what}</p><p className="mu small">accounts: {acc}</p></div></div>
          ))}
        </div>
        <h3>the curve account</h3>
        <p>208 bytes, owned by the program: mint, creator, admin, virtual sol, virtual tokens, real sol, supply, max supply, dev fee, dev share, the three fee counters (dev, holders, platform) and the current round (pot, paid, supply). the layout is at the top of the source file.</p>

        <h2 id="addresses">addresses</h2>
        <p>network: {CLUSTER === 'devnet' ? 'solana devnet (mainnet addresses are added here when the program goes live)' : 'solana mainnet'}.</p>
        <div className="atable">
          <div><span>program</span><Addr k={PROGRAM_ID} /></div>
          <div><span>config</span><Addr k={CONFIG} /></div>
          <div><span>admin, platform fees, keeper and upgrade authority</span><Addr k={ADMIN} /></div>
          {CA && <div><span>$QED</span><Addr k={CA} kind="token" /></div>}
          {REPO && <div><span>source code (open source)</span><a className="addr" href={REPO} target="_blank" rel="noreferrer">{REPO.replace('https://', '')}</a></div>}
          {X_URL && <div><span>updates</span><a className="addr xh" href={X_URL} target="_blank" rel="noreferrer" aria-label="qed on x"><XLogo s={13} />{X_URL.split('/').pop()}</a></div>}
        </div>
        <p>one wallet holds the admin role: it claims the platform fee, runs the payout keeper and can upgrade the program. the dev of each coin is the only wallet that can claim that coin's dev fee.</p>

        <h2 id="verify">check it yourself</h2>
        <ul>
          <li><b>the proofs:</b> clone the source and run <code>lake build Qed</code>. lean checks every theorem; it fails if any proof is wrong or missing.</li>
          <li><b>the program:</b> <code>lake exe lean-svm build Qed.Launchpad Qed.Launchpad.entrypoint -o build/qed.so</code> builds the exact program, then compare it with the deployed one: <code>solana program dump {PROGRAM_ID} live.so</code>.</li>
          <li><b>the tests:</b> <code>cd svm-runner && QED_ONLY=1 cargo run --release</code> runs launches, trades, claims, a two-holder payout round, a whale buying to the top of the curve and selling it all back, and 15 attempts that must fail (wrong mint authority, a freeze authority, a fee over 5%, a payout over a holder's share and more).</li>
          <li><b>a coin:</b> open any coin on <A className="u" to="/coins">the coins page</A>. every trade, claim and payout links to its transaction.</li>
          <li><b>a fee:</b> read a curve account and decode bytes 144 to 160 (dev fee and dev share, little-endian u64). they never change after launch.</li>
        </ul>

        <h2 id="qed">$QED</h2>
        <p>$QED is the platform's own coin. it launches on meteora, not on the qed curve, so it trades on a regular dex from day one. {CA ? <>its address is <Addr k={CA} kind="token" />.</> : 'its address goes here the moment it is live.'}</p>

        <h2 id="faq">faq</h2>
        <h3>can the dev change the fee later?</h3><p>no. the fee and the split are written into the coin's curve at launch and no instruction can change them.</p>
        <h3>can anyone mint more tokens?</h3><p>only the curve can mint, only on a buy, and supply stays under 1b. that is one of the proven rules.</p>
        <h3>why isn't there a first-block tax?</h3><p>because it punishes normal buyers and snipers just wait a block. on qed everyone buys on the same curve with the same fee, from the first block on.</p>
        <h3>how do holders get paid?</h3><p>in sol, straight to their wallet, about once an hour, split by how many tokens each wallet holds when the round starts.</p>
        <h3>what does "written in lean" mean?</h3><p>lean is a programming language and proof checker. the program's rules are written as theorems next to the code, and lean refuses to build the program unless every theorem is proven.</p>
        <h3>is the code open?</h3><p>yes. the program, the proofs, the tests, the keeper and this site are all open source.</p>
      </article>
    </main>
  )
}
