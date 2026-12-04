// qed keeper: every tick, for every qed coin, open (or resume) one payout round and pay the holders their share.
// it moves funds, so it does nothing unless KEEPER_ENABLED=1. DRY_RUN=1 plans every round and sends nothing.
// its own process on purpose: the public api never holds the admin key.
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import * as q from "../../client/src/qed.ts";
// web3.js comes through the client so there is one copy of it (instanceof checks in payround depend on that)
import { payRound, keeperHistory, Connection, Keypair, PublicKey, type Holder, type LedgerEntry } from "../../client/src/payround.ts";

// ---- config (optional .env next to package.json, real env wins) ----
const envFile = new URL("../.env", import.meta.url);
if (existsSync(envFile)) for (const l of readFileSync(envFile, "utf8").split(/\r?\n/)) {
  const m = l.match(/^\s*([A-Z_0-9]+)\s*=\s*(.*?)\s*$/);
  if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
}
const env = (k: string, d = "") => process.env[k] ?? d;
const ENABLED = env("KEEPER_ENABLED") === "1";
const DRY = env("DRY_RUN") === "1";
const RPC_URL = env("RPC_URL"), CLUSTER = env("CLUSTER", "devnet");
const INTERVAL = Number(env("INTERVAL_SEC", "3600")), TICK = Number(env("TICK_SEC", "600"));
const MIN_POT = BigInt(env("MIN_POT_LAMPORTS", "10000000")), MIN_PAYOUT = BigInt(env("MIN_PAYOUT_LAMPORTS", "5000"));
const BATCH = Number(env("BATCH", "6")), PRIO = Number(env("PRIORITY_MICROLAMPORTS", "0"));
const MIN_KEEPER = Number(env("MIN_KEEPER_LAMPORTS", "10000000"));
const STATE = resolve(env("STATE_DIR", "./state"));
const ONCE = env("ONCE") === "1";
const STOP_AFTER = Number(env("TEST_STOP_AFTER_TXS", "0")); // test hook: die after n payout txs (kill mid-round)

const clean = (s: string) => (RPC_URL ? s.split(RPC_URL).join("<rpc>") : s).replace(/api-key=[^\s"&]*/g, "api-key=***");
const log = (m: string) => console.log(`${new Date().toISOString()} ${clean(m)}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

if (!ENABLED && !DRY) {
  log("keeper is off (set KEEPER_ENABLED=1 to pay holders, or DRY_RUN=1 to plan without sending). no key loaded, nothing sent.");
  if (ONCE) process.exit(0);
  for (;;) { await sleep(TICK * 1000); log("keeper is off"); }
}

if (!RPC_URL || !env("PROGRAM_ID")) { log("RPC_URL and PROGRAM_ID are required"); process.exit(1); }
const PROGRAM = new PublicKey(env("PROGRAM_ID"));
function loadKey(): Keypair {
  const raw = env("KEEPER_KEYPAIR") || readFileSync(env("KEEPER_KEYPAIR_FILE") || join(homedir(), ".config", "qed", "deployer.json"), "utf8");
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw)));
}
const admin = loadKey();
const conn = new Connection(RPC_URL, "confirmed");

// ---- state: ledger (every tx the keeper signs), holder snapshots, a lock ----
mkdirSync(join(STATE, "snapshots"), { recursive: true });
const ledgerPath = join(STATE, `payouts-${CLUSTER}.json`);
const ledger: LedgerEntry[] = existsSync(ledgerPath) ? JSON.parse(readFileSync(ledgerPath, "utf8")) : [];
const writeAtomic = (p: string, s: string) => { writeFileSync(p + ".tmp", s); renameSync(p + ".tmp", p); };
const record = (e: LedgerEntry) => { ledger.push(e); writeAtomic(ledgerPath, JSON.stringify(ledger, null, 1) + "\n"); };
const snapshots = {
  get: (r: string): Holder[] | undefined => { const p = join(STATE, "snapshots", r + ".json"); return existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : undefined; },
  set: (r: string, h: Holder[]) => writeAtomic(join(STATE, "snapshots", r + ".json"), JSON.stringify(h)),
};
const lock = join(STATE, "keeper.lock");
if (existsSync(lock)) {
  const pid = Number(readFileSync(lock, "utf8"));
  let alive = false; try { process.kill(pid, 0); alive = pid !== process.pid; } catch { /* gone */ }
  if (alive) { log(`another keeper (pid ${pid}) holds ${lock}; exiting`); process.exit(1); }
}
writeFileSync(lock, String(process.pid));
const unlock = () => { try { if (readFileSync(lock, "utf8") === String(process.pid)) unlinkSync(lock); } catch { /* */ } };
process.on("exit", unlock);
for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { log(`${s}: stopping`); process.exit(0); });

let payTxs = 0;
async function tick() {
  const bal = await conn.getBalance(admin.publicKey, "confirmed");
  if (!DRY && bal < MIN_KEEPER) { log(`keeper wallet has ${bal} lamports (< ${MIN_KEEPER}); skipping this tick`); return; }
  const accs = await conn.getProgramAccounts(PROGRAM, { commitment: "confirmed",
    filters: [{ dataSize: q.CURVE_SIZE }, { memcmp: { offset: 72, bytes: admin.publicKey.toBase58() } }] });
  const history = await keeperHistory(conn, PROGRAM, admin.publicKey, Math.floor(Date.now() / 1000) - 2 * INTERVAL);
  const localStarts = new Map<string, { sig: string; time: number }>();
  for (const e of ledger) if (e.kind === "startRound" && e.status === "ok" && e.sig) {
    const t = Math.floor(Date.parse(e.at) / 1000), cur = localStarts.get(e.curve);
    if (!cur || t > cur.time) localStarts.set(e.curve, { sig: e.sig, time: t });
  }
  log(`tick: ${accs.length} coins, keeper ${admin.publicKey.toBase58()} has ${bal} lamports${DRY ? " (dry run)" : ""}`);
  for (const a of accs) {
    try {
      const r = await payRound(conn, PROGRAM, admin, a.pubkey, { intervalSec: INTERVAL, minPot: MIN_POT, minPayout: MIN_PAYOUT,
        batch: BATCH, priorityMicroLamports: PRIO, history, snapshots, record, log, dryRun: DRY, localStarts,
        testBadPayout: env("TEST_BAD_PAYOUT") === "1",
        onPayTx: () => { if (STOP_AFTER && ++payTxs >= STOP_AFTER) { log(`TEST_STOP_AFTER_TXS=${STOP_AFTER}: exiting mid-round`); process.exit(3); } } });
      if (r.round && (r.payouts || r.failed)) log(`${a.pubkey.toBase58()}: ${r.payouts} paid (${r.paid} lamports in ${r.txs} txs), ${r.failed} failed`);
    } catch (e: any) {
      log(`${a.pubkey.toBase58()}: round error: ${e?.message || e}`);
    }
  }
}

log(`qed keeper on ${CLUSTER}, program ${PROGRAM.toBase58()}, interval ${INTERVAL}s, tick ${TICK}s, min pot ${MIN_POT}, min payout ${MIN_PAYOUT}`);
for (;;) {
  const t0 = Date.now();
  try { await tick(); } catch (e: any) { log(`tick error: ${e?.message || e}`); }
  if (ONCE) break;
  await sleep(Math.max(5_000, TICK * 1000 - (Date.now() - t0)));
}
process.exit(0);
