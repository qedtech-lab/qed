// qed read-only api: coin list, coin detail + activity, holders, stats, and a locked-down rpc proxy.
import http from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { decodeCurve, CURVE_SIZE, metadataPda, SUPPLY_CAP } from "../../client/src/qed.ts";

// ---- config (optional .env next to package.json, real env wins) ----
if (existsSync(new URL("../.env", import.meta.url))) {
  for (const l of readFileSync(new URL("../.env", import.meta.url), "utf8").split(/\r?\n/)) {
    const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
const RPC_URL = process.env.RPC_URL || "";
const PROGRAM_ID = process.env.PROGRAM_ID || "";
const ADMIN = process.env.ADMIN || "";
const CONFIG = process.env.CONFIG || "";
const CLUSTER = process.env.CLUSTER || "devnet";
const PORT = Number(process.env.PORT || 8787);
const ORIGINS = (process.env.ALLOWED_ORIGINS || (CLUSTER === "mainnet-beta" ? "https://qed.fun,https://www.qed.fun" : "*"))
  .split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
// client ip behind a proxy: the entry `TRUST_PROXY_HOPS` from the right of x-forwarded-for (the left-most entry is
// whatever the client sent, so it is never trusted). 0 = use the socket address (no proxy).
const HOPS = Number(process.env.TRUST_PROXY_HOPS ?? (process.env.TRUST_PROXY === "1" ? "1" : "0"));
if (!RPC_URL || !PROGRAM_ID || !ADMIN) { console.error("RPC_URL, PROGRAM_ID and ADMIN are required"); process.exit(1); }
if (CLUSTER === "mainnet-beta" && (ORIGINS.includes("*") || !ORIGINS.length)) { console.error("mainnet: ALLOWED_ORIGINS must list the site's origins, never *"); process.exit(1); }

const TTL = 12_000;
const OPS = ["initConfig", "create", "buy", "sell", "claimDev", "claimPlatform", "payHolder", "startRound"];

// ---- helpers ----
const clean = (s: string) => s.split(RPC_URL).join("<rpc>").replace(/api-key=[^\s"&]*/g, "api-key=***");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const isPk = (s: string) => { try { return new PublicKey(s).toBytes().length === 32; } catch { return false; } };

class HttpErr extends Error { constructor(public status: number, msg: string) { super(msg); } }

async function rpcRaw(method: string, params: unknown[]): Promise<any> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(20_000) });
    } catch (e: any) {
      if (attempt < 2) { await sleep(400 * (attempt + 1)); continue; }
      throw new HttpErr(502, "rpc unreachable");
    }
    if (res.status === 429 && attempt < 4) { await sleep(500 * (attempt + 1)); continue; }
    if (!res.ok) throw new HttpErr(502, `rpc http ${res.status}`);
    const j: any = await res.json();
    if (j.error) throw new HttpErr(502, `rpc error: ${clean(String(j.error.message || j.error.code))}`);
    return j.result;
  }
}

const memos = new Map<string, { at: number; v?: any; p?: Promise<any> }>();
async function memo<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
  const e = memos.get(key);
  if (e && e.p) return e.p;
  if (e && Date.now() - e.at < ttl) return e.v;
  const p = fn().then((v) => { memos.set(key, { at: Date.now(), v }); return v; },
    (err) => { if (e && e.v !== undefined) memos.set(key, e); else memos.delete(key); throw err; });
  memos.set(key, { at: e?.at ?? 0, v: e?.v, p });
  return p;
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

// ---- curves ----
const b64 = (s: string) => Buffer.from(s, "base64");
type CurveRow = { curve: string; c: ReturnType<typeof decodeCurve> };
const curveView = (curve: string, c: ReturnType<typeof decodeCurve>) => {
  const price = c.virtualTok > 0n ? (c.virtualSol * 1_000_000n) / c.virtualTok : 0n;
  const mcap = c.virtualTok > 0n ? (c.virtualSol * SUPPLY_CAP) / c.virtualTok : 0n;
  return {
    curve, mint: c.mint.toBase58(), creator: c.creator.toBase58(),
    devBps: String(c.devBps), devShareBps: String(c.devShareBps), supply: String(c.supply),
    realSol: String(c.realSol), virtualSol: String(c.virtualSol), virtualTok: String(c.virtualTok),
    price: String(price), marketCap: String(mcap),
    accDev: String(c.accDev), accHold: String(c.accHold), accPlat: String(c.accPlat),
  };
};

const listCurves = (): Promise<CurveRow[]> => memo("curves", TTL, async () => {
  const r: any[] = await rpcRaw("getProgramAccounts", [PROGRAM_ID, { encoding: "base64", commitment: "confirmed",
    filters: [{ dataSize: CURVE_SIZE }, { memcmp: { offset: 72, bytes: ADMIN } }] }]);
  return r.map((a) => ({ curve: a.pubkey as string, c: decodeCurve(b64(a.account.data[0])) }));
});

async function getCurve(curve: string): Promise<CurveRow> {
  if (!isPk(curve)) throw new HttpErr(404, "not found");
  const v = await memo("curve:" + curve, TTL, async () => {
    const r = await rpcRaw("getAccountInfo", [curve, { encoding: "base64", commitment: "confirmed" }]);
    const a = r?.value;
    if (!a || a.owner !== PROGRAM_ID) return null;
    const d = b64(a.data[0]);
    if (d.length !== CURVE_SIZE) return null;
    const c = decodeCurve(d);
    if (c.admin.toBase58() !== ADMIN) return null;
    return { curve, c } as CurveRow;
  });
  if (!v) throw new HttpErr(404, "not found");
  return v;
}

// ---- metadata + image (immutable, cached long) ----
const LONG = 24 * 3600_000;
function readStr(d: Buffer, o: number): [string, number] {
  const n = d.readUInt32LE(o); if (n > 1000) throw new Error("bad str");
  return [d.subarray(o + 4, o + 4 + n).toString("utf8").replace(/\0+$/g, "").trim(), o + 4 + n];
}
const badHost = (h: string) => /^(localhost|.*\.local|.*\.internal)$/i.test(h) || /^\[/.test(h) ||
  /^(0|10|127)\./.test(h) || /^169\.254\./.test(h) || /^192\.168\./.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || /^\d+$/.test(h);
function safeUrl(u: string): string | null {
  if (u.startsWith("ipfs://")) u = "https://ipfs.io/ipfs/" + u.slice(7).replace(/^ipfs\//, "");
  try { const x = new URL(u); if (!/^https?:$/.test(x.protocol) || badHost(x.hostname)) return null; return x.toString(); } catch { return null; }
}
async function fetchImage(uri: string): Promise<string | null> {
  const u = safeUrl(uri); if (!u) return null;
  try {
    const res = await fetch(u, { redirect: "error", signal: AbortSignal.timeout(5000), headers: { accept: "application/json" } });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 100_000) return null;
    const img = JSON.parse(buf.toString("utf8"))?.image;
    return typeof img === "string" ? safeUrl(img) : null;
  } catch { return null; }
}
async function metaFor(mint: string) {
  return memo("meta:" + mint, LONG, async () => {
    let name: string | null = null, symbol: string | null = null, uri = "";
    try {
      const pda = metadataPda(new PublicKey(mint) as any).toBase58();
      const r = await rpcRaw("getAccountInfo", [pda, { encoding: "base64", commitment: "confirmed" }]);
      if (r?.value) {
        const d = b64(r.value.data[0]); let o = 65;
        [name, o] = readStr(d, o); [symbol, o] = readStr(d, o); [uri] = readStr(d, o);
      }
    } catch { /* no metadata */ }
    const image = uri ? await fetchImage(uri) : null;
    return { name, symbol, uri: uri || null, image };
  });
}

// ---- signature history (incremental) and parsed txs (cached forever) ----
type SigInfo = { signature: string; blockTime: number | null; err: unknown };
const hist = new Map<string, { sigs: SigInfo[]; at: number }>();
async function history(curve: string): Promise<SigInfo[]> {
  return memo("hist:" + curve, TTL, async () => {
    const h = hist.get(curve) || { sigs: [], at: 0 };
    const until = h.sigs[0]?.signature;
    const fresh: SigInfo[] = []; let before: string | undefined;
    for (;;) {
      const page: any[] = await rpcRaw("getSignaturesForAddress", [curve, { limit: 1000, commitment: "confirmed", ...(until ? { until } : {}), ...(before ? { before } : {}) }]);
      fresh.push(...page.map((s) => ({ signature: s.signature, blockTime: s.blockTime ?? null, err: s.err })));
      if (page.length < 1000) break;
      before = page[page.length - 1].signature;
    }
    h.sigs = [...fresh, ...h.sigs]; h.at = Date.now(); hist.set(curve, h);
    return h.sigs;
  });
}
const createdAt = async (curve: string) => {
  const s = await history(curve);
  const t = s[s.length - 1]?.blockTime;
  return t ? t : null;
};

type Act = { signature: string; blockTime: number | null; err: boolean; op: string | null; signer: string | null; sol: string | null; tokens: string | null; holder?: string | null; payees?: { holder: string; sol: string }[] };
const txCache = new Map<string, Act>();
async function parseTx(si: SigInfo, curve: string): Promise<Act> {
  const hit = txCache.get(si.signature); if (hit) return hit;
  const tx = await rpcRaw("getTransaction", [si.signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
  const act: Act = { signature: si.signature, blockTime: tx?.blockTime ?? si.blockTime, err: !!(si.err || tx?.meta?.err), op: null, signer: null, sol: null, tokens: null };
  if (!tx) return act; // not cached: may appear later
  const m = tx.transaction.message, meta = tx.meta;
  const keys: string[] = [...m.accountKeys, ...(meta?.loadedAddresses?.writable || []), ...(meta?.loadedAddresses?.readonly || [])];
  const ix = m.instructions.find((i: any) => keys[i.programIdIndex] === PROGRAM_ID);
  if (ix) {
    const data = Buffer.from(bs58.decode(ix.data));
    act.op = OPS[data[0]] ?? `op${data[0]}`;
    const acc: number[] = ix.accounts;
    act.signer = keys[acc[0]] ?? null;
    const u64 = (o: number) => data.length >= o + 8 ? data.readBigUInt64LE(o) : null;
    const delta = (idx: number) => BigInt(meta.postBalances[idx]) - BigInt(meta.preBalances[idx]);
    const tokDelta = () => {
      let t = 0n; const sg = act.signer;
      for (const b of meta.postTokenBalances || []) if (b.owner === sg) t += BigInt(b.uiTokenAmount.amount);
      for (const b of meta.preTokenBalances || []) if (b.owner === sg) t -= BigInt(b.uiTokenAmount.amount);
      return t < 0n ? -t : t;
    };
    if (!act.err) {
      if (act.op === "buy") { const a = u64(1); act.sol = a === null ? null : String(a); act.tokens = String(tokDelta()); }
      else if (act.op === "sell") { const ci = keys.indexOf(curve); act.sol = String(-delta(ci)); act.tokens = String(tokDelta()); }
      else if (act.op === "payHolder") {
        // the keeper batches payouts: count every payHolder of this curve in the tx
        let sum = 0n; const payees: { holder: string; sol: string }[] = [];
        for (const j of m.instructions) {
          if (keys[j.programIdIndex] !== PROGRAM_ID || keys[j.accounts[1]] !== curve) continue;
          const dj = Buffer.from(bs58.decode(j.data));
          if (dj[0] !== 6 || dj.length < 9) continue;
          const v = dj.readBigUInt64LE(1); sum += v; payees.push({ holder: keys[j.accounts[2]], sol: String(v) });
        }
        act.sol = String(sum); act.holder = payees[0]?.holder ?? null; if (payees.length > 1) act.payees = payees;
      }
      else if (act.op === "claimDev" || act.op === "claimPlatform") {
        const g = delta(acc[0]) + (acc[0] === 0 ? BigInt(meta.fee) : 0n); act.sol = String(g);
      }
    } else if (act.op === "buy" || act.op === "payHolder") { const a = u64(1); act.sol = a === null ? null : String(a); }
  }
  txCache.set(si.signature, act);
  return act;
}

// ---- stats: scan every coin's full history once, then only new sigs ----
const statState = new Map<string, { paid: bigint; dev: bigint; done: Set<string> }>();
async function stats() {
  return memo("stats", TTL, async () => {
    const rows = await listCurves();
    let sol = 0n, paid = 0n, dev = 0n;
    for (const r of rows) {
      sol += r.c.realSol;
      const st = statState.get(r.curve) || { paid: 0n, dev: 0n, done: new Set<string>() };
      const todo = (await history(r.curve)).filter((s) => !st.done.has(s.signature));
      const acts = await pool(todo, 6, (s) => parseTx(s, r.curve));
      acts.forEach((a, i) => {
        if (!a.op) { if (txCache.has(a.signature)) st.done.add(a.signature); return; }
        st.done.add(a.signature);
        if (a.err || a.sol === null) return;
        if (a.op === "payHolder") st.paid += BigInt(a.sol); else if (a.op === "claimDev") st.dev += BigInt(a.sol);
      });
      statState.set(r.curve, st); paid += st.paid; dev += st.dev;
    }
    return { coins: rows.length, totalSolInCurves: String(sol), totalPaidToHolders: String(paid), totalPaidToDevs: String(dev) };
  });
}

// ---- payouts: read from chain (the keeper wallet's own startRound / payHolder txs), so it works wherever the keeper runs ----
type Payout = { signature: string; blockTime: number | null; curve: string; holder: string; tokenAccount: string; lamports: string };
type RoundOpen = { signature: string; blockTime: number | null; curve: string };
const keeperState = { sigs: [] as SigInfo[], payouts: [] as Payout[], rounds: [] as RoundOpen[], done: new Set<string>() };
async function payouts() {
  return memo("payouts", TTL * 5, async () => {
    const until = keeperState.sigs[0]?.signature;
    const fresh: SigInfo[] = []; let before: string | undefined;
    for (let page = 0; page < 20; page++) {
      const p: any[] = await rpcRaw("getSignaturesForAddress", [ADMIN, { limit: 1000, commitment: "confirmed", ...(until ? { until } : {}), ...(before ? { before } : {}) }]);
      fresh.push(...p.map((s) => ({ signature: s.signature, blockTime: s.blockTime ?? null, err: s.err })));
      if (p.length < 1000) break;
      before = p[p.length - 1].signature;
    }
    keeperState.sigs = [...fresh, ...keeperState.sigs];
    const ours = new Set((await listCurves()).map((r) => r.curve));
    const todo = keeperState.sigs.filter((s) => !s.err && !keeperState.done.has(s.signature));
    const found: { p: Payout[]; r: RoundOpen[]; sig: string; ok: boolean }[] = await pool(todo, 6, async (si) => {
      const tx = await rpcRaw("getTransaction", [si.signature, { encoding: "json", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
      if (!tx) return { p: [], r: [], sig: si.signature, ok: false };
      const out = { p: [] as Payout[], r: [] as RoundOpen[], sig: si.signature, ok: true };
      if (tx.meta?.err) return out;
      const m = tx.transaction.message;
      const keys: string[] = [...m.accountKeys, ...(tx.meta?.loadedAddresses?.writable || []), ...(tx.meta?.loadedAddresses?.readonly || [])];
      for (const ix of m.instructions) {
        if (keys[ix.programIdIndex] !== PROGRAM_ID) continue;
        const d = Buffer.from(bs58.decode(ix.data)), a: number[] = ix.accounts, curve = keys[a[1]];
        if (!ours.has(curve)) continue;
        if (d[0] === 7) out.r.push({ signature: si.signature, blockTime: tx.blockTime ?? si.blockTime, curve });
        else if (d[0] === 6 && d.length >= 9) out.p.push({ signature: si.signature, blockTime: tx.blockTime ?? si.blockTime, curve,
          holder: keys[a[2]], tokenAccount: keys[a[3]], lamports: String(d.readBigUInt64LE(1)) });
      }
      return out;
    });
    for (const f of found) if (f.ok) { keeperState.done.add(f.sig); keeperState.payouts.push(...f.p); keeperState.rounds.push(...f.r); }
    const byTime = (x: { blockTime: number | null }, y: { blockTime: number | null }) => (y.blockTime ?? 0) - (x.blockTime ?? 0);
    keeperState.payouts.sort(byTime); keeperState.rounds.sort(byTime);
    const total = keeperState.payouts.reduce((s, p) => s + BigInt(p.lamports), 0n);
    return { keeper: ADMIN, totalPaid: String(total), payoutCount: keeperState.payouts.length, rounds: keeperState.rounds, payouts: keeperState.payouts };
  });
}

// ---- holders ----
async function holders(curve: string) {
  const { c } = await getCurve(curve);
  return memo("holders:" + curve, TTL, async () => {
    const mint = c.mint.toBase58(); const all: any[] = [];
    for (let page = 1; page <= 50; page++) {
      const r = await rpcRaw("getTokenAccounts", { mint, page, limit: 1000 } as any);
      const ta: any[] = r?.token_accounts || []; all.push(...ta);
      if (ta.length < 1000) break;
    }
    const supply = c.supply;
    return all.filter((t) => BigInt(t.amount || 0) > 0n)
      .map((t) => { const a = BigInt(t.amount); return { owner: t.owner, tokenAccount: t.address, amount: String(a),
        share: supply > 0n ? Number((a * 1_000_000n) / supply) / 1_000_000 : 0 }; })
      .sort((x, y) => (BigInt(y.amount) > BigInt(x.amount) ? 1 : BigInt(y.amount) < BigInt(x.amount) ? -1 : 0));
  });
}

// ---- views ----
async function coinFull(r: CurveRow) {
  const [meta, created] = await Promise.all([metaFor(r.c.mint.toBase58()), createdAt(r.curve)]);
  return { ...curveView(r.curve, r.c), ...meta, createdAt: created };
}
async function coinList() {
  return memo("coins", TTL, async () => {
    const rows = await listCurves();
    const out = await pool(rows, 4, coinFull);
    return out.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  });
}
async function coinDetail(curve: string) {
  const r = await getCurve(curve);
  return memo("coin:" + curve, TTL, async () => {
    const full = await coinFull(r);
    const sigs = (await history(curve)).slice(0, 40);
    const activity = await pool(sigs, 6, (s) => parseTx(s, curve));
    return { ...full, roundPot: String(r.c.roundPot), roundPaid: String(r.c.roundPaid), roundSupply: String(r.c.roundSupply), activity };
  });
}


// ---- flywheel: $QED buybacks + burns by the dev wallets ----
// burned = original supply minus the live supply (every real burn counts, nothing to fake).
// the log lists buys and burns found in the dev wallets' own transactions.
const QED_MINT = process.env.QED_MINT || "6yWWbXRuAQn1ctw6SrSqcQAM4VJfNukbr1EPL7ZBMAHg";
const QED_START = BigInt(process.env.QED_START_SUPPLY || "1000000000");
const FLY = (process.env.FLYWHEEL_WALLETS || "").split(",").map((s) => s.trim()).filter(isPk);
const WSOL = "So11111111111111111111111111111111111111112";
type FlyAct = { sig: string; time: number | null; wallet: string; kind: "buy" | "burn"; qed: string; sol: string };
const flyTx = new Map<string, FlyAct[]>(); // parsed once per signature, never changes

async function flyParse(sig: string, wallet: string, decimals: number): Promise<FlyAct[]> {
  const key = sig + wallet;
  if (flyTx.has(key)) return flyTx.get(key)!;
  const tx: any = await rpcRaw("getTransaction", [sig, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
  const out: FlyAct[] = [];
  if (tx && !tx.meta?.err) {
    const time = tx.blockTime ?? null;
    const ixs: any[] = [...(tx.transaction?.message?.instructions || []), ...((tx.meta?.innerInstructions || []).flatMap((i: any) => i.instructions))];
    let burned = 0n;
    for (const ix of ixs) {
      const t = ix?.parsed?.type, info = ix?.parsed?.info;
      if ((t === "burn" || t === "burnChecked") && info?.mint === QED_MINT)
        burned += BigInt(info.amount ?? info.tokenAmount?.amount ?? "0");
    }
    if (burned > 0n) out.push({ sig, time, wallet, kind: "burn", qed: String(burned), sol: "0" });
    const bal = (arr: any[], mint: string) => (arr || []).filter((b) => b.mint === mint && b.owner === wallet)
      .reduce((s, b) => s + BigInt(b.uiTokenAmount?.amount || "0"), 0n);
    const dQed = bal(tx.meta.postTokenBalances, QED_MINT) - bal(tx.meta.preTokenBalances, QED_MINT) + burned;
    const keys: any[] = tx.transaction?.message?.accountKeys || [];
    const wi = keys.findIndex((k) => (k.pubkey ?? k) === wallet);
    const dLam = wi >= 0 ? BigInt(tx.meta.postBalances[wi]) - BigInt(tx.meta.preBalances[wi]) : 0n;
    const dWsol = bal(tx.meta.postTokenBalances, WSOL) - bal(tx.meta.preTokenBalances, WSOL);
    const spent = -(dLam + dWsol);
    if (dQed > 0n && spent > 0n) out.push({ sig, time, wallet, kind: "buy", qed: String(dQed), sol: String(spent) });
  }
  flyTx.set(key, out);
  return out;
}

const flywheel = () => memo("flywheel", 30_000, async () => {
  const sup: any = await rpcRaw("getTokenSupply", [QED_MINT, { commitment: "confirmed" }]);
  const decimals = Number(sup.value.decimals);
  const start = QED_START * 10n ** BigInt(decimals);
  const supply = BigInt(sup.value.amount);
  const burned = start > supply ? start - supply : 0n;
  const acts: FlyAct[] = [];
  for (const w of FLY) {
    const sigs: any[] = await rpcRaw("getSignaturesForAddress", [w, { limit: 1000, commitment: "confirmed" }]);
    const ok = sigs.filter((s) => !s.err).map((s) => s.signature as string);
    const per = await pool(ok, 4, (sig) => flyParse(sig, w, decimals));
    acts.push(...per.flat());
  }
  acts.sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
  const solSpent = acts.filter((a) => a.kind === "buy").reduce((s, a) => s + BigInt(a.sol), 0n);
  const qedBought = acts.filter((a) => a.kind === "buy").reduce((s, a) => s + BigInt(a.qed), 0n);
  return { mint: QED_MINT, decimals, startSupply: String(start), supply: String(supply), burned: String(burned),
    burnedBps: start > 0n ? String((burned * 10000n) / start) : "0", wallets: FLY,
    solSpent: String(solSpent), qedBought: String(qedBought),
    buys: acts.filter((a) => a.kind === "buy").length, burns: acts.filter((a) => a.kind === "burn").length,
    log: acts.slice(0, 300) };
});

// ---- rpc proxy ----
const ALLOWED = new Set(["getLatestBlockhash", "sendTransaction", "simulateTransaction", "getSignatureStatuses", "getAccountInfo",
  "getMultipleAccounts", "getBalance", "getTokenAccountBalance", "getMinimumBalanceForRentExemption", "getFeeForMessage", "getBlockHeight"]);
async function rpcProxy(body: any): Promise<{ status: number; json: any }> {
  const items = Array.isArray(body) ? body : [body];
  if (!items.length || items.length > 20) return { status: 400, json: { error: "bad request" } };
  for (const it of items) if (!it || typeof it.method !== "string" || !ALLOWED.has(it.method)) return { status: 403, json: { error: "method not allowed" } };
  try {
    const res = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(25_000) });
    const text = clean(await res.text());
    return { status: res.status === 429 ? 429 : 200, json: JSON.parse(text) };
  } catch { return { status: 502, json: { error: "rpc unreachable" } }; }
}

// ---- server ----
// sliding 10 s windows per ip and bucket. the rpc proxy gets its own, tighter buckets (it spends rpc credits),
// sendTransaction / simulateTransaction tighter still. a global cap keeps one busy minute from draining the rpc plan.
const LIMITS: Record<string, number> = { read: Number(process.env.RL_READ || 40), rpc: Number(process.env.RL_RPC || 20),
  send: Number(process.env.RL_SEND || 4), global: Number(process.env.RL_GLOBAL || 600) };
const hits = new Map<string, number[]>();
setInterval(() => { const n = Date.now(); for (const [k, v] of hits) if (!v.some((t) => n - t < 10_000)) hits.delete(k); }, 30_000).unref();
const limited = (key: string, max: number) => { const n = Date.now(); const a = (hits.get(key) || []).filter((t) => n - t < 10_000); a.push(n); hits.set(key, a); return a.length > max; };
// IP_HEADER: a single-value header the edge overwrites (e.g. cf-connecting-ip on render); checked after deploy.
const IP_HEADER = (process.env.IP_HEADER || "").toLowerCase();
function clientIp(req: http.IncomingMessage): string {
  if (IP_HEADER) { const v = String(req.headers[IP_HEADER] || "").trim(); if (v) return v; }
  if (HOPS > 0) {
    const xff = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
    if (xff.length >= HOPS) return xff[xff.length - HOPS];
  }
  return req.socket.remoteAddress || "?";
}

function readBody(req: http.IncomingMessage, cap: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let n = 0; const ch: Buffer[] = [];
    req.on("data", (d: Buffer) => { n += d.length; if (n > cap) { reject(new HttpErr(413, "body too large")); req.destroy(); } else ch.push(d); });
    req.on("end", () => resolve(Buffer.concat(ch).toString("utf8")));
    req.on("error", () => reject(new HttpErr(400, "bad body")));
  });
}

http.createServer(async (req, res) => {
  const origin = req.headers.origin as string | undefined;
  const send = (status: number, obj: unknown) => {
    const h: Record<string, string> = { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" };
    if (origin && (ORIGINS.includes("*") || ORIGINS.includes(origin))) { h["access-control-allow-origin"] = ORIGINS.includes("*") ? "*" : origin; h["vary"] = "origin"; }
    res.writeHead(status, h); res.end(JSON.stringify(obj));
  };
  try {
    if (req.method === "OPTIONS") {
      const h: Record<string, string> = { "access-control-allow-methods": "GET,POST,OPTIONS", "access-control-allow-headers": "content-type, solana-client", "access-control-max-age": "600" };
      if (origin && (ORIGINS.includes("*") || ORIGINS.includes(origin))) h["access-control-allow-origin"] = ORIGINS.includes("*") ? "*" : origin;
      res.writeHead(204, h); return res.end();
    }
    const ip = clientIp(req);
    const path = (req.url || "/").split("?")[0].replace(/\/+$/, "") || "/";
    if (limited("g", LIMITS.global)) return send(429, { error: "busy, try again" });
    if (req.method === "POST" && path === "/rpc") {
      if (limited("rpc:" + ip, LIMITS.rpc)) return send(429, { error: "rate limited" });
      let body: any; try { body = JSON.parse(await readBody(req, 64 * 1024)); } catch (e) { if (e instanceof HttpErr) throw e; return send(400, { error: "bad json" }); }
      const items = Array.isArray(body) ? body : [body];
      const sends = items.filter((it: any) => it && (it.method === "sendTransaction" || it.method === "simulateTransaction")).length;
      for (let i = 0; i < sends; i++) if (limited("send:" + ip, LIMITS.send)) return send(429, { error: "rate limited" });
      const r = await rpcProxy(body); return send(r.status, r.json);
    }
    if (limited("read:" + ip, LIMITS.read)) return send(429, { error: "rate limited" });
    if (req.method !== "GET") return send(405, { error: "method not allowed" });
    if (path === "/health") return send(200, { ok: true, cluster: CLUSTER, program: PROGRAM_ID });
    if (path === "/coins") return send(200, await coinList());
    if (path === "/stats") return send(200, await stats());
    if (path === "/flywheel") return send(200, await flywheel());
    if (path === "/payouts") {
      const all = await payouts();
      const qs = new URLSearchParams((req.url || "").split("?")[1] || "");
      const curve = qs.get("curve"), limit = Math.min(Math.max(Number(qs.get("limit")) || 200, 1), 1000);
      const ps = curve ? all.payouts.filter((p) => p.curve === curve) : all.payouts;
      const rs = curve ? all.rounds.filter((r) => r.curve === curve) : all.rounds;
      return send(200, { keeper: all.keeper, totalPaid: curve ? String(ps.reduce((s, p) => s + BigInt(p.lamports), 0n)) : all.totalPaid,
        payoutCount: ps.length, rounds: rs.slice(0, limit), payouts: ps.slice(0, limit) });
    }
    let m = path.match(/^\/coin\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
    if (m) return send(200, await coinDetail(m[1]));
    m = path.match(/^\/coin\/([1-9A-HJ-NP-Za-km-z]{32,44})\/holders$/);
    if (m) return send(200, await holders(m[1]));
    return send(404, { error: "not found" });
  } catch (e: any) {
    if (e instanceof HttpErr) return send(e.status, { error: e.message });
    console.error("error:", clean(String(e?.message || e)));
    return send(500, { error: "internal error" });
  }
}).listen(PORT, () => console.log(`qed api on :${PORT} (${CLUSTER})`));
