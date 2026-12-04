import { useMemo, useState } from 'react'
import { WalletProvider, useWallet } from '@solana/wallet-adapter-react'
import { WalletReadyState } from '@solana/wallet-adapter-base'

// wallet-standard wallets (phantom, solflare, backpack…) are found on their own: no adapter list
export function Wallets({ children }) {
  const wallets = useMemo(() => [], [])
  return <WalletProvider wallets={wallets} autoConnect>{children}</WalletProvider>
}

export function ConnectButton({ className = 'btn ghost' }) {
  const w = useWallet()
  const [open, setOpen] = useState(false)
  if (w.publicKey) {
    const k = w.publicKey.toBase58()
    return <button className={className} onClick={() => w.disconnect()} title="disconnect">{k.slice(0, 4)}…{k.slice(-4)}</button>
  }
  const found = w.wallets.filter((x) => x.readyState === WalletReadyState.Installed || x.readyState === WalletReadyState.Loadable)
  return (
    <>
      <button className={className} onClick={() => setOpen(true)}>connect wallet</button>
      {open && (
        <div className="modal" role="dialog" aria-label="pick a wallet" onClick={() => setOpen(false)}>
          <div className="glass sheet" onClick={(e) => e.stopPropagation()}>
            <h3>connect a wallet</h3>
            {found.length === 0 && <p className="mu">no solana wallet found in this browser. install <a className="u" href="https://phantom.com" target="_blank" rel="noreferrer">phantom</a> or <a className="u" href="https://solflare.com" target="_blank" rel="noreferrer">solflare</a>, then come back.</p>}
            {found.map((x) => (
              <button key={x.adapter.name} className="wrow" onClick={async () => { w.select(x.adapter.name); setOpen(false) }}>
                <img src={x.adapter.icon} alt="" width="28" height="28" />{x.adapter.name.toLowerCase()}
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  )
}
