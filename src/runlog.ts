import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { redact } from "./clients/http.js";
import { listEvents, type Ledger } from "./ledger/db.js";

const IST_OFFSET_MS = 5.5 * 3_600_000;

export function toIst(tsUtc: string): string {
  const ms = Date.parse(tsUtc);
  if (Number.isNaN(ms)) return tsUtc;
  return `${new Date(ms + IST_OFFSET_MS).toISOString().replace("Z", "")}+05:30`;
}

const KIND_LINES: ReadonlyArray<readonly [string, string]> = [
  ["night-", "untouched qualifying run"],
  ["test-", "test run"],
  ["chaos-", "declared chaos run"],
  ["demo-", "demo run"],
  ["improve-", "self-improvement cycle"],
];

export function readmeLine(runId: string): string {
  const hit = KIND_LINES.find(([prefix]) => runId.startsWith(prefix));
  return hit ? hit[1] : "run";
}

export function exportRun(ledger: Ledger, runId: string, dir: string, secrets: readonly string[]): void {
  mkdirSync(dir, { recursive: true });
  const lines = listEvents(ledger, runId).map((e) =>
    redact(
      JSON.stringify({
        ts_utc: e.tsUtc,
        ts_ist: toIst(e.tsUtc),
        run_id: e.runId,
        type: e.type,
        item_id: e.itemId,
        attempt: e.attempt,
        step: e.step,
        detail: e.detail,
      }),
      secrets,
    ),
  );
  writeFileSync(join(dir, "events.jsonl"), lines.length > 0 ? `${lines.join("\n")}\n` : "");
  writeFileSync(join(dir, "README.md"), `${readmeLine(runId)}\n`);
}
