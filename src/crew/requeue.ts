import {
  createRun,
  getItem,
  insertItem,
  itemExists,
  listRetryable,
  recordEvent,
  type Ledger,
  type RejectedLiveItem,
} from "../ledger/db.js";

export interface RequeueOptions {
  limit?: number;
  dryRun?: boolean;
}

export interface RequeuedItem {
  from: string;
  to: string;
  ruleKey: string;
  file: string;
  previousReason: string | null;
}

export interface RequeueResult {
  runId: string | null;
  items: RequeuedItem[];
}

/** The id of the first retry of the item's root original that is still free: `<root>-r1`, `<root>-r2`, ... */
export function retryId(ledger: Ledger, fromId: string, taken: ReadonlySet<string> = new Set()): string {
  let root = fromId;
  for (let hops = 0; hops < 100; hops++) {
    const parent = getItem(ledger, root)?.retryOf;
    if (parent === null || parent === undefined) break;
    root = parent;
  }
  for (let n = 1; ; n++) {
    const id = `${root}-r${n}`;
    if (!itemExists(ledger, id) && !taken.has(id)) return id;
  }
}

export function requeueRunId(ledger: Ledger): string {
  return `requeue-${ledger.now().replace(/\D/g, "")}`;
}

function plan(ledger: Ledger, candidates: readonly RejectedLiveItem[]): (RequeuedItem & { source: RejectedLiveItem })[] {
  const taken = new Set<string>();
  return candidates.map((source) => {
    const to = retryId(ledger, source.id, taken);
    taken.add(to);
    return { from: source.id, to, ruleKey: source.ruleKey, file: source.file, previousReason: source.previousReason, source };
  });
}

/**
 * Queues a fresh first-try retry for every live item the crew rejected that has no retry yet.
 * Old items, steps and outcomes are left as they are. A dry run lists the retries and writes nothing.
 */
export function requeueRejected(ledger: Ledger, opts: RequeueOptions = {}): RequeueResult {
  const all = listRetryable(ledger);
  const chosen = opts.limit === undefined ? all : all.slice(0, Math.max(0, opts.limit));
  const planned = plan(ledger, chosen);
  const items = planned.map((p) => ({ from: p.from, to: p.to, ruleKey: p.ruleKey, file: p.file, previousReason: p.previousReason }));
  if (opts.dryRun === true || planned.length === 0) return { runId: null, items };
  const runId = requeueRunId(ledger);
  ledger.db.transaction(() => {
    createRun(ledger, runId, "test");
    for (const p of planned) {
      insertItem(ledger, {
        id: p.to,
        runId,
        ruleKey: p.source.ruleKey,
        file: p.source.file,
        issueKeys: p.source.issueKeys,
        baseSha: null,
        severity: p.source.severity,
        retryOf: p.from,
      });
      recordEvent(ledger, {
        runId,
        type: "requeued",
        itemId: p.to,
        detail: { from: p.from, to: p.to, previousReason: p.previousReason },
      });
    }
  })();
  return { runId, items };
}
