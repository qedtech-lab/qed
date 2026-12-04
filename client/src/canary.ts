// end-to-end canary: config, launch a coin, two holders buy, sell, claims, a payout round.
// usage: QED_RPC=<rpc url> QED_CLUSTER=devnet tsx src/canary.ts
// keys are read from ~/.config/qed (never in the repo). every signature goes to canary-<cluster>.json.
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import * as q from "./qed.js";
import { payRound } from "./payround.js";

const rpc = process.env.QED_RPC; if (!rpc) throw new Error("set QED_RPC");
const cluster = process.env.QED_CLUSTER ?? "devnet";
const dir = join(homedir(), ".config", "qed");
const kp = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(dir, f), "utf8"))));
const kpOrNew = (f: string) => { const p = join(dir, f); if (!existsSync(p)) writeFileSync(p, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 }); return kp(f); };

const conn = new Connection(rpc, "confirmed");
const admin = kp("deployer.json");
const programId = kp("program.json").publicKey;
const trader = kpOrNew(`${cluster}-trader.json`);
const out: Record<string, string> = { cluster, program: programId.toBase58(), admin: admin.publicKey.toBase58() };
const statePath = join(dir, `${cluster}-state.json`);
const state: Record<string, string> = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {};
const save = () => { writeFileSync(statePath, JSON.stringify(state, null, 2)); writeFileSync(`canary-${cluster}.json`, JSON.stringify(out, null, 2) + "\n"); };

async function send(label: string, ixs: any[], signers: Keypair[]) {
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: "confirmed" });
  out[label] = sig; save(); console.log(`${label}: ${sig}`);
  return sig;
}
const curveOf = async (c: PublicKey) => q.decodeCurve((await conn.getAccountInfo(c))!.data as Buffer);
const tokBal = async (owner: PublicKey, mint: PublicKey) => {
  const a = q.getAssociatedTokenAddressSync(mint, owner);
  return BigInt((await conn.getTokenAccountBalance(a)).value.amount);
};

// 1. config (once per cluster)
let config: PublicKey;
if (state.config) config = new PublicKey(state.config);
else {
  const c = Keypair.generate();
  const rent = await conn.getMinimumBalanceForRentExemption(q.CONFIG_SIZE);
  await send("initConfig", [
    SystemProgram.createAccount({ fromPubkey: admin.publicKey, newAccountPubkey: c.publicKey, lamports: rent, space: q.CONFIG_SIZE, programId }),
    q.ixInitConfig(programId, admin.publicKey, c.publicKey)], [admin, c]);
  config = c.publicKey; state.config = config.toBase58(); save();
}
out.config = config.toBase58();

// fund the trader
if ((await conn.getBalance(trader.publicKey)) < 0.1 * LAMPORTS_PER_SOL)
  await send("fundTrader", [SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: trader.publicKey, lamports: 0.15 * LAMPORTS_PER_SOL })], [admin]);

// 2. launch: 3% dev fee, half to the dev, half to holders
const curve = Keypair.generate(), mint = Keypair.generate();
out.curve = curve.publicKey.toBase58(); out.mint = mint.publicKey.toBase58();
await send("launch", await q.launchIxs(conn, programId, config, admin.publicKey, curve, mint,
  { name: "qed canary", symbol: "QEDC", uri: "" }, 300n, 5000n), [admin, curve, mint]);

// 3. two holders buy
const ataIx = (owner: PublicKey) => q.createAssociatedTokenAccountIdempotentInstruction(owner, q.getAssociatedTokenAddressSync(mint.publicKey, owner), owner, mint.publicKey);
await send("buyDev", [ataIx(admin.publicKey), q.ixBuy(programId, admin.publicKey, curve.publicKey, mint.publicKey, 50_000_000n, 1n)], [admin]);
await send("buyTrader", [ataIx(trader.publicKey), q.ixBuy(programId, trader.publicKey, curve.publicKey, mint.publicKey, 80_000_000n, 1n)], [trader]);

// 4. trader sells half
const tb = await tokBal(trader.publicKey, mint.publicKey);
const c0 = await curveOf(curve.publicKey);
const sq = q.quoteSell(c0, tb / 2n);
await send("sellTrader", [q.ixSell(programId, trader.publicKey, curve.publicKey, mint.publicKey, tb / 2n, (sq.net * 99n) / 100n)], [trader]);

// 5. claims
await send("claimDev", [q.ixClaimDev(programId, admin.publicKey, curve.publicKey)], [admin]);
await send("claimPlatform", [q.ixClaimPlatform(programId, admin.publicKey, curve.publicKey)], [admin]);

// 6. a payout round (the keeper's routine): every holder but the admin gets their share of the snapshot
const r = await payRound(conn, programId, admin, curve.publicKey, (l, sig) => { out[l.startsWith("pay ") ? "payTrader" : l] = sig; save(); console.log(`${l}: ${sig}`); });
console.log(`round: ${r.holders} holders, ${r.paid} lamports`);
const c2 = await curveOf(curve.publicKey);
out.final = JSON.stringify({ supply: c2.supply.toString(), realSol: c2.realSol.toString(), roundPot: c2.roundPot.toString(), roundPaid: c2.roundPaid.toString(), accHold: c2.accHold.toString() });
save();
console.log("canary done", out.final);
process.exit(0);
