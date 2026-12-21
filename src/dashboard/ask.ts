import type { IncomingMessage } from "node:http";
import { findMentions, MAX_QUESTION_CHARS, MAX_HISTORY_TURNS, type Citations, type Mention } from "../agents/crew-chat.js";
import { prUrl } from "./data.js";
import { html, itemHref, runHref, type PageParts, type SafeHtml } from "./html.js";

export const ASK_PATH = "/api/ask";
export const MAX_ASK_BODY = 16 * 1024;

/** True when the Origin header is present and is the origin the Host header names (checked to be loopback). */
export function isOwnOrigin(origin: string | undefined, host: string | undefined): boolean {
  return origin !== undefined && host !== undefined && origin.toLowerCase() === `http://${host.toLowerCase()}`;
}

export const isJsonContentType = (type: string | undefined): boolean =>
  (type ?? "").split(";")[0]?.trim().toLowerCase() === "application/json";

/** The request body as text, or null when it is longer than `max` bytes. */
export function readBody(req: IncomingMessage, max: number): Promise<string | null> {
  if (Number(req.headers["content-length"]) > max) {
    req.resume();
    return Promise.resolve(null);
  }
  return new Promise((ok, fail) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= max) chunks.push(chunk);
    });
    req.on("end", () => ok(size > max ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", fail);
  });
}

function mentionLink(m: Mention, text: string, repo: string | null): SafeHtml | string {
  if (m.kind === "run") return html`<a href="${runHref(m.id)}">${text}</a>`;
  if (m.kind === "item") return html`<a href="${itemHref(m.id)}">${text}</a>`;
  const url = prUrl(repo, Number(m.id));
  return url === null ? text : html`<a href="${url}" rel="noreferrer">${text}</a>`;
}

/** The answer HTML-escaped, with the cited runs and items linked to their pages and PRs to GitHub when the repo is known. */
export function answerHtml(answer: string, citations: Citations, repo: string | null): SafeHtml {
  const pieces: (SafeHtml | string)[] = [];
  let at = 0;
  for (const m of findMentions(answer, citations)) {
    pieces.push(answer.slice(at, m.start), mentionLink(m, answer.slice(m.start, m.end), repo));
    at = m.end;
  }
  pieces.push(answer.slice(at));
  return html`${pieces}`;
}

/** Questions offered on the empty Ask page; a click puts one in the box. */
export const SUGGESTIONS: readonly string[] = [
  "What happened last night?",
  "Does the repair loop work?",
  "Which files fail most?",
  "Why was the last item rejected?",
];

/**
 * Sends questions to the ask API and shows the conversation; history lives in the page only.
 * Enter sends, Shift+Enter adds a line; a skeleton card stands in while the answer is on its way.
 */
const ASK_SCRIPT = `
(() => {
  const form = document.getElementById("ask-form");
  const box = document.getElementById("ask-q");
  const log = document.getElementById("ask-log");
  const send = document.getElementById("ask-send");
  const intro = document.getElementById("ask-empty");
  if (!form || !box || !log || !send) return;
  const history = [];
  const el = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const add = (node) => {
    log.append(node);
    node.scrollIntoView({ block: "end" });
    return node;
  };
  const cite = (row, href, text) => {
    const a = el("a", "chip", text);
    a.href = href;
    row.append(a);
    return a;
  };
  const citations = (answer, c) => {
    const row = el("div", "cites");
    for (const r of c.runs) cite(row, "/runs/" + encodeURIComponent(r), r);
    for (const i of c.items) cite(row, "/items/" + encodeURIComponent(i), i);
    for (const p of c.prs) {
      const pr = answer.querySelector('a[href$="/pull/' + p + '"]');
      if (pr) cite(row, pr.href, "PR #" + p).rel = "noreferrer";
      else row.append(el("span", "chip", "PR #" + p));
    }
    return row;
  };
  const skeleton = () => {
    const card = el("div", "card");
    card.setAttribute("aria-busy", "true");
    card.setAttribute("aria-label", "Looking it up");
    for (const w of ["w80", "w60", "w40"]) card.append(el("span", "skel " + w));
    return card;
  };
  for (const chip of document.querySelectorAll("[data-q]")) {
    chip.addEventListener("click", () => {
      box.value = chip.dataset.q;
      box.focus();
    });
  }
  box.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const question = box.value.trim();
    if (question === "" || send.disabled) return;
    if (intro) intro.hidden = true;
    add(el("p", "msg-you", question));
    const wait = add(skeleton());
    send.disabled = true;
    send.textContent = "Asking…";
    try {
      const res = await fetch("${ASK_PATH}", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ question, history: history.slice(-${MAX_HISTORY_TURNS}) }),
      });
      const data = await res.json();
      if (!res.ok) {
        add(el("p", "msg-error", data.error || "The request failed (" + res.status + ")."));
        return;
      }
      const card = el("div", "card");
      const answer = el("div", "answer");
      answer.innerHTML = data.answerHtml;
      card.append(answer, citations(answer, data.citations));
      if (data.error) card.append(el("p", "msg-error small", "Stopped early: " + data.error));
      const u = data.usage;
      const tools = data.toolCalls.length === 0 ? "nothing" : [...new Set(data.toolCalls.map((c) => c.name))].join(", ");
      card.append(el("p", "looked", "Looked at " + tools + " · " + u.inputTokens + " input + " + u.outputTokens + " output tokens · $" + u.costUsd.toFixed(4)));
      add(card);
      history.push({ role: "user", text: question }, { role: "assistant", text: data.answer });
      box.value = "";
    } catch {
      add(el("p", "msg-error", "The dashboard did not answer."));
    } finally {
      wait.remove();
      send.disabled = false;
      send.textContent = "Ask";
    }
  });
})();
`;

/** Why chat is off when the server was given no reason. */
export const CHAT_OFF = "chat is off";

/** The Ask page: the chat when it is on (with the model id), else a calm card saying why it is unavailable. */
export function askPage(model: string | null, prefill: string, unavailable: string = CHAT_OFF): PageParts {
  if (model === null) {
    const body = html`<div class="fit f-ask"><div class="ask"><section class="card stack"><h1>Ask the crew</h1><p><strong>Chat unavailable: ${unavailable}</strong></p>
<p class="muted">Chat is on unless the dashboard is started with <code>--no-chat</code>. It needs the AWS credentials of the Bedrock model in the environment.
It uses <code>models.chat</code> and <code>models.chatPrices</code> from the config file, else <code>models.agent</code> and <code>models.prices</code> (with the crew's defaults).</p></section></div></div>`;
    return { title: "Ask", active: "ask", crumbs: [{ label: "Ask the crew" }], body };
  }
  const body = html`<div class="fit f-ask"><div class="ask">
<div class="ask-scroll pscroll" tabindex="0" aria-label="Conversation">
<div id="ask-empty" class="ask-empty"><h1>Ask the crew</h1><p class="muted">Answers come only from the ledger, through read-only lookups.</p>
<div class="chips">${SUGGESTIONS.map((q) => html`<button type="button" class="suggest" data-q="${q}">${q}</button>`)}</div></div>
<div id="ask-log" class="ask-log" aria-live="polite"></div></div>
<form id="ask-form" class="composer"><label class="sr" for="ask-q">Question</label><textarea id="ask-q" rows="3" maxlength="${MAX_QUESTION_CHARS}" required placeholder="What happened on item …?">${prefill.slice(0, MAX_QUESTION_CHARS)}</textarea>
<div class="row"><span class="small muted">Enter to send · Shift+Enter for a new line</span><button type="submit" id="ask-send" class="btn primary">Ask</button></div></form>
<p class="foot-note">Model <span class="mono">${model}</span> · nothing is stored, reloading the page clears the conversation.</p></div></div>`;
  return { title: "Ask", active: "ask", crumbs: [{ label: "Ask the crew" }], body, script: ASK_SCRIPT };
}
