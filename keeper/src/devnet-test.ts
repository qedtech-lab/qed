// devnet test for the keeper. two steps:
//   setup  : launch a fresh test coin and give it holders of every kind the keeper must handle:
//            two real holders + a trader (paid), a dust holder (skipped: share below the tx fee),
//            and a wallet with 0 sol holding tokens (skipped: share below the rent-exempt minimum).
//   verify : read the keeper's ledger + snapshots and the chain, check every rule, write payouts-devnet.json.
// keys live in ~/.config/qed (never in the repo). usage: RPC_URL=<devnet rpc> tsx src/devnet-test.ts setup|verify
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import * as q from "../../client/src/qed.ts";
import { Connection, Keypair, PublicKey, keeperHistory, web3 } from "../../client/src/payround.ts";
const { SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction, LAMPORTS_PER_SOL } = web3;

const RPC = process.env.RPC_URL; if (!RPC) throw new Error("set RPC_URL (devnet)");
const dir = join(homedir(), ".config", "qed");
const kp = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(dir, f), "utf8"))));
const kpOrNew = (f: string) => { const p = join(dir, f); if (!existsSync(p)) writeFileSync(p, JSON.stringify(Array.from(Keypair.generate().secretKey)), { mode: 0o600 }); return kp(f); };
const conn = new Connection(RPC, "confirmed");
const admin = kp("deployer.json"), programId = kp("program.json").publicKey;
const config = new PublicKey(JSON.parse(readFileSync(join(dir, "devnet-state.json"), "utf8")).config);
const statePath = join(dir, "keeper-test.json");
const st: Record<string, any> = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : {};
const save = () => writeFileSync(statePath, JSON.stringify(st, null, 2));

const W = { a: kpOrNew("kt-a.json"), b: kpOrNew("kt-b.json"), dust: kpOrNew("kt-dust.json"), d: kpOrNew("kt-d.json"), trader: kp("devnet-trader.json") };
const empty = kpOrNew("kt-empty.json"); // never funded: holds tokens with 0 sol

async function send(label: string, ixs: any[], signers: any[]) {
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: "confirmed" });
  (st.sigs ??= {})[label] = sig; save(); console.log(`${label}: ${sig}`); return sig;
}

if (process.argv[2] === "setup") {
  for (const [name, w, want] of [["a", W.a, 0.07], ["b", W.b, 0.04], ["dust", W.dust, 0.005], ["d", W.d, 0.006], ["trader", W.trader, 0.06]] as const) {
    const have = await conn.getBalance(w.publicKey);
    const need = Math.round(want * LAMPORTS_PER_SOL) - have;
    if (need > 0) await send(`fund_${name}`, [SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: w.publicKey, lamports: need })], [admin]);
  }
  // a fresh coin made by holder a: 5% dev fee, 20% kept by the dev, 80% to holders
  const curve = Keypair.generate(), mint = Keypair.generate();
  st.curve = curve.publicKey.toBase58(); st.mint = mint.publicKey.toBase58(); save();
  await send("launch", await q.launchIxs(conn, programId, config, W.a.publicKey, curve, mint, { name: "qed keeper test", symbol: "QEDK", uri: "" }, 500n, 2000n), [W.a, curve, mint]);
  const ata = (o: PublicKey) => q.getAssociatedTokenAddressSync(mint.publicKey, o);
  const ataIx = (payer: PublicKey, o: PublicKey) => q.createAssociatedTokenAccountIdempotentInstruction(payer, ata(o), o, mint.publicKey);
  const buy = (w: Keypair, lamports: bigint, label: string) =>
    send(label, [ataIx(w.publicKey, w.publicKey), q.ixBuy(programId, w.publicKey, curve.publicKey, mint.publicKey, lamports, 1n)], [w]);
  await buy(W.a, 40_000_000n, "buy_a");
  await buy(W.b, 30_000_000n, "buy_b");
  await buy(W.dust, 30_000n, "buy_dust");
  await buy(W.d, 3_000_000n, "buy_d");
  await buy(W.trader, 40_000_000n, "buy_trader");
  // d moves every token to a wallet that has never held sol (d pays that ata's rent)
  const dBal = BigInt((await conn.getTokenAccountBalance(ata(W.d.publicKey))).value.amount);
  const xfer = new TransactionInstruction({ programId: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"), keys: [
    { pubkey: ata(W.d.publicKey), isSigner: false, isWritable: true }, { pubkey: ata(empty.publicKey), isSigner: false, isWritable: true },
    { pubkey: W.d.publicKey, isSigner: true, isWritable: false }], data: Buffer.concat([Buffer.from([3]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64LE(dBal); return b; })()]) });
  await send("move_to_empty", [ataIx(W.d.publicKey, empty.publicKey), xfer], [W.d]);
  // trader sells half
  const tb = BigInt((await conn.getTokenAccountBalance(ata(W.trader.publicKey))).value.amount);
  await send("sell_trader", [q.ixSell(programId, W.trader.publicKey, curve.publicKey, mint.publicKey, tb / 2n, 1n)], [W.trader]);
  const c = q.decodeCurve((await conn.getAccountInfo(curve.publicKey))!.data as Buffer);
  console.log(`test coin ${st.curve}: holders' pot ${c.accHold} lamports, supply ${c.supply}`);
  console.log(`wallets: a ${W.a.publicKey.toBase58()}, b ${W.b.publicKey.toBase58()}, dust ${W.dust.publicKey.toBase58()}, empty ${empty.publicKey.toBase58()}, trader ${W.trader.publicKey.toBase58()}`);
  process.exit(0);
}

if (process.argv[2] === "trade") {
  // more trades on the test coin, so a second round has a pot
  const curve = new PublicKey(st.curve), mint = new PublicKey(st.mint);
  await send("buy_a_2", [q.ixBuy(programId, W.a.publicKey, curve, mint, 10_000_000n, 1n)], [W.a]);
  await send("buy_b_2", [q.ixBuy(programId, W.b.publicKey, curve, mint, 5_000_000n, 1n)], [W.b]);
  const tb = BigInt((await conn.getTokenAccountBalance(q.getAssociatedTokenAddressSync(mint, W.trader.publicKey))).value.amount);
  await send("sell_trader_2", [q.ixSell(programId, W.trader.publicKey, curve, mint, tb / 2n, 1n)], [W.trader]);
  await send("buy_trader_2", [q.ixBuy(programId, W.trader.publicKey, curve, mint, 10_000_000n, 1n)], [W.trader]);
  const c = q.decodeCurve((await conn.getAccountInfo(curve))!.data as Buffer);
  console.log(`holders' pot ${c.accHold}, supply ${c.supply}`);
  process.exit(0);
}

if (process.argv[2] === "verify") {
  const stateDir = resolve(process.env.STATE_DIR || "./state");
  const ledger: any[] = JSON.parse(readFileSync(join(stateDir, "payouts-devnet.json"), "utf8")).filter((e: any) => e.curve === st.curve);
  const hist = (await keeperHistory(conn, programId, admin.publicKey, Math.floor(Date.now() / 1000) - 6 * 3600)).filter((x) => x.curve === st.curve).reverse(); // oldest first
  const checks: Record<string, boolean> = {};
  const rounds: any[] = [];
  let cur: any = null;
  for (const x of hist) {
    if (x.op === "startRound") { cur = { startRound: x.sig, payouts: [] as any[] }; rounds.push(cur); }
    else if (cur) cur.payouts.push({ holder: x.holder, tokenAccount: x.tokenAccount, lamports: x.lamports, sig: x.sig });
  }
  const who = (pk: string) => Object.entries({ a: W.a, b: W.b, trader: W.trader, dust: W.dust, zeroSol: empty, keeper: admin })
    .find(([, k]) => k.publicKey.toBase58() === pk)?.[0] ?? pk;
  const c = q.decodeCurve((await conn.getAccountInfo(new PublicKey(st.curve)))!.data as Buffer);
  rounds.forEach((r, n) => {
    const k = `round ${n + 1}`;
    const snap: any[] = JSON.parse(readFileSync(join(stateDir, "snapshots", r.startRound + ".json"), "utf8"));
    const bal = new Map(snap.map((h) => [h.tokenAccount, BigInt(h.amount)]));
    const sum = [...ledger].reverse().find((e) => e.kind === "round" && e.round === r.startRound && e.summary?.roundSupply)?.summary;
    const pr = st.roundParams?.[r.startRound] ?? sum;
    const pot = BigInt(pr.roundPot), sup = BigInt(pr.roundSupply);
    const owners = new Set(r.payouts.map((p: any) => p.holder));
    const accts = r.payouts.map((p: any) => p.tokenAccount);
    checks[`${k}: no token account paid twice`] = new Set(accts).size === accts.length;
    checks[`${k}: every payout = roundPot x balance / roundSupply`] = r.payouts.every((p: any) => p.lamports === (pot * (bal.get(p.tokenAccount) as bigint)) / sup);
    checks[`${k}: paid in total <= its pot`] = r.payouts.reduce((s: bigint, p: any) => s + p.lamports, 0n) <= pot;
    checks[`${k}: dust holder skipped`] = !owners.has(W.dust.publicKey.toBase58());
    checks[`${k}: 0-sol wallet skipped`] = !owners.has(empty.publicKey.toBase58());
    checks[`${k}: keeper wallet never paid`] = !owners.has(admin.publicKey.toBase58());
    checks[`${k}: b and the trader paid`] = owners.has(W.b.publicKey.toBase58()) && owners.has(W.trader.publicKey.toBase58());
    r.roundPot = String(pot); r.roundSupply = String(sup);
    r.payouts = r.payouts.map((p: any) => ({ ...p, who: who(p.holder), lamports: String(p.lamports) }));
    r.paidTotal = String(r.payouts.reduce((s: bigint, p: any) => s + BigInt(p.lamports), 0n));
  });
  checks["round 1: holder a paid"] = rounds[0]?.payouts.some((p: any) => p.who === "a");
  checks["round 2: the over-cap payout to a failed and was logged, the others still paid"] =
    !rounds[1]?.payouts.some((p: any) => p.who === "a") && ledger.some((e) => e.round === rounds[1]?.startRound && e.kind === "pay" && e.status === "failed" && e.payouts?.length === 1 && e.payouts[0].holder === W.a.publicKey.toBase58());
  checks["round 2: resumed without its holder list, paid nothing more"] = ledger.some((e) => e.round === rounds[1]?.startRound && e.summary?.note?.startsWith("no snapshot"));
  checks["two rounds, one startRound each, round paid matches the curve"] = rounds.length === 2 && c.roundPaid === BigInt(rounds[1].paidTotal);
  checks["0-sol wallet still holds 0 sol"] = (await conn.getBalance(empty.publicKey)) === 0;
  const failed = ledger.filter((e) => e.kind === "pay" && e.status !== "ok").map((e) => ({ round: e.round, status: e.status, payouts: e.payouts?.map((p: any) => ({ ...p, who: who(p.holder) })), error: String(e.error || "").split(/\r?\n/)[0] }));
  const file = {
    what: "qed keeper devnet test: two payout rounds on a fresh test coin, run in steps (off, killed mid-round, restarted, rerun, a payout made to fail, a lost holder list)",
    cluster: "devnet", program: programId.toBase58(), keeper: admin.publicKey.toBase58(), curve: st.curve, mint: st.mint,
    wallets: Object.fromEntries(["a", "b", "trader", "dust", "zeroSol"].map((n) => [n, ({ a: W.a, b: W.b, trader: W.trader, dust: W.dust, zeroSol: empty } as any)[n].publicKey.toBase58()])),
    setupSigs: st.sigs, runs: st.runs ?? null, rounds, failedSends: failed,
    curveNow: { roundPot: String(c.roundPot), roundPaid: String(c.roundPaid), roundSupply: String(c.roundSupply), holdersPotLeft: String(c.accHold) },
    checks,
  };
  writeFileSync(new URL("../payouts-devnet.json", import.meta.url), JSON.stringify(file, null, 2) + "\n");
  console.log(JSON.stringify(checks, null, 2));
  process.exit(Object.values(checks).every((v) => v === true) ? 0 : 1);
}
console.log("usage: tsx src/devnet-test.ts setup|verify");
