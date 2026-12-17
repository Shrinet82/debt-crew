const isUpper = (c: string): boolean => c >= "A" && c <= "Z";
const isLower = (c: string): boolean => c >= "a" && c <= "z";
const isDigit = (c: string): boolean => c >= "0" && c <= "9";
const SEPARATORS = "_-./";

/** Splits identifiers into words at case changes and at `_ - . /`. Runs in linear time. */
export function splitIdentifiers(text: string): string {
  const out: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (SEPARATORS.includes(c)) {
      out.push(" ");
      continue;
    }
    if (i > 0) {
      const prev = text.charAt(i - 1);
      const next = i + 1 < text.length ? text.charAt(i + 1) : "";
      const lowerToUpper = isUpper(c) && (isLower(prev) || isDigit(prev));
      const capsToWord = isUpper(c) && isUpper(prev) && isLower(next);
      if (lowerToUpper || capsToWord) out.push(" ");
    }
    out.push(c);
  }
  return out.join("");
}
