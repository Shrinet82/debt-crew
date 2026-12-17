export function trimTrailingSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text.endsWith("/", end)) end -= 1;
  return text.slice(0, end);
}

const SPACE = /\s/;

export function collapseNewlines(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (!SPACE.test(ch)) {
      out += ch;
      i += 1;
      continue;
    }
    let j = i;
    while (j < text.length && SPACE.test(text.charAt(j))) j += 1;
    const run = text.slice(i, j);
    out += run.includes("\n") ? " " : run;
    i = j;
  }
  return out;
}

export function parsePsLine(line: string): { pid: number; args: string } | null {
  let i = 0;
  while (i < line.length && SPACE.test(line.charAt(i))) i += 1;
  const digitsStart = i;
  while (i < line.length && line.charAt(i) >= "0" && line.charAt(i) <= "9") i += 1;
  if (i === digitsStart) return null;
  const pidEnd = i;
  if (i >= line.length || !SPACE.test(line.charAt(i))) return null;
  while (i < line.length && SPACE.test(line.charAt(i))) i += 1;
  const args = line.slice(i);
  if (args.includes("\r") || args.includes("\u2028") || args.includes("\u2029")) return null;
  return { pid: Number(line.slice(digitsStart, pidEnd)), args };
}
