// reads the lean source and the built program and writes src/proofs.json.
// the site never hardcodes the theorem count: it comes from here (and from ci later).
import { readFileSync, writeFileSync, statSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, "../../program/Qed/Launchpad.lean");
const so = join(here, "../../program/build/qed.so");
const lines = readFileSync(src, "utf8").split(/\r?\n/);

// plain words for each theorem, shown on the landing; the docs show the lean name + line too
const plain = {
  dev_fee_le_five: "the dev fee can never pass 5%",
  fee_split_exact: "the fee splits exactly: nothing lost, nothing made up",
  plat_fee_le_one: "the platform fee is 1%, never more",
  fees_le_amount: "fees never eat a whole trade",
  buy_preserves_k: "a buy never makes the curve cheaper for the next buyer",
  buy_never_takes_last: "a buy never takes the last token",
  sell_bounded_by_reserve: "a sell never pays out more sol than the curve holds",
  holder_cap_le_pot: "a holder is never paid more than their share",
  round_never_overpays: "a payout round never pays more than its pot",
  supply_stays_under_cap: "supply never passes 1b",
};

const theorems = [];
lines.forEach((l, i) => {
  const m = l.match(/^theorem\s+([A-Za-z0-9_']+)/);
  if (!m) return;
  // the doc comment right above: /-- ... -/
  let doc = "";
  for (let j = i - 1; j >= 0 && j >= i - 6; j--) {
    const d = lines[j].match(/\/--\s*(.*?)\s*-\/\s*$/);
    if (d) { doc = d[1]; break; }
  }
  theorems.push({ name: m[1], line: i + 1, doc, plain: plain[m[1]] ?? doc });
});

const code = lines.filter((l) => !l.trim().startsWith("--")).join("\n");
const sorry = (code.match(/\bsorry\b/g) ?? []).filter(() => true).length - (code.includes("0 `sorry`") ? 1 : 0);
const out = {
  theorems,
  count: theorems.length,
  sorry: Math.max(0, sorry),
  soBytes: existsSync(so) ? statSync(so).size : null,
  sourceLines: lines.length,
  generatedAt: new Date().toISOString(),
};
writeFileSync(join(here, "../src/proofs.json"), JSON.stringify(out, null, 2) + "\n");
console.log(`proofs.json: ${out.count} theorems, ${out.sorry} sorry, so ${out.soBytes} b`);
