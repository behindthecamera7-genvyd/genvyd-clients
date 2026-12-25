/* The Workhouse. Plain JS, no build step. All text from people goes in as text nodes, never HTML. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const app = $("#app");
  let S = { rev: 0, docs: [], comments: [], votes: [], log: [], members: [], me: null };
  const drafts = new Map(); // unsent comments survive a refresh of the page contents
  const STAGES = ["Idea", "Script", "Art", "Clips", "Edit", "Done"];
  const TYPES = { concept: "Concept art", character: "Character", set: "Place or set", shot: "Shot still", clip: "Clip", episode: "Finished episode", audio: "Sound or music", other: "Other" };
  const COLORS = [["#ff8a00", "#1f1235"], ["#2447e0", "#ffffff"], ["#ff3d8b", "#1f1235"], ["#7c3aed", "#ffffff"], ["#00b8a9", "#1f1235"], ["#ffd21f", "#1f1235"]];
  const ls = { get: (k) => { try { return localStorage.getItem("wh-" + k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem("wh-" + k, v); } catch { /* private mode */ } } };

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "class") el.className = v;
      else if (k === "css") for (const [a, b] of Object.entries(v)) el.style.setProperty(a, b);
      else if (k === "value") el.value = v;
      else if (k === "checked") el.checked = !!v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    el.append(...kids.flat(5).filter((x) => x != null && x !== false && x !== ""));
    return el;
  }
  const btn = (text, onclick, cls = "", props = {}) => h("button", { type: "button", class: "btn " + cls, onclick, ...props }, text);
  const field = (label, el) => h("label", { class: "f" }, label, el);
  let toastT;
  function toast(t) { const el = $("#toast"); const d = document.querySelector("dialog[open]"); (d || document.body).append(el); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; document.body.append(el); }, 3400); }
  const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { toast(e.message || "That did not work."); } };

  async function api(path, body) {
    let r;
    try {
      r = await fetch("/api/work/" + path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    } catch { throw new Error("No connection. Check your internet and try again."); }
    if (r.redirected || !(r.headers.get("content-type") || "").includes("json")) throw Object.assign(new Error("Your login ran out. Reload the page to sign in again."), { login: true });
    const d = await r.json();
    if (!r.ok) throw Object.assign(new Error(d.error || "That did not work."), { status: r.status, data: d });
    return d;
  }

  // ---- looking things up --------------------------------------------------
  const by = (kind) => S.docs.filter((d) => d.kind === kind);
  const doc = (id) => S.docs.find((d) => d.id === id);
  const title = (d) => (d && (d.data.title || d.data.name || d.data.text || d.data.what)) || "Untitled";
  const name = (email) => S.members.find((m) => m.email === email)?.name || email.split("@")[0];
  const colorOf = (email) => ["#2447e0", "#d3146a", "#7c3aed", "#00796f"][Math.max(0, S.members.findIndex((m) => m.email === email)) % 4];
  const face = (email, cls = "") => h("span", { class: "face " + cls, css: { "--c": colorOf(email) }, title: name(email) }, name(email).slice(0, 1).toUpperCase());
  const showCss = (id) => { const i = by("show").findIndex((s) => s.id === id); const c = COLORS[i < 0 ? 3 : i % COLORS.length]; return { "--c": c[0], "--ci": c[1] }; };
  const showTag = (id) => doc(id) && h("span", { class: "tag", css: showCss(id) }, title(doc(id)));
  const comments = (id) => S.comments.filter((c) => c.doc_id === id);
  const votes = (id) => S.votes.filter((v) => v.doc_id === id);
  const isImg = (f) => /^image\//.test(f.data.mime || ""), isVid = (f) => /^video\//.test(f.data.mime || ""), isAud = (f) => /^audio\//.test(f.data.mime || "");
  const src = (f) => `/api/work/media/${f.id}`;
  const thumb = (f) => (f.data.thumb ? src(f) + "?thumb=1" : isImg(f) ? src(f) : null);
  const files = (fn) => by("file").filter(fn).sort((a, b) => b.created_at - a.created_at);
  const shots = (ep) => by("shot").filter((s) => s.episode_id === ep && !s.data.aside).sort((a, b) => (a.data.ord || 0) - (b.data.ord || 0));
  const size = (n) => (n > 1e9 ? (n / 1e9).toFixed(1) + " GB" : n > 1e6 ? Math.round(n / 1e6) + " MB" : Math.max(1, Math.round((n || 0) / 1e3)) + " KB");
  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
  function ago(t) {
    const m = (Date.now() - t) / 60000;
    if (m < 1) return "just now"; if (m < 60) return `${Math.floor(m)} min ago`; if (m < 1440) return `${Math.floor(m / 60)} hr ago`;
    return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  const dateText = (d) => { const [y, m, x] = d.split("-").map(Number); return new Date(y, m - 1, x).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }); };

  // ---- syncing ------------------------------------------------------------
  let busy = false;
  async function sync(force) {
    if (busy && !force) return;
    busy = true;
    // Send anything half typed before the page is redrawn, so a redraw never shows old words.
    if (force) await flush();
    try {
      const d = await api(`state?rev=${force ? 0 : S.rev}&at=${encodeURIComponent(location.hash.slice(1) || "home")}`);
      const first = !S.me;
      S = d.same ? { ...S, ...d } : d;
      head();
      if (!d.same) { if (first || force || !typing()) draw(); else stale = true; }
    } finally { busy = false; }
  }
  let stale = false, dragging = false;
  const typing = () => { const a = document.activeElement; return dragging || !!document.querySelector("dialog[open]") || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) || [...document.querySelectorAll("video,audio")].some((v) => !v.paused); };
  const refresh = () => sync(true);
  const act = (fn) => guard(async (...a) => { const r = await fn(...a); await refresh(); return r; });
  document.addEventListener("focusout", () => setTimeout(() => { if (stale && !typing() && !saves.size) draw(); }, 400));

  /** Autosave one field. Sends what it looked like before, so a clash with the other person is caught. */
  const saves = new Map();
  function auto(d, key, el, note) {
    let base = d.data[key] ?? "";
    let t;
    const id = d.id + key;
    let running = null; // one save at a time per box, so a clash is only asked about once
    const push = () => { clearTimeout(t); return running || (running = once().finally(() => { running = null; })); };
    const once = async () => {
      const val = el.type === "number" ? (el.value === "" ? null : Number(el.value)) : el.value;
      if (val === base) { saves.delete(id); return; }
      if (note) note.textContent = "Saving...";
      const sent = val;
      try {
        await api("doc/" + d.id, { set: { [key]: sent }, base: { [key]: base } });
        base = sent; d.data[key] = sent;
        if (el.value === String(sent ?? "")) saves.delete(id); else setTimeout(queue, 0);
        if (note) note.textContent = "Saved";
      } catch (e) {
        if (e.status === 409) { await clash(d, key, el, sent, e.data, (v) => { base = v; d.data[key] = v; }); saves.delete(id); if (note) note.textContent = "Saved"; }
        else { if (note) note.textContent = "Not saved yet: " + e.message; t = setTimeout(push, 6000); }
      }
    };
    const queue = () => { clearTimeout(t); saves.set(id, push); if (note) note.textContent = "Typing..."; t = setTimeout(push, 1200); };
    el.addEventListener("input", queue);
    el.addEventListener("change", push);
    return el;
  }
  const flush = () => Promise.all([...saves.values()].map((f) => f()));
  addEventListener("beforeunload", (e) => { if (saves.size) { flush(); e.preventDefault(); } });
  document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); else sync().catch(() => {}); });

  function clash(d, key, el, mine, info, setBase) {
    return new Promise((done) => {
      const finish = async (useMine) => {
        const loser = useMine ? info.theirs : mine;
        await api(`doc/${d.id}/keep`, { field: key, value: String(loser) }).catch(() => {});
        if (useMine) await api("doc/" + d.id, { set: { [key]: mine } }); else el.value = info.theirs;
        setBase(useMine ? mine : info.theirs); dlg.close(); done();
      };
      const dlg = modal(`${name(info.by)} changed this too`, [
        h("p", {}, "You were both writing in the same box. Pick which one stays. The other is kept under Older versions."),
        h("h3", {}, name(info.by) + "'s version"), h("div", { class: "pre" }, String(info.theirs)), h("h3", {}, "Your version"), h("div", { class: "pre" }, String(mine)),
        h("div", { class: "row" }, btn("Keep mine", guard(() => finish(true)), "hot"), btn(`Use ${name(info.by)}'s`, guard(() => finish(false)))),
      ], { stuck: true });
    });
  }

  // ---- icons and small parts ----------------------------------------------
  const ICONS = {
    home: '<path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>',
    shows: '<rect x="3" y="7" width="18" height="13" rx="3"/><path d="M8 3l4 4 4-4"/>',
    chat: '<path d="M21 12a8 8 0 0 1-8 8H4l2-3.500A8 8 0 1 1 21 12z"/>',
    todo: '<path d="M9 6h12M9 12h12M9 18h12M3 6l1.500 1.500L7 5M3 12l1.500 1.500L7 11M3 18l1.500 1.500L7 17"/>',
    plus: '<path d="M12 5v14M5 12h14"/>', search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    back: '<path d="M15 5l-7 7 7 7"/>', next: '<path d="M9 5l7 7-7 7"/>', close: '<path d="M6 6l12 12M18 6L6 18"/>',
    more: '<circle cx="5" cy="12" r="1.500" fill="currentColor"/><circle cx="12" cy="12" r="1.500" fill="currentColor"/><circle cx="19" cy="12" r="1.500" fill="currentColor"/>',
    heart: '<path d="M12 20S4 15 4 9a4.300 4.300 0 0 1 8-2.200A4.300 4.300 0 0 1 20 9c0 6-8 11-8 11z"/>',
    file: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.500" cy="9.500" r="1.500"/><path d="M4 18l5-5 3 3 4-5 5 6"/>',
    draw: '<path d="M4 20l1-5L16 4l4 4L9 19z"/><path d="M13.500 6.500l4 4"/>', idea: '<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.500 11c.7.6 1 1.300 1 2h5c0-.7.3-1.400 1-2A6 6 0 0 0 12 3z"/>',
    episode: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10.500 9.500v5l4-2.500z" fill="currentColor"/>', character: '<circle cx="12" cy="12" r="9"/><path d="M8.500 14.500a4 4 0 0 0 7 0"/><path d="M9 9.500v.1M15 9.500v.1" stroke-width="3"/>',
    prompt: '<path d="M5 7l5 5-5 5M13 18h7"/>', link: '<path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1"/>',
    disk: '<rect x="3" y="5" width="18" height="6" rx="2"/><rect x="3" y="13" width="18" height="6" rx="2"/><path d="M7 8v.1M7 16v.1" stroke-width="3"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h9"/>', trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>', down: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
    play: '<path d="M7 4.500v15l12-7.500z" fill="currentColor"/>', pause: '<path d="M8 5v14M16 5v14" stroke-width="4"/>', undo: '<path d="M8 5L4 9l4 4"/><path d="M4 9h10a5.500 5.500 0 0 1 0 11h-3"/>', voice: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.500 9a4 4 0 0 1 0 6M19 6.500a8 8 0 0 1 0 11"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', star: '<path d="M12 3l2.700 5.700 6.300.8-4.600 4.300 1.200 6.200L12 17l-5.600 3 1.200-6.200L3 9.500l6.300-.8z"/>', people: '<circle cx="9" cy="8" r="4"/><path d="M2 20a7 7 0 0 1 14 0M16 4a4 4 0 0 1 0 8M18 14a7 7 0 0 1 4 6"/>',
  };
  const icon = (n) => { const s = h("span", { class: "ic", "aria-hidden": "true" }); s.innerHTML = `<svg viewBox="0 0 24 24">${ICONS[n]}</svg>`; return s; };
  const ibtn = (n, label, fn, cls = "", props = {}) => h("button", { type: "button", class: "ibtn " + cls, "aria-label": label, title: label, onclick: fn, ...props }, icon(n));
  const wide = matchMedia("(min-width:1120px)");
  wide.onchange = () => draw();
  const count = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;
  const pic = (f, props = {}) => { const t = f && thumb(f); return t ? h("img", { src: t, alt: "", loading: "lazy", ...props }) : null; };
  const blank = (showId, n = "episode") => h("span", { class: "blank", css: showCss(showId) }, icon(n));
  const isWide = () => wide.matches;

  // ---- where are we --------------------------------------------------------
  const TAB_OF = { episodes: 1, ideas: 1, characters: 1, files: 1, prompts: 1 };
  function route() {
    const [a, tab = ""] = (location.hash.slice(1) || "home").split("/");
    if (TAB_OF[a]) return { key: "show", id: "all", tab: a };
    const i = a.indexOf("-");
    return i > 0 ? { key: a.slice(0, i), id: a.slice(i + 1), tab } : { key: a, id: "", tab };
  }
  /** What a new thing should belong to, judging by the page you are on. */
  function ctx() {
    const r = route(), d = doc(r.id);
    if (!d) return {};
    if (d.kind === "show") return { show_id: d.id };
    if (d.kind === "episode") return { show_id: d.show_id || "", episode_id: d.id };
    if (d.kind === "character") return { show_id: d.show_id || "", character: d.id, type: "character" };
    return {};
  }
  const curShow = () => ctx().show_id || "";
  const showHash = (id, tab) => `show-${doc(id) ? id : "all"}${tab ? "/" + tab : ""}`;
  function go(hash) {
    if (history.state?.dlg) {
      history.replaceState(null, "", "#" + hash);
      document.querySelectorAll("dialog[open]").forEach((d) => d.close());
      moved();
    } else location.hash = hash;
  }
  const moved = guard(async () => { await flush(); draw(); await sync(true); });
  /** Open whatever this is, from search, the news list or a link. */
  function openAny(d) {
    if (!d) return toast("That is in the trash.");
    const goAnd = (hash, fn) => { go(hash); if (fn) setTimeout(fn, 80); };
    ({
      show: () => go("show-" + d.id), episode: () => go("episode-" + d.id), character: () => go("character-" + d.id),
      shot: () => goAnd(`episode-${d.episode_id}/shots`, () => openShot(d.id)), file: () => openFile(d.id), task: () => taskBox(d), idea: () => ideaBox(d),
      prompt: () => goAnd(showHash(d.show_id, "prompts")),
    })[d.kind]?.();
  }

  // ---- windows ------------------------------------------------------------
  function modal(heading, kids, o = {}) {
    const d = h("dialog", { class: o.cls || "", "aria-label": heading });
    d.append(...(o.bare ? [kids].flat() : [h("div", { class: "dlg" }, h("div", { class: "head" }, h("h2", {}, heading), !o.stuck && ibtn("close", "Close", () => d.close())), kids)]));
    d.addEventListener("cancel", (e) => { if (o.stuck) e.preventDefault(); });
    let onBack = false;
    d.addEventListener("pointerdown", (e) => { onBack = e.target === d; });
    d.addEventListener("click", (e) => { if (e.target === d && onBack && !o.stuck) d.close(); });
    d.addEventListener("close", async () => {
      d.querySelectorAll("video,audio").forEach((v) => v.pause());
      await flush(); if (d.contains($("#toast"))) document.body.append($("#toast")); d.remove(); o.closed?.();
      setTimeout(() => { if (document.querySelector("dialog[open]")) return; if (history.state?.dlg) history.back(); if (!o.light) sync(true).catch(() => {}); }, 60);
    });
    document.body.append(d); d.showModal();
    // The phone's Back button closes the window instead of leaving the page.
    if (!o.stuck && !history.state?.dlg) history.pushState({ dlg: 1 }, "");
    return d;
  }
  addEventListener("popstate", () => { if (!history.state?.dlg) document.querySelectorAll("dialog[open]").forEach((d) => d.close()); });
  document.addEventListener("click", (e) => { const a = e.target.closest?.('dialog a[href^="#"]'); if (a) { e.preventDefault(); go(a.getAttribute("href").slice(1)); } });
  const sure = (q, yes) => new Promise((r) => { let ok = false; const d = modal(q, h("div", { class: "row" }, btn(yes, () => { ok = true; d.close(); }, "hot"), btn("Cancel", () => d.close())), { closed: () => r(ok), light: true }); });
  /** Small list of actions: next to the button on a computer, from the bottom on a phone. */
  function menu(e, items) {
    const at = e.currentTarget.getBoundingClientRect();
    const d = modal("More", h("div", { class: "items" }, items.filter(Boolean).map(([ic, label, fn, cls]) => h("button", { type: "button", class: cls || "", onclick: () => { d.close(); setTimeout(fn, 0); } }, icon(ic), label))), { bare: true, cls: "menu", light: true });
    if (innerWidth > 700) { d.style.left = Math.max(12, Math.min(at.right - d.offsetWidth, innerWidth - d.offsetWidth - 12)) + "px"; d.style.top = (at.bottom + d.offsetHeight + 12 > innerHeight ? Math.max(12, at.top - d.offsetHeight - 6) : at.bottom + 6) + "px"; }
  }
  const pick = (label, list, val, none) => { const s = h("select", { "aria-label": label }, none && h("option", { value: "" }, none), list.map(([v, t]) => h("option", { value: v }, t))); s.value = val || ""; return s; };
  const showPick = (val) => pick("Show", by("show").map((s) => [s.id, title(s)]), val ?? curShow(), "No show yet");
  const epPick = (val) => pick("Episode", by("episode").map((e) => [e.id, title(e)]), val, "No episode");
  /** A row of choices where one is on. */
  const seg = (label, list, val, fn) => h("div", { class: "seg", role: "group", "aria-label": label }, list.map(([v, t]) => h("button", { type: "button", "aria-pressed": String(v === val), onclick: (e) => { e.currentTarget.parentNode.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.currentTarget))); fn(v); } }, t)));
  /** Change the screen first, then tell the server. */
  const quick = guard(async (mutate, path, body) => { mutate(); draw(); try { await api(path, body); } finally { await sync(true); } });
  const setField = (d, key, val) => quick(() => { const x = doc(d.id); if (x) x.data[key] = val; }, "doc/" + d.id, { set: { [key]: val } });

  const FORMS = {
    idea: ["New idea", [["title", "The idea in one line"], ["text", "Say more (optional)", 1]]],
    episode: ["New episode", [["title", "Working title"], ["pitch", "What happens? (optional)", 1]]],
    character: ["New character", [["name", "Name"], ["role", "Who are they? (the grump, the hero...)"], ["prompt", "Look, written as a prompt (optional)", 1]]],
    prompt: ["Save a prompt", [["title", "What it makes"], ["prompt", "The prompt", 1], ["model", "Which tool or model"], ["notes", "What worked, what didn't", 1]]],
    task: ["New to-do", [["title", "What needs doing?"]]],
    show: ["New show", [["title", "Show name"], ["about", "What is it, and who is it for?", 1]]],
  };
  function add(kind, preset = {}) {
    const [head, fields] = FORMS[kind];
    preset = { ...ctx(), ...preset };
    const els = {};
    const inputs = fields.map(([k, label, big]) => field(label, (els[k] = h(big ? "textarea" : "input", { maxlength: big ? 50000 : 200, value: preset.data?.[k] || "" }))));
    const show = kind !== "show" && showPick(preset.show_id);
    const ep = kind === "task" && epPick(preset.episode_id);
    const who = kind === "task" && pick("Who", S.members.map((m) => [m.email, m.name]), "", "Anyone");
    const due = kind === "task" && h("input", { type: "date" });
    const d = modal(head, h("form", { class: "stack", onsubmit: guard(async (e) => {
      e.preventDefault();
      const data = { ...preset.data };
      for (const k in els) data[k] = els[k].value.trim();
      if (!(data.title || data.name)) { toast("Give it a name first."); return; }
      if (kind === "episode") data.stage = data.stage || "Idea";
      if (kind === "task") Object.assign(data, { who: who.value, due: due.value, done: false });
      const save = d.querySelector("form > .hot"); save.disabled = true;
      let r; try { r = await api("doc", { kind, data, show_id: show ? show.value : null, episode_id: ep ? ep.value : null }); } finally { save.disabled = false; }
      await sync(true); await preset.then?.(r.id);
      if (["episode", "character", "show"].includes(kind)) go(`${kind}-${r.id}`); else { d.close(); toast("Added"); }
    }) }, inputs, h("div", { class: "row" }, show && by("show").length ? h("div", { class: "grow" }, field("Show", show)) : null, ep && h("div", { class: "grow" }, field("Episode", ep)), who && h("div", { class: "grow" }, field("Who", who)), due && h("div", { class: "grow" }, field("Due", due))), h("button", { class: "btn hot" }, "Save")));
    inputs[0].lastChild.focus();
  }
  function addMenu() {
    const c = ctx(), into = doc(c.episode_id) || doc(c.character) || doc(c.show_id);
    const run = (fn) => () => { d.close(); setTimeout(fn, 0); };
    const item = ([ic, t, sub, fn]) => h("button", { type: "button", onclick: run(fn) }, icon(ic), h("span", {}, h("strong", {}, t), h("span", { class: "sm muted" }, sub)));
    const d = modal(into ? `Add to ${title(into)}` : "Add something", [h("div", { class: "addgrid" }, [
      ["file", "Pictures or clips", "Sound and full episodes too", () => upload(c)], ["draw", "Drawing", "Sketch it right here", () => sketch(c)], ["idea", "Idea", "One line is plenty", () => add("idea")],
      ["episode", "Episode", "Script, shots and files", () => add("episode")], ["character", "Character", "Look, voice and habits", () => add("character")], ["prompt", "Prompt", "Save one that worked", () => add("prompt")],
      ["todo", "To-do", "For you or the crew", () => add("task")], ["shows", "Show", "Start a whole new one", () => add("show")], ["link", "Higgsfield link", "Bring a finished file in", () => linkBox(c)], ["disk", "Huge file", "Over 3 GB, by Finder", () => dropBox(c)],
    ].map(item))], { light: true });
  }

  // ---- search everything ----------------------------------------------------
  function finder() {
    const input = h("input", { type: "search", placeholder: "Search episodes, characters, files, ideas...", "aria-label": "Search everything", autocomplete: "off", enterkeyhint: "go" }), out = h("div", { class: "found" });
    const KIND = { show: "shows", episode: "episode", character: "character", idea: "idea", shot: "episode", file: "file", prompt: "prompt", task: "todo" }, NAME = { task: "To-do", file: "File", shot: "Shot", show: "Show", episode: "Episode", character: "Character", idea: "Idea", prompt: "Prompt" };
    const order = Object.keys(KIND);
    let hits = [], on = 0;
    const text = (d) => ["title", "name", "text", "what", "line", "role", "pitch", "about", "script", "prompt", "notes"].map((k) => d.data[k] || "").join(" ").toLowerCase();
    const run = (d) => { dlg.close(); setTimeout(() => openAny(doc(d.id)), 90); };
    const paint = () => {
      const q = input.value.trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean);
      hits = words.length ? S.docs.filter((d) => { const t = text(d); return words.every((w) => t.includes(w)); }).sort((a, b) => Number(title(b).toLowerCase().includes(q)) - Number(title(a).toLowerCase().includes(q)) || order.indexOf(a.kind) - order.indexOf(b.kind) || b.updated_at - a.updated_at).slice(0, 40)
        : S.docs.filter((d) => d.kind === "episode" || d.kind === "character").sort((a, b) => b.updated_at - a.updated_at).slice(0, 8);
      on = Math.min(on, Math.max(0, hits.length - 1));
      out.replaceChildren(...(hits.length ? [!words.length && h("p", { class: "sm muted" }, "Recently worked on"), ...hits.map((d, i) => { const f = d.kind === "file" ? d : doc(d.data.cover || d.data.file); return h("button", { type: "button", class: i === on ? "on" : "", onclick: () => run(d) }, h("span", { class: "mini" }, pic(f) || icon(KIND[d.kind])), h("span", { class: "grow" }, h("strong", {}, title(d)), h("span", { class: "sm muted" }, [NAME[d.kind], doc(d.show_id) && title(doc(d.show_id))].filter(Boolean).join(", ")))); })].filter(Boolean) : [h("p", { class: "muted" }, "Nothing matches that.")]));
      out.querySelector(".on")?.scrollIntoView({ block: "nearest" });
    };
    input.oninput = () => { on = 0; paint(); };
    input.onkeydown = (e) => { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); on = Math.max(0, Math.min(hits.length - 1, on + (e.key === "ArrowDown" ? 1 : -1))); paint(); } else if (e.key === "Enter" && hits[on]) { e.preventDefault(); run(hits[on]); } };
    const dlg = modal("Search", [h("div", { class: "row nowrap" }, h("div", { class: "grow" }, input), ibtn("close", "Close", () => dlg.close())), out], { bare: true, cls: "finder", light: true });
    paint(); input.focus();
  }
  addEventListener("keydown", (e) => {
    if (e.key === "k" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); if (S.me && !document.querySelector("dialog[open]")) finder(); }
    else if (e.key === "/" && S.me && !typing()) { e.preventDefault(); finder(); }
  });

  // ---- adding files ---------------------------------------------------------
  /** A small JPEG so lists load fast on a phone. */
  async function makeThumb(blobOrUrl, mime) {
    const url = typeof blobOrUrl === "string" ? blobOrUrl : URL.createObjectURL(blobOrUrl);
    try {
      let el, w, hh;
      if (/^image/.test(mime)) { el = new Image(); el.src = url; await el.decode(); w = el.naturalWidth; hh = el.naturalHeight; }
      else if (/^video/.test(mime)) {
        el = document.createElement("video"); el.muted = true; el.playsInline = true; el.preload = "auto"; el.src = url;
        const wait = (ev) => new Promise((r, j) => { el.addEventListener(ev, r, { once: true }); el.addEventListener("error", j, { once: true }); setTimeout(j, 15000); });
        await wait("loadeddata"); el.currentTime = Math.min(1.5, (el.duration || 2) / 3); await wait("seeked"); w = el.videoWidth; hh = el.videoHeight;
      } else return null;
      const k = Math.min(1, 640 / Math.max(w, hh)), c = document.createElement("canvas");
      c.width = Math.round(w * k); c.height = Math.round(hh * k);
      const x = c.getContext("2d"); x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); x.drawImage(el, 0, 0, c.width, c.height);
      return await new Promise((r) => c.toBlob(r, "image/jpeg", 0.82));
    } catch { return null; } finally { if (typeof blobOrUrl !== "string") URL.revokeObjectURL(url); }
  }
  const sendThumb = async (id, t) => { if (t) await fetch(`/api/work/thumb/${id}`, { method: "POST", body: t }).catch(() => {}); };
  const sendPart = (id, n, blob, tick) => new Promise((ok, no) => {
    const x = new XMLHttpRequest();
    x.open("POST", `/api/work/part/${id}?n=${n}`); x.upload.onprogress = (e) => tick(e.loaded);
    x.onload = () => { if (x.status === 200) return ok(); let m = "Upload stopped. Try again."; try { m = JSON.parse(x.responseText).error || m; } catch { /* not json */ } no(new Error(m)); };
    x.onerror = () => no(new Error("The connection dropped.")); x.send(blob);
  });
  async function sendFile(file, meta, tick = () => {}) {
    const s = await api("upload/start", { name: file.name, size: file.size, ...meta });
    for (let n = 0, off = 0; n < s.parts; n++, off += s.partSize) {
      const piece = file.slice(off, off + s.partSize);
      for (let tries = 1; ; tries++) {
        try { await sendPart(s.id, n, piece, (b) => tick((off + b) / file.size)); break; }
        catch (e) { if (tries >= 3) throw e; await new Promise((r) => setTimeout(r, 1500 * tries)); }
      }
    }
    await api("upload/finish", { id: s.id });
    await sendThumb(s.id, await makeThumb(file, file.type));
    return s.id;
  }
  const guess = (f) => (/^video/.test(f.type) ? "clip" : /^audio/.test(f.type) ? "audio" : /^image/.test(f.type) ? "concept" : "other");
  /** Uploads run in a small box in the corner, so you can keep working while they go. */
  const queue = []; let sending = false;
  const tray = $("#tray");
  function paintTray() {
    const left = queue.filter((q) => q.state !== "done").length;
    tray.hidden = !queue.length;
    tray.replaceChildren(h("div", { class: "row end" }, h("strong", {}, left ? `Adding ${count(left, "file")}` : "All added"), !left && ibtn("close", "Close", () => { queue.length = 0; paintTray(); })), h("div", { class: "stack" }, queue.map((q) => h("div", { class: "up" }, h("span", { class: "sm" }, q.file.name), q.state === "bad" ? h("div", { class: "row end" }, h("span", { class: "sm bad" }, q.msg), h("span", { class: "row" }, btn("Try again", () => { q.state = "wait"; work(); }, "small"), btn("Skip", () => { queue.splice(queue.indexOf(q), 1); paintTray(); }, "small"))) : (q.bar = h("progress", { max: 1, value: q.p, "aria-label": q.file.name }))))));
  }
  function send(list, preset = {}) {
    for (const file of list) queue.push({ file, preset, p: 0, state: "wait" });
    work();
  }
  async function work() {
    paintTray();
    if (sending) return;
    sending = true;
    for (let q; (q = queue.find((x) => x.state === "wait")); ) {
      q.state = "going";
      try {
        const p = q.preset, id = await sendFile(q.file, { show_id: p.show_id || null, episode_id: p.episode_id || null, title: q.file.name.replace(/\.[^.]+$/, ""), data: { type: p.type && (p.type !== "shot" || !/^video/.test(q.file.type)) ? p.type : guess(q.file), character: p.character || "" } }, (v) => { q.p = v; if (q.bar) q.bar.value = v; });
        q.p = 1; q.state = "done"; await p.then?.(id); sync().catch(() => {});
      } catch (e) { q.state = "bad"; q.msg = e.message; }
      paintTray();
    }
    sending = false;
    if (queue.every((q) => q.state === "done")) setTimeout(() => { if (queue.every((q) => q.state === "done")) { queue.length = 0; paintTray(); } }, 4000);
  }
  addEventListener("beforeunload", (e) => { if (sending) e.preventDefault(); });
  function chooseFiles(preset) { const i = h("input", { type: "file", multiple: preset.then ? null : true }); i.onchange = () => send([...i.files], preset); i.click(); }
  /** On a show, episode or character page it goes straight there. Anywhere else, ask which show. */
  function upload(preset = {}, list) {
    if (preset.show_id || !by("show").length) return list ? send(list, preset) : chooseFiles(preset);
    const show = showPick(""), d = modal(list ? `Add ${count(list.length, "file")}` : "Add files", [field("Which show are they for?", show), h("p", { class: "sm muted" }, "Pictures, clips, sound or full episodes, up to 3 GB each."), btn(list ? "Add them" : "Choose files", () => { const p = { ...preset, show_id: show.value }; if (list) send(list, p); else chooseFiles(p); d.close(); }, "hot")], { light: true });
  }
  function linkBox(preset = {}) {
    const link = h("input", { placeholder: "https://...", inputmode: "url" }), show = showPick(preset.show_id);
    const d = modal("Bring in a Higgsfield file", h("form", { class: "stack", onsubmit: guard(async (e) => {
      e.preventDefault(); const b = d.querySelector(".hot"); b.disabled = true; b.textContent = "Copying it to the Synology...";
      try { const r = await api("import", { url: link.value.trim(), show_id: show.value || null, episode_id: preset.episode_id || null, data: { character: preset.character || "", type: /\.(mp4|mov|webm|m4v)(\?|$)/i.test(link.value) ? "clip" : "concept" } }); await sync(true); const f = doc(r.id); if (f) await sendThumb(f.id, await makeThumb(src(f), f.data.mime)); d.close(); toast("Added"); }
      finally { b.disabled = false; b.textContent = "Bring it in"; }
    }) }, field("File link", link), field("Show", show), h("button", { class: "btn hot" }, "Bring it in")));
    link.focus();
  }
  const dropBox = guard(async (preset = {}) => {
    const show = showPick(preset.show_id), out = h("div", { class: "stack" });
    const look = guard(async () => { const r = await api("drop"); out.replaceChildren(h("p", {}, `Copy files into ${r.folder} with Finder, then look here.`), ...(r.files.length ? r.files.map((f) => h("div", { class: "row end" }, `${f.name} (${size(f.size)})`, btn("Add", guard(async (e) => { const b = e.target; b.disabled = true; await api("drop", { name: f.name, show_id: show.value || null, episode_id: preset.episode_id || null, data: { type: "episode" } }); b.textContent = "Added"; }), "small"))) : [h("p", { class: "muted" }, "Nothing new in there.")])); });
    modal("Huge files from the Synology", [field("Show", show), out, btn("Look again", look)]); await look();
  });

  // ---- drawing ------------------------------------------------------------
  function sketch(preset = {}, over) {
    const c = h("canvas", { class: "pad", width: 1600, height: 1000, "aria-label": "Drawing area" }), x = c.getContext("2d");
    let color = "#1f1235", width = 8, undo = [], down = null, dirty = false;
    const wipe = () => { x.globalCompositeOperation = "source-over"; x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height); };
    wipe();
    if (over) { const im = new Image(); im.onload = () => { const k = Math.min(1, 2000 / Math.max(im.naturalWidth, im.naturalHeight)); c.width = im.naturalWidth * k; c.height = im.naturalHeight * k; x.drawImage(im, 0, 0, c.width, c.height); }; im.src = src(over); }
    const at = (e) => { const r = c.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * c.width, ((e.clientY - r.top) / r.height) * c.height]; };
    c.onpointerdown = (e) => { if (down !== null) return; e.preventDefault(); c.setPointerCapture(e.pointerId); undo.push(x.getImageData(0, 0, c.width, c.height)); if (undo.length > 12) undo.shift(); down = e.pointerId; dirty = true; const p = at(e); x.beginPath(); x.moveTo(...p); x.lineCap = x.lineJoin = "round"; x.strokeStyle = color; x.lineWidth = width; x.lineTo(p[0] + 0.1, p[1]); x.stroke(); };
    c.onpointermove = (e) => { if (e.pointerId !== down) return; for (const q of e.getCoalescedEvents?.().length ? e.getCoalescedEvents() : [e]) x.lineTo(...at(q)); x.lineWidth = width * (e.pointerType === "pen" ? 0.4 + e.pressure * 1.2 : 1); x.stroke(); x.beginPath(); x.moveTo(...at(e)); };
    c.onpointerup = c.onpointercancel = (e) => { if (e.pointerId === down) down = null; };
    const dots = ["#1f1235", "#ff3d8b", "#ff8a00", "#ffd21f", "#00a884", "#2447e0", "#8b5a2b", "#ffffff"].map((k, i) => h("button", { type: "button", class: "dot" + (i ? "" : " on"), css: { "--c": k }, "aria-label": i === 7 ? "Eraser (white)" : "Color " + k, onclick: (e) => { color = k; dots.forEach((q) => q.classList.toggle("on", q === e.currentTarget)); } }));
    const nm = h("input", { value: over ? title(over) + " notes" : "", placeholder: "Name this drawing", maxlength: 120 }), show = showPick(preset.show_id ?? over?.show_id), ep = epPick(preset.episode_id ?? over?.episode_id);
    const d = modal(over ? "Draw on top" : "Draw something", [c,
      h("div", { class: "row" }, dots, h("input", { type: "range", min: 2, max: 60, value: 8, "aria-label": "Brush size", css: { width: "130px", padding: 0 }, oninput: (e) => { width = +e.target.value; } }), btn("Undo", () => { const p = undo.pop(); if (p) x.putImageData(p, 0, 0); }, "small"), !over && btn("Clear", () => { undo.push(x.getImageData(0, 0, c.width, c.height)); wipe(); }, "small")),
      h("div", { class: "row" }, h("div", { class: "grow" }, nm), h("div", { class: "grow" }, show), h("div", { class: "grow" }, ep), btn("Save drawing", guard(async (e) => {
        if (!dirty) return toast("Draw something first."); const b = e.target; b.disabled = true;
        try { const blob = await new Promise((r) => c.toBlob(r, "image/png")); const t = nm.value.trim() || "Drawing"; const id = await sendFile(new File([blob], t + ".png", { type: "image/png" }), { title: t, show_id: show.value || null, episode_id: ep.value || null, data: { type: "concept", character: preset.character || over?.data.character || "" } }); await preset.then?.(id); d.close(); toast("Drawing saved"); } finally { b.disabled = false; }
      }), "hot"))], { cls: "wide" });
  }

  // ---- shared pieces ------------------------------------------------------
  function talk(id, player, placeholder = "Say something") {
    const box = h("textarea", { placeholder, rows: 1, maxlength: 5000, "aria-label": placeholder });
    box.value = drafts.get(id) || ""; box.oninput = () => drafts.set(id, box.value);
    const pin = player && h("input", { type: "checkbox" }), pinT = h("span", {}, "Pin to this moment");
    if (pin) pin.onchange = () => { player.pause(); pinT.textContent = pin.checked ? `Pinned to ${clock(player.currentTime)}` : "Pin to this moment"; };
    const msgs = h("div", { class: "msgs" });
    const redo = async () => { await sync(true); paint(); };
    const paint = () => msgs.replaceChildren(...(comments(id).length ? comments(id).map((c) => h("div", { class: "msg" + (c.done ? " done" : "") + (c.email === S.me.email ? " mine" : "") }, face(c.email), h("div", {}, h("p", { class: "sm muted" }, h("strong", {}, name(c.email)), " " + ago(c.created_at)),
      c.timecode != null && h("button", { type: "button", class: "link", onclick: () => { if (player) { player.currentTime = c.timecode; player.play(); } } }, "At " + clock(c.timecode)), h("div", { class: "body" }, c.body),
      h("div", { class: "row acts" }, id !== "chat" && h("button", { type: "button", class: "link", onclick: guard(async () => { await api(`comment/${c.id}/done`, {}); await redo(); }) }, c.done ? "Reopen" : "Mark done"),
        c.email === S.me.email && h("button", { type: "button", class: "link", onclick: guard(async () => { await api(`comment/${c.id}/delete`, {}); await redo(); }) }, "Delete"))))) : id === "chat" ? [] : [h("p", { class: "muted sm" }, "Nothing said yet. Leave the first note.")]));
    paint();
    const post = guard(async () => {
      if (!box.value.trim() || go1.disabled) return; go1.disabled = true;
      try { await api("comment", { doc_id: id, body: box.value, timecode: pin?.checked ? player.currentTime : null }); box.value = ""; drafts.delete(id); if (pin) { pin.checked = false; pin.onchange(); } await redo(); if (id === "chat") setTimeout(() => { $("#chatend")?.scrollIntoView({ block: "end" }); $(".say textarea")?.focus(); }, 30); } finally { go1.disabled = false; }
    });
    const go1 = btn("Send", post, "hot");
    // Enter sends with a real keyboard. On a phone, Enter makes a new line.
    box.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(hover:hover)").matches) { e.preventDefault(); post(); } };
    return h("div", { class: "talk" }, msgs, h("div", { class: "say" }, box, go1), pin && h("label", { class: "row sm" }, pin, pinT));
  }
  function heart(d, cls = "") {
    const b = h("button", { type: "button", class: "like " + cls });
    const paint = () => { const v = votes(d.id), mine = v.some((x) => x.email === S.me.email); b.replaceChildren(icon("heart"), v.length ? String(v.length) : ""); b.setAttribute("aria-pressed", String(mine)); b.setAttribute("aria-label", mine ? "Liked. Take it back" : "Like"); b.title = v.length ? "Liked by " + v.map((x) => name(x.email)).join(", ") : "Like"; };
    b.onclick = guard(async (e) => { e.preventDefault(); e.stopPropagation(); const mine = (v) => v.doc_id === d.id && v.email === S.me.email; S.votes = S.votes.some(mine) ? S.votes.filter((v) => !mine(v)) : [...S.votes, { doc_id: d.id, email: S.me.email }]; paint(); await api(`doc/${d.id}/vote`, {}); });
    paint(); return b;
  }
  const copy = (text) => guard(async () => { await navigator.clipboard.writeText(typeof text === "function" ? text() : text); toast("Copied"); });
  const trashIt = (d, then) => guard(async () => { if (!(await sure(`Move "${title(d)}" to the trash?`, "Move to trash"))) return; await api(`doc/${d.id}/trash`, {}); await sync(true); then?.(); toast("In the trash. You can bring it back from People and settings."); });
  const older = (d, key, get) => guard(async () => {
    await flush(); const r = await api(`versions/${d.id}?field=${key}`);
    const m = modal("Older versions", r.versions.length ? r.versions.map((v) => h("div", { class: "box" }, h("div", { class: "row end" }, h("strong", {}, `${name(v.email)}, ${new Date(v.created_at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`), btn("Bring back", () => { const el = get(); el.value = v.value; el.dispatchEvent(new Event("change")); m.close(); toast("Brought back. The newer one is saved here too."); }, "small")), h("div", { class: "pre" }, v.value))) : h("p", {}, "No older versions yet. They are saved as you write."));
  });
  /** Text you can click and change. Titles wrap to a second line instead of being cut off. */
  function quiet(d, key, note, props = {}, big) {
    const head = /h1|big/.test(props.class || ""), el = h(big || head ? "textarea" : "input", { class: "quiet", value: d.data[key] ?? "", rows: big || head ? 1 : null, ...props });
    if (head) el.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); el.blur(); } });
    return auto(d, key, el, note);
  }

  function tile(f, ids) {
    const n = comments(f.id).length, v = votes(f.id).length, t = pic(f);
    return h("button", { type: "button", class: "tile", onclick: () => openFile(f.id, ids) }, h("span", { class: "pic" }, t || h("b", {}, (f.data.path || "").split(".").pop().toUpperCase().slice(0, 5)), isVid(f) && h("i", { "aria-label": "Video" })), h("strong", {}, title(f)), h("span", { class: "sm muted meta" }, TYPES[f.data.type] || "File", v ? h("span", {}, icon("heart"), v) : null, n ? h("span", {}, icon("chat"), n) : null));
  }
  const grid = (list, none) => { const ids = list.map((f) => f.id); return list.length ? h("div", { class: "grid" }, list.map((f) => tile(f, ids))) : none; };

  /** Turns a window into one you can page through with arrows, keys or a swipe. */
  function pager(cls, label, ids, id, render) {
    const body = h("div", { class: "pager" }), d = modal(label, body, { bare: true, cls });
    let at = Math.max(0, ids.indexOf(id));
    const to = guard(async (n) => { if (n < 0 || n >= ids.length) return; d.querySelectorAll("video,audio").forEach((v) => v.pause()); await flush(); at = n; paint(); });
    const nav = { prev: () => ibtn("back", "Previous", () => to(at - 1), "", { disabled: at === 0 }), next: () => ibtn("next", "Next", () => to(at + 1), "", { disabled: at >= ids.length - 1 }), close: () => ibtn("close", "Close", () => d.close()), where: () => (ids.length > 1 ? `${at + 1} of ${ids.length}` : ""), dlg: d };
    const paint = () => { const x = doc(ids[at]); if (!x) return d.close(); body.replaceChildren(...render(x, nav, paint)); body.scrollTop = 0; };
    d.addEventListener("keydown", (e) => { if (/^(INPUT|TEXTAREA|SELECT|VIDEO|AUDIO)$/.test(e.target.tagName)) return; if (e.key === "ArrowRight") to(at + 1); if (e.key === "ArrowLeft") to(at - 1); });
    let x0 = null; body.addEventListener("touchstart", (e) => { x0 = e.touches.length === 1 && e.target.closest(".stage") && !e.target.closest("video") ? e.touches[0].clientX : null; }, { passive: true });
    body.addEventListener("touchend", (e) => { if (x0 === null) return; const dx = e.changedTouches[0].clientX - x0; if (Math.abs(dx) > 60) to(at + (dx < 0 ? 1 : -1)); });
    paint(); return d;
  }
  function openFile(id, ids) {
    if (!doc(id)) return toast("That file is in the trash.");
    pager("view", "File", ids?.includes(id) ? ids : [id], id, (f, nav, again) => {
      let player;
      const small = thumb(f), media = isImg(f) ? h("img", { src: src(f), alt: title(f), css: small ? { "background-image": `url("${small}")` } : {} }) : isVid(f) ? (player = h("video", { src: src(f), controls: true, playsinline: true, preload: "metadata", poster: small })) : isAud(f) ? (player = h("audio", { src: src(f), controls: true })) : h("p", {}, "No preview for this kind of file. Download it to open it.");
      const type = pick("Kind", Object.entries(TYPES), f.data.type || "other"), show = showPick(f.show_id || ""), ep = epPick(f.episode_id), ch = pick("Character", by("character").map((c) => [c.id, title(c)]), f.data.character, "No character"), note = h("span", { class: "saved" });
      const set = (el, body) => { el.onchange = guard(async () => { await api("doc/" + f.id, body(el.value)); await sync(true); note.textContent = "Saved"; }); };
      set(type, (v) => ({ set: { type: v } })); set(show, (v) => ({ show_id: v || null })); set(ep, (v) => ({ episode_id: v || null })); set(ch, (v) => ({ set: { character: v } }));
      const cover = (d, label) => d && small && ["star", label, guard(async () => { await api("doc/" + d.id, { set: { cover: f.id } }); await sync(true); toast("Cover changed"); })];
      const prompt = quiet(f, "prompt", note, { placeholder: "Paste the prompt that made it" }, true);
      return [h("div", { class: "stage" }, media, nav.close(), h("div", { class: "arrows" }, nav.prev(), nav.next())),
        h("div", { class: "side" }, h("div", { class: "row end nowrap" }, h("span", { class: "sm muted" }, nav.where()), h("div", { class: "row nowrap" }, heart(f), h("a", { class: "ibtn", href: src(f) + "?download=1", download: "", "aria-label": "Download", title: "Download" }, icon("down")), ibtn("more", "More", (e) => menu(e, [isImg(f) && ["draw", "Draw on top", () => sketch({}, f)], cover(doc(f.episode_id), "Use as episode cover"), cover(doc(f.data.character), "Use as character picture"), cover(doc(f.show_id), "Use as show cover"), ["trash", "Move to trash", trashIt(f, () => again()), "bad"]])), nav.close())),
          h("div", {}, quiet(f, "name", note, { class: "quiet big", "aria-label": "Name" }), h("p", { class: "sm muted" }, `${TYPES[f.data.type] || "File"} from ${name(f.created_by)}, ${ago(f.created_at)}, ${size(f.data.size)} `, note)),
          talk(f.id, isVid(f) || isAud(f) ? player : null),
          h("details", { open: !!f.data.prompt }, h("summary", {}, "Prompt"), h("div", { class: "stack" }, prompt, btn([icon("copy"), "Copy prompt"], copy(() => prompt.value), "small"))),
          h("details", {}, h("summary", {}, "Where it belongs"), h("div", { class: "stack" }, field("Kind", type), field("Show", show), field("Episode", ep), field("Character", ch))))];
    });
  }
  function chooseFile(heading, then, preset) {
    const all = files((f) => isImg(f) || isVid(f)), near = all.filter((f) => f.episode_id && f.episode_id === preset.episode_id), rest = all.filter((f) => !near.includes(f) && (!preset.show_id || f.show_id === preset.show_id)), other = all.filter((f) => !near.includes(f) && !rest.includes(f));
    const cells = (l) => h("div", { class: "grid small" }, l.map((f) => { const n = tile(f).cloneNode(true); n.onclick = guard(async () => { await then(f.id); d.close(); }); return n; }));
    const d = modal(heading, [h("div", { class: "row" }, btn([icon("file"), "Upload new"], () => { d.close(); chooseFiles({ ...preset, then }); }, "hot"), btn([icon("draw"), "Draw it"], () => { d.close(); sketch({ ...preset, then }); })), near.length ? [h("h3", {}, "From this episode"), cells(near)] : null, rest.length ? [near.length ? h("h3", {}, "From this show") : null, cells(rest)] : null, other.length ? h("details", {}, h("summary", {}, "From other shows"), cells(other)) : null, !all.length && h("p", { class: "muted" }, "No pictures yet.")], { cls: "wide" });
  }

  // ---- lists ----------------------------------------------------------------
  const none = (ic, t, label, fn) => h("div", { class: "empty" }, h("img", { src: "/workhouse/icon.svg", alt: "", width: 72, height: 72 }), h("p", {}, t), label && btn([icon("plus"), label], fn, "hot"));
  const stageNo = (e) => Math.max(0, STAGES.indexOf(e.data.stage || "Idea"));
  const steps = (e) => h("span", { class: "steps", role: "img", "aria-label": `Stage: ${STAGES[stageNo(e)]}` }, STAGES.map((_, i) => h("i", { class: i <= stageNo(e) ? "on" : "" })));
  const epCover = (e) => pic(doc(e.data.cover) || files((f) => f.episode_id === e.id && f.data.thumb)[0]) || blank(e.show_id);
  const epCard = (e, all, drag) => h("a", { class: "ep", href: "#episode-" + e.id, draggable: drag ? "true" : null, ondragstart: drag && ((ev) => ev.dataTransfer.setData("text/plain", e.id)) }, h("span", { class: "pic" }, epCover(e)), h("strong", {}, title(e)), h("span", { class: "row end nowrap" }, h("span", { class: "sm muted" }, e.data.date && e.data.stage !== "Done" ? `${STAGES[stageNo(e)]}, out ${dateText(e.data.date)}` : STAGES[stageNo(e)]), steps(e)), all && showTag(e.show_id));
  function nextStep(e) {
    const l = shots(e.id), bare = l.filter((s) => !doc(s.data.file)).length;
    if (!e.data.script) return ["Next: write the script", "script", "Open the script"];
    if (!l.length) return ["Next: break the script into shots", "shots", "Open the storyboard"];
    if (bare) return [`${bare} of ${l.length} shots still need a picture or clip`, "shots", "Open the storyboard"];
    return ["Every shot has a picture or clip. Next: edit it together", "files", "Open the files"];
  }
  const iso = () => { const t = new Date(); return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`; };
  function taskRow(t) {
    const late = t.data.due && !t.data.done && t.data.due < iso(), sub = [doc(t.episode_id) && title(doc(t.episode_id)), t.data.due && (late ? "Late, was due " : "Due ") + dateText(t.data.due)].filter(Boolean).join(", ");
    return h("div", { class: "task" + (t.data.done ? " done" : "") }, h("input", { type: "checkbox", checked: t.data.done, "aria-label": "Done: " + title(t), onchange: (e) => setField(t, "done", e.target.checked) }), h("button", { type: "button", class: "t", onclick: () => taskBox(t) }, title(t), sub && h("span", { class: "sm " + (late ? "bad" : "muted") }, sub)), t.data.who && face(t.data.who));
  }
  function quickAdd(label, key, send) {
    const i = h("input", { placeholder: label, "aria-label": label, maxlength: 200, value: drafts.get(key) || "", enterkeyhint: "done", oninput: (e) => drafts.set(key, e.target.value) });
    return h("form", { class: "quickadd", onsubmit: guard(async (e) => { e.preventDefault(); const v = i.value.trim(); if (!v) return i.focus(); drafts.delete(key); i.value = ""; await api("doc", send(v)); await sync(true); [...document.querySelectorAll(".quickadd input")].find((x) => x.placeholder === label)?.focus({ preventScroll: true }); }) }, icon("plus"), i, h("button", { class: "btn small" }, "Add"));
  }
  const taskAdd = (kit = {}) => quickAdd("Add a to-do", "task" + (kit.episode_id || ""), (v) => ({ kind: "task", ...kit, data: { title: v, who: "", due: "", done: false } }));
  const newsRow = (l, fresh) => { const d = doc(l.doc_id), can = d || l.doc_id === "chat"; return h(can ? "button" : "div", can ? { type: "button", class: fresh ? "fresh" : "", onclick: () => (d ? openAny(d) : go("chat")) } : {}, face(l.email), h("span", {}, h("strong", {}, name(l.email)), " " + l.text, h("span", { class: "sm muted" }, " " + ago(l.created_at)))); };

  function taskBox(t) {
    const who = pick("Who", S.members.map((m) => [m.email, m.name]), t.data.who, "Anyone"), ep = epPick(t.episode_id), note = h("span", { class: "saved" });
    who.onchange = guard(() => api("doc/" + t.id, { set: { who: who.value } })); ep.onchange = guard(() => api("doc/" + t.id, { episode_id: ep.value || null }));
    const d = modal("To-do", [field("What needs doing?", auto(t, "title", h("input", { value: t.data.title || "" }), note)), h("div", { class: "row" }, h("div", { class: "grow" }, field("Who", who)), h("div", { class: "grow" }, field("Due", auto(t, "due", h("input", { type: "date", value: t.data.due || "" }), note))), h("div", { class: "grow" }, field("Episode", ep))), h("h3", {}, "Talk"), talk(t.id), h("div", { class: "row end" }, btn([icon("trash"), "Move to trash"], trashIt(t, () => d.close()), "small bad"), btn("Done", () => d.close(), "hot"))]);
  }
  const toEpisode = (d) => add("episode", { show_id: d.show_id || "", data: { title: title(d), pitch: d.data.text || "" }, then: (id) => api("doc/" + d.id, { set: { used: id } }) });
  function ideaBox(d) {
    const note = h("span", { class: "saved" }), show = showPick(d.show_id || ""); show.onchange = guard(() => api("doc/" + d.id, { show_id: show.value || null }));
    const m = modal("Idea", [quiet(d, "title", note, { class: "quiet big", "aria-label": "The idea" }), quiet(d, "text", note, { placeholder: "Say more", "aria-label": "More about it" }, true), h("div", { class: "row end" }, h("div", { class: "row" }, heart(d), doc(d.data.used) ? btn("Open the episode", () => go("episode-" + d.data.used), "small") : btn("Make it an episode", () => { m.close(); setTimeout(() => toEpisode(doc(d.id) || d), 0); }, "small hot")), h("div", { css: { width: "200px" } }, show)), h("h3", {}, "Talk"), talk(d.id), h("div", {}, btn([icon("trash"), "Move to trash"], trashIt(d, () => m.close()), "small bad"))]);
  }
  function promptBox(d) {
    const note = h("span", { class: "saved" }), show = showPick(d.show_id || ""); show.onchange = guard(() => api("doc/" + d.id, { show_id: show.value || null }));
    const m = modal("Prompt", [FORMS.prompt[1].map(([k, l, big]) => field(l, auto(d, k, h(big ? "textarea" : "input", { value: d.data[k] || "" }), note))), field("Show", show), h("div", { class: "row end" }, btn([icon("trash"), "Move to trash"], trashIt(d, () => m.close()), "small bad"), note), h("h3", {}, "Talk"), talk(d.id)]);
  }

  // ---- pages --------------------------------------------------------------
  const crumb = (hash, text) => h("a", { class: "crumb", href: "#" + hash }, icon("back"), text);
  const sect = (t, more, ...kids) => h("section", { class: "stack" }, h("div", { class: "row end" }, h("h2", {}, t), more), kids);
  const showCard = (s) => h("a", { class: "show", href: "#show-" + s.id }, h("span", { class: "pic" }, pic(doc(s.data.cover)) || blank(s.id, "shows")), h("strong", {}, title(s)), h("span", { class: "sm muted" }, `${count(by("episode").filter((e) => e.show_id === s.id).length, "episode")}, ${count(files((f) => f.show_id === s.id).length, "file")}`));
  const newShow = () => h("button", { type: "button", class: "show new", onclick: () => add("show") }, h("span", { class: "pic" }, icon("plus")), h("strong", {}, "New show"));
  const VIEW = { get: (k, d) => ls.get("v-" + k) || d, set: (k, v) => { ls.set("v-" + k, v); draw(); } };
  let newsFrom = null;

  const pages = {
    home() {
      const shows = by("show"), eps = by("episode").filter((e) => e.data.stage !== "Done").sort((a, b) => b.updated_at - a.updated_at), mine = by("task").filter((t) => !t.data.done && (!t.data.who || t.data.who === S.me.email)).sort((a, b) => (a.data.due || "9").localeCompare(b.data.due || "9"));
      if (newsFrom === null) newsFrom = Number(ls.get("news") || 0);
      if (S.log.length) ls.set("news", String(S.log[0].id));
      if (!shows.length) return [h("h1", {}, `Hey ${S.me.name}`), none("shows", "Everything lives inside a show. Make one, then fill it with episodes, characters and pictures.", "New show", () => add("show"))];
      const e = eps[0], done = files((f) => f.data.type === "episode").slice(0, 8);
      const hero = e && (() => { const [msg, tab, label] = nextStep(e); return h("section", { class: "hero" }, h("a", { class: "pic", href: `#episode-${e.id}`, "aria-label": title(e) }, epCover(e)), h("div", { class: "stack" }, h("p", { class: "muted" }, "Pick up where you left off"), h("h2", {}, title(e)), h("div", { class: "row" }, showTag(e.show_id), steps(e), h("span", { class: "sm muted" }, STAGES[stageNo(e)])), h("p", {}, msg), h("div", { class: "row" }, h("a", { class: "btn hot", href: `#episode-${e.id}/${tab}` }, label), eps[1] && h("a", { class: "btn", href: "#show-all/episodes" }, `See all ${eps.length} in the works`)))); })();
      return [h("h1", {}, `Hey ${S.me.name}`), hero, h("div", { class: "two homecols" }, h("div", { class: "stack gap" }, sect("Shows", null, h("div", { class: "cards trio" }, shows.map(showCard))), done.length ? sect("Watch", null, grid(done)) : null),
        h("div", { class: "stack gap" }, sect("Your to-dos", h("a", { href: "#todo" }, "See all"), h("div", {}, taskAdd(), mine.slice(0, 5).map(taskRow), !mine.length && h("p", { class: "muted sm pad8" }, "Nothing waiting on you."))),
          sect("What's new", null, h("div", { class: "news" }, S.log.slice(0, 8).map((l) => newsRow(l, l.id > newsFrom && l.email !== S.me.email)), !S.log.length && h("p", { class: "muted sm" }, "Everything you all do shows up here.")))))];
    },
    shows: () => [h("h1", {}, "Shows"), h("div", { class: "cards" }, by("show").map(showCard), newShow()), h("div", {}, h("a", { class: "btn", href: "#show-all/episodes" }, "See everything from all shows"))],
    todo() {
      const who = VIEW.get("todo", "all"), all = by("task").filter((t) => who === "all" || !t.data.who || t.data.who === S.me.email), open = all.filter((t) => !t.data.done).sort((a, b) => (a.data.due || "9").localeCompare(b.data.due || "9")), done = all.filter((t) => t.data.done).sort((a, b) => b.updated_at - a.updated_at).slice(0, 30);
      return [h("div", { class: "row end" }, h("h1", {}, "To-dos"), seg("Whose", [["all", "Everyone"], ["me", "Mine"]], who, (v) => VIEW.set("todo", v))), h("div", { class: "narrow" }, taskAdd(), open.map(taskRow), !open.length && h("p", { class: "muted pad8" }, "All clear."), done.length ? h("details", {}, h("summary", {}, `Finished (${done.length})`), done.map(taskRow)) : null)];
    },
    chat() {
      ls.set("chat", String(Math.max(0, ...comments("chat").map((c) => c.id)))); if (lastHash !== "chat") setTimeout(() => scrollTo(0, document.body.scrollHeight), 30);
      return [h("div", {}, h("h1", {}, "Chat"), h("p", { class: "muted" }, "For anything that doesn't belong to one episode or picture.")), h("div", { class: "chat narrow" }, talk("chat", null, "Message everyone"), h("span", { id: "chatend" }))];
    },
    people() {
      const nm = h("input", { value: S.me.name, maxlength: 40 }), al = h("input", { type: "checkbox", checked: S.me.alerts }), e1 = h("input", { type: "email", placeholder: "name@example.com", autocomplete: "off", required: true }), n1 = h("input", { placeholder: "Their name", maxlength: 40 });
      const link = location.origin + "/workhouse/";
      return [h("h1", {}, "People and settings"), h("div", { class: "two even" }, h("div", { class: "stack gap" }, sect("Who's in", null, S.members.map((m) => h("div", { class: "row nowrap person" }, face(m.email), h("div", { class: "grow" }, h("strong", {}, m.name), h("div", { class: "sm muted" }, m.email), h("div", { class: "sm muted" }, m.last_seen ? "Last here " + ago(m.last_seen) : "Has not opened it yet")), S.me.admin && m.email !== S.me.email && btn("Remove", guard(async () => { if (await sure(`Remove ${m.name}? Their work stays.`, "Remove")) { await api("members/remove", { email: m.email }); await sync(true); } }), "small bad")))),
        S.me.admin && h("form", { class: "box", onsubmit: act(async (e) => { e.preventDefault(); await api("members", { email: e1.value, name: n1.value }); toast("Added. Now send them the link."); }) }, h("h3", {}, "Let someone in"), field("Name", n1), field("Email they will sign in with", e1), h("div", { class: "row" }, h("button", { class: "btn hot" }, "Add them"), btn([icon("copy"), "Copy the link"], copy(link))), h("p", { class: "sm muted" }, "They open the link, type that email, and get a code. No password. They cannot see your clients."))),
        h("div", { class: "stack gap" }, h("form", { class: "box", onsubmit: act(async (e) => { e.preventDefault(); await api("me", { name: nm.value, alerts: al.checked }); toast("Saved"); }) }, h("h3", {}, "You"), field("Your name", nm), S.mail && h("label", { class: "row nowrap" }, al, h("span", {}, "Email me when the others add or say something (at most every 15 minutes)")), h("div", {}, h("button", { class: "btn hot" }, "Save"))),
          h("div", { class: "box" }, h("h3", {}, "Trash and backups"), h("p", { class: "sm muted" }, "Files are on the Synology in GenvydClients/_Workhouse. Scripts, notes and comments are copied there every night."), h("div", { class: "row" }, btn([icon("trash"), "Open the trash"], guard(trashBox), "small"), h("a", { class: "btn small", href: "/api/work/export", download: "" }, icon("down"), "Download all writing"), btn("Load a starter pack", starter, "small")))))];
    },
  };
  async function trashBox() {
    const r = await api("trash");
    modal("Trash", r.docs.length ? r.docs.map((d) => h("div", { class: "row end nowrap" }, h("span", { class: "grow" }, `${title(d)} (${d.kind === "task" ? "to-do" : d.kind})`), btn("Bring back", guard(async (e) => { const b = e.target; await api(`doc/${d.id}/restore`, {}); b.closest(".row").remove(); }), "small"))) : h("p", {}, "The trash is empty."));
  }

  // ---- a show ---------------------------------------------------------------
  const tabs = (base, list, on) => h("nav", { class: "tabs", "aria-label": "Inside this page" }, list.map(([k, t, n]) => h("a", { class: "t-" + k, href: `#${base}/${k}`, "aria-current": k === on ? "page" : null }, t, n ? h("span", {}, String(n)) : null)));
  function showPage(s, tab) {
    const all = !s, inn = (d) => all || d.show_id === s.id, kit = s ? { show_id: s.id } : {}, base = s ? "show-" + s.id : "show-all";
    const l = { episodes: by("episode").filter(inn), characters: by("character").filter(inn), files: files(inn), ideas: by("idea").filter(inn), prompts: by("prompt").filter(inn) };
    const list = [["episodes", "Episodes"], ["characters", "Characters"], ["files", "Files"], ["ideas", "Ideas"], ["prompts", "Prompts"]].map(([k, t]) => [k, t, l[k].length]);
    if (s) list.push(["about", "About", comments(s.id).filter((c) => !c.done).length]);
    if (!list.some((x) => x[0] === tab)) tab = "episodes";
    const liked = (a, b) => votes(b.id).length - votes(a.id).length || b.created_at - a.created_at;
    const body = {
      episodes() {
        if (!l.episodes.length) return [none("episode", "No episodes yet. Start one, or turn an idea into one.", "New episode", () => add("episode"))];
        const view = VIEW.get("eps", "cards"), act2 = l.episodes.filter((e) => e.data.stage !== "Done").sort((a, b) => stageNo(b) - stageNo(a) || b.updated_at - a.updated_at), done = l.episodes.filter((e) => e.data.stage === "Done").sort((a, b) => b.updated_at - a.updated_at);
        const bar = h("div", { class: "row end" }, seg("View", [["cards", "Cards"], ["board", "Board"]], view, (v) => VIEW.set("eps", v)), btn([icon("plus"), "New episode"], () => add("episode"), "hot"));
        if (view === "board") return [bar, h("div", { class: "board", "data-keep": "board" }, STAGES.map((st) => { const x = l.episodes.filter((e) => STAGES[stageNo(e)] === st); const c = h("section", { class: x.length ? "" : "bare", ondragover: (e) => { e.preventDefault(); c.classList.add("over"); }, ondragleave: () => c.classList.remove("over"), ondrop: (e) => { e.preventDefault(); const d = doc(e.dataTransfer.getData("text/plain")); if (d?.kind === "episode") setField(d, "stage", st); } }, h("h3", {}, st, x.length ? h("span", { class: "muted" }, String(x.length)) : null), x.map((e) => epCard(e, all, true))); return c; }))];
        return [bar, act2.length ? h("div", { class: "cards" }, act2.map((e) => epCard(e, all))) : null, done.length ? sect(act2.length ? "Finished" : "", null, h("div", { class: "cards" }, done.map((e) => epCard(e, all)))) : null];
      },
      characters: () => (l.characters.length ? [h("div", { class: "row end" }, h("p", { class: "muted" }, "One place for everyone's look, voice and habits."), btn([icon("plus"), "New character"], () => add("character"), "hot")), h("div", { class: "cards faces" }, l.characters.map((c) => h("a", { class: "ep", href: "#character-" + c.id }, h("span", { class: "pic" }, charPic(c) || blank(c.show_id, "character")), h("strong", {}, title(c)), h("span", { class: "sm muted" }, c.data.role || ""), all && showTag(c.show_id))))] : [none("character", "Keep everyone's look, voice and habits here so they stay the same in every episode.", "New character", () => add("character"))]),
      files() {
        if (!l.files.length) return [none("file", "Pictures, drawings, clips and finished episodes go here. You can also drop files anywhere on this page.", "Add files", () => upload(kit))];
        const key = "f" + base, box = h("div"), kinds = Object.entries(TYPES).filter(([k]) => l.files.some((f) => f.data.type === k));
        let t = drafts.get(key + "t") || ""; if (!kinds.some(([k]) => k === t)) t = "";
        const paint = () => { const v = (drafts.get(key) || "").toLowerCase(); box.replaceChildren(grid(l.files.filter((f) => (!t || f.data.type === t) && (!v || [title(f), f.data.prompt || "", doc(f.episode_id) ? title(doc(f.episode_id)) : "", doc(f.data.character) ? title(doc(f.data.character)) : ""].join(" ").toLowerCase().includes(v))), h("p", { class: "muted pad8" }, "Nothing matches."))); };
        const q = h("input", { type: "search", placeholder: "Search these files", "aria-label": "Search these files", value: drafts.get(key) || "", oninput: () => { drafts.set(key, q.value); paint(); } });
        paint();
        return [h("div", { class: "row end" }, h("div", { class: "grow find" }, q), h("div", { class: "row" }, btn([icon("draw"), "Draw"], () => sketch(kit)), btn([icon("plus"), "Add files"], () => upload(kit), "hot"))), kinds.length > 1 && seg("Kind", [["", "All"], ...kinds], t, (v) => { t = v; drafts.set(key + "t", v); paint(); }), box];
      },
      ideas: () => [quickAdd("Type an idea. Bad ones count.", "idea" + base, (v) => ({ kind: "idea", ...kit, data: { title: v } })), l.ideas.length ? h("div", { class: "notes" }, l.ideas.sort(liked).map((d) => h("article", { class: doc(d.data.used) ? "used" : "" }, h("button", { type: "button", class: "open", onclick: () => ideaBox(d) }, h("strong", {}, title(d)), d.data.text && h("span", { class: "clamp" }, d.data.text)), h("div", { class: "row end nowrap" }, h("span", { class: "sm muted" }, doc(d.data.used) ? "Now an episode" : name(d.created_by)), h("div", { class: "row nowrap" }, comments(d.id).length ? h("span", { class: "sm muted meta" }, h("span", {}, icon("chat"), comments(d.id).length)) : null, heart(d))), all && showTag(d.show_id)))) : none("idea", "No ideas here yet.")],
      prompts: () => (l.prompts.length ? [h("div", { class: "row end" }, h("p", { class: "muted" }, "Prompts that worked, ready to copy."), btn([icon("plus"), "Save a prompt"], () => add("prompt"), "hot")), h("div", { class: "stack narrow" }, l.prompts.sort(liked).map((p) => h("article", { class: "box prompt" }, h("div", { class: "row end nowrap" }, h("div", { class: "grow" }, h("h3", {}, title(p)), h("span", { class: "sm muted" }, p.data.model || "")), heart(p), btn([icon("copy"), "Copy"], copy(p.data.prompt || ""), "small hot")), h("button", { type: "button", class: "open", title: "Open and edit", onclick: () => promptBox(p) }, h("span", { class: "clamp" }, p.data.prompt || ""), p.data.notes && h("span", { class: "sm muted" }, p.data.notes)), all && showTag(p.show_id))))] : [none("prompt", "Save the prompts that worked, and what you learned from the ones that didn't.", "Save a prompt", () => add("prompt"))]),
      about() { const note = h("span", { class: "saved" }, "Saves by itself"); return [h("div", { class: "two" }, h("div", { class: "stack" }, h("div", { class: "row end" }, h("h2", {}, "What this show is"), note), quiet(s, "about", note, { class: "quiet sheet", placeholder: "What is it, who is it for, what are the rules?", "aria-label": "About the show" }, true)), sect("Talk", null, talk(s.id)))]; },
    }[tab]();
    const note = h("span", { class: "saved" });
    return [h("div", { class: "top" }, s ? h("div", { class: "row nowrap" }, h("span", { class: "badge" }, pic(doc(s.data.cover)) || blank(s.id, "shows")), h("div", { class: "grow" }, quiet(s, "title", note, { class: "quiet h1", "aria-label": "Show name" })), note, ibtn("more", "More", (e) => menu(e, [["shows", "About and talk", () => go(base + "/about")], ["file", "Change the cover", () => chooseFile("Pick a cover", async (id) => { await api("doc/" + s.id, { set: { cover: id } }); await sync(true); }, { ...kit, type: "concept" })], S.me.admin && ["trash", "Move show to trash", trashIt(s, () => go("home")), "bad"]]))) : h("h1", {}, "All shows"), tabs(base, list, tab)), body];
  }

  // ---- an episode -------------------------------------------------------------
  function brief(e) {
    const list = shots(e.id), open = comments(e.id).filter((c) => !c.done);
    return [`EPISODE: ${title(e)}`, doc(e.show_id) && `SHOW: ${title(doc(e.show_id))}`, e.data.pitch && `\nPITCH\n${e.data.pitch}`, `\nCHARACTERS\n${by("character").filter((c) => c.show_id === e.show_id).map((c) => `- ${title(c)}: ${[c.data.role, c.data.about, c.data.voice && "Voice: " + c.data.voice, c.data.prompt && "Look: " + c.data.prompt].filter(Boolean).join(". ")}`).join("\n")}`, e.data.script && `\nSCRIPT\n${e.data.script}`, list.length && `\nSHOTS\n${list.map((s, i) => `${i + 1}. ${s.data.what || ""}${s.data.secs ? ` (${s.data.secs}s)` : ""}${s.data.line ? `\n   Line: ${s.data.line}` : ""}${s.data.prompt ? `\n   Prompt: ${s.data.prompt}` : ""}`).join("\n")}`, open.length && `\nOPEN NOTES\n${open.map((c) => `- ${name(c.email)}: ${c.body}`).join("\n")}`].filter(Boolean).join("\n");
  }
  function detailsBox(e) {
    const show = showPick(e.show_id || ""), note = h("span", { class: "saved" }); show.onchange = guard(async () => { await api("doc/" + e.id, { show_id: show.value || null }); note.textContent = "Saved"; });
    modal("Show and release date", [field("Show", show), field("Release date", auto(e, "date", h("input", { type: "date", value: e.data.date || "" }), note)), note]);
  }
  function episodePage(e, tab) {
    const note = h("span", { class: "saved" }), list = shots(e.id), fs = files((f) => f.episode_id === e.id), finals = fs.filter((f) => f.data.type === "episode"), kit = { episode_id: e.id, show_id: e.show_id || "" }, open = comments(e.id).filter((c) => !c.done).length, tasks = by("task").filter((t) => t.episode_id === e.id).sort((a, b) => Number(!!a.data.done) - Number(!!b.data.done));
    const items = [finals.length && ["watch", "Watch"], ["script", "Script"], ["shots", "Storyboard", list.length], ["files", "Files", fs.length], !isWide() && ["talk", "Talk", open + tasks.filter((t) => !t.data.done).length]].filter(Boolean);
    if (!items.some((x) => x[0] === tab)) tab = finals.length && (e.data.stage === "Done" || !e.data.script) ? "watch" : "script";
    const side = () => [sect("Talk", null, talk(e.id)), sect("To-dos", null, h("div", {}, taskAdd(kit), tasks.map(taskRow)))];
    const rail = () => { const v = VIEW.get("rail", "pics"); return [seg("Beside the board", [["pics", "Pictures"], ["talk", open ? `Talk ${open}` : "Talk"]], v, (x) => VIEW.set("rail", x)), v === "talk" ? side() : picTray(e, kit)]; };
    const body = {
      watch: () => finals.map((f) => h("figure", { class: "player" }, h("video", { src: src(f), controls: true, playsinline: true, preload: "metadata", poster: thumb(f) }), h("figcaption", { class: "row end" }, h("strong", {}, title(f)), btn("Comment on it", () => openFile(f.id), "small")))),
      script: () => { const box = auto(e, "script", h("textarea", { id: "script", class: "quiet sheet", value: e.data.script || "", placeholder: "Scene 1.\n\nZIP: Hi, ice!", "aria-label": "Script" }), note); return [h("div", { class: "stack" }, h("h3", {}, "Pitch"), quiet(e, "pitch", note, { placeholder: "What happens, and why is it funny?", "aria-label": "Pitch" }, true)), h("div", { class: "stack" }, h("div", { class: "row end" }, h("h3", {}, "Script"), btn([icon("clock"), "Older versions"], older(e, "script", () => box), "small")), box)]; },
      shots: () => storyboard(e, list, kit),
      files: () => [h("div", { class: "row end" }, h("p", { class: "muted" }, "Drawings, stills and clips for this episode."), h("div", { class: "row" }, btn([icon("draw"), "Draw"], () => sketch(kit)), btn([icon("plus"), "Add files"], () => upload(kit), "hot"))), grid(fs, none("file", "Nothing here yet. You can drop files anywhere on this page."))],
      talk: side,
    }[tab]();
    const at = stageNo(e);
    return [h("div", { class: "top" }, crumb(showHash(e.show_id, "episodes"), doc(e.show_id) ? title(doc(e.show_id)) : "All shows"), h("div", { class: "row nowrap" }, h("div", { class: "grow" }, quiet(e, "title", note, { class: "quiet h1", "aria-label": "Episode title" })), note, heart(e), ibtn("more", "More", (ev) => menu(ev, [["copy", "Copy it all for Claude", copy(() => brief(doc(e.id) || e))], ["file", "Change the cover", () => chooseFile("Pick a cover", async (id) => { await api("doc/" + e.id, { set: { cover: id } }); await sync(true); }, { ...kit, type: "concept" })], ["clock", e.data.date ? `Out ${dateText(e.data.date)}` : "Set the show or release date", () => detailsBox(e)], ["trash", "Move to trash", trashIt(e, () => go(showHash(e.show_id, "episodes"))), "bad"]]))),
      h("div", { class: "stages", role: "group", "aria-label": "Stage" }, STAGES.map((st, i) => h("button", { type: "button", class: i < at ? "past" : "", "aria-pressed": String(i === at), title: `Move to ${st}`, onclick: () => setField(e, "stage", st) }, st))), tabs("episode-" + e.id, items, tab)),
      tab === "shots" ? boardDrag(h("div", { class: isWide() ? "withside" : "" }, h("div", { class: "stack gap" }, body), isWide() && h("aside", { class: "rail", "data-ykeep": "rail" }, tab === "shots" ? rail() : side())), e) : h("div", { class: isWide() ? "withside" : "" }, h("div", { class: "stack gap" }, body), isWide() && h("aside", { class: "rail", "data-ykeep": "rail" }, tab === "shots" ? rail() : side()))];
  }
  const DOT = { "To do": "", "Making it": "making", "Got it": "got", Redo: "redo" };
  const aside = (ep) => by("shot").filter((s) => s.episode_id === ep && s.data.aside).sort((a, b) => (a.data.ord || 0) - (b.data.ord || 0));
  const undo = []; // ways back from the last few moves on the board
  /** Save some shots: change the screen first, then the server. */
  async function saveShots(changes) {
    for (const [id, set] of changes) { const x = doc(id); if (x) Object.assign(x.data, set); }
    draw();
    try { for (const [id, set] of changes) await api("doc/" + id, { set }); } finally { await sync(true); }
  }
  /** Same, and remember how it was, so Undo can put it back. */
  async function change(changes, made) {
    const was = changes.map(([id, set]) => [id, Object.fromEntries(Object.keys(set).map((k) => [k, doc(id)?.data[k] ?? null]))]);
    undo.push(async () => { if (made) await api(`doc/${made}/trash`, {}); await saveShots(was.filter(([id]) => doc(id))); }); if (undo.length > 30) undo.shift();
    await saveShots(changes);
  }
  /** Order numbers that put something in front of a shot (or last). Renumbers the rest only when it has to. */
  function slot(list, before) {
    const i = before ? list.findIndex((s) => s.id === before) : list.length, a = list[i - 1]?.data.ord, b = list[i]?.data.ord;
    const mid = !list.length ? 1 : a == null ? b - 1 : b == null ? a + 1 : (a + b) / 2;
    if (Number.isFinite(mid) && mid !== a && mid !== b) return [mid, []];
    return [i + 1, list.map((s, n) => [s.id, { ord: n < i ? n + 1 : n + 2 }])];
  }
  async function putShot(ep, id, before) {
    if (before === id) return;
    const all = shots(ep), at = all.findIndex((s) => s.id === id); if (at >= 0 && (all[at + 1]?.id || null) === (before || null)) return;
    const [ord, rest] = slot(all.filter((s) => s.id !== id), before);
    await change([...rest, [id, { ord, aside: false }]]);
  }
  async function placeShot(ep, id, to) { const list = shots(ep).filter((s) => s.id !== id); if (to >= 0 && to <= list.length) await putShot(ep, id, list[to]?.id); }
  async function makeShot(e, before, data = {}) {
    const [ord, rest] = slot(shots(e.id), before), r = await api("doc", { kind: "shot", episode_id: e.id, show_id: e.show_id || null, data: { what: "", secs: 5, status: "To do", ...data, ord } });
    await sync(true); await change(rest, r.id); return r.id;
  }

  /** Dragging that works with a mouse, a pen and a finger (hold, then move). */
  function boardDrag(root, e) {
    root.addEventListener("dragstart", (ev) => ev.preventDefault());
    root.addEventListener("pointerdown", (ev) => {
      const from = ev.target.closest("[data-shot],[data-pic]"); if (!from || ev.button || dragging) return;
      const touch = ev.pointerType === "touch", x0 = ev.clientX, y0 = ev.clientY; let x = x0, y = y0, on = false, ghost, drop = null, raf, timer;
      const clear = () => root.querySelectorAll(".before,.after,.onto,.over").forEach((n) => n.classList.remove("before", "after", "onto", "over"));
      const aim = () => {
        clear(); drop = null;
        const el = document.elementFromPoint(x, y); if (!el || el.closest(".shelf,.rail")) return;
        const off = el.closest("[data-aside]"); if (off && from.dataset.shot) { off.classList.add("over"); drop = { aside: true }; return; }
        const box = el.closest(".frames"); if (!box) return;
        const cells = [...box.querySelectorAll("[data-shot]")]; if (!cells.length) { drop = { before: null }; return; }
        const far = (r) => Math.hypot(Math.max(r.left - x, 0, x - r.right), Math.max(r.top - y, 0, y - r.bottom) * 3);
        const cell = el.closest("[data-shot]") || cells.reduce((a, c) => (far(c.getBoundingClientRect()) < far(a.getBoundingClientRect()) ? c : a)), r = cell.getBoundingClientRect(), p = (x - r.left) / r.width, i = cells.indexOf(cell);
        if (from.dataset.pic && p > 0.22 && p < 0.78) { cell.classList.add("onto"); drop = { onto: cell.dataset.shot }; return; }
        // Dropped on the middle of a frame, a shot takes that frame's place.
        const own = cells.indexOf(from), first = p < (own < 0 || from.dataset.pic ? 0.5 : own < i ? 0.3 : 0.7);
        cell.classList.add(first ? "before" : "after"); drop = { before: first ? cell.dataset.shot : cells[i + 1]?.dataset.shot || null };
      };
      let armed = false; // no scrolling until the finger has left the edge it started from
      const tick = () => { let up = 80 - y, down = y - (innerHeight - (isWide() ? 60 : 165)); if (up <= 0 && down <= 0) armed = true; if (!armed) up = down = 0; if (up > 0) scrollBy(0, -Math.min(18, up / 3)); else if (down > 0) scrollBy(0, Math.min(18, down / 3)); if (up > 0 || down > 0) aim(); raf = requestAnimationFrame(tick); };
      const lift = () => {
        on = dragging = true; const p = from.querySelector(".pic") || from, w = Math.min(p.getBoundingClientRect().width, 210);
        ghost = h("div", { class: "ghost", css: { width: w + "px" } }, p.cloneNode(true)); document.body.append(ghost); from.classList.add("lifted"); document.body.classList.add("grabbing"); navigator.vibrate?.(12); show(); raf = requestAnimationFrame(tick);
      };
      const show = () => { ghost.style.transform = `translate(${x}px,${y}px) translate(-50%,-55%) rotate(-2deg)`; aim(); };
      const move = (m) => { if (m.pointerId !== ev.pointerId) return; x = m.clientX; y = m.clientY; if (on) return show(); if (Math.hypot(x - x0, y - y0) > 7) { if (touch) end(); else lift(); } };
      const hold = (t) => { if (on) t.preventDefault(); };
      const key = (k) => { if (k.key === "Escape") { drop = null; end(); } };
      const end = () => {
        clearTimeout(timer); cancelAnimationFrame(raf); clear(); ghost?.remove(); from.classList.remove("lifted"); document.body.classList.remove("grabbing");
        removeEventListener("pointermove", move); removeEventListener("pointerup", done); removeEventListener("pointercancel", stop); removeEventListener("keydown", key); document.removeEventListener("touchmove", hold); root.removeEventListener("contextmenu", menuOff);
        dragging = false;
      };
      const stop = () => { drop = null; end(); };
      const menuOff = (c) => { if (touch) c.preventDefault(); };
      const done = guard(async (u) => {
        if (u.pointerId !== ev.pointerId) return; const was = on, d = drop; end(); if (!was) return;
        // The click that follows a drag is not a tap on the frame.
        const eat = (c) => { c.preventDefault(); c.stopPropagation(); }; addEventListener("click", eat, true); setTimeout(() => removeEventListener("click", eat, true), 60);
        if (!d) return; const { shot, pic: file } = from.dataset;
        if (shot) { if (d.aside) { if (!doc(shot).data.aside) await change([[shot, { aside: true }]]); } else await putShot(e.id, shot, d.before); }
        else if (d.onto) await change([[d.onto, { file }]]); else await makeShot(e, d.before, { file });
      });
      addEventListener("pointermove", move); addEventListener("pointerup", done); addEventListener("pointercancel", stop); addEventListener("keydown", key); document.addEventListener("touchmove", hold, { passive: false }); root.addEventListener("contextmenu", menuOff);
      if (touch) timer = setTimeout(lift, 280);
    });
    return root;
  }

  const still = (f) => pic(f, { draggable: "false" });
  function frame(s, i, ids) {
    const f = doc(s.data.file), n = comments(s.id).length;
    return h("button", { type: "button", class: "frame", "data-shot": s.id, onclick: () => openShot(s.id, ids) },
      h("span", { class: "pic" }, still(f) || h("span", { class: "todo" }, icon("file"), "Needs a picture"), i != null && h("b", {}, String(i + 1)), f && isVid(f) && h("i"), h("em", {}, `${s.data.secs || 0}s`)), h("span", { class: "what" }, s.data.what || "Describe this shot"), s.data.line && h("q", {}, s.data.line), h("span", { class: "sm muted meta" }, h("span", { class: "dot2 " + (DOT[s.data.status] || "") }, s.data.status || "To do"), n ? h("span", {}, icon("chat"), n) : null));
  }
  /** The pictures you can drag onto the board. */
  function picTray(e, kit, strip) {
    const used = new Set(shots(e.id).map((s) => s.data.file)), key = "pt", box = h("div", { class: strip ? "strip2" : "tray2", "data-keep": strip ? "strip" : null });
    const all = files((f) => thumb(f) && f.data.type !== "episode"), rank = (f) => (f.episode_id === e.id ? 0 : f.show_id === e.show_id ? 1 : 2), pool = all.filter((f) => rank(f) < 2 || drafts.get(key)).sort((a, b) => rank(a) - rank(b) || b.created_at - a.created_at);
    const paint = () => { const q = (drafts.get(key) || "").toLowerCase(), l = (q ? all : pool).filter((f) => !q || [title(f), f.data.prompt, doc(f.data.character) && title(doc(f.data.character))].join(" ").toLowerCase().includes(q)).slice(0, 80); box.replaceChildren(...(l.length ? l.map((f) => h("button", { type: "button", class: "drag" + (used.has(f.id) ? " used" : ""), "data-pic": f.id, title: title(f), onclick: () => openFile(f.id, l.map((x) => x.id)) }, h("span", { class: "pic" }, still(f), used.has(f.id) && h("u", {}, "Used"), isVid(f) && h("i")), !strip && h("span", { class: "sm" }, title(f)))) : [h("p", { class: "muted sm" }, q ? "Nothing matches." : "No pictures yet.")])); };
    paint();
    if (strip) return box;
    const q = h("input", { type: "search", placeholder: "Search pictures", "aria-label": "Search pictures", value: drafts.get(key) || "", oninput: () => { drafts.set(key, q.value); paint(); } });
    return h("div", { class: "stack" }, h("p", { class: "sm muted" }, "Drag one onto a frame, or between two frames to make a new shot."), h("div", { class: "row" }, btn([icon("plus"), "Add"], () => upload(kit), "small hot"), btn([icon("draw"), "Draw"], () => sketch(kit), "small")), q, box);
  }
  function storyboard(e, list, kit) {
    const newShot = guard(async () => { const id = await makeShot(e, null); openShot(id); }), parked = aside(e.id), tall = e.data.shape === "tall", big = VIEW.get("board", "small") === "big", ids = list.map((s) => s.id), off = parked.map((s) => s.id);
    const secs = list.reduce((n, s) => n + (Number(s.data.secs) || 0), 0), bare = list.filter((s) => !doc(s.data.file)).length, shelf = !isWide() && VIEW.get("shelf", "") === "on";
    const back = h("button", { type: "button", class: "btn small", disabled: !undo.length, onclick: guard(async () => { const f = undo.pop(); if (f) await f(); }) }, icon("undo"), isWide() ? "Undo" : ""); back.setAttribute("aria-label", "Undo the last move");
    const root = h("div", { class: "stack gap boardroot" },
      h("div", { class: "stack" }, h("div", { class: "row end" }, h("div", { class: "row" }, btn([icon("play"), "Play it through"], () => playThrough(e), "hot", { disabled: !list.length }), back, !isWide() && btn([icon("file"), "Pictures"], () => VIEW.set("shelf", shelf ? "" : "on"), shelf ? "on" : "", { "aria-pressed": String(shelf) })),
        h("div", { class: "row" }, seg("Shape", [["wide", "Wide"], ["tall", "Tall"]], tall ? "tall" : "wide", (v) => setField(e, "shape", v)), isWide() && seg("Size", [["small", "Small"], ["big", "Big"]], big ? "big" : "small", (v) => VIEW.set("board", v)), ibtn("more", "Storyboard options", (ev) => menu(ev, [["copy", "Copy all prompts", copy(() => list.map((s, i) => `Shot ${i + 1}\n${s.data.prompt || "(no prompt yet)"}`).join("\n\n"))], ["plus", "Add an empty shot", newShot]])))),
        list.length ? h("div", { class: "strip", "aria-label": "Timing" }, list.map((s, i) => h("button", { type: "button", css: { "flex-grow": Math.max(1, Number(s.data.secs) || 0) }, "aria-label": `Shot ${i + 1}, ${s.data.secs || 0} seconds`, title: `Shot ${i + 1}, ${s.data.secs || 0}s`, onclick: () => { const c = root.querySelector(`[data-shot="${s.id}"]`); c?.scrollIntoView({ block: "center" }); c?.classList.add("found2"); setTimeout(() => c?.classList.remove("found2"), 1200); } }, still(doc(s.data.file)), h("b", {}, String(i + 1))))) : null,
        h("p", { class: "muted sm" }, `${count(list.length, "shot")}, ${clock(secs)} long${bare ? `, ${bare} still ${bare === 1 ? "needs" : "need"} a picture` : ""}. ${matchMedia("(hover:hover)").matches ? "Drag frames to rearrange them." : "Hold a frame, then drag it to rearrange."}`)),
      h("div", { class: `frames${tall ? " tallf" : ""}${big && isWide() ? " bigf" : ""}` }, list.map((s, i) => frame(s, i, ids)), h("button", { type: "button", class: "frame new", onclick: newShot }, h("span", { class: "pic" }, icon("plus")), h("span", { class: "what" }, "Add a shot"))),
      h("section", { class: "asides stack", "data-aside": "" }, h("div", {}, h("h3", {}, "Set aside"), h("p", { class: "sm muted" }, "Drag shots here to try the episode without them. Drag them back any time.")), parked.length ? h("div", { class: `parked${tall ? " tallf" : ""}` }, parked.map((s) => frame(s, null, off))) : null),
      shelf ? h("div", { class: "shelf" }, picTray(e, kit, true), ibtn("plus", "Add pictures", () => upload(kit))) : null);
    return [root];
  }

  /** Plays the board like a rough cut: each picture for its seconds, clips moving, lines as captions. */
  function playThrough(e, from = 0) {
    const list = shots(e.id); if (!list.length) return;
    let i = from, t = 0, last = 0, going = true, raf, aloud = ls.get("aloud") === "1";
    const screen = h("div", { class: "screen" + (e.data.shape === "tall" ? " tallf" : "") }), cap = h("p", { class: "cap" }), bars = list.map((s, n) => h("button", { type: "button", "aria-label": `Shot ${n + 1}`, css: { "flex-grow": Math.max(1, Number(s.data.secs) || 0) }, onclick: () => show(n) }, h("span"))), info = h("span", { class: "sm" });
    const hush = () => { try { speechSynthesis.cancel(); } catch { /* no voices here */ } };
    const say = (s) => { hush(); if (!aloud || !s.data.line) return; try { speechSynthesis.speak(new SpeechSynthesisUtterance(s.data.line.replace(/(^|\n)\s*[A-Z][A-Z '&]+(\([^)]*\))?:/g, "$1"))); } catch { /* no voices here */ } };
    const show = (n) => {
      i = Math.max(0, Math.min(list.length - 1, n)); t = 0; const s = list[i], f = doc(s.data.file), small = f && thumb(f);
      screen.querySelectorAll("video").forEach((v) => v.pause());
      if (f && isVid(f)) { const v = h("video", { src: src(f), poster: small, playsinline: true }); screen.replaceChildren(v); v.volume = aloud ? 0.25 : 1; if (going) v.play().catch(() => { v.muted = true; v.play().catch(() => {}); }); }
      else screen.replaceChildren(f ? h("img", { src: src(f), alt: "", css: small ? { "background-image": `url("${small}")` } : {} }) : h("div", { class: "card2" }, h("strong", {}, `Shot ${i + 1}`), h("p", {}, s.data.what || "Nothing here yet")));
      cap.textContent = s.data.line || ""; cap.hidden = !s.data.line; const nx = doc(list[i + 1]?.data.file); if (nx && isImg(nx)) new Image().src = src(nx); say(s); paint();
    };
    const paint = () => { const s = list[i], secs = Number(s.data.secs) || 3; bars.forEach((b, n) => { b.firstChild.style.width = n < i ? "100%" : n > i ? "0" : Math.min(100, (t / secs) * 100) + "%"; }); info.textContent = `Shot ${i + 1} of ${list.length}`; pause.replaceChildren(icon(going ? "pause" : "play")); pause.setAttribute("aria-label", going ? "Pause" : "Play"); };
    const run = (on) => { going = on; const v = screen.querySelector("video"); if (v) on ? v.play().catch(() => {}) : v.pause(); try { on ? speechSynthesis.resume() : speechSynthesis.pause(); } catch { /* fine */ } paint(); };
    const pause = ibtn("pause", "Pause", () => { if (!going && i === list.length - 1 && t >= (Number(list[i].data.secs) || 3)) { going = true; show(0); } else run(!going); });
    const voice = h("button", { type: "button", class: "btn small", "aria-pressed": String(aloud), onclick: () => { aloud = !aloud; ls.set("aloud", aloud ? "1" : "0"); voice.setAttribute("aria-pressed", String(aloud)); if (aloud) say(list[i]); else hush(); } }, icon("voice"), "Read the lines");
    const tick = (now) => { const dt = last ? Math.min(0.2, (now - last) / 1000) : 0; last = now; if (going) { t += dt; if (t >= (Number(list[i].data.secs) || 3)) { if (i < list.length - 1) show(i + 1); else run(false); } else paint2(); } raf = requestAnimationFrame(tick); };
    const paint2 = () => { bars[i].firstChild.style.width = Math.min(100, (t / (Number(list[i].data.secs) || 3)) * 100) + "%"; };
    const d = modal("Play it through", h("div", { class: "playbox" }, h("div", { class: "row end nowrap" }, h("strong", { class: "grow" }, title(e)), info, ibtn("close", "Close", () => d.close())), h("div", { class: "house" }, screen, cap), h("div", { class: "bars" }, bars), h("div", { class: "row end nowrap" }, h("div", { class: "row nowrap" }, ibtn("back", "Shot before", () => show(i - 1)), pause, ibtn("next", "Next shot", () => show(i + 1))), voice)), { bare: true, cls: "play", light: true, closed: () => { cancelAnimationFrame(raf); hush(); } });
    d.addEventListener("keydown", (k) => { if (k.key === "ArrowRight") show(i + 1); else if (k.key === "ArrowLeft") show(i - 1); else if (k.key === " " && k.target.tagName !== "BUTTON") { k.preventDefault(); pause.click(); } });
    show(i); raf = requestAnimationFrame(tick);
  }
  function openShot(id, ids) {
    const s0 = doc(id); if (!s0) return toast("That shot is in the trash.");
    pager("wide shotbox", "Shot", ids || shots(s0.episode_id).map((s) => s.id), id, (s, nav, again) => {
      const f = doc(s.data.file), note = h("span", { class: "saved" }), order = shots(s.episode_id), i = order.findIndex((x) => x.id === s.id), kit = { episode_id: s.episode_id, show_id: s.show_id || "", type: "shot" };
      const swap = () => chooseFile("Picture or clip for this shot", async (fid) => { await api("doc/" + s.id, { set: { file: fid } }); await sync(true); again(); }, kit);
      const p = auto(s, "prompt", h("textarea", { class: "tall", "aria-label": "Prompt", value: s.data.prompt || "", rows: 4 }), note);
      return [h("div", { class: "head" }, h("div", { class: "row nowrap" }, nav.prev(), h("h2", {}, i < 0 ? "Set aside" : `Shot ${i + 1}`), i >= 0 && h("span", { class: "muted sm" }, `of ${order.length}`), nav.next()), h("div", { class: "row nowrap" }, note, ibtn("more", "More", (ev) => menu(ev, [i > 0 && ["back", "Move earlier", guard(async () => { await placeShot(s.episode_id, s.id, i - 1); again(); })], i >= 0 && i < order.length - 1 && ["next", "Move later", guard(async () => { await placeShot(s.episode_id, s.id, i + 1); again(); })], i >= 0 ? ["down", "Set aside", guard(async () => { await change([[s.id, { aside: true }]]); nav.dlg.close(); })] : ["plus", "Put back on the board", guard(async () => { await putShot(s.episode_id, s.id, null); again(); })], ["trash", "Remove shot", trashIt(s, () => nav.dlg.close()), "bad"]])), nav.close())),
        h("div", { class: "two even" }, h("div", { class: "stack" }, h("div", { class: "stage" }, f ? (isVid(f) ? h("video", { src: src(f), poster: thumb(f), controls: true, playsinline: true, preload: "metadata" }) : h("button", { type: "button", class: "plain", "aria-label": "Open the picture", onclick: () => openFile(f.id) }, pic(f, { loading: null }) || title(f))) : h("button", { type: "button", class: "plain todo", onclick: swap }, icon("file"), "Add a picture or clip")), f && h("div", {}, btn("Swap it", swap, "small")), seg("Status", Object.keys(DOT).map((x) => [x, x]), s.data.status || "To do", guard(async (v) => { s.data.status = v; await api("doc/" + s.id, { set: { status: v } }); })), ),
          h("div", { class: "stack fields" }, field("What we see", auto(s, "what", h("textarea", { value: s.data.what || "", rows: 2 }), note)), field("Line", auto(s, "line", h("textarea", { value: s.data.line || "", rows: 1 }), note)), h("div", { class: "stack" }, h("div", { class: "row end" }, h("strong", {}, "Prompt"), btn([icon("copy"), "Copy"], copy(() => p.value), "small")), p), h("div", { css: { width: "120px" } }, field("Seconds", auto(s, "secs", h("input", { type: "number", min: 0, max: 600, inputmode: "numeric", value: s.data.secs ?? "" }), note)))), h("div", { class: "stack" }, h("h3", {}, "Talk"), talk(s.id)))];
    });
  }

  // ---- a character ------------------------------------------------------------
  const charPic = (c, props) => pic(doc(c.data.cover) || files((f) => f.data.character === c.id && (isImg(f) || f.data.thumb))[0], props);
  function characterPage(c) {
    const pics = files((f) => f.data.character === c.id), note = h("span", { class: "saved" }), kit = { character: c.id, show_id: c.show_id || "", type: "character" }, cov = doc(c.data.cover) || pics.find((f) => thumb(f));
    const p = quiet(c, "prompt", note, { placeholder: "Describe the look the way you would type it into the image tool", "aria-label": "Look, as a prompt" }, true);
    const line = (label, el, more) => h("div", { class: "line" }, h("div", { class: "row end" }, h("strong", {}, label), more), el);
    const back = showHash(c.show_id, "characters");
    return [h("div", { class: "top" }, crumb(back, doc(c.show_id) ? title(doc(c.show_id)) + " characters" : "All characters"), h("div", { class: "row nowrap" }, h("div", { class: "grow" }, quiet(c, "name", note, { class: "quiet h1", "aria-label": "Name" })), note, heart(c), ibtn("more", "More", (e) => menu(e, [["file", "Change the main picture", () => chooseFile("Pick a picture", async (id) => { await api("doc/" + c.id, { set: { cover: id } }); await sync(true); }, kit)], ["shows", "Move to another show", () => { const s = showPick(c.show_id || ""); s.onchange = guard(() => api("doc/" + c.id, { show_id: s.value || null })); modal("Which show?", field("Show", s)); }], ["trash", "Move to trash", trashIt(c, () => go(back)), "bad"]])))),
      h("div", { class: "two flip" }, h("div", { class: "stack" }, cov ? h("button", { type: "button", class: "portrait", "aria-label": "Open the picture", onclick: () => openFile(cov.id, pics.map((f) => f.id)) }, pic(cov, { loading: null })) : h("span", { class: "portrait" }, blank(c.show_id, "character"))),
        h("div", { class: "stack gap fields" }, h("div", { class: "lines" }, line("Who they are", quiet(c, "role", note, { placeholder: "The grump, the hero...", "aria-label": "Who they are" })), line("Personality, habits, running jokes", quiet(c, "about", note, { placeholder: "What are they like?", "aria-label": "Personality" }, true)), line("How they sound", quiet(c, "voice", note, { placeholder: "High and bouncy, slow and sleepy...", "aria-label": "How they sound" })), line("Look, as a prompt", p, h("div", { class: "row" }, btn([icon("clock"), "Older"], older(c, "prompt", () => p), "small"), btn([icon("copy"), "Copy"], copy(() => p.value), "small hot")))),
          sect("Pictures", h("div", { class: "row" }, btn([icon("draw"), "Draw"], () => sketch(kit), "small"), btn([icon("plus"), "Add"], () => upload(kit), "small hot")), grid(pics, h("p", { class: "muted" }, "Sheets, sketches and test clips go here.")))), sect("Talk", null, talk(c.id)))];
  }

  /** Loads a JSON file of shows, characters, episodes and links to finished files. Safe to run twice. */
  function starter() {
    const input = h("input", { type: "file", accept: ".json,application/json" }), out = h("div", { class: "stack" });
    input.onchange = guard(async () => {
      const pack = JSON.parse(await input.files[0].text());
      if (pack.app !== "workhouse-starter" || !Array.isArray(pack.docs)) throw new Error("That is not a starter pack file.");
      const all = [...pack.docs, ...(pack.files || [])], bar = h("progress", { max: all.length, value: 0 }), msg = h("p"); out.replaceChildren(msg, bar);
      const bad = []; input.disabled = true;
      for (const d of all) {
        msg.textContent = `Adding ${d.data?.title || d.data?.name || d.name || "..."}`;
        try { await api(d.url ? "import" : "doc", { ...d, quiet: true }); } catch (e) { if (e.login) throw e; bad.push(`${d.name || d.data?.title}: ${e.message}`); }
        bar.value++;
      }
      await sync(true);
      msg.textContent = "Making previews...";
      for (const d of pack.files || []) { const f = doc(d.id); if (f && !f.data.thumb) await sendThumb(f.id, await makeThumb(src(f), f.data.mime)); }
      for (const [id, cover] of Object.entries(pack.covers || {})) if (doc(id) && doc(cover) && !doc(id).data.cover) await api("doc/" + id, { set: { cover } }).catch(() => {});
      await sync(true); input.disabled = false;
      out.replaceChildren(h("h3", {}, bad.length ? "Mostly loaded" : "All loaded"), bad.map((b) => h("p", {}, b)), bad.length ? h("p", { class: "muted" }, "Load the same file again to retry just the missing ones.") : "");
    });
    modal("Load a starter pack", [h("p", {}, "Pick the starter pack file. Keep this open until it finishes."), input, out]);
  }

  // ---- frame --------------------------------------------------------------
  function head() {
    const r = route(), d = doc(r.id), here = d?.kind === "show" ? d.id : d?.show_id, seen = Number(ls.get("chat") || 0), fresh = r.key === "chat" ? 0 : comments("chat").filter((c) => c.id > seen && c.email !== S.me.email).length, todo = by("task").filter((t) => !t.data.done && (!t.data.who || t.data.who === S.me.email)).length, news = r.key === "home" ? 0 : S.log.filter((l) => l.id > Number(ls.get("news") || 0) && l.email !== S.me.email).length;
    const item = (hash, ic, t, on, n) => h("a", { href: "#" + hash, "aria-current": on ? "page" : null }, ic, h("span", {}, t), n ? h("b", {}, String(n)) : null);
    const faces = () => S.members.filter((m) => m.last_seen).map((m) => { const on = S.now - m.last_seen < 45000, f = face(m.email, on ? "" : "away"); f.title = on ? `${m.name} is here` : `${m.name} was here ${ago(m.last_seen)}`; return f; });
    const inShow = r.key === "shows" || r.key === "show" || r.key === "episode" || r.key === "character" || r.key === "file";
    const k = JSON.stringify([r, here, fresh, todo, news, by("show").map((s) => [s.id, title(s), s.data.cover]), S.members.map((m) => [m.email, m.name, S.now - m.last_seen < 45000])]);
    if (head.k === k) return; head.k = k;
    $("#side").replaceChildren(h("a", { class: "logo", href: "#home" }, h("img", { src: "/workhouse/icon.svg", alt: "", width: 38, height: 38 }), "The Workhouse"),
      h("button", { type: "button", class: "newbtn", onclick: addMenu }, icon("plus"), "Add"), h("button", { type: "button", class: "searchbtn", onclick: finder }, icon("search"), "Search", h("kbd", {}, "/")),
      h("nav", { "aria-label": "Main" }, item("home", icon("home"), "Home", r.key === "home", news), item("chat", icon("chat"), "Chat", r.key === "chat", fresh), item("todo", icon("todo"), "To-dos", r.key === "todo", todo),
        h("p", {}, "Shows"), by("show").map((s) => item("show-" + s.id, h("span", { class: "chip" }, pic(doc(s.data.cover)) || blank(s.id, "shows")), title(s), here === s.id)), item("show-all/episodes", icon("shows"), "All shows", r.id === "all"), h("button", { type: "button", onclick: () => add("show") }, icon("plus"), h("span", {}, "New show"))),
      h("a", { class: "me", href: "#people", "aria-current": r.key === "people" ? "page" : null }, h("span", { class: "here" }, faces()), h("span", {}, "People and settings")));
    $("#bar").replaceChildren(h("a", { class: "logo", href: "#home" }, h("img", { src: "/workhouse/icon.svg", alt: "", width: 34, height: 34 }), "The Workhouse"), ibtn("search", "Search", finder), h("a", { class: "here", href: "#people", "aria-label": "People and settings" }, faces()));
    $("#tabs").replaceChildren(item("home", icon("home"), "Home", r.key === "home", news), item("shows", icon("shows"), "Shows", inShow), h("button", { type: "button", "aria-label": "Add", onclick: addMenu }, icon("plus")), item("chat", icon("chat"), "Chat", r.key === "chat", fresh), item("todo", icon("todo"), "To-dos", r.key === "todo", todo));
  }
  let lastHash;
  function draw() {
    if (!S.me) return;
    stale = false;
    const hash = location.hash.slice(1) || "home", r = route();
    if (r.key !== "home") newsFrom = null;
    if (lastHash && lastHash.split("/")[0] !== hash.split("/")[0]) undo.length = 0;
    let out;
    if (r.key === "file") { const f = doc(r.id); out = showPage(doc(f?.show_id), "files"); if (hash !== lastHash) setTimeout(() => openFile(r.id), 0); }
    else if (r.key === "show") out = r.id === "all" ? showPage(null, r.tab) : doc(r.id)?.kind === "show" ? showPage(doc(r.id), r.tab) : null;
    else if (r.id) { const d = doc(r.id); out = d?.kind === r.key ? { episode: episodePage, character: characterPage }[r.key]?.(d, r.tab) : null; }
    else out = (pages[r.key] || pages.home)();
    if (!out) out = [none("home", "That was moved to the trash or does not exist."), h("div", { class: "row mid" }, btn("Go home", () => go("home")))];
    head();
    const kids = out.flat(5).filter(Boolean), y = scrollY, keep = Object.fromEntries([...app.querySelectorAll("[data-keep]")].map((x) => [x.dataset.keep, x.scrollLeft]));
    // Reuse pictures that are already on screen, so a refresh never makes them blink.
    const pool = new Map(); app.querySelectorAll("img").forEach((i) => { const a = pool.get(i.src) || []; a.push(i); pool.set(i.src, a); });
    for (const k of kids) k.querySelectorAll?.("img").forEach((i) => { const old = pool.get(i.src)?.pop(); if (old) { old.className = i.className; i.replaceWith(old); } });
    const ry = $(".rail", app)?.scrollTop || 0;
    app.replaceChildren(...kids);
    if ($(".rail", app)) $(".rail", app).scrollTop = ry;
    grow(app);
    app.querySelectorAll("[data-keep]").forEach((x) => { x.scrollLeft = keep[x.dataset.keep] || 0; });
    // Moving between the tabs of one page keeps you where the tabs are.
    if (hash !== lastHash) { const same = lastHash && hash.split("/")[0] === lastHash.split("/")[0]; if (same) { const t = $(".tabs", app); scrollTo(0, Math.min(y, t ? t.offsetTop : 0)); } else if (r.key !== "chat") scrollTo(0, 0); } else scrollTo(0, y);
    lastHash = hash;
    const a = $(".tabs [aria-current]", app); if (a) a.parentNode.scrollLeft = a.offsetLeft - a.parentNode.clientWidth / 2 + a.offsetWidth / 2;
  }
  /** Writing boxes grow with what is in them. Newer browsers do this in CSS. */
  const canGrow = CSS.supports("field-sizing", "content");
  const fit = (t) => { const y = scrollY; t.style.height = "auto"; t.style.height = t.scrollHeight + 4 + "px"; if (scrollY !== y) scrollTo(0, y); };
  function grow(root) { if (!canGrow) root.querySelectorAll("textarea").forEach(fit); }
  if (!canGrow) { document.addEventListener("input", (e) => { if (e.target.tagName === "TEXTAREA") fit(e.target); }); new MutationObserver((l) => l.forEach((m) => m.addedNodes.forEach((n) => n.nodeType === 1 && n.closest?.("dialog") && setTimeout(() => grow(n), 0)))).observe(document.body, { childList: true, subtree: true }); }
  addEventListener("hashchange", moved);
  // Drop files anywhere on the page to add them.
  const hasFiles = (e) => e.dataTransfer?.types?.includes("Files");
  addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); document.body.classList.add("dropping"); } });
  addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
  addEventListener("drop", (e) => { document.body.classList.remove("dropping"); if (!e.dataTransfer?.files?.length) return; e.preventDefault(); const f = e.target.closest?.("[data-shot]")?.dataset.shot, c = ctx(); upload(f ? { ...c, type: "shot", then: (id) => change([[f, { file: id }]]) } : c, f ? [e.dataTransfer.files[0]] : [...e.dataTransfer.files]); });

  sync().catch((e) => { document.body.classList.add("shut"); app.replaceChildren(h("div", { class: "empty" }, h("h2", {}, e.status === 403 ? "Not on the list yet" : "Could not open the Workhouse"), h("p", {}, e.message), btn("Try again", () => location.reload(), "hot"), h("a", { href: "/cdn-cgi/access/logout" }, "Sign in with a different email"))); });
  setInterval(() => { if (!document.hidden && S.me) sync().catch((e) => { if (e.login) toast(e.message); }); }, 12000);
})();
