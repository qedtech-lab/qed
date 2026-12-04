# qed api

read-only http api for the qed launchpad program. no database, in-memory cache (~12 s), no signing, no keys.

run: `npm install`, copy `.env.example` to `.env`, fill `RPC_URL`, then `npm start` (tsx, no build step).
it imports decoders and quote maths from `../client/src/qed.ts`, so the `client` folder must sit next to `api`.

env: `RPC_URL` (required, never exposed), `PROGRAM_ID`, `ADMIN`, `CONFIG`, `CLUSTER` (devnet|mainnet-beta), `PORT` (8787),
`ALLOWED_ORIGINS` (comma list; default `https://qed.fun,https://www.qed.fun` on mainnet, `*` on devnet; the api refuses to start on mainnet with `*`),
`TRUST_PROXY_HOPS` (client ip = that entry from the right of x-forwarded-for; 0 = socket address) or `IP_HEADER` (a header the edge overwrites),
`RL_READ` / `RL_RPC` / `RL_SEND` / `RL_GLOBAL` (requests per 10 s: 40 per ip, 20 per ip on /rpc, 4 sends or simulates per ip, 600 in all).
the rpc needs helius das (`getTokenAccounts`) for the holders endpoint.

endpoints (json, bigints as decimal strings):
- `GET /health`
- `GET /coins` all curves, newest first: reserves, price (lamports per whole token), market cap (lamports), accumulators, name, symbol, uri, image, createdAt
- `GET /coin/:curve` same plus roundPot / roundPaid / roundSupply and `activity` (last 40 txs: op, signer, sol, tokens, blockTime, err)
- `GET /coin/:curve/holders` owner, token account, amount, share of supply, largest first
- `GET /stats` coins, total sol in curves, total paid to holders, total paid to devs
- `GET /payouts[?curve=&limit=]` every holder payout and every round the keeper opened, read from chain (the admin wallet's own txs), newest first, with tx signatures
- `POST /rpc` json-rpc proxy for the wallet flow, allowlist only (getLatestBlockhash, sendTransaction, simulateTransaction, getSignatureStatuses, getAccountInfo, getMultipleAccounts, getBalance, getTokenAccountBalance, getMinimumBalanceForRentExemption, getFeeForMessage, getBlockHeight). anything else, or a batch containing anything else, gets 403. 64 kb cap.

every coin read checks owner == program, length 208 and admin field == `ADMIN`, else 404.
rate limits: see env above. metadata image urls are fetched with a 5 s timeout, 100 kb cap, no redirects, and private hosts are refused.
