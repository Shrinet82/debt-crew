export const DEFAULT_HINT = "baseline";

/** Named texts of the regex hint at the end of the fixer prompt's Task section. */
export const HINTS = {
  baseline:
    "For regex findings such as S8786, a fix usually means removing the ambiguity: anchor the pattern, use a possessive-style rewrite with lookahead, bound the repetition, or split into simple string checks.",
  v2: "For regex findings such as S8786, remove the ambiguity without changing what the pattern matches. Do not use the `(?=(…))\\1` lookahead-with-backreference trick to emulate atomic groups: SonarQube still flags it. Instead make alternatives mutually exclusive, remove nested or overlapping quantifiers, anchor the pattern, bound repetition with `{0,N}`, or replace the regex with plain string operations. Keep exactly the same matched language. Afterwards check that every regex literal still closes with `/` and every group is balanced.",
} as const;

export type HintName = keyof typeof HINTS;

export const HINT_NAMES: readonly string[] = Object.keys(HINTS);

export function isHintName(name: unknown): name is HintName {
  return typeof name === "string" && Object.prototype.hasOwnProperty.call(HINTS, name);
}

const CREW_NAME = /^crew-([1-9]\d*)$/;

/** The number of a crew-written hint name `crew-<n>`, or null. Its text lives in the ledger. */
export function crewNumber(name: unknown): number | null {
  const found = typeof name === "string" ? CREW_NAME.exec(name) : null;
  return found ? Number(found[1]) : null;
}

/** The text of a named hint; an unknown name reads as the baseline. */
export function hintText(name: string | undefined): string {
  return isHintName(name) ? HINTS[name] : HINTS[DEFAULT_HINT];
}
