// one payout round for one coin (the keeper's core).
//
// startRound snapshots the holders' pot and the supply; then every holder is paid their pro-rata share.
// the program caps each payout at the holder's share of the round and never lets a round pay more than its pot,
// but it keeps no "already paid" mark per holder, so this file is what stops a double payout:
//   - one round per coin per interval. a round opened less than `intervalSec` ago is resumed, never restarted
//     (a new startRound mid-round would re-snapshot what is left and pay the same holders again).
//   - who was already paid in the open round is read back from chain (the keeper wallet's own payHolder txs),
//     so a restart resumes without paying anyone twice.
//   - one holder list per round, taken right after startRound and kept in the snapshot store.
//   - every tx is signed first, its signature recorded, then sent. a send that fails is never blindly resent:
//     its status is checked on chain, and a tx whose blockhash expired unconfirmed is known not to have landed.
//   - each token account is paid at most once per round.
// skipped (the amount stays in the pot and rolls into the next round): payouts below the tx fee, payouts below
// the rent-exempt minimum to wallets with 0 sol, the keeper wallet itself (an account can't be the signer and
// the payee) and the curve. usage: QED_RPC=... tsx src/payround.ts <curve>
import {
  Connection, Keypair, PublicKey, Transaction, TransactionInstruction, ComputeBudgetProgram, SendTransactionError,
} from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID } from "@solana/spl-token";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import bs58 from "bs58";
import * as q from "./qed.js";

export { Connection, Keypair, PublicKey };
export * as web3 from "@solana/web3.js"; // so the keeper and its tests share this one copy

export type Holder = { tokenAccount: string; owner: string; amount: string };

/** every token account of a mint, via helius das getTokenAccounts (paged). */
export async function holdersOf(rpc: string, mint: PublicKey): Promise<Holder[]> {
  const all: Holder[] = [];
  for (let page = 1; page <= 100; page++) {
    const r = await fetch(rpc, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTokenAccounts", params: { mint: mint.toBase58(), page, limit: 1000 } }) });
    const j: any = await r.json();
    if (j.error) throw new Error(`getTokenAccounts: ${j.error.message}`);
    const list = j.result?.token_accounts ?? [];
    for (const t of list) all.push({ tokenAccount: t.address, owner: t.owner, amount: String(t.amount) });
    if (list.length < 1000) return all;
  }
  throw new Error("getTokenAccounts: too many pages");
}

// ---- reading the keeper's own txs back from chain ----

export type KeeperIx =
  | { op: "startRound"; sig: string; time: number; curve: string }
  | { op: "payHolder"; sig: string; time: number; curve: string; holder: string; tokenAccount: string; lamports: bigint };

const txCache = new Map<string, KeeperIx[] | null>();

/** the startRound / payHolder instructions in one tx (all of them: payouts are batched). failed txs give []. */
export async function keeperIxsOf(conn: Connection, programId: PublicKey, sig: string): Promise<KeeperIx[] | null> {
  if (txCache.has(sig)) return txCache.get(sig)!;
  const tx: any = await (conn as any)._rpcRequest("getTransaction", [sig, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
  if (tx.error) throw new Error(`getTransaction: ${tx.error.message}`);
  const t = tx.result;
  if (!t) return null; // not visible yet: don't cache
  const out: KeeperIx[] = [];
  if (!t.meta?.err) {
    const m = t.transaction.message;
    const keys: string[] = [...m.accountKeys, ...(t.meta?.loadedAddresses?.writable || []), ...(t.meta?.loadedAddresses?.readonly || [])];
    const pid = programId.toBase58(), time = t.blockTime ?? Math.floor(Date.now() / 1000);
    for (const ix of m.instructions) {
      if (keys[ix.programIdIndex] !== pid) continue;
      const d = Buffer.from(bs58.decode(ix.data)), a: number[] = ix.accounts;
      if (d[0] === 7) out.push({ op: "startRound", sig, time, curve: keys[a[1]] });
      else if (d[0] === 6 && d.length >= 9)
        out.push({ op: "payHolder", sig, time, curve: keys[a[1]], holder: keys[a[2]], tokenAccount: keys[a[3]], lamports: d.readBigUInt64LE(1) });
    }
  }
  txCache.set(sig, out);
  return out;
}

/** the keeper wallet's startRound / payHolder instructions since `sinceSec`, newest first. */
export async function keeperHistory(conn: Connection, programId: PublicKey, keeper: PublicKey, sinceSec: number): Promise<KeeperIx[]> {
  const out: KeeperIx[] = [];
  let before: string | undefined;
  for (let page = 0; page < 50; page++) {
    const sigs = await conn.getSignaturesForAddress(keeper, { limit: 1000, before }, "confirmed");
    for (const s of sigs) {
      if (s.blockTime && s.blockTime < sinceSec) return out;
      if (s.err) continue;
      const ixs = await keeperIxsOf(conn, programId, s.signature);
      // a signature the rpc can't serve yet would hide a payout and let a resume pay it twice: fail the tick
      if (!ixs) throw new Error(`keeper tx ${s.signature} not visible yet`);
      out.push(...[...ixs].reverse()); // keep newest-first order inside a tx too
    }
    if (sigs.length < 1000) return out;
    before = sigs[sigs.length - 1].signature;
  }
  return out;
}

// ---- the round ----

export type LedgerEntry = {
  at: string; curve: string; mint: string; round: string;
  kind: "startRound" | "pay" | "round";
  sig?: string; status?: "ok" | "failed" | "dropped" | "pending";
  payouts?: { holder: string; tokenAccount: string; lamports: string }[];
  summary?: Record<string, unknown>; error?: string;
};

export interface RoundOpts {
  intervalSec?: number;          // one round per coin per interval (default 3600)
  minPot?: bigint;               // don't open a round below this holders' pot (lamports, default 0)
  minPayout?: bigint;            // skip payouts below this (default 5000 = the base tx fee)
  batch?: number;                // payouts per tx (default 6); a failed batch falls back to one by one
  priorityMicroLamports?: number;
  history?: KeeperIx[];          // the keeper's recent instructions (newest first); fetched if missing
  localStarts?: Map<string, { sig: string; time: number }>; // startRounds from the local ledger, in case chain history lags
  testBadPayout?: boolean;       // test hook: the first payout asks for more than the holder's share
  snapshots?: { get(round: string): Holder[] | undefined; set(round: string, h: Holder[]): void };
  record?: (e: LedgerEntry) => void;
  log?: (msg: string) => void;
  onPayTx?: () => void;          // called after every confirmed payout tx (test hook: kill mid-round)
  dryRun?: boolean;              // plan only, send nothing
}

const FEE_LAMPORTS = 5000n;
const now = () => Math.floor(Date.now() / 1000);

async function sendSafe(conn: Connection, admin: Keypair, ixs: TransactionInstruction[], prio: number):
  Promise<{ sig: string; status: "ok" | "failed" | "dropped"; error?: string; preflight?: boolean }> {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction({ feePayer: admin.publicKey, blockhash, lastValidBlockHeight });
  if (prio > 0) tx.add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: prio }));
  tx.add(...ixs);
  tx.sign(admin);
  const sig = bs58.encode(tx.signature!);
  try {
    await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 });
  } catch (e: any) {
    // preflight rejected it: the node did not forward it, so it cannot land
    if (e instanceof SendTransactionError) return { sig, status: "failed", error: String(e.message).slice(0, 300), preflight: true };
    // network error: unknown whether it went out. fall through to the status check.
  }
  try {
    const r = await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
    if (r.value.err) return { sig, status: "failed", error: JSON.stringify(r.value.err) };
    return { sig, status: "ok" };
  } catch (e: any) {
    // expired or rpc trouble: ask the chain, never resend blindly
    for (let i = 0; i < 5; i++) {
      const st = (await conn.getSignatureStatuses([sig], { searchTransactionHistory: true })).value[0];
      if (st?.err) return { sig, status: "failed", error: JSON.stringify(st.err) };
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return { sig, status: "ok" };
      const h = await conn.getBlockHeight("confirmed");
      if (!st && h > lastValidBlockHeight) return { sig, status: "dropped" }; // blockhash expired, never landed
      await new Promise((r) => setTimeout(r, 4000));
    }
    throw new Error(`tx ${sig} status unknown after expiry checks; stopping this round`);
  }
}

function payIx(programId: PublicKey, admin: PublicKey, curve: PublicKey, holder: PublicKey, tokenAcc: PublicKey, tokProg: PublicKey, amount: bigint) {
  const d = Buffer.alloc(9); d[0] = 6; d.writeBigUInt64LE(amount, 1);
  return new TransactionInstruction({ programId, keys: [
    { pubkey: admin, isSigner: true, isWritable: false },
    { pubkey: curve, isSigner: false, isWritable: true },
    { pubkey: holder, isSigner: false, isWritable: true },
    { pubkey: tokenAcc, isSigner: false, isWritable: false },
    { pubkey: tokProg, isSigner: false, isWritable: false }], data: d });
}

export async function payRound(conn: Connection, programId: PublicKey, admin: Keypair, curve: PublicKey, opts: RoundOpts | ((label: string, sig: string) => void) = {}) {
  if (typeof opts === "function") { const f = opts; opts = { record: (e) => { if (e.sig && e.status === "ok") f(e.kind === "pay" ? `pay ${e.payouts?.[0]?.holder}` : e.kind, e.sig); } }; }
  const o = opts;
  const interval = o.intervalSec ?? 3600, minPot = o.minPot ?? 0n, minPayout = o.minPayout ?? FEE_LAMPORTS;
  const batch = Math.max(1, Math.min(o.batch ?? 6, 10)), prio = o.priorityMicroLamports ?? 0;
  const log = o.log ?? ((m) => console.log(m)), record = o.record ?? (() => {});
  const cs = curve.toBase58();
  const summary = { holders: 0, opened: false, resumed: false, paid: 0n, payouts: 0, txs: 0, skipped: { dust: 0, rent: 0, keeper: 0, moved: 0, exec: 0, potLeft: 0 }, failed: 0 };

  const info = await conn.getAccountInfo(curve, "confirmed");
  if (!info || !info.owner.equals(programId) || info.data.length !== q.CURVE_SIZE) throw new Error("not a qed curve");
  let c = q.decodeCurve(info.data as Buffer);
  if (!c.admin.equals(admin.publicKey)) throw new Error("curve admin is not this keeper");
  const mint = c.mint.toBase58();

  // 1. find the open round for this coin, if any
  const hist = o.history ?? await keeperHistory(conn, programId, admin.publicKey, now() - 2 * interval);
  const mine = hist.filter((x) => x.curve === cs);
  let last: { sig: string; time: number } | undefined = mine.find((x) => x.op === "startRound");
  const local = o.localStarts?.get(cs);
  if (local && now() - local.time < 2 * interval && (!last || local.time > last.time) && local.sig !== last?.sig) {
    log(`${cs}: the local ledger has a newer startRound (${local.sig.slice(0, 8)}…) than chain history; skipping this tick`);
    return { ...summary, round: null };
  }
  let round: string;
  const paid = new Set<string>();
  if (last && now() - last.time < interval) {
    round = last.sig; summary.resumed = true;
    let seen = 0n;
    for (const x of mine) { if (x.op === "startRound" && x.sig === last.sig) break; if (x.op === "payHolder") { paid.add(x.tokenAccount); seen += x.lamports; } }
    // the payouts read back must add up to what the curve says this round paid, or the history is incomplete
    if (seen !== c.roundPaid) {
      log(`${cs}: history shows ${seen} paid this round, the curve says ${c.roundPaid}; skipping this tick`);
      return { ...summary, round: null };
    }
  } else {
    if (c.accHold === 0n || c.supply === 0n || c.accHold < minPot) {
      log(`${cs}: pot ${c.accHold} below the minimum ${minPot}, no round`);
      return { ...summary, round: null };
    }
    if (o.dryRun) { log(`${cs}: would start a round on pot ${c.accHold}`); return { ...summary, round: null }; }
    const r = await sendSafe(conn, admin, [q.ixStartRound(programId, admin.publicKey, curve)], prio);
    record({ at: new Date().toISOString(), curve: cs, mint, round: r.sig, kind: "startRound", sig: r.sig, status: r.status, error: r.error });
    if (r.status !== "ok") throw new Error(`startRound ${r.status}: ${r.error ?? ""}`);
    log(`${cs}: startRound ${r.sig}`);
    round = r.sig; summary.opened = true;
  }
  c = q.decodeCurve((await conn.getAccountInfo(curve, "confirmed"))!.data as Buffer);
  if (c.roundSupply === 0n) return { ...summary, round };

  // 2. one holder list per round
  let snap = o.snapshots?.get(round);
  if (!snap) {
    if (summary.resumed) {
      // a fresh list would count buys and transfers made after startRound. the rest of this round rolls over.
      log(`${cs}: no holder list saved for round ${round.slice(0, 8)}…; paying nothing more this round`);
      if (!o.dryRun) record({ at: new Date().toISOString(), curve: cs, mint, round, kind: "round", summary: { ...summary, paid: "0", note: "no snapshot on resume, rest rolls over" } });
      return { ...summary, round };
    }
    snap = await holdersOf(conn.rpcEndpoint, c.mint); o.snapshots?.set(round, snap);
  }

  // 3. plan: live token accounts + payee wallets, read in chunks
  const todo = snap.filter((h) => BigInt(h.amount) > 0n && !paid.has(h.tokenAccount));
  const rentMin = BigInt(await conn.getMinimumBalanceForRentExemption(0));
  const plan: { h: Holder; prog: PublicKey; amt: bigint }[] = [];
  let left = c.roundPot - c.roundPaid;
  for (let i = 0; i < todo.length; i += 50) {
    const part = todo.slice(i, i + 50);
    const tas = await conn.getMultipleAccountsInfo(part.map((h) => new PublicKey(h.tokenAccount)), "confirmed");
    const ws = await conn.getMultipleAccountsInfo(part.map((h) => new PublicKey(h.owner)), "confirmed");
    part.forEach((h, k) => {
      const ta = tas[k], w = ws[k];
      if (h.owner === admin.publicKey.toBase58()) { summary.skipped.keeper++; return; }
      if (h.owner === cs || !ta || !(ta.owner.equals(TOKEN_PROGRAM_ID) || ta.owner.equals(TOKEN_2022_PROGRAM_ID))) { summary.skipped.moved++; return; }
      const d = ta.data as Buffer;
      if (new PublicKey(d.subarray(0, 32)).toBase58() !== mint || new PublicKey(d.subarray(32, 64)).toBase58() !== h.owner) { summary.skipped.moved++; return; }
      const live = d.readBigUInt64LE(64), bal = live < BigInt(h.amount) ? live : BigInt(h.amount);
      if (bal > c.roundSupply) { summary.skipped.moved++; return; }
      const amt = (c.roundPot * bal) / c.roundSupply;
      if (amt < minPayout) { summary.skipped.dust++; return; }
      if (w?.executable) { summary.skipped.exec++; return; }
      if ((!w || w.lamports === 0) && amt < rentMin) { summary.skipped.rent++; return; }
      if (amt > left) { summary.skipped.potLeft++; return; }
      left -= amt;
      plan.push({ h, prog: ta.owner, amt });
    });
  }
  plan.sort((a, b) => (b.amt > a.amt ? 1 : b.amt < a.amt ? -1 : 0));
  if (o.testBadPayout && plan.length) plan[0] = { ...plan[0], amt: plan[0].amt + c.roundPot };
  log(`${cs}: round ${round.slice(0, 8)}… pot ${c.roundPot}, paid so far ${c.roundPaid}, ${plan.length} to pay, skipped ${JSON.stringify(summary.skipped)}`);
  if (o.dryRun) return { ...summary, round, plan: plan.map((p) => ({ owner: p.h.owner, lamports: String(p.amt) })) };

  // 4. pay, in batches; a failed batch is retried one payout at a time, each on its own
  const sendGroup = async (g: typeof plan) => {
    const ixs = g.map((p) => payIx(programId, admin.publicKey, curve, new PublicKey(p.h.owner), new PublicKey(p.h.tokenAccount), p.prog, p.amt));
    let r: Awaited<ReturnType<typeof sendSafe>>;
    try { r = await sendSafe(conn, admin, ixs, prio); }
    catch (e: any) { record({ at: new Date().toISOString(), curve: cs, mint, round, kind: "pay", status: "pending", error: String(e.message) }); throw e; }
    record({ at: new Date().toISOString(), curve: cs, mint, round, kind: "pay", sig: r.sig, status: r.status, error: r.error,
      payouts: g.map((p) => ({ holder: p.h.owner, tokenAccount: p.h.tokenAccount, lamports: String(p.amt) })) });
    return r;
  };
  for (let i = 0; i < plan.length; i += batch) {
    const g = plan.slice(i, i + batch);
    const r = await sendGroup(g);
    if (r.status === "ok") {
      summary.txs++; summary.payouts += g.length; for (const p of g) summary.paid += p.amt;
      log(`${cs}: paid ${g.length} (${g.reduce((s, p) => s + p.amt, 0n)} lamports) ${r.sig}`); o.onPayTx?.(); continue;
    }
    log(`${cs}: batch ${r.status} (${r.error ?? ""})${g.length > 1 ? ", paying one by one" : ""}`);
    if (g.length === 1) { summary.failed++; continue; }
    // did it land after all? the curve's roundPaid says
    const nowPaid = q.decodeCurve((await conn.getAccountInfo(curve, "confirmed"))!.data as Buffer).roundPaid;
    const before = c.roundPaid + summary.paid, groupSum = g.reduce((s, p) => s + p.amt, 0n);
    if (nowPaid === before + groupSum) { summary.txs++; summary.payouts += g.length; summary.paid += groupSum; log(`${cs}: the batch landed after all`); continue; }
    if (nowPaid !== before) throw new Error(`roundPaid ${nowPaid} doesn't match ${before}; stopping this round`);
    for (const p of g) {
      try {
        const r1 = await sendGroup([p]);
        if (r1.status === "ok") { summary.txs++; summary.payouts++; summary.paid += p.amt; log(`${cs}: paid ${p.h.owner} ${p.amt} ${r1.sig}`); o.onPayTx?.(); }
        else { summary.failed++; log(`${cs}: ${p.h.owner} ${r1.status} ${r1.error ?? ""}`); }
      } catch (e: any) { summary.failed++; log(`${cs}: ${p.h.owner} error ${e.message}`); throw e; }
    }
  }
  record({ at: new Date().toISOString(), curve: cs, mint, round, kind: "round",
    summary: { ...summary, paid: String(summary.paid), roundPot: String(c.roundPot), roundSupply: String(c.roundSupply) } });
  summary.holders = summary.payouts;
  return { ...summary, round };
}

if (process.argv[1]?.endsWith("payround.ts")) {
  const rpc = process.env.QED_RPC; if (!rpc) throw new Error("set QED_RPC");
  const dir = join(homedir(), ".config", "qed");
  const kp = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(join(dir, f), "utf8"))));
  const conn = new Connection(rpc, "confirmed");
  const r = await payRound(conn, kp("program.json").publicKey, kp("deployer.json"), new PublicKey(process.argv[2]),
    { record: (e) => e.sig && console.log(`${e.kind} ${e.status}: ${e.sig}`) });
  console.log(`round done: ${r.payouts} payouts, ${r.paid} lamports`);
  process.exit(0);
}
