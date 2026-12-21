/**
 * The shared page script. Polls the JSON API every 5 seconds: the live pill and sidebar status everywhere,
 * and where shown, the live numbers (tweened), the recent events feed (new rows only) and the Now stepper.
 */
export const SHELL_SCRIPT = `
(() => {
  const motion = matchMedia("(prefers-reduced-motion: no-preference)").matches;
  const pct = (v) => (v === null || v === undefined ? "n/a" : (v * 100).toFixed(1) + "%");
  const get = (o, path) => path.split(".").reduce((a, k) => (a === null || a === undefined ? a : a[k]), o);
  const short = (iso) => String(iso).replace("T", " ").replace(/\\.\\d+Z?$|Z$/, "");
  const shown = (el, v) => (el.dataset.f === "pct" ? pct(v) : v === null || v === undefined ? "–" : String(v));
  const tween = (el, from, to, text) => {
    const start = performance.now();
    const frame = (t) => {
      const k = Math.min(1, (t - start) / 400);
      const v = from + (to - from) * (1 - Math.pow(1 - k, 3));
      el.textContent = k < 1 ? (el.dataset.f === "pct" ? pct(v) : String(Math.round(v))) : text;
      if (k < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  };
  const fill = (src, data) => {
    for (const el of document.querySelectorAll('[data-src="' + src + '"]')) {
      const v = get(data, el.dataset.k);
      const missing = v === null || v === undefined;
      if (missing && el.classList.contains("skel")) continue;
      if (!missing) el.classList.remove("skel", "inline");
      const text = shown(el, v);
      if (el.textContent === text) continue;
      const before = el.dataset.v;
      el.dataset.v = typeof v === "number" ? String(v) : "";
      if (motion && typeof v === "number" && before) tween(el, Number(before), v, text);
      else el.textContent = text;
    }
  };
  const live = (now) => {
    for (const el of document.querySelectorAll("[data-live]")) {
      el.classList.toggle("on", now.alive);
      const label = el.querySelector("[data-live-text]");
      if (!label) continue;
      const idle = el.dataset.live === "short" || !now.lastEventUtc ? "Idle" : "Idle · last run " + short(now.lastEventUtc).slice(0, 16);
      label.textContent = now.alive ? "Crew running" : idle;
    }
  };
  const feed = (events) => {
    const list = document.getElementById("events");
    if (!list) return;
    const run = list.dataset.feedRun;
    const top = Number(list.dataset.top || "0");
    const fresh = events.filter((e) => e.id > top && (!run || e.runId === run));
    if (fresh.length === 0) return;
    list.dataset.top = String(fresh[0].id);
    for (const old of list.querySelectorAll(".empty")) old.remove();
    for (const e of fresh.reverse()) {
      const li = document.createElement("li");
      const t = document.createElement("time");
      t.dateTime = e.tsUtc;
      t.title = e.tsUtc;
      t.textContent = short(e.tsUtc).slice(11);
      const type = document.createElement("span");
      type.textContent = e.type + (e.step ? " · " + e.step : "");
      const item = document.createElement(e.itemId ? "a" : "span");
      item.className = "item";
      if (e.itemId) {
        item.href = "/items/" + encodeURIComponent(e.itemId);
        item.textContent = e.itemId;
      }
      li.append(t, type, item);
      list.prepend(li);
    }
    while (list.children.length > Number(list.dataset.max || "20")) list.lastElementChild.remove();
  };
  const steps = (cur) => {
    const box = document.getElementById("now-steps");
    if (!box) return;
    const rows = [...box.children];
    const name = cur && cur.step === "memory" ? "fixed" : cur ? cur.step : null;
    const at = rows.findIndex((li) => li.dataset.step === name);
    rows.forEach((li, i) => {
      const state = at < 0 || i > at ? "todo" : i < at ? "done" : "current";
      li.className = state;
      if (state === "current") li.setAttribute("aria-current", "step");
      else li.removeAttribute("aria-current");
      const sr = li.querySelector(".sr");
      if (sr) sr.textContent = " (" + (state === "todo" ? "not reached" : state) + ")";
    });
    const link = document.getElementById("now-item");
    if (link && cur) link.href = "/items/" + encodeURIComponent(cur.itemId);
  };
  const runNumbers = (d) => {
    const r = d.run;
    const share = (n) => (r.tried === 0 ? null : n / r.tried);
    return { run: r, firstTry: share(r.kept - r.keptAfterRepair), final: share(r.kept), prs: d.items.filter((i) => i.prNumber !== null).length };
  };
  const json = async (path) => (await fetch(path, { headers: { accept: "application/json" } })).json();
  async function tick() {
    try {
      const now = await json("/api/now");
      live(now);
      fill("now", now);
      feed(now.events);
      steps(now.current);
      if (document.querySelector('[data-src="overview"]')) fill("overview", await json("/api/overview" + location.search));
      const run = document.querySelector("[data-run]");
      if (run) fill("run", runNumbers(await json("/api/runs/" + encodeURIComponent(run.dataset.run))));
    } catch {
      for (const el of document.querySelectorAll("[data-live]")) el.classList.remove("on");
    }
  }
  const apply = document.querySelector("[data-range-apply]");
  if (apply) {
    apply.addEventListener("click", () => {
      const url = new URL(location.href);
      for (const [name, sel] of [["from", "[data-range-from]"], ["to", "[data-range-to]"]]) {
        const v = document.querySelector(sel).value;
        if (v) url.searchParams.set(name, v);
        else url.searchParams.delete(name);
      }
      location.assign(url);
    });
  }
  const pick = document.querySelector("[data-range-select]");
  if (pick) {
    pick.addEventListener("change", () => {
      if (pick.value === "custom") pick.closest(".range").setAttribute("data-custom", "");
      else location.assign(pick.value);
    });
  }
  const markAll = document.querySelector("[data-seen-all]");
  if (markAll) {
    markAll.addEventListener("click", async () => {
      markAll.disabled = true;
      try {
        const res = await fetch("/api/seen", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ all: true }) });
        if (res.ok) location.reload();
        else markAll.disabled = false;
      } catch {
        markAll.disabled = false;
      }
    });
  }
  setInterval(tick, 5000);
})();
`;

/**
 * Lists and panels. A search box filters its table as you type (rows carry their search text) and says how
 * many rows show; the main one keeps the query in the URL as ?q=, "/" focuses it and Escape clears it.
 * A sortable header toggles ascending and descending (within each section). A scroll panel fades at the
 * bottom while more is below.
 */
export const LIST_SCRIPT = `
(() => {
  const fade = (box) => {
    if (box.parentElement) box.parentElement.classList.toggle("more", box.scrollHeight - box.scrollTop - box.clientHeight > 1);
  };
  const filter = (input) => {
    const table = document.getElementById(input.dataset.searchFor);
    if (!table) return;
    const raw = input.value.trim();
    const q = raw.toLowerCase();
    let shown = 0;
    let total = 0;
    for (const body of table.tBodies) {
      const rows = [...body.querySelectorAll("tr[data-text]")];
      for (const row of rows) {
        row.hidden = !row.dataset.text.includes(q);
        total += 1;
        if (!row.hidden) shown += 1;
      }
      const label = body.querySelector("tr.section");
      if (label) label.hidden = rows.every((r) => r.hidden);
    }
    const none = table.querySelector("tbody.nomatch");
    if (none) {
      none.hidden = total === 0 || shown > 0;
      const say = none.querySelector("[data-q]");
      if (say) say.textContent = raw;
    }
    const count = document.querySelector('[data-count-for="' + table.id + '"]');
    if (count) count.textContent = shown + " of " + total;
    const box = table.closest(".pscroll");
    if (box) fade(box);
    if (!input.hasAttribute("data-main")) return;
    const url = new URL(location.href);
    if (raw === "") url.searchParams.delete("q");
    else url.searchParams.set("q", raw);
    history.replaceState(null, "", url);
  };
  const keyOf = (row, i) => (row.cells[i] ? row.cells[i].dataset.v || "" : "");
  const compare = (a, b) => {
    if (a === "" || b === "") return a === b ? 0 : a === "" ? 1 : -1;
    const x = Number(a);
    const y = Number(b);
    return Number.isFinite(x) && Number.isFinite(y) ? x - y : a.localeCompare(b);
  };
  const sort = (th) => {
    const table = th.closest("table");
    const i = th.cellIndex;
    const dir = th.getAttribute("aria-sort") === "ascending" ? "descending" : "ascending";
    for (const other of table.querySelectorAll("th[aria-sort]")) other.setAttribute("aria-sort", "none");
    th.setAttribute("aria-sort", dir);
    const sign = dir === "ascending" ? 1 : -1;
    for (const body of table.tBodies) {
      const rows = [...body.querySelectorAll("tr[data-text]")];
      rows.sort((a, b) => {
        const ka = keyOf(a, i);
        const kb = keyOf(b, i);
        return ka === "" || kb === "" ? compare(ka, kb) : sign * compare(ka, kb);
      });
      body.append(...rows);
    }
  };
  for (const input of document.querySelectorAll("input[data-search-for]")) {
    input.addEventListener("input", () => filter(input));
    input.addEventListener("keydown", (ev) => {
      if (ev.key !== "Escape" || input.value === "") return;
      ev.preventDefault();
      input.value = "";
      filter(input);
    });
    if (input.value !== "") filter(input);
  }
  for (const table of document.querySelectorAll("table[data-sortable]")) {
    const cells = [...table.querySelectorAll("tbody tr[data-text]")].flatMap((r) => [...r.cells]);
    for (const th of table.tHead ? table.tHead.rows[0].cells : []) {
      if (!cells.some((td) => td.cellIndex === th.cellIndex && td.hasAttribute("data-v"))) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "sorter";
      button.append(...th.childNodes);
      th.append(button);
      th.setAttribute("aria-sort", "none");
      button.addEventListener("click", () => sort(th));
    }
  }
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "/" || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const t = ev.target;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    const main = document.querySelector("input[data-main]");
    if (!main) return;
    ev.preventDefault();
    main.focus();
    main.select();
  });
  for (const box of document.querySelectorAll(".pscroll")) {
    box.addEventListener("scroll", () => fade(box), { passive: true });
    if (window.ResizeObserver) new ResizeObserver(() => fade(box)).observe(box);
    fade(box);
  }
})();
`;
