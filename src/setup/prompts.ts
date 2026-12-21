import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

export interface Prompter {
  ask: (question: string, fallback?: string) => Promise<string>;
  askSecret: (question: string) => Promise<string>;
  confirm: (question: string, fallback: boolean) => Promise<boolean>;
  close: () => void;
}

export function parseYesNo(text: string, fallback: boolean): boolean | undefined {
  const t = text.trim().toLowerCase();
  if (t === "") return fallback;
  if (t === "y" || t === "yes") return true;
  if (t === "n" || t === "no") return false;
  return undefined;
}

/** A prompter on real streams; secret answers are read with the echo muted. */
export function createPrompter(input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Prompter {
  let muted = false;
  const sink = new Writable({
    write(chunk, _enc, done) {
      if (!muted) output.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input, output: sink, terminal: (input as { isTTY?: boolean }).isTTY === true });
  const lines: string[] = [];
  const waiting: ((line: string | undefined) => void)[] = [];
  let closed = false;
  rl.on("line", (line) => {
    const w = waiting.shift();
    if (w) w(line);
    else lines.push(line);
  });
  rl.on("close", () => {
    closed = true;
    for (const w of waiting.splice(0)) w(undefined);
  });
  const readLine = (): Promise<string> =>
    new Promise((resolve, reject) => {
      const queued = lines.shift();
      if (queued !== undefined) return resolve(queued);
      if (closed) return reject(new Error("input ended before all questions were answered"));
      waiting.push((line) =>
        line === undefined ? reject(new Error("input ended before all questions were answered")) : resolve(line),
      );
    });
  const ask = async (question: string, fallback?: string): Promise<string> => {
    const suffix = fallback ? ` [${fallback}]` : "";
    output.write(`${question}${suffix}: `);
    const answer = (await readLine()).trim();
    return answer === "" ? (fallback ?? "") : answer;
  };
  return {
    ask,
    askSecret: async (question) => {
      output.write(`${question} (input hidden): `);
      muted = true;
      try {
        return (await readLine()).trim();
      } finally {
        muted = false;
        output.write("\n");
      }
    },
    confirm: async (question, fallback) => {
      for (let i = 0; i < 3; i++) {
        const parsed = parseYesNo(await ask(`${question} (${fallback ? "Y/n" : "y/N"})`), fallback);
        if (parsed !== undefined) return parsed;
      }
      return fallback;
    },
    close: () => rl.close(),
  };
}
