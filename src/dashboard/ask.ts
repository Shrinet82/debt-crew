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

/** Sends questions to the ask API and shows the conversation; history lives in the page only. */
const ASK_SCRIPT = `
(() => {
  const form = document.getElementById("ask-form");
  const box = document.getElementById("ask-q");
  const log = document.getElementById("ask-log");
  const status = document.getElementById("ask-status");
  const send = document.getElementById("ask-send");
  if (!form || !box || !log || !status || !send) return;
  const history = [];
  const turn = (cls, build) => {
    const div = document.createElement("div");
    div.className = "turn " + cls;
    build(div);
    log.append(div);
    div.scrollIntoView({ block: "end" });
  };
  const line = (parent, cls, text) => {
    const p = document.createElement("p");
    p.className = cls;
    p.textContent = text;
    parent.append(p);
  };
  const call = (c) => c.name + "(" + (Object.keys(c.input).length === 0 ? "" : JSON.stringify(c.input)) + ")";
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const question = box.value.trim();
    if (question === "" || send.disabled) return;
    turn("you", (d) => line(d, "question", question));
    send.disabled = true;
    status.textContent = "Looking it up…";
    try {
      const res = await fetch("${ASK_PATH}", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ question, history: history.slice(-${MAX_HISTORY_TURNS}) }),
      });
      const data = await res.json();
      if (!res.ok) {
        turn("error", (d) => line(d, "", data.error || "The request failed (" + res.status + ")."));
        return;
      }
      turn("crew", (d) => {
        const answer = document.createElement("div");
        answer.className = "answer";
        answer.innerHTML = data.answerHtml;
        d.append(answer);
        line(d, "muted small", "Looked at: " + (data.toolCalls.length === 0 ? "nothing" : data.toolCalls.map(call).join(", ")));
        const u = data.usage;
        line(d, "muted small", u.inputTokens + " input + " + u.outputTokens + " output tokens, $" + u.costUsd.toFixed(4));
      });
      history.push({ role: "user", text: question }, { role: "assistant", text: data.answer });
      box.value = "";
    } catch {
      turn("error", (d) => line(d, "", "The dashboard did not answer."));
    } finally {
      send.disabled = false;
      status.textContent = "";
    }
  });
})();
`;

/** The Ask page: the chat when it is on (with the model id), else how to turn it on. */
export function askPage(model: string | null, prefill: string): PageParts {
  if (model === null) {
    const body = html`<h1>Ask the crew</h1><p>Chat is off. Start the dashboard with <code>npm run dashboard -- --chat</code> to turn it on.
It needs the AWS credentials of the Bedrock model in the environment. It uses <code>models.chat</code> and <code>models.chatPrices</code> from the config file,
else <code>models.agent</code> and <code>models.prices</code> (with the crew's defaults).</p>`;
    return { title: "Ask", active: "ask", body };
  }
  const body = html`<h1>Ask the crew</h1>
<p class="muted">Answers come from the ledger only, through read-only lookups by ${model}. Nothing is stored: reloading the page clears the conversation.</p>
<div id="ask-log" class="chat"></div>
<form id="ask-form"><textarea id="ask-q" rows="3" maxlength="${MAX_QUESTION_CHARS}" required placeholder="What happened on item …?">${prefill.slice(0, MAX_QUESTION_CHARS)}</textarea>
<p><button type="submit" id="ask-send">Ask</button> <span id="ask-status" class="muted"></span></p></form>`;
  return { title: "Ask", active: "ask", body, script: ASK_SCRIPT };
}
