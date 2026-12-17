export const HEARTBEAT_MS = 30_000;

export interface HeartbeatTimers {
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
}

const realTimers: HeartbeatTimers = {
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
};

export function startHeartbeat(
  beat: () => void,
  intervalMs: number = HEARTBEAT_MS,
  timers: HeartbeatTimers = realTimers,
): () => void {
  const handle = timers.setInterval(beat, intervalMs);
  if (typeof handle === "object" && handle !== null && "unref" in handle) {
    (handle as { unref: () => void }).unref();
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    timers.clearInterval(handle);
  };
}
