import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import type { LastRun } from "./doctor.js";

interface RunRow {
  run_id: string;
  kind: string;
  started_utc: string;
  ended_utc: string | null;
}

export function readLastRun(path: string): LastRun | undefined {
  if (!existsSync(path)) return undefined;
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    const run = db
      .prepare("SELECT run_id, kind, started_utc, ended_utc FROM runs ORDER BY started_utc DESC LIMIT 1")
      .get() as RunRow | undefined;
    if (!run) return undefined;
    const ev = db
      .prepare("SELECT detail FROM events WHERE run_id = ? AND type = 'process_exited' ORDER BY id DESC LIMIT 1")
      .get(run.run_id) as { detail: string | null } | undefined;
    let exitCode: number | null = null;
    if (ev?.detail) {
      const code = (JSON.parse(ev.detail) as { code?: unknown }).code;
      if (typeof code === "number") exitCode = code;
    }
    return { runId: run.run_id, kind: run.kind, startedUtc: run.started_utc, endedUtc: run.ended_utc, exitCode };
  } finally {
    db.close();
  }
}
