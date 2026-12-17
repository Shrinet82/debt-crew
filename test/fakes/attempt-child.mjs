// Child entry for resume tests. Plain ESM, loads the compiled build from DEBT_CREW_DIST.
import { appendFileSync } from "node:fs";
import process from "node:process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const dist = process.env.DEBT_CREW_DIST;
const dir = process.env.DEBT_CREW_FAKE_DIR;
const ledgerPath = process.env.DEBT_CREW_LEDGER;
const failAt = process.env.DEBT_CREW_FAIL_AT || null;
const load = (rel) => import(pathToFileURL(join(dist, rel)).href);

const { openLedger, createRun, insertItem } = await load("ledger/db.js");
const { ATTEMPT_STEPS, runAttempt } = await load("crew/attempt.js");

const ledger = openLedger(ledgerPath);
createRun(ledger, "run-1", "test");
insertItem(ledger, { id: "item-1", runId: "run-1", ruleKey: "rule", file: "a.ts" });

const deps = {};
for (const step of ATTEMPT_STEPS) {
  deps[step] = (ctx) => {
    appendFileSync(join(dir, `${step}.log`), `${ctx.itemId}:${ctx.attempt}\n`);
    if (step === "verdict") {
      return failAt
        ? { result: { verdict: "rejected", reason_code: `${failAt}_failed` } }
        : { result: { verdict: "kept", reason_code: "ok" } };
    }
    return { result: { ok: failAt !== step } };
  };
}

await runAttempt(ledger, deps, { itemId: "item-1", attempt: 1 });
ledger.db.close();
