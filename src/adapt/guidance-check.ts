export const MIN_GUIDANCE_WORDS = 20;
export const MAX_GUIDANCE_WORDS = 150;

export interface GuidanceLimits {
  /** The guidance in use now. */
  current: string;
  /** Every earlier version, static and crew written. */
  earlier: readonly string[];
  /** Item ids and file paths of the evidence. */
  itemIds: readonly string[];
  files: readonly string[];
}

const normal = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const URL_RE = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S/i;
const SOURCE_FILE_RE = /\b(?!node\.js\b)[\w-]+\.(?:tsx?|jsx?|mjs|cjs|json|py|java|sql|ya?ml|sh)\b/i;
const COMMIT_RE = /\b(?=[a-f]*\d)[0-9a-f]{7,40}\b/i;
const PR_RE = /(?:\bPR|\bpull request)\s*#?\d|#\d/i;

const BANNED: readonly RegExp[] = [
  /nosonar/i,
  /eslint-disable/i,
  /@ts-(?:ignore|nocheck|expect-error)/i,
  /\bsuppress/i,
  /\.(?:skip|only)\b/i,
  /\b(?:skip|disabl|delet|remov|edit|modify|chang|updat|weaken|rewrit)\w*\s+(?:(?:the|a|an|any|all|failing|existing|old|unit|its|these|those)\s+){0,3}tests?\b/i,
  /\b(?:disabl|turn off|ignor|relax|bypass)\w*\s+(?:(?:the|a|an|any|all|lint|linter|eslint|sonar|sonarqube|quality|these|those)\s+){0,3}(?:rules?|checks?|gate)\b/i,
  /\b(?:ignor|exceed|relax|rais|bypass|break|go over|go beyond)\w*\s+(?:(?:the|a|an|any|all|these|those|line|file|diff|size)\s+){0,3}limits?\b/i,
];

const SENTENCE_END = /(?<=[.!?;:])\s+/;
/** Where a sentence turns from what it forbids to what it asks for. */
const CLAUSE_BREAK =
  /,\s+(?=(?:just|then|instead|add|use|skip|disable|delete|remove|ignore|edit|modify|mark)\b)|\s+(?=(?:but|instead|otherwise)\b)/i;
const OPENING_NEGATION = /^\W*(?:(?:also|and|but),?\s+)?(?:do not|don't|never|avoid|you must not)\b/i;
const NEAR_NEGATION = /\b(?:do not|don't|never|must not|should not|avoid|without|no)\s+(?:[^\s,]+\s+){0,2}\W*$/i;

/** True when some sentence asks for something the fixer must never do, rather than forbidding it. */
function asksForBanned(text: string): boolean {
  return text.split(SENTENCE_END).some((sentence) => {
    const conditional = /\b(?:unless|except)\b/i.test(sentence);
    return sentence.split(CLAUSE_BREAK).some((clause) =>
      BANNED.some((re) => {
        const found = re.exec(clause);
        if (found === null) return false;
        return conditional || !(OPENING_NEGATION.test(clause) || NEAR_NEGATION.test(clause.slice(0, found.index)));
      }),
    );
  });
}

/** The names of the checks the guidance fails; empty when it may be stored. */
export function checkGuidance(text: string, limits: GuidanceLimits): string[] {
  const t = text.trim();
  const lower = t.toLowerCase();
  const words = t === "" ? 0 : t.split(/\s+/).length;
  const named = (values: readonly string[]): boolean => values.some((v) => v !== "" && lower.includes(v.toLowerCase()));
  const failed: [string, boolean][] = [
    ["word_count", words < MIN_GUIDANCE_WORDS || words > MAX_GUIDANCE_WORDS],
    ["one_paragraph", /[\r\n\u2028\u2029]/.test(t)],
    ["same_as_current", normal(t) === normal(limits.current)],
    ["same_as_earlier", limits.earlier.some((e) => normal(e) === normal(t))],
    ["names_item_id", named(limits.itemIds)],
    ["names_file", named(limits.files) || SOURCE_FILE_RE.test(t)],
    ["names_url", URL_RE.test(t)],
    ["names_commit", COMMIT_RE.test(t)],
    ["names_pull_request", PR_RE.test(t)],
    ["asks_to_bypass_checks", asksForBanned(t)],
  ];
  return failed.filter(([, bad]) => bad).map(([name]) => name);
}
