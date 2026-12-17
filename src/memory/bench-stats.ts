export interface ArmResult {
  kept: boolean;
  reason: string | null;
  tokens: number | null;
  seconds: number | null;
}

export interface BenchPair {
  itemId: string;
  withResult: ArmResult | null;
  withoutResult: ArmResult | null;
}

export type BenchVerdict = "not_testable" | "memory_helps" | "harm_signal" | "inconclusive";

export interface ExcludedPair {
  itemId: string;
  reason: string;
}

export interface Interval {
  low: number;
  high: number;
}

export interface BenchStats {
  verdict: BenchVerdict;
  n: number;
  b: number;
  c: number;
  effect: number | null;
  interval: Interval | null;
  pHelps: number | null;
  pHarms: number | null;
  keptRateWith: number | null;
  keptRateWithout: number | null;
  meanTokenDiff: number | null;
  meanSecondsDiff: number | null;
  excluded: ExcludedPair[];
}

export const EXCLUDING_REASONS: readonly string[] = [
  "CONFIG_ERROR",
  "WINDOW_END",
  "BUDGET_SPENT",
  "ITEM_STALE",
  "SONAR_TIMEOUT",
  "GITHUB_UNAVAILABLE",
  "CRASH_LOOP",
  "RULE_PAUSED",
];

export const MIN_PAIRS = 15;
export const MIN_DISCORDANT = 5;
export const MIN_EFFECT = 4;
export const ALPHA = 0.05;

const SCALE = 10n ** 18n;

/** P(X >= k) for X ~ Binomial(m, 0.5), from exact integer sums. */
export function binomialTailHalf(m: number, k: number): number {
  if (k <= 0) return 1;
  if (k > m) return 0;
  let coeff = 1n;
  let sum = 0n;
  for (let i = 0; i <= m; i++) {
    if (i >= k) sum += coeff;
    coeff = (coeff * BigInt(m - i)) / BigInt(i + 1);
  }
  return Number((sum * SCALE) / (1n << BigInt(m))) / Number(SCALE);
}

function logFactorials(n: number): number[] {
  const out = [0];
  for (let i = 1; i <= n; i++) out.push(out[i - 1]! + Math.log(i));
  return out;
}

/** P(X <= k) for X ~ Binomial(m, p). */
function binomialCdf(m: number, k: number, p: number): number {
  if (k >= m) return 1;
  if (p <= 0) return 1;
  if (p >= 1) return 0;
  const lf = logFactorials(m);
  let total = 0;
  for (let i = 0; i <= k; i++) {
    total += Math.exp(lf[m]! - lf[i]! - lf[m - i]! + i * Math.log(p) + (m - i) * Math.log(1 - p));
  }
  return Math.min(1, total);
}

function bisect(f: (p: number) => number, target: number, increasing: boolean): number {
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (f(mid) < target === increasing) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Exact (Clopper-Pearson) two-sided interval for k successes in m trials. */
export function clopperPearson(k: number, m: number, alpha = ALPHA): Interval {
  const half = alpha / 2;
  const low = k === 0 ? 0 : bisect((p) => 1 - binomialCdf(m, k - 1, p), half, true);
  const high = k === m ? 1 : bisect((p) => binomialCdf(m, k, p), half, false);
  return { low, high };
}

function mean(values: number[]): number | null {
  return values.length === 0 ? null : values.reduce((a, v) => a + v, 0) / values.length;
}

function exclusionOf(pair: BenchPair): string | null {
  if (pair.withResult === null || pair.withoutResult === null) return "MISSING_RUN";
  for (const r of [pair.withResult, pair.withoutResult]) {
    if (r.reason !== null && EXCLUDING_REASONS.includes(r.reason)) return r.reason;
  }
  return null;
}

export function verdictOf(
  n: number,
  b: number,
  c: number,
  effect: number | null,
  pHelps: number | null,
  pHarms: number | null,
): BenchVerdict {
  if (n < MIN_PAIRS || b + c < MIN_DISCORDANT) return "not_testable";
  if (effect !== null && pHelps !== null && effect >= MIN_EFFECT && pHelps < ALPHA) return "memory_helps";
  if (pHarms !== null && pHarms < ALPHA) return "harm_signal";
  return "inconclusive";
}

export function computeBenchStats(pairs: BenchPair[]): BenchStats {
  const excluded: ExcludedPair[] = [];
  const counted: { w: ArmResult; o: ArmResult }[] = [];
  for (const pair of pairs) {
    const why = exclusionOf(pair);
    if (why !== null) excluded.push({ itemId: pair.itemId, reason: why });
    else counted.push({ w: pair.withResult!, o: pair.withoutResult! });
  }
  const n = counted.length;
  const b = counted.filter((p) => p.w.kept && !p.o.kept).length;
  const c = counted.filter((p) => !p.w.kept && p.o.kept).length;
  const effect = n === 0 ? null : ((b - c) / n) * 100;
  const d = b + c;
  const pHelps = n === 0 ? null : binomialTailHalf(d, b);
  const pHarms = n === 0 ? null : binomialTailHalf(d, c);
  let interval: Interval | null = null;
  if (n > 0 && d > 0) {
    const share = clopperPearson(b, d);
    const toEffect = (s: number): number => ((2 * s - 1) * d * 100) / n;
    interval = { low: toEffect(share.low), high: toEffect(share.high) };
  }
  const both = (pick: (r: ArmResult) => number | null): number | null =>
    mean(
      counted.flatMap((p) => {
        const w = pick(p.w);
        const o = pick(p.o);
        return w === null || o === null ? [] : [w - o];
      }),
    );
  return {
    verdict: verdictOf(n, b, c, effect, pHelps, pHarms),
    n,
    b,
    c,
    effect,
    interval,
    pHelps,
    pHarms,
    keptRateWith: n === 0 ? null : counted.filter((p) => p.w.kept).length / n,
    keptRateWithout: n === 0 ? null : counted.filter((p) => p.o.kept).length / n,
    meanTokenDiff: both((r) => r.tokens),
    meanSecondsDiff: both((r) => r.seconds),
    excluded,
  };
}
