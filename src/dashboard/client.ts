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
  setInterval(tick, 5000);
})();
`;
