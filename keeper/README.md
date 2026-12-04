# qed keeper

pays every qed coin's holders their share of the holders' pot, about once an hour. open source so anyone can check what it does.

it moves funds, so it does nothing unless `KEEPER_ENABLED=1`. `DRY_RUN=1` plans every round and sends nothing.

## what one round does
1. if the coin's last round opened less than `INTERVAL_SEC` ago, it resumes that round. otherwise, if the holders' pot is at least `MIN_POT_LAMPORTS`, it calls `startRound`, which snapshots the pot and the supply on chain.
2. it lists the coin's holders once, right after `startRound`, and keeps that list for the whole round.
3. each holder gets `roundPot × balance ÷ roundSupply` (the balance is the smaller of the listed one and the live one). the program checks the same cap and never lets a round pay more than its pot.
4. payouts go out in batches of `BATCH` per tx. a failed batch is retried one payout at a time.

## rules
- each token account is paid at most once per round. who was already paid is read back from chain (the keeper wallet's own txs), so a restart never pays anyone twice.
- a tx is signed, recorded, then sent. a failed send is checked on chain, never blindly resent.
- skipped, and left in the pot for the next round: payouts below `MIN_PAYOUT_LAMPORTS` (the tx fee), payouts below the rent-exempt minimum to wallets with 0 sol, the keeper wallet itself, and the curve.
- one coin's error never stops the others.

## run
```
npm ci --prefix ../client && npm ci
cp .env.example .env   # fill RPC_URL (helius: needs das getTokenAccounts) and the key
KEEPER_ENABLED=1 npm start
```
`ONCE=1` runs one pass and exits. the ledger of every tx it signs is in `STATE_DIR/payouts-<cluster>.json`; the public list is the api's `/payouts`, read from chain.

## devnet test
`tsx src/devnet-test.ts setup` launches a test coin with two holders, a trader, a dust holder and a 0-sol wallet holding tokens. then the keeper runs four times (off, killed after its first payout tx, restarted, rerun), and `tsx src/devnet-test.ts verify` checks every rule against chain. result: `payouts-devnet.json`.
