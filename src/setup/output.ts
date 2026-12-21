export type Status = "ok" | "warn" | "fail";

export interface OutputOptions {
  write: (text: string) => void;
  isTTY: boolean;
  env: Record<string, string | undefined>;
}

export interface Output {
  readonly color: boolean;
  header: (step: number, total: number, title: string) => void;
  line: (status: Status, message: string, hint?: string) => void;
  text: (message: string) => void;
  checking: (message: string) => void;
}

const MARKS: Record<Status, string> = { ok: "✓", warn: "!", fail: "✗" };
const CODES: Record<Status, string> = { ok: "32", warn: "33", fail: "31" };

export function colorEnabled(isTTY: boolean, env: Record<string, string | undefined>): boolean {
  return isTTY && !env.NO_COLOR;
}

export function mark(status: Status, color: boolean): string {
  return color ? `\u001b[${CODES[status]}m${MARKS[status]}\u001b[0m` : MARKS[status];
}

export function createOutput(options: OutputOptions): Output {
  const color = colorEnabled(options.isTTY, options.env);
  let pending = false;
  const clearPending = (): void => {
    if (!pending) return;
    options.write("\r\u001b[2K");
    pending = false;
  };
  return {
    color,
    header: (step, total, title) => {
      clearPending();
      options.write(`\n[${step}/${total}] ${title}\n`);
    },
    line: (status, message, hint) => {
      clearPending();
      options.write(`  ${mark(status, color)} ${message}\n`);
      if (hint && status !== "ok") options.write(`      fix: ${hint}\n`);
    },
    text: (message) => {
      clearPending();
      options.write(`${message}\n`);
    },
    checking: (message) => {
      if (!options.isTTY) return;
      options.write(`\r\u001b[2K  ... ${message}`);
      pending = true;
    },
  };
}
