import { findMentions, type Citations, type Mention } from "../agents/crew-chat.js";
import { prUrl } from "./data.js";
import { html, itemHref, runHref, type SafeHtml } from "./html.js";

type Piece = SafeHtml | string;

interface Ctx {
  citations: Citations;
  repo: string | null;
}

type Block =
  | { kind: "p"; lines: string[] }
  | { kind: "ul" | "ol"; items: string[] }
  | { kind: "code"; lang: string; lines: string[] };

const SAFE_TAIL = /^[\w\-./%?=&#+~@]*$/;

/** True for a link to the target repo on GitHub or to a path of the dashboard itself; every other URL is not linked. */
export function allowedHref(url: string, repo: string | null): boolean {
  if (url.startsWith("/")) return !url.startsWith("//") && SAFE_TAIL.test(url);
  if (repo === null) return false;
  const prefix = `https://github.com/${repo}/`;
  return url.startsWith(prefix) && SAFE_TAIL.test(url.slice(prefix.length));
}

function mentionLink(m: Mention, text: string, repo: string | null): Piece {
  if (m.kind === "run") return html`<a href="${runHref(m.id)}">${text}</a>`;
  if (m.kind === "item") return html`<a href="${itemHref(m.id)}">${text}</a>`;
  const url = prUrl(repo, Number(m.id));
  return url === null ? text : html`<a href="${url}" rel="noreferrer">${text}</a>`;
}

/** Text with the cited runs, items and PRs linked; everything else is escaped when it is put in a page. */
function linked(text: string, ctx: Ctx): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const m of findMentions(text, ctx.citations)) {
    pieces.push(text.slice(at, m.start), mentionLink(m, text.slice(m.start, m.end), ctx.repo));
    at = m.end;
  }
  pieces.push(text.slice(at));
  return pieces;
}

/** Inline code; one that is exactly a known run or item id links to its page (the prompt asks for ids in backticks). */
function codeSpan(code: string, ctx: Ctx): SafeHtml {
  if (ctx.citations.runs.includes(code)) return html`<a href="${runHref(code)}"><code>${code}</code></a>`;
  if (ctx.citations.items.includes(code)) return html`<a href="${itemHref(code)}"><code>${code}</code></a>`;
  return html`<code>${code}</code>`;
}

// a code span neither starts nor ends with a space, so a stray backtick is not paired with a later one
const INLINE = /`([^`\s](?:[^`\n]*[^`\s])?)`|\[([^\]\n]+)\]\(([^()\s]+)\)|\*\*([^*\n]+)\*\*/g;

function markdownLink(text: string, url: string, ctx: Ctx): Piece {
  return allowedHref(url, ctx.repo) ? html`<a href="${url}" rel="noreferrer">${text}</a>` : `${text} (${url})`;
}

/** One line of text: `code`, **bold**, allowed links and cited ids. */
function inline(text: string, ctx: Ctx): Piece[] {
  const pieces: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    pieces.push(...linked(text.slice(at, m.index), ctx));
    if (m[1] !== undefined) pieces.push(codeSpan(m[1], ctx));
    else if (m[2] !== undefined && m[3] !== undefined) pieces.push(markdownLink(m[2], m[3], ctx));
    else pieces.push(html`<strong>${linked(m[4] ?? "", ctx)}</strong>`);
    at = m.index + m[0].length;
  }
  pieces.push(...linked(text.slice(at), ctx));
  return pieces;
}

const FENCE = /^\s*```\s*([\w+-]*)\s*$/;
const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBERED = /^\s*\d+\.\s+(.*)$/;

const startsBlock = (line: string): boolean => FENCE.test(line) || BULLET.test(line) || NUMBERED.test(line);

function takeList(lines: readonly string[], from: number, pattern: RegExp): { items: string[]; next: number } {
  const items: string[] = [];
  let i = from;
  for (let m = pattern.exec(lines[i] ?? ""); m !== null; m = pattern.exec(lines[i] ?? "")) {
    items.push(m[1] ?? "");
    i++;
  }
  return { items, next: i };
}

function takeCode(lines: readonly string[], from: number): { block: Block; next: number } {
  const lang = (FENCE.exec(lines[from] ?? "")?.[1] ?? "").toLowerCase();
  const body: string[] = [];
  let i = from + 1;
  while (i < lines.length && !/^\s*```\s*$/.test(lines[i] ?? "")) body.push(lines[i++] ?? "");
  return { block: { kind: "code", lang, lines: body }, next: i + 1 };
}

function parseBlocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() === "") {
      i++;
    } else if (FENCE.test(line)) {
      const code = takeCode(lines, i);
      blocks.push(code.block);
      i = code.next;
    } else if (BULLET.test(line) || NUMBERED.test(line)) {
      const bullet = BULLET.test(line);
      const list = takeList(lines, i, bullet ? BULLET : NUMBERED);
      blocks.push({ kind: bullet ? "ul" : "ol", items: list.items });
      i = list.next;
    } else {
      const para: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim() !== "" && (para.length === 0 || !startsBlock(lines[i] ?? ""))) para.push(lines[i++] ?? "");
      blocks.push({ kind: "p", lines: para });
    }
  }
  return blocks;
}

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** True for a block tagged `diff` or `patch`, or whose lines read as a diff. */
export function looksLikeDiff(lang: string, lines: readonly string[]): boolean {
  if (lang === "diff" || lang === "patch") return true;
  if (lines.some((l) => HUNK.test(l))) return true;
  const plus = lines.filter((l) => l.startsWith("+")).length;
  const minus = lines.filter((l) => l.startsWith("-")).length;
  return plus > 0 && minus > 0 && (plus + minus) * 2 >= lines.filter((l) => l.trim() !== "").length;
}

/** Diff lines as the item page shows them: added lines tinted, removed lines tinted, numbered once a hunk header gives the start. */
export function diffLines(lines: readonly string[]): SafeHtml[] {
  let oldNo: number | null = null;
  let newNo: number | null = null;
  return lines.map((l) => {
    const hunk = HUNK.exec(l);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      return html`<span class="hunk">${l}</span>`;
    }
    const inHunk = oldNo !== null && newNo !== null;
    let cls = "";
    let no: number | null = null;
    if (l.startsWith("+") && (inHunk || !l.startsWith("+++"))) {
      cls = "add";
      no = newNo;
      if (newNo !== null) newNo++;
    } else if (l.startsWith("-") && (inHunk || !l.startsWith("---"))) {
      cls = "del";
      no = oldNo;
      if (oldNo !== null) oldNo++;
    } else if (oldNo !== null && newNo !== null && !l.startsWith("\\")) {
      no = newNo;
      oldNo++;
      newNo++;
    }
    return html`<span class="${cls}">${no === null ? "" : html`<span class="ln">${no}</span>`}${l}</span>`;
  });
}

function renderBlock(b: Block, ctx: Ctx): SafeHtml {
  if (b.kind === "p") return html`<p>${paragraph(b.lines, ctx)}</p>`;
  if (b.kind === "code") {
    if (looksLikeDiff(b.lang, b.lines)) return html`<pre class="diff">${diffLines(b.lines)}</pre>`;
    return html`<pre class="code"><code>${b.lines.join("\n")}</code></pre>`;
  }
  const items = b.items.map((t) => html`<li>${inline(t, ctx)}</li>`);
  return b.kind === "ul" ? html`<ul>${items}</ul>` : html`<ol>${items}</ol>`;
}

const paragraph = (lines: readonly string[], ctx: Ctx): Piece[] =>
  lines.flatMap((l, i) => (i === 0 ? inline(l, ctx) : [html`<br>`, ...inline(l, ctx)]));

/**
 * The answer as HTML from a small markdown subset (paragraphs, lists, **bold**, `code`, fenced and diff blocks,
 * links to the target repo and the dashboard). All text is escaped; the model's HTML never reaches the page.
 * Run ids, item ids and PR numbers the tools named are linked, outside code. A lone paragraph has no wrapper.
 */
export function answerHtml(answer: string, citations: Citations, repo: string | null): SafeHtml {
  const ctx: Ctx = { citations, repo };
  const blocks = parseBlocks(answer);
  const only = blocks.length === 1 ? blocks[0] : undefined;
  if (only?.kind === "p") return html`${paragraph(only.lines, ctx)}`;
  return html`${blocks.map((b) => renderBlock(b, ctx))}`;
}
