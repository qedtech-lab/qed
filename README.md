<p align="center"><img src=".github/qed.png" width="96" alt="qed"></p>

<h1 align="center">qed</h1>

<p align="center">launch a coin. pay your holders.<br>the solana launchpad you can read, with its rules proven in lean.</p>

<p align="center"><a href="https://qed.fun">qed.fun</a> · <a href="https://qed.fun/docs">docs</a> · <a href="https://x.com/qeddotfun"><picture><source media="(prefers-color-scheme: dark)" srcset=".github/x-white.svg"><img src=".github/x-black.svg" width="13" alt="x"></picture> qeddotfun</a></p>

---

## what it does

- anyone launches a coin on a bonding curve in one transaction.
- the creator picks a fee from 0 to 5% at launch. it never changes after that.
- the creator picks where that fee goes: to holders, to themselves, or a split.
- the holders' part is paid out in sol, pro-rata, every hour.
- qed takes 1% of each trade.
- no tax on block 0. anyone can buy from the first block.

## the rules, proven

the program is written in lean 4 and compiled straight to solana bytecode with [lean-svm](program/README.md). the lean kernel checks these 10 theorems on every build, with 0 `sorry`:

| theorem | in plain words |
|---|---|
| `dev_fee_le_five` | the dev fee can never pass 5% |
| `fee_split_exact` | the fee splits exactly: nothing lost, nothing made up |
| `plat_fee_le_one` | the platform fee is 1%, never more |
| `fees_le_amount` | fees never eat a whole trade |
| `buy_preserves_k` | a buy never makes the curve cheaper for the next buyer |
| `buy_never_takes_last` | a buy never takes the last token |
| `sell_bounded_by_reserve` | a sell never pays out more sol than the curve holds |
| `holder_cap_le_pot` | a holder is never paid more than their share |
| `round_never_overpays` | a payout round never pays more than its pot |
| `supply_stays_under_cap` | supply never passes 1b |

they live at the bottom of [`program/Qed/Launchpad.lean`](program/Qed/Launchpad.lean), next to the code they talk about.

## what's in here

| folder | what it is |
|---|---|
| [`program/`](program/) | the on-chain program (`Qed/Launchpad.lean`), the lean-svm compiler it builds with, and the litesvm tests (`svm-runner/`) |
| [`client/`](client/) | typescript: account layout, quotes, every instruction builder, the devnet canary |
| [`api/`](api/) | the read api behind the site: coins, holders, activity, payouts, an rpc proxy. holds no keys |
| [`keeper/`](keeper/) | the hourly payout bot. pays each holder their share of a coin's holder pot |
| [`web/`](web/) | the site at qed.fun |

## the program

8 instructions, one byte each:

| op | name | who |
|---|---|---|
| 0 | `initConfig` | admin, once |
| 1 | `create` | anyone: new coin + curve |
| 2 | `buy` | anyone |
| 3 | `sell` | anyone |
| 4 | `claimDev` | the coin's creator |
| 5 | `claimPlatform` | admin |
| 6 | `payHolder` | admin (the keeper) |
| 7 | `startRound` | admin (the keeper): snapshots the pot and supply |

every mint is checked on create: the curve's own address as mint authority, no freeze authority, 6 decimals, supply 0. an account passed twice in one instruction is refused.

## build it yourself

```sh
cd program
lake build Qed                                                     # kernel-checks every theorem
lake exe lean-svm build Qed.Launchpad Qed.Launchpad.entrypoint -o build/qed.so
sha256sum build/qed.so
cd svm-runner && QED_ONLY=1 cargo run --release                    # litesvm tests: trades, payouts, 28 refusals
```

the current build is 13,024 bytes, sha256 `47a5afe02f32d6f164313bd96151a041d9a9abe287cd96643e6d11b08fe0fcb4`. on mainnet:

| what | address |
|---|---|
| program | [`qedkP1VznN9NKfvbEeVo6m1K4TRCEz3LoBNTZQ3p51m`](https://solscan.io/account/qedkP1VznN9NKfvbEeVo6m1K4TRCEz3LoBNTZQ3p51m) |
| config | [`9G75yR9bSwzKcLo6yBRgzizHrNhNzfAXT4ecn9SUAsE2`](https://solscan.io/account/9G75yR9bSwzKcLo6yBRgzizHrNhNzfAXT4ecn9SUAsE2) |
| admin, upgrade authority, platform fee wallet | [`5DR4s4rooSA78s9nwhWNkudGoemwDk5NpMj9aQS2njVt`](https://solscan.io/account/5DR4s4rooSA78s9nwhWNkudGoemwDk5NpMj9aQS2njVt) |

```sh
solana program dump qedkP1VznN9NKfvbEeVo6m1K4TRCEz3LoBNTZQ3p51m deployed.so && sha256sum deployed.so
```

every other address is on [qed.fun/docs](https://qed.fun/docs).

## run the rest

```sh
cd client && npm ci
cd ../api && npm ci && cp .env.example .env && npm start
cd ../web && npm ci && npm run dev
```

the keeper's setup is in [`keeper/README.md`](keeper/README.md).

## devnet proof

- canary run, every signature: [`client/canary-devnet.json`](client/canary-devnet.json)
- payout rounds, every signature: [`keeper/payouts-devnet.json`](keeper/payouts-devnet.json)

## licence

apache 2.0. the lean-svm compiler in `program/` keeps its own apache 2.0 licence and readme.
