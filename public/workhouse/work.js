/* The Workhouse. Plain JS, no build step. All text from people goes in as text nodes, never HTML. */
(() => {
  "use strict";
  const $ = (s, r = document) => r.querySelector(s);
  const app = $("#app");
  let S = { rev: 0, docs: [], comments: [], votes: [], log: [], members: [], me: null };
  const drafts = new Map(); // unsent comments survive a refresh of the page contents
  const TYPES = { concept: "Concept art", character: "Character", set: "Place or set", shot: "Shot still", clip: "Clip", episode: "Finished episode", intro: "Intro or theme song", audio: "Sound or music", other: "Other" };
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
  const nat = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;

  // ---- versions and kinds ---------------------------------------------------
  // Same idea as the client portal: "Hero", "Hero v2" and "Hero v3" in the same episode are one thing with three
  // versions. "New version" also ties a file to the others by hand (data.stack, data.ver), so any name works.
  const VER = /(?:^|[\s_\-.(\[])(?:v|ver|version|rev)\s*\.?\s*(\d{1,3})(?=$|[\s_\-.)\]])/i;
  const plain = (n) => n.replace(VER, " ").replace(/\s{2,}/g, " ").trim() || n;
  const verIn = (n) => Number(n.match(VER)?.[1]) || 1;
  let stackMap = null;
  function stackOf(f) {
    if (!stackMap) {
      const up = new Map(), root = (x) => { while (up.has(x)) x = up.get(x); return x; }, join = (a, b) => { a = root(a); b = root(b); if (a !== b) up.set(a, b); };
      const all = by("file").sort((a, b) => a.created_at - b.created_at), lead = new Map();
      for (const x of all) {
        if (x.data.solo) continue;
        join("f:" + x.id, x.id);
        if (x.data.stack) { join("f:" + x.id, String(x.data.stack)); continue; }
        const n = title(x), key = [x.show_id, x.episode_id, (x.data.mime || "").split("/")[0], plain(n).toLowerCase().replace(/[\s_\-.]+/g, " ")].join("|"), l = lead.get(key);
        // Two files with the same name and no version number are two different files, so they stay apart.
        if (!l) lead.set(key, { id: x.id, vers: new Set([verIn(n)]) }); else if (!l.vers.has(verIn(n))) { l.vers.add(verIn(n)); join("f:" + x.id, "f:" + l.id); }
      }
      const sets = new Map(); stackMap = new Map();
      for (const x of all) { const k = root("f:" + x.id); if (!sets.has(k)) sets.set(k, []); sets.get(k).push(x); }
      for (const g of sets.values()) {
        const v = (x) => Number(x.data.ver) || verIn(title(x)); g.sort((a, b) => v(a) - v(b) || a.created_at - b.created_at);
        const tidy = new Set(g.map(v)).size === g.length, st = { list: g, last: g[g.length - 1], no: (x) => (tidy ? v(x) : g.indexOf(x) + 1) };
        g.forEach((x) => stackMap.set(x.id, st));
      }
    }
    return stackMap.get(f.id) || { list: [f], last: f, no: () => 1 };
  }
  /** One entry for each thing, its newest version, in the order given. */
  const newest = (list) => [...new Set(list.map((f) => stackOf(f).last))];
  const verTag = (st) => st.list.length > 1 && h("span", { class: "ver" }, `v${st.no(st.last)}, ${st.list.length} versions`);
  const newVersion = (f, then) => { const st = stackOf(f), n = Math.max(...st.list.map(st.no)) + 1; chooseFiles({ show_id: f.show_id, episode_id: f.episode_id, character: f.data.character, as: `${plain(title(st.last))} v${n}`, keep: { type: f.data.type || "other", stack: st.list[0].id, ver: n }, then }); };
  const EKIND = { episode: "Episode", intro: "Intro", short: "Short" };
  const ekind = (e) => (EKIND[e.data.type] ? e.data.type : /\b(intros?|theme songs?|title ideas|opening)\b/i.test(title(e)) ? "intro" : "episode");
  const isFinal = (f) => f.data.type === "episode" || f.data.type === "intro";
  const fkind = (f) => (f.data.type === "episode" && doc(f.episode_id) && ekind(doc(f.episode_id)) === "intro" ? "intro" : TYPES[f.data.type] ? f.data.type : "other");
  const videos = (e) => newest(files((f) => f.episode_id === e.id && isFinal(f))).sort((a, b) => nat(title(a), title(b)));
  /** Who likes it. A like on any version counts for the whole stack. */
  const fans = (d) => new Set((d.kind === "file" ? stackOf(d).list : [d]).flatMap((x) => votes(x.id)).map((v) => v.email));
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
  let busy = false, loadedAll = 0;
  async function sync(force) {
    if (busy && !force) return;
    busy = true;
    // Send anything half typed before the page is redrawn, so a redraw never shows old words.
    if (force) await flush();
    try {
      // Ask only for what changed since this page last looked. Everything is loaded once at the start, when the server
      // says too much changed, and every half hour, so a page can never drift far from the truth.
      const at = encodeURIComponent(location.hash.slice(1) || "home"), whole = !S.me || !S.docs || Date.now() - loadedAll > 30 * 60000;
      // After a click here, look one step back as well, so comments, hearts and takes are always fresh.
      let d = await api(`state?rev=${whole ? 0 : force ? Math.max(1, S.rev - 1) : S.rev}&d=1&at=${at}`);
      if (d.again) d = await api(`state?rev=0&at=${at}`);
      const first = !S.me;
      if (d.delta) {
        const m = new Map(S.docs.map((x) => [x.id, x]));
        for (const id of d.out || []) m.delete(id);
        for (const x of d.docs) m.set(x.id, x);
        d.docs = [...m.values()].sort((a, b) => a.created_at - b.created_at); delete d.delta; delete d.out;
        S = { ...S, ...d };
      } else { if (!d.same) loadedAll = Date.now(); S = d.same ? { ...S, ...d } : d; }
      // Asked for by a click here: draw again even when the server had nothing new, as a whole load used to.
      if (d.same && force) { stackMap = null; head(); draw(); fillThumbs(); return; }
      if (!d.same) for (const [id, x] of fresh) { if (doc(id)) { if (!made.has(id)) fresh.delete(id); } else S.docs.push(x); }
      stackMap = null; head();
      if (!d.same) { if (first || force || (!typing() && !wirePlaying() && !crewPlaying)) draw(); else stale = true; }
      fillThumbs();
    } finally { busy = false; }
  }
  let stale = false, dragging = false, reading = null, crewPlaying = false;
  const fresh = new Map(), made = new Map(); // script lines typed here that the server may not have yet
  const typing = () => { const a = document.activeElement; return dragging || !!reading || !!document.querySelector("dialog[open]") || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) || [...document.querySelectorAll("video,audio")].some((v) => !v.paused); };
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
      if (d.kind === "line" && !doc(d.id) && !fresh.has(d.id)) { saves.delete(id); if (document.contains(el) && val) toast("That line was deleted by someone else."); return; }
      if (note) note.textContent = "Saving...";
      const sent = val;
      try {
        await made.get(d.id);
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
  // A page left open keeps the old Workhouse until it is reloaded, so new buttons would be missing for that person.
  // Every few minutes, and when the page comes back to the front, see whether the site changed, and say so with one bar.
  let builtAs = null, newer = false;
  async function siteCheck() {
    if (newer) return;
    try {
      const r = await fetch("/workhouse/work.js", { method: "HEAD", cache: "no-store" }), tag = r.ok ? r.headers.get("etag") || r.headers.get("last-modified") : null;
      if (!tag) return; if (builtAs === null) { builtAs = tag; return; }
      if (tag === builtAs) return;
      newer = true;
      const bar = h("div", { class: "newbar", role: "status" }, h("span", { class: "grow" }, "The Workhouse was updated. Reload to get the newest buttons and fixes."), h("button", { type: "button", class: "btn small hot", onclick: () => flush().catch(() => {}).then(() => location.reload()) }, "Reload"));
      document.body.append(bar);
    } catch {}
  }
  siteCheck(); setInterval(siteCheck, 240000); document.addEventListener("visibilitychange", () => { if (!document.hidden) siteCheck(); });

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
    send: '<path d="M21 3 10 14M21 3l-7 18-4-7-7-4z"/>',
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
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h9"/>', trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>', up: '<path d="M12 16V5M7 9.500l5-5 5 5M5 20h14"/>', down: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
    play: '<path d="M7 4.500v15l12-7.500z" fill="currentColor"/>', pause: '<path d="M8 5v14M16 5v14" stroke-width="4"/>', undo: '<path d="M8 5L4 9l4 4"/><path d="M4 9h10a5.500 5.500 0 0 1 0 11h-3"/>', voice: '<path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16.500 9a4 4 0 0 1 0 6M19 6.500a8 8 0 0 1 0 11"/>',
    grip: '<path d="M9 6v.1M15 6v.1M9 12v.1M15 12v.1M9 18v.1M15 18v.1" stroke-width="3"/>', action: '<rect x="3" y="9" width="18" height="11" rx="2"/><path d="M3 9l2-5 16 3-.5 2M9 5l1.500 4M15 6l1 3"/>', text: '<path d="M5 6h14M5 11h14M5 16h9"/>',
    book: '<path d="M12 6.500C10 5 7 4.500 3 4.500v13.500c4 0 7 .5 9 2 2-1.500 5-2 9-2V4.500c-4 0-7 .5-9 2zM12 6.500V20"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2.500"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>', unlock: '<rect x="5" y="11" width="14" height="10" rx="2.500"/><path d="M8 11V8a4 4 0 0 1 7.500-2"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', caret: '<path d="M6 9l6 6 6-6"/>', star: '<path d="M12 3l2.700 5.700 6.300.8-4.600 4.300 1.200 6.200L12 17l-5.600 3 1.200-6.200L3 9.500l6.300-.8z"/>', people: '<circle cx="9" cy="8" r="4"/><path d="M2 20a7 7 0 0 1 14 0M16 4a4 4 0 0 1 0 8M18 14a7 7 0 0 1 4 6"/>',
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
    const r = route(), d = doc(r.id) || (S.me && ["home", "pick", "more"].includes(r.key) ? doc(myShow()) : null);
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
      show: () => go("show-" + d.id), guide: () => go("guide-" + d.id), episode: () => go("episode-" + d.id), character: () => go("character-" + d.id),
      shot: () => goAnd(`episode-${d.episode_id}/shots`, () => openShot(d.id)), file: () => openFile(d.id), task: () => taskBox(d), idea: () => ideaBox(d),
      line: () => goAnd(`episode-${d.episode_id}/script`, () => showLine(d.id)),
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
  const sure = (q, yes, more) => new Promise((r) => { let ok = false; const d = modal(q, [more ? h("p", {}, more) : null, h("div", { class: "row" }, btn(yes, () => { ok = true; d.close(); }, "hot"), btn("Cancel", () => d.close()))], { closed: () => r(ok), light: true }); });
  /** Small list of actions: next to the button on a computer, from the bottom on a phone. */
  function menu(e, items) {
    // An item can bring its own picture instead of an icon name.
    const at = e.currentTarget.getBoundingClientRect();
    const d = modal("More", h("div", { class: "items" }, items.filter(Boolean).map(([ic, label, fn, cls]) => h("button", { type: "button", class: cls || "", onclick: () => { d.close(); setTimeout(fn, 0); } }, ic instanceof Node ? ic : icon(ic), label))), { bare: true, cls: "menu", light: true });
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
    guide: ["New page", [["title", "What is it about?"], ["sum", "The point of it, in one line (optional)"]]],
    task: ["New to-do", [["title", "What needs doing?"]]],
    show: ["New show", [["title", "Show name"], ["about", "What is it, and who is it for?", 1]]],
  };
  function add(kind, preset = {}) {
    const [head, fields] = FORMS[kind];
    preset = { ...ctx(), ...preset };
    const els = {};
    const inputs = fields.map(([k, label, big]) => field(label, (els[k] = h(big ? "textarea" : "input", { maxlength: big ? 50000 : 200, value: preset.data?.[k] || "" }))));
    const show = kind !== "show" && kind !== "guide" && showPick(preset.show_id);
    const ep = kind === "task" && epPick(preset.episode_id);
    const sort = kind === "episode" && pick("Kind", Object.entries(EKIND), preset.data?.type || "episode");
    const who = kind === "task" && pick("Who", S.members.map((m) => [m.email, m.name]), "", "Anyone");
    const due = kind === "task" && h("input", { type: "date" });
    const d = modal(head, h("form", { class: "stack", onsubmit: guard(async (e) => {
      e.preventDefault();
      const data = { ...preset.data };
      for (const k in els) data[k] = els[k].value.trim();
      if (!(data.title || data.name)) { toast("Give it a name first."); return; }
      if (kind === "episode") Object.assign(data, { stage: data.stage || "Idea", type: sort.value });
      if (kind === "task") Object.assign(data, { who: who.value, due: due.value, done: false });
      const save = d.querySelector("form > .hot"); save.disabled = true;
      let r; try { r = await api("doc", { kind, data, show_id: show ? show.value : null, episode_id: ep ? ep.value : null }); } finally { save.disabled = false; }
      await sync(true); await preset.then?.(r.id);
      if (kind === "guide") editing = r.id;
      if (["episode", "character", "show", "guide"].includes(kind)) go(`${kind}-${r.id}`); else { d.close(); toast("Added"); }
    }) }, inputs, h("div", { class: "row" }, sort && h("div", { class: "grow" }, field("Kind", sort)), show && by("show").length ? h("div", { class: "grow" }, field("Show", show)) : null, ep && h("div", { class: "grow" }, field("Episode", ep)), who && h("div", { class: "grow" }, field("Who", who)), due && h("div", { class: "grow" }, field("Due", due))), h("button", { class: "btn hot" }, "Save")));
    inputs[0].lastChild.focus();
  }
  function addMenu() {
    const c = ctx(), into = doc(c.episode_id) || doc(c.character) || doc(c.show_id);
    const run = (fn) => () => { d.close(); setTimeout(fn, 0); };
    const item = ([ic, t, sub, fn]) => h("button", { type: "button", onclick: run(fn) }, icon(ic), h("span", {}, h("strong", {}, t), h("span", { class: "sm muted" }, sub)));
    const d = modal(into ? `Add to ${title(into)}` : "Add something", [h("div", { class: "addgrid" }, [
      ["file", "Upload files", "Videos, pictures, songs", () => upload(c)], ["draw", "Drawing", "Sketch it right here", () => sketch(c)], ["idea", "Idea", "One line is plenty", () => add("idea")],
      ["episode", "Episode", "Script, shots and files", () => add("episode")], ["character", "Character", "Look, voice and habits", () => newCharSheet()], ["prompt", "Prompt", "Save one that worked", () => add("prompt")],
      ["todo", "To-do", "For you or the crew", () => add("task")], ["send", "Note to someone", "Waits for them up top", () => tell(into?.kind === "show" ? null : into)], ["shows", "Show", "Start a whole new one", () => add("show")], ["book", "Good to know page", "Research, rules, how-tos", () => add("guide")],
    ].map(item))], { light: true });
  }

  // ---- notes to each other --------------------------------------------------
  const others = () => S.members.filter((m) => m.email !== S.me.email);
  const waiting = () => by("note").filter((n) => n.data.to === S.me.email && !n.data.seen).sort((a, b) => b.created_at - a.created_at);
  const kindName = (d) => ({ show: "Show", episode: "Episode", character: "Character", idea: "Idea", prompt: "Prompt", shot: "Shot", task: "To-do", line: "Script line", guide: "Page" })[d.kind] || TYPES[fkind(d)] || "File";
  const notePic = (d) => (d.kind === "episode" ? epCover(d) : pic(d.kind === "file" ? d : doc(d.data.cover || d.data.file))) || icon({ episode: "episode", character: "character", idea: "idea", show: "shows", guide: "book" }[d.kind] || "file");
  /** "Check this out": send one person a note about what is on screen. */
  function tell(d, who, was) {
    if (!others().length) return toast("Let someone in first, under People and settings.");
    const text = h("textarea", { rows: 3, maxlength: 2000, value: was ? "" : d ? "Check this out!" : "", placeholder: "Check this out!", "aria-label": "Your note" });
    const to = others().length > 1 ? pick("Who is it for?", others().map((m) => [m.email, m.name]), who || others()[0].email) : null, them = () => (to ? to.value : others()[0].email);
    const mail = S.mail && h("input", { type: "checkbox", checked: !was }), nm = h("span", {});
    const words = () => { nm.textContent = `Also email ${name(them())} so they know to look`; }; words(); if (to) to.onchange = words;
    const send = h("button", { class: "btn hot" }, icon("send"), "Send");
    const dlg = modal(was ? `Reply to ${name(who)}` : `Send ${to ? "a note" : name(them()) + " a note"}`, h("form", { class: "stack", onsubmit: guard(async (e) => {
      e.preventDefault(); if (!text.value.trim()) return toast("Write something first."); send.disabled = true;
      try {
        const r = await api("note", { to: them(), text: text.value, about: d?.id || "", mail: !!(mail && mail.checked) });
        if (was) await api(`note/${was}/seen`, {});
        dlg.close(); toast(mail && mail.checked && !r.mailed ? `It is waiting for ${name(them())}, but the email did not go out.` : `Sent. It is waiting for ${name(them())} at the top of the page.`); await sync(true);
      } finally { send.disabled = false; }
    }) }, d && h("div", { class: "notething" }, h("span", { class: "mini" }, notePic(d)), h("span", {}, h("strong", {}, title(d)), h("span", { class: "sm muted" }, kindName(d)))), to && field("Who is it for?", to), text, mail && h("label", { class: "row nowrap" }, mail, nm), send), { light: true });
    text.focus(); text.select();
  }
  const gotIt = (n) => quick(() => { const x = doc(n.id); if (x) x.data.seen = Date.now(); }, `note/${n.id}/seen`, {});
  /** Notes waiting for me. Big on Home, one line everywhere else, until they are opened. */
  function noteBar(home) {
    const list = waiting();
    if (!list.length) return null;
    const open = (n) => { const d = doc(n.data.about); gotIt(n); if (d) openAny(d); };
    if (!home) { const n = list[0], d = doc(n.data.about); return h("div", { class: "notebar", role: "status" }, face(n.created_by), h("span", { class: "grow" }, h("strong", {}, name(n.created_by)), " ", n.data.text), h("button", { type: "button", class: "btn small hot", onclick: () => (d && list.length === 1 ? open(n) : go("home")) }, list.length > 1 ? `See ${list.length} notes` : d ? "Open it" : "Read it")); }
    return h("section", { class: "foryou", "aria-label": "Notes for you" }, h("h2", {}, list.length > 1 ? `${list.length} notes for you` : `${name(list[0].created_by)} sent you something`), list.map((n) => { const d = doc(n.data.about); return h("article", { class: "notecard" }, d && h("button", { type: "button", class: "pic", "aria-label": `Open ${title(d)}`, onclick: () => open(n) }, notePic(d), d.kind === "file" && isVid(d) ? h("i", {}) : null),
      h("div", { class: "stack" }, h("p", { class: "sm" }, h("strong", {}, name(n.created_by)), " " + ago(n.created_at)), h("p", { class: "say" }, n.data.text), d ? h("p", { class: "sm" }, `${kindName(d)}: `, h("strong", {}, title(d))) : n.data.about ? h("p", { class: "sm" }, "What this was about is in the trash now.") : null,
        h("div", { class: "row" }, d && btn("Open it", () => open(n), "hot"), S.members.some((m) => m.email === n.created_by) && btn("Reply", () => tell(d, n.created_by, n.id)), btn("Got it", () => gotIt(n))))); }));
  }
  /** Older notes both ways, with whether they were seen. */
  function noteLog() {
    const list = by("note").filter((n) => n.created_by === S.me.email || n.data.seen).sort((a, b) => b.created_at - a.created_at).slice(0, 12);
    return sect("Notes to each other", others().length ? h("button", { type: "button", class: "link", onclick: () => tell(null) }, "Write one") : null, h("div", { class: "news" }, list.map((n) => { const mine = n.created_by === S.me.email, d = doc(n.data.about); return h(d ? "button" : "div", d ? { type: "button", onclick: () => openAny(d) } : {}, face(n.created_by), h("span", {}, h("strong", {}, mine ? `You to ${name(n.data.to)}` : name(n.created_by)), " " + n.data.text, d ? h("span", { class: "sm muted" }, ` (${title(d)})`) : null, h("span", { class: "sm " + (mine && n.data.seen ? "seen" : "muted") }, mine ? (n.data.seen ? ` Seen ${ago(n.data.seen)}` : " Not seen yet") : " " + ago(n.created_at)))); }), !list.length && h("p", { class: "muted sm" }, "Notes you send someone show up here. Open the three dots on an episode and choose Send this to someone.")));
  }

  // ---- search everything ----------------------------------------------------
  function finder() {
    const input = h("input", { type: "search", placeholder: "Search episodes, characters, files, ideas...", "aria-label": "Search everything", autocomplete: "off", enterkeyhint: "go" }), out = h("div", { class: "found" });
    const KIND = { show: "shows", episode: "episode", character: "character", idea: "idea", shot: "episode", file: "file", prompt: "prompt", task: "todo", guide: "book", line: "text" }, NAME = { guide: "Good to know", line: "Script line", task: "To-do", file: "File", shot: "Shot", show: "Show", episode: "Episode", character: "Character", idea: "Idea", prompt: "Prompt" };
    const order = Object.keys(KIND);
    let hits = [], on = 0;
    const text = (d) => ["title", "name", "by", "text", "what", "line", "role", "sum", "pitch", "about", "script", "prompt", "notes"].map((k) => d.data[k] || "").join(" ").toLowerCase();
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
    let el;
    try {
      let w, hh;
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
    } catch { return null; } finally { if (el && el.tagName === "VIDEO") { el.removeAttribute("src"); el.load(); } if (typeof blobOrUrl !== "string") URL.revokeObjectURL(url); }
  }
  /** Clips that Claude saved have no small picture yet. Make one here, a few at a time, so their tiles are not blank. */
  async function fillThumbs() {
    const me = fillThumbs; me.tried ||= new Set();
    if (me.busy || !S.me) return; me.busy = true;
    try { for (const f of files((f) => isVid(f) && !f.data.thumb && !me.tried.has(f.id) && (f.data.size || 0) < 300e6).slice(0, 3)) { me.tried.add(f.id); await sendThumb(f.id, await makeThumb(src(f), f.data.mime)); } } catch {} finally { me.busy = false; }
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
        const p = q.preset, id = await sendFile(q.file, { show_id: p.show_id || null, episode_id: p.episode_id || null, title: p.as || q.file.name.replace(/\.[^.]+$/, ""), data: { type: p.type && (p.type !== "shot" || !/^video/.test(q.file.type)) ? p.type : guess(q.file), character: p.character || "", ...p.keep } }, (v) => { q.p = v; if (q.bar) q.bar.value = v; });
        q.p = 1; q.state = "done"; await p.then?.(id); sync().catch(() => {});
      } catch (e) { q.state = "bad"; q.msg = e.message; }
      paintTray();
    }
    sending = false;
    if (queue.every((q) => q.state === "done")) setTimeout(() => { if (queue.every((q) => q.state === "done")) { queue.length = 0; paintTray(); } }, 4000);
  }
  addEventListener("beforeunload", (e) => { if (sending) e.preventDefault(); });
  // When a computer's sound output is stuck, a video with sound sits at 0:00 forever. Say so, since it looks like a broken video.
  document.addEventListener("playing", (e) => { const v = e.target, t = v.currentTime; if (v.muted) return; setTimeout(() => { if (!v.paused && !v.muted && v.isConnected && v.readyState > 2 && Math.abs(v.currentTime - t) < 0.05) toast("The sound on this computer looks stuck, so the video can't start. Mute it to watch, or restart your browser."); }, 3500); }, true);
  function chooseFiles(preset) { const i = h("input", { type: "file", multiple: preset.then ? null : true }); i.onchange = () => send([...i.files], preset); i.click(); }
  const squash = (n) => plain(n.replace(/[_\-.:]+/g, " ")).toLowerCase().replace(/[^a-z0-9]+/g, "");
  /** What a file most likely is, from its name, its kind and how long it runs. */
  async function kindOf(f, p) {
    const g = guess(f);
    if (g === "other") return g;
    if (/\b(intro|theme|opening)\b/i.test(f.name.replace(/[_\-.]+/g, " "))) return g === "concept" ? g : "intro";
    if (g !== "clip") return g === "concept" && p.type ? p.type : g;
    const url = URL.createObjectURL(f), v = h("video", { preload: "metadata", muted: true });
    const secs = await new Promise((ok) => { v.onloadedmetadata = () => ok(v.duration || 0); v.onerror = () => ok(0); setTimeout(() => ok(0), 4000); v.src = url; });
    v.removeAttribute("src"); URL.revokeObjectURL(url);
    return secs > 60 ? "episode" : g;
  }
  /** The one place to add files: drop, paste or pick them, say what they are, press Upload. */
  function upload(preset = {}, first) {
    if (preset.then) return first ? send(first, preset) : chooseFiles(preset); // a picture for one spot goes straight there
    const rows = [], here = h("div", { class: "ups" }), input = h("input", { type: "file", multiple: true, hidden: true });
    const show = showPick(preset.show_id), epBox = h("div", { class: "grow" });
    let ep, chose = !!preset.episode_id;
    const isShow = (r) => r.kind.value === "episode" || r.kind.value === "intro";
    const paintEps = (val) => { ep = pick("Episode", [["new", rows.filter(isShow).length > 1 ? "Make a new episode for each" : "Make a new episode"], ...by("episode").filter((e) => (e.show_id || "") === show.value).sort((a, b) => nat(title(a), title(b))).map((e) => [e.id, title(e)])], val, "No episode, just the show"); ep.onchange = () => { chose = true; match(); }; epBox.replaceChildren(field("Which episode?", ep)); };
    /** Unless they picked one: a finished video gets its own episode, anything else goes to the show. */
    const settle = () => {
      if (chose) return;
      const big = rows.filter(isShow), intro = big.length && big.every((r) => r.kind.value === "intro") && by("episode").find((e) => (e.show_id || "") === show.value && ekind(e) === "intro");
      paintEps(intro ? intro.id : big.length ? "new" : "");
    };
    /** Same name as something already here? Then it is most likely a new version of it. */
    const match = () => {
      for (const r of rows) {
        const q = squash(r.name.value), t = r.file.type.split("/")[0], hit = q && files((f) => (f.show_id || "") === show.value && (f.data.mime || "").split("/")[0] === t && squash(title(f)) === q).sort((a, b) => Number(b.episode_id === ep.value) - Number(a.episode_id === ep.value))[0];
        if (r.hit === hit?.id) continue;
        r.hit = hit?.id;
        const st = hit && stackOf(hit), n = st && Math.max(Math.max(...st.list.map(st.no)) + 1, verIn(r.name.value));
        r.as = h("input", { type: "checkbox", checked: true });
        r.note.replaceChildren(...(hit ? [h("label", { class: "check" }, r.as, h("span", {}, `New version (v${n}) of "${plain(title(st.last))}"`))] : []));
      }
    };
    const go2 = btn("Upload", guard(async () => {
      go2.disabled = true;
      try {
        for (const r of rows) {
          const hit = r.as?.checked && doc(r.hit), type = r.kind.value, name = r.name.value.trim() || r.file.name;
          if (hit) {
            const st = stackOf(hit), n = Math.max(...st.list.map(st.no), ...queue.filter((q) => q.preset.keep?.stack === st.list[0].id).map((q) => q.preset.keep.ver)) + 1, no = Math.max(n, verIn(name));
            send([r.file], { show_id: hit.show_id, episode_id: hit.episode_id, character: hit.data.character, as: `${plain(title(st.last))} v${no}`, keep: { type, stack: st.list[0].id, ver: no } }); r.sent = true; continue;
          }
          let to = ep.value;
          if (to === "new") to = isShow(r) ? (await api("doc", { kind: "episode", show_id: show.value || null, data: { title: name, stage: "Edit", type: type === "intro" ? "intro" : "episode" } })).id : "";
          send([r.file], { show_id: show.value, episode_id: to, character: preset.character, as: name, keep: { type } }); r.sent = true;
        }
      } finally { for (let i = rows.length; i--; ) if (rows[i].sent) { rows[i].el.remove(); rows.splice(i, 1); } paint(); }
      d.close(); toast("Uploading. You can keep working."); sync(true).catch(() => {});
    }), "hot");
    const paint = () => { go2.disabled = !rows.length; go2.textContent = rows.length > 1 ? `Upload ${rows.length} files` : "Upload"; where.hidden = !rows.length; go2.hidden = !rows.length; drop.classList.toggle("slim", !!rows.length); };
    const take = guard(async (list) => {
      for (const file of list) {
        if (file.size > 3e9) { toast(`${file.name} is over 3 GB. Use "Bigger than 3 GB" below.`); continue; }
        const r = { file, name: h("input", { value: file.name.replace(/\.[^.]+$/, "").replace(/_+/g, " ").trim(), maxlength: 200, "aria-label": "Name", oninput: () => match() }), kind: pick("What is it?", Object.entries(TYPES), guess(file)), note: h("div", {}) };
        r.kind.onchange = () => { r.set = true; settle(); match(); };
        const pv = h("span", { class: "mini" }, icon("file"));
        if (/^image/.test(file.type)) { const u = URL.createObjectURL(file); pv.replaceChildren(h("img", { src: u, alt: "", onload: () => URL.revokeObjectURL(u) })); }
        r.el = h("div", { class: "uprow" }, pv, h("div", { class: "grow stack" }, h("div", { class: "upline" }, r.name, r.kind), r.note), ibtn("close", `Take out ${file.name}`, () => { rows.splice(rows.indexOf(r), 1); r.el.remove(); settle(); match(); paint(); }));
        rows.push(r); here.append(r.el);
        kindOf(file, preset).then((k) => { if (!r.set) { r.kind.value = k; settle(); match(); } });
      }
      settle(); match(); paint();
    });
    input.onchange = () => { take([...input.files]); input.value = ""; };
    const drop = h("button", { type: "button", class: "dropbox", onclick: () => input.click() }, icon("file"), h("strong", {}, "Drop files here, or tap to choose"), h("span", { class: "sm muted" }, "Videos, pictures, songs. Up to 3 GB each."));
    const where = h("div", { class: "row" }, h("div", { class: "grow" }, field("Which show?", show)), epBox);
    show.onchange = () => { chose = false; paintEps(""); settle(); match(); };
    paintEps(preset.episode_id || "");
    const swap = (fn) => () => { d.close(); setTimeout(fn, 0); };
    const d = modal("Upload", [drop, input, here, where, go2, h("p", { class: "sm muted uplinks" }, h("button", { type: "button", class: "link", onclick: swap(() => linkBox(preset)) }, "From a Higgsfield link"), h("button", { type: "button", class: "link", onclick: swap(() => dropBox(preset)) }, "Bigger than 3 GB"))], { light: true });
    d.classList.add("updlg"); d.take = take; paint();
    if (first) take(first);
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
    let edit = null;
    const editor = (c) => {
      const t = h("textarea", { rows: 1, maxlength: 5000, "aria-label": "Change your comment", value: c.body }), off = () => { edit = null; paint(); };
      const keep = guard(async () => { if (!t.value.trim()) return; if (t.value.trim() !== c.body) await api(`comment/${c.id}/edit`, { body: t.value }); edit = null; await redo(); });
      t.onkeydown = (e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); off(); } else if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(hover:hover)").matches) { e.preventDefault(); keep(); } };
      setTimeout(() => { t.focus(); t.setSelectionRange(t.value.length, t.value.length); }, 0);
      return h("div", { class: "stack edit" }, t, h("div", { class: "row" }, btn("Save", keep, "small hot"), btn("Cancel", off, "small")));
    };
    const paint = () => msgs.replaceChildren(...(comments(id).length ? comments(id).map((c) => h("div", { class: "msg" + (c.done ? " done" : "") + (c.email === S.me.email ? " mine" : "") }, face(c.email), h("div", {}, h("p", { class: "sm muted" }, h("strong", {}, name(c.email)), " " + ago(c.created_at)),
      c.timecode != null && h("button", { type: "button", class: "link", onclick: () => { if (player) { player.currentTime = c.timecode; player.play(); } } }, "At " + clock(c.timecode)), edit === c.id ? editor(c) : h("div", { class: "body" }, c.body, c.edited_at && h("span", { class: "sm muted" }, " (edited)")),
      edit !== c.id && h("div", { class: "row acts" }, id !== "chat" && h("button", { type: "button", class: "link", onclick: guard(async () => { await api(`comment/${c.id}/done`, {}); await redo(); }) }, c.done ? "Reopen" : "Mark done"),
        c.email === S.me.email && h("button", { type: "button", class: "link", onclick: () => { edit = c.id; paint(); } }, "Edit"),
        c.email === S.me.email && h("button", { type: "button", class: "link", onclick: guard(async () => { if (!(await sure("Delete this comment?", "Delete"))) return; await api(`comment/${c.id}/delete`, {}); await redo(); }) }, "Delete"))))) : id === "chat" ? [] : [h("p", { class: "muted sm" }, "Nothing said yet. Leave the first note.")]));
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
  const trashIt = (d, then) => guard(async () => { const u = d.kind === "character" ? usedIn(d) : [];
    if (!(await sure(`Move "${title(d)}" to the trash?`, u.length ? "Move to trash anyway" : "Move to trash", u.length ? `${title(d)} is still in ${u.length === 1 ? "an episode" : count(u.length, "episode")}: ${u.slice(0, 4).map((x) => `${title(x.e)} (${usedHow(x)})`).join(", ")}${u.length > 4 ? " and more" : ""}. In the trash, Claude has nothing to draw them from there. To take them out of one episode only, use "Remove from this episode" on that episode's page.` : ""))) return; await api(`doc/${d.id}/trash`, {}); await sync(true); then?.(); toast("In the trash. You can bring it back from People and settings."); });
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
    const n = comments(f.id).length, v = fans(f).size, t = pic(f), st = stackOf(f), mine = fans(f).has(S.me.email);
    return h("button", { type: "button", class: "tile", onclick: () => openFile(f.id, ids) }, h("span", { class: "pic" }, t || h("b", {}, (f.data.path || "").split(".").pop().toUpperCase().slice(0, 5)), isVid(f) && h("i", { "aria-label": "Video" }), st.last === f && verTag(st)), h("strong", {}, title(f)), h("span", { class: "sm muted meta" }, TYPES[fkind(f)], v ? h("span", { class: mine ? "mine" : "" }, icon("heart"), v) : null, n ? h("span", {}, icon("chat"), n) : null));
  }
  const grid = (list, none, every) => { if (!every) list = newest(list); const ids = list.map((f) => f.id); return list.length ? h("div", { class: "grid" }, list.map((f) => tile(f, ids))) : none; };

  /** Turns a window into one you can page through with arrows, keys or a swipe. */
  function pager(cls, label, ids, id, render) {
    ids = [...ids]; const body = h("div", { class: "pager" }), d = modal(label, body, { bare: true, cls });
    let at = Math.max(0, ids.indexOf(id));
    const to = guard(async (n) => { if (n < 0 || n >= ids.length) return; d.querySelectorAll("video,audio").forEach((v) => v.pause()); await flush(); at = n; paint(); });
    const nav = { prev: () => ibtn("back", "Previous", () => to(at - 1), "", { disabled: at === 0 }), next: () => ibtn("next", "Next", () => to(at + 1), "", { disabled: at >= ids.length - 1 }), close: () => ibtn("close", "Close", () => d.close()), swap: (x) => { d.querySelectorAll("video,audio").forEach((v) => v.pause()); ids[at] = x; paint(); }, where: () => (ids.length > 1 ? `${at + 1} of ${ids.length}` : ""), dlg: d };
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
      const st = stackOf(f), others = st.list.filter((x) => x !== f && comments(x.id).length), again2 = async () => { await sync(true); stackMap = null; again(); };
      const versions = h("div", { class: "vers" }, st.list.length > 1 && h("div", { class: "row" }, seg("Version", st.list.map((x) => [x.id, `v${st.no(x)}`]).reverse(), f.id, (x) => flush().then(() => nav.swap(x))), st.last !== f && h("span", { class: "sm" }, "This is an older version.")), others.length ? h("p", { class: "sm muted" }, "Notes on other versions: ", others.map((x) => h("button", { type: "button", class: "link", onclick: () => nav.swap(x.id) }, `v${st.no(x)} has ${comments(x.id).length}`)).flatMap((b, i) => (i ? [", ", b] : [b]))) : null,
        h("div", {}, btn([icon("plus"), "New version"], () => newVersion(f, guard(async (id) => { await sync(true); stackMap = null; if (document.contains(versions)) nav.swap(id); toast(`Added as v${stackOf(doc(id) || f).no(doc(id) || f)}`); })), "small")));
      const versionMenu = [["file", "Make it a version of...", () => chooseFile("Which one is this a new version of?", async (id) => { const to = stackOf(doc(id)); if (to.list.includes(f)) return toast("They are already together."); await api("doc/" + f.id, { set: { stack: to.list[0].id, ver: Math.max(...to.list.map(to.no)) + 1, solo: false } }); if (!to.list[0].data.stack && to.list[0].data.solo) await api("doc/" + to.list[0].id, { set: { solo: false } }); await again2(); toast("Now they are versions of one thing"); }, { show_id: f.show_id, only: f.id })],
        st.list.length > 1 && ["close", "Take it out of these versions", guard(async () => { await api("doc/" + f.id, { set: { stack: "", ver: null, solo: true } }); await again2(); toast("It stands on its own now"); })]];
      const prompt = quiet(f, "prompt", note, { placeholder: "Paste the prompt that made it" }, true);
      return [h("div", { class: "stage" }, media, nav.close(), h("div", { class: "arrows" }, nav.prev(), nav.next())),
        h("div", { class: "side" }, h("div", { class: "row end nowrap" }, h("span", { class: "sm muted" }, nav.where()), h("div", { class: "row nowrap" }, ibtn("send", "Send this to someone", () => tell(f)), heart(f), h("a", { class: "ibtn", href: src(f) + "?download=1", download: "", "aria-label": "Download", title: "Download" }, icon("down")), ibtn("more", "More", (e) => menu(e, [isImg(f) && ["draw", "Draw on top", () => sketch({}, f)], cover(doc(f.episode_id), "Use as episode cover"), cover(doc(f.data.character), "Use as character picture"), cover(doc(f.show_id), "Use as show cover"), ...versionMenu, ["trash", "Move to trash", trashIt(f, () => again()), "bad"]])), nav.close())),
          h("div", {}, quiet(f, f.data.title ? "title" : "name", note, { class: "quiet big", "aria-label": "Name" }), h("p", { class: "sm muted" }, `${TYPES[f.data.type] || "File"} from ${name(f.created_by)}, ${ago(f.created_at)}, ${size(f.data.size)} `, note)), versions, verdict(f, isVid(f) ? player : null, again),
          talk(f.id, isVid(f) || isAud(f) ? player : null),
          h("details", { open: !!f.data.prompt }, h("summary", {}, "Prompt"), h("div", { class: "stack" }, prompt, btn([icon("copy"), "Copy prompt"], copy(() => prompt.value), "small"))),
          h("details", {}, h("summary", {}, "Where it belongs"), h("div", { class: "stack" }, field("Kind", type), field("Show", show), field("Episode", ep), field("Character", ch))))];
    });
  }
  function chooseFile(heading, then, preset) {
    const all = files((f) => (isImg(f) || isVid(f)) && f.id !== preset.only), near = all.filter((f) => f.episode_id && f.episode_id === preset.episode_id), rest = all.filter((f) => !near.includes(f) && (!preset.show_id || f.show_id === preset.show_id)), other = all.filter((f) => !near.includes(f) && !rest.includes(f));
    const cells = (l) => h("div", { class: "grid small" }, l.map((f) => { const n = tile(f).cloneNode(true); n.onclick = guard(async () => { await then(f.id); d.close(); }); return n; }));
    const d = modal(heading, [!preset.only && h("div", { class: "row" }, btn([icon("file"), "Upload new"], () => { d.close(); chooseFiles({ ...preset, then }); }, "hot"), btn([icon("draw"), "Draw it"], () => { d.close(); sketch({ ...preset, then }); })), near.length ? [h("h3", {}, "From this episode"), cells(near)] : null, rest.length ? [near.length ? h("h3", {}, "From this show") : null, cells(rest)] : null, other.length ? h("details", {}, h("summary", {}, "From other shows"), cells(other)) : null, !all.length && h("p", { class: "muted" }, "No pictures yet.")], { cls: "wide" });
  }

  // ---- lists ----------------------------------------------------------------
  const none = (ic, t, label, fn) => h("div", { class: "empty" }, h("img", { src: "/workhouse/icon.svg", alt: "", width: 72, height: 72 }), h("p", {}, t), label && btn([icon("plus"), label], fn, "hot"));
  const epCover = (e) => pic(doc(e.data.cover) || files((f) => f.episode_id === e.id && f.data.thumb)[0]) || blank(e.show_id);
  /** A card with a heart on its picture. The heart sits beside the link, not inside it. */
  const card = (d, href, picture, props = {}, ...kids) => h("div", { class: "ep", ...props }, h("a", { href, draggable: props.draggable ? "false" : null }, picture, h("strong", {}, title(d))), heart(d, "onpic"), kids);
  function epCard(e, all, drag) {
    const v = videos(e), st = v.length === 1 && stackOf(v[0]), k = ekind(e);
    return card(e, "#episode-" + e.id, h("span", { class: "pic" }, epCover(e), st && st.list.length > 1 ? verTag(st) : v.length > 1 ? h("span", { class: "ver" }, `${v.length} videos`) : null), drag ? { draggable: "true", ondragstart: (ev) => ev.dataTransfer.setData("text/plain", e.id) } : {}, h("span", { class: "row end nowrap" }, h("span", { class: "sm muted" }, (k === "episode" ? "" : EKIND[k] + ", ") + whereLine(e) + (e.data.date && e.data.stage !== "Done" ? `, out ${dateText(e.data.date)}` : "")), sixBar(e)), all && showTag(e.show_id));
  }
  // ---- search, filter and sort, the same on every list ----------------------
  const picks = new Map(); // what is picked on each list, until the page is reloaded
  const SORTS = {
    changed: ["Recently changed", (a, b) => Math.floor(b.updated_at / 6e5) - Math.floor(a.updated_at / 6e5) || nat(title(a), title(b))], newest: ["Newest first", (a, b) => Math.floor(b.created_at / 6e4) - Math.floor(a.created_at / 6e4) || nat(title(a), title(b))], oldest: ["Oldest first", (a, b) => a.created_at - b.created_at], name: ["Name, A to Z", (a, b) => nat(title(a), title(b))],
    liked: ["Most liked", (a, b) => fans(b).size - fans(a).size || b.created_at - a.created_at], talk: ["Most talked about", (a, b) => comments(b.id).length - comments(a.id).length || b.updated_at - a.updated_at], date: ["Release date", (a, b) => (a.data.date || "9").localeCompare(b.data.date || "9") || nat(title(a), title(b))],
  };
  /** list: everything on this page. o.kinds: [value, label] buttons, o.kind(d). o.more: [key, label, choices, test]. o.sorts: names from SORTS, first is the usual one. */
  function listTools(key, list, o) {
    const st = picks.get(key) || {}; picks.set(key, st);
    const savedSort = ls.get("sort-" + o.tab), sort = () => (o.sorts.includes(st.sort) ? st.sort : o.sorts.includes(savedSort) ? savedSort : o.sorts[0]);
    const words = o.text || ((d) => [title(d), d.data.text, d.data.pitch, d.data.prompt, d.data.about, d.data.role, d.data.notes].join(" "));
    const people = S.members.filter((m) => list.some((d) => d.created_by === m.email));
    const more = [["fav", "Favorites", [["me", "My favorites"], ...S.members.filter((m) => m.email !== S.me.email).map((m) => [m.email, `${m.name}'s favorites`]), ...(S.members.length > 1 ? [["both", "Liked by everyone"]] : [])], (d, v) => { const f = fans(d); return v === "me" ? f.has(S.me.email) : v === "both" ? S.members.every((m) => f.has(m.email)) : f.has(v); }],
      ...(o.more || []).filter((m) => m && m[2].length > 1), people.length > 1 && ["who", "Added by", people.map((m) => [m.email, m.name]), (d, v) => d.created_by === v]].filter(Boolean);
    const kinds = (o.kinds || []).filter(([k]) => list.some((d) => o.kind(d) === k)); if (st.kind && !kinds.some(([k]) => k === st.kind)) st.kind = "";
    for (const [k, , c] of more) if (st[k] && !c.some(([v]) => v === st[k])) st[k] = "";
    const fits = (d, skip) => { const q = (drafts.get(key) || "").toLowerCase().split(/\s+/).filter(Boolean), t = q.length ? words(d).toLowerCase() : ""; return q.every((w) => t.includes(w)) && (skip || !st.kind || o.kind(d) === st.kind) && more.every(([k, , , test]) => !st[k] || test(d, st[k])); };
    const box = h("div", { class: "stack gap" }), told = h("div", { class: "row told", role: "status" }), kindBox = h("div");
    const set = (k, v) => { st[k] = v; if (k === "sort") ls.set("sort-" + o.tab, v); paint(); };
    const clear = () => { for (const k in st) if (k !== "sort" && k !== "open") delete st[k]; drafts.delete(key); q.value = ""; for (const [k, el] of Object.entries(sel)) if (k !== "sort") el.value = ""; paint(); };
    const q = h("input", { type: "search", placeholder: o.find, "aria-label": o.find, value: drafts.get(key) || "", oninput: () => { drafts.set(key, q.value); paint(); } });
    const sel = Object.fromEntries(more.map(([k, label, c]) => { const s = pick(label, c, st[k], label); s.onchange = () => set(k, s.value); return [k, s]; }));
    sel.sort = pick("Sort", o.sorts.map((k) => [k, "Sort: " + SORTS[k][0]]), sort()); sel.sort.onchange = () => set("sort", sel.sort.value);
    const paint = () => {
      const hits = list.filter((d) => fits(d)), on = !!(st.kind || drafts.get(key) || more.some(([k]) => st[k])), n = (k) => list.filter((d) => fits(d, true) && (!k || o.kind(d) === k)).length;
      for (const [k, el] of Object.entries(sel)) el.classList.toggle("on", k !== "sort" && !!st[k]);
      if (kinds.length > 1) kindBox.replaceChildren(seg("Kind", [["", `All ${n("")}`], ...kinds.map(([k, t]) => [k, `${t} ${n(k)}`])], st.kind || "", (v) => set("kind", v)));
      told.hidden = !on; told.replaceChildren(h("span", { class: "muted" }, `Showing ${hits.length} of ${list.length}`), btn("Clear filters", clear, "small"));
      const out = o.show([...hits].sort(SORTS[sort()][1]), { kind: st.kind || "", sort: sort(), on, fits });
      box.replaceChildren(...[out].flat().filter(Boolean)); if (!hits.length && !box.children.length) box.append(h("p", { class: "muted pad8" }, "Nothing matches. Try clearing a filter."));
    };
    paint();
    const fold = h("details", { class: "fold", open: !!st.open }, h("summary", {}, "Filter and sort"), h("div", { class: "row filters" }, kinds.length > 1 && kindBox, h("div", { class: "pills" }, Object.values(sel))));
    fold.ontoggle = () => { st.open = fold.open; };
    return [h("div", { class: "tools" }, h("div", { class: "row end" }, h("div", { class: "grow find" }, q), o.buttons && h("div", { class: "row" }, o.buttons)), fold, told), box];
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
  // ---- pick episodes: Keep, Tweak or Toss ------------------------------------
  // A concept is an idea with data.concept. Each person gives one answer (data.keep / tweak / toss, set by the server).
  const PARTS = [["lesson", "What kids learn"], ["text", "What happens"], ["funny", "The funny part"], ["join", "Kids join in"], ["cast", "Who's in it"]];
  const PICK = { keep: ["heart", "Keep", "Kept"], tweak: ["draw", "Tweak", "Tweak"], toss: ["close", "Toss", "Tossed"] };
  const isConcept = (d) => d.kind === "idea" && !!d.data.concept;
  const concepts = () => by("idea").filter(isConcept).sort((a, b) => (a.data.ord || 0) - (b.data.ord || 0) || a.created_at - b.created_at);
  const picked = (d, k) => (Array.isArray(d.data[k]) ? d.data[k] : []).filter((e) => S.members.some((m) => m.email === e));
  const myPick = (d) => Object.keys(PICK).find((k) => picked(d, k).includes(S.me.email)) || "";
  const toPick = () => concepts().filter((d) => !myPick(d) && !doc(d.data.used));
  const pile = (d) => { const n = S.members.length; return doc(d.data.used) || picked(d, "keep").length === n ? "yes" : picked(d, "toss").length === n ? "no" : picked(d, "tweak").length ? "tweak" : picked(d, "keep").length && picked(d, "toss").length ? "split" : "wait"; };
  const later = [];
  /** The three buttons. Tweak opens a box first, since it needs words. */
  function pickBtns(d, then) {
    const key = "tweak" + d.id, mine = myPick(d), words = h("textarea", { rows: 2, maxlength: 5000, placeholder: "What should change?", "aria-label": "What should change?", value: drafts.get(key) || "", oninput: () => drafts.set(key, words.value) });
    const send = (v) => guard(async () => { const why = v === "tweak" ? words.value.trim() : ""; if (v === "tweak" && !why) { words.focus(); return toast("Say what to change."); } bar.querySelectorAll("button").forEach((b) => { b.disabled = true; }); try { await api(`doc/${d.id}/pick`, { v: v === mine && v !== "tweak" ? "" : v, why }); drafts.delete(key); document.activeElement?.blur(); await sync(true); then?.(v); } finally { bar.querySelectorAll("button").forEach((b) => { b.disabled = false; }); } });
    const box = h("div", { class: "stack", hidden: !drafts.get(key) }, words, h("div", { class: "row" }, btn("Send the tweak", send("tweak"), "hot"), btn("Cancel", () => { drafts.delete(key); words.value = ""; box.hidden = true; })));
    const bar = h("div", { class: "picks", role: "group", "aria-label": "Your pick" }, Object.entries(PICK).map(([k, [ic, t]]) => h("button", { type: "button", class: "pick " + k, "aria-pressed": String(mine === k), onclick: k === "tweak" ? () => { box.hidden = false; words.focus(); } : send(k) }, icon(ic), t)));
    return h("div", { class: "stack" }, bar, box);
  }
  const conceptBody = (d) => PARTS.filter(([k]) => d.data[k]).map(([k, t]) => h("div", { class: "part " + k }, h("h3", {}, t), h("p", {}, d.data[k])));
  const whoPicked = (d) => h("div", { class: "row" }, Object.entries(PICK).flatMap(([k, [, , t]]) => picked(d, k).map((e) => h("span", { class: "said " + k }, face(e), t))));
  const moreIdeas = () => askClaude("Get 10 more ideas", "Read good_to_know, the characters and get_ideas to see which episode ideas we kept, tweaked and tossed, and why. Rework the ones marked tweak, then add 10 new ones with save_concept that are more like the ones we kept. Do not repeat an episode or idea we already have.", "Anything special this time? (optional)");
  /** Ideas that are still one line, not a whole episode yet. */
  const looseIdeas = () => { const s = doc(myShow()), l = by("idea").filter((d) => !doc(d.data.used) && !isConcept(d) && (!s || d.show_id === s.id)).sort((a, b) => b.created_at - a.created_at); return sect("One-line ideas", l.length > 5 ? h("a", { href: `#${s ? "show-" + s.id : "show-all"}/ideas` }, `See all ${l.length}`) : null, h("div", {}, quickAdd("Type an idea. Bad ones count.", "idea-loose", (v) => ({ kind: "idea", show_id: s?.id || null, data: { title: v } })), h("div", { class: "news" }, l.slice(0, 5).map((d) => h("button", { type: "button", onclick: () => ideaBox(d) }, face(d.created_by), h("span", {}, title(d))))))); };
  function pickPage() {
    const all = concepts(), wait = toPick().sort((a, b) => later.indexOf(a.id) - later.indexOf(b.id)), d = wait[0], mates = others().map((m) => m.name).join(" and ");
    const row = (x) => h("article", { class: "picked" }, h("button", { type: "button", class: "open", onclick: () => ideaBox(x) }, h("strong", {}, title(x)), h("span", { class: "clamp" }, x.data.lesson || x.data.text || "")), h("div", { class: "row end" }, whoPicked(x), pile(x) === "yes" ? (doc(x.data.used) ? h("a", { class: "btn small", href: "#episode-" + x.data.used }, "Open the episode") : btn("Make it an episode", () => toEpisode(x), "small hot")) : null));
    const group = (k, t, sub) => { const l = all.filter((x) => pile(x) === k && (myPick(x) || k === "yes" || k === "no")); return l.length ? sect(`${t} (${l.length})`, null, sub && h("p", { class: "muted" }, sub), h("div", { class: "pickedlist" }, l.map(row))) : null; };
    return [h("div", { class: "stack" }, h("h1", {}, "Ideas"), h("p", { class: "muted" }, "Keep the good ones, tweak the close ones, toss the rest. Claude reads your picks before it writes more.")),
      d ? h("section", { class: "concept", "aria-label": title(d) }, h("div", { class: "row end" }, h("span", { class: "muted" }, `${count(wait.length, "idea")} waiting on you`), wait.length > 1 && btn("Skip for now", () => { const i = later.indexOf(d.id); if (i >= 0) later.splice(i, 1); later.push(d.id); draw(); }, "small")), h("h2", {}, title(d)), conceptBody(d), others().some((m) => Object.keys(PICK).some((k) => picked(d, k).includes(m.email))) && whoPicked(d), pickBtns(d))
        : all.length ? h("p", { class: "box" }, "You've picked them all.") : none("idea", "No episode ideas to pick from yet."),
      group("yes", "Everyone kept these", "Ready to become episodes."), group("split", "You don't agree on these", "One keep, one toss. Talk it over inside."), group("tweak", "Needs a tweak"), group("wait", mates ? `Waiting on ${mates}` : "Waiting"),
      moreIdeas(), looseIdeas(), all.some((x) => pile(x) === "no") && h("details", {}, h("summary", {}, `Tossed (${all.filter((x) => pile(x) === "no").length})`), h("div", { class: "pickedlist" }, all.filter((x) => pile(x) === "no").map(row)))];
  }

  const pitchOf = (d) => (isConcept(d) ? PARTS.filter(([k]) => d.data[k]).map(([k, t]) => (k === "text" ? d.data[k] : `${t}: ${d.data[k]}`)).join("\n\n") : d.data.text || "");
  const toEpisode = (d) => add("episode", { show_id: d.show_id || "", data: { title: title(d), pitch: pitchOf(d) }, then: (id) => api("doc/" + d.id, { set: { used: id } }) });
  function ideaBox(d) {
    const note = h("span", { class: "saved" }), show = showPick(d.show_id || ""); show.onchange = guard(() => api("doc/" + d.id, { show_id: show.value || null }));
    const m = modal("Idea", [quiet(d, "title", note, { class: "quiet big", "aria-label": "The idea" }), quiet(d, "text", note, { placeholder: "Say more", "aria-label": "More about it" }, true), isConcept(d) && [PARTS.filter(([k]) => k !== "text").map(([k, t]) => field(t, quiet(d, k, note, { "aria-label": t }, true))), note, h("h3", {}, "Your pick"), pickBtns(d, () => m.close()), picked(d, "tweak").length ? h("div", {}, btn("It's fixed, vote again", guard(async () => { await flush(); await api(`doc/${d.id}/pick`, { v: "again" }); m.close(); await sync(true); }), "small")) : null], h("div", { class: "row end" }, h("div", { class: "row" }, !isConcept(d) && heart(d), doc(d.data.used) ? btn("Open the episode", () => go("episode-" + d.data.used), "small") : btn("Make it an episode", () => { m.close(); setTimeout(() => toEpisode(doc(d.id) || d), 0); }, "small hot")), h("div", { css: { width: "200px" } }, show)), h("h3", {}, "Talk"), talk(d.id), h("div", {}, btn([icon("trash"), "Move to trash"], trashIt(d, () => m.close()), "small bad"))]);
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

  // ---- the engine: one episode from script to finished cut ----------------
  // Claude does the work through the connector (next_step). The only thing decided here is the OK to spend, with a limit.
  const takesFor = (id) => (S.takes || []).filter((t) => t.episode_id === id);
  // Spend: every paid try is written down before it is made, so this is what the Workhouse really spent.
  // Higgsfield's list prices: name, credits a month, dollars a month billed monthly, dollars a month billed yearly. Checked 2026-12-29.
  const PLANS = { starter: ["Starter", 270, 19, 19], plus: ["Plus", 1200, 59, 30], ultra: ["Ultra", 3000, 129, 45], team: ["Team", 1000, 55, 45], scale: ["Scale", 2500, 119.99, 80] };
  const planKey = (m) => { const p = String((m && m.hf_plan) || "").toLowerCase(); return Object.keys(PLANS).find((k) => p.includes(k)) || ""; };
  /** What one credit costs a person: a price they typed, else their plan's price divided by its credits, else Plus as an estimate. */
  const priceOf = (email) => { const m = S.members.find((x) => x.email === email); if (m && m.credit_usd > 0) return { usd: m.credit_usd, how: "own" }; const k = planKey(m), P = PLANS[k || "plus"], yearly = !!(m && m.hf_yearly); return { usd: P[yearly ? 3 : 2] / P[1], how: k ? "plan" : "guess", key: k || "plus", plan: P[0], credits: P[1], pay: P[yearly ? 3 : 2], yearly }; };
  const usdOf = (email) => priceOf(email).usd;
  const planLine = (email) => { const p = priceOf(email); return p.how === "own" ? `${cent(p.usd)} a credit` : `${p.plan}${p.how === "guess" ? " (a guess)" : ""}, $${p.pay} a month${p.yearly ? ", paid by the year" : ""}`; };
  const cash = (n) => "$" + (n >= 100 ? Math.round(n).toLocaleString() : n.toFixed(2));
  /** The price of one credit, which needs a third decimal. */
  const cent = (n) => "$" + n.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  const takeKind = (t) => (t.shot_id.startsWith("place:") ? "Places" : t.shot_id.startsWith("frame:") ? "Start pictures" : t.shot_id.startsWith("voice:") ? "Voices" : t.shot_id.startsWith("char:") ? "New characters" : "Clips");
  const KIND_C = { Clips: "#ff8a00", "Start pictures": "#2f6fed", Places: "#0f9d76", Voices: "#0e7490", "New characters": "#b4489e" };
  const isClip = (s) => { const f = doc(s.data.file); return !!f && isVid(f); };
  const round = (n) => Math.round(n * 100) / 100;
  function engineAt(e) {
    const l = shots(e.id), r = e.data.run, on = r && r.on && !r.stale;
    return videos(e).length && !l.some(redo) && !cutBehind(e) ? 6 : !scriptOf(e) ? 0 : !l.length ? 1 : !on ? 3 : l.some((s) => !isDone(s)) ? 4 : 5;
  }
  const engineAsk = (e) => `Run the engine on my episode "${title(e)}" (id ${e.id}). Call next_step, do what it says, and keep going until it says it is waiting for a person.`;
  const placesLeft = (e) => [...new Set(shots(e.id).map((s) => s.data.place || "the main place"))].filter((p) => !by("file").some((f) => f.episode_id === e.id && f.data.place === p));
  /** The five steps as the page names them. `engineAt()` keeps its old numbers (0, 1, 3, 4, 5, then 6 for done): 2 was the rough cartoon, which is no longer a step. */
  const SIXP = ["Script", "Storyboard", "Your OK", "Clips", "Final cut"], SIXAT = [0, 1, 3, 4, 5];
  const stepNo = (at) => (at < 2 ? at + 1 : at), stepsSay = (at) => (at >= 6 ? "All five steps done" : `Step ${stepNo(at)} of 5`);
  const shotSecs = (s) => Math.max(4, Number(s.data.secs) || 4);
  const rateOf = (e) => (Number(e.data.rate) > 0 ? Number(e.data.rate) : 1);
  const usedOn = (e) => round(takesFor(e.id).reduce((n, x) => n + x.credits, 0));
  /** Every shot gets a start picture first (about 2 credits), and its clip is made from exactly that picture. */
  const FRAME = 2;
  const redo = (s) => !!s.data.redoWhy;
  const hasPic = (s) => { const f = doc(s.data.file); return !!f && isImg(f); };
  /** Done: the clip is in and nobody asked to change it. Approved: a person said the clip that is there now looks good. */
  const isDone = (s) => isClip(s) && !redo(s), isOk = (s) => isDone(s) && s.data.okFile === s.data.file;
  /** What some shots cost with no retakes: a start picture and a clip each, and the pictures of their places that are still missing. */
  /** Shots that keep the same framing in the same place share one start picture: their setup. A change someone asked for gets its own. */
  const setupKey = (s) => (s.data.setup && !redo(s) ? `${s.data.place || "the main place"} | ${s.data.setup}` : "");
  const setupPic = (e, k) => !!k && by("file").some((f) => f.episode_id === e.id && f.data.setup === k && isImg(f));
  const framesLeft = (e, l) => { const keys = new Set(); let n = 0; for (const s of l) { if (hasPic(s)) continue; const k = setupKey(s); if (!k) n++; else if (!setupPic(e, k)) keys.add(k); } return n + keys.size; };
  const shotCost = (e, s) => round(shotSecs(s) * rateOf(e) + (hasPic(s) || setupPic(e, setupKey(s)) ? 0 : FRAME));
  // New characters: made by Claude for an episode, held back until a person approves the look.
  const flatName = (n) => String(n ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim().replace(/^the /, "");
  const akaOf = (c) => String(c.data.aka || "").split(/[,;\n]/).map(flatName).filter(Boolean);
  const isNamed = (c, n) => n === c.id || (!!flatName(n) && (flatName(n) === flatName(title(c)) || akaOf(c).includes(flatName(n))));
  const inShot = (c, s) => (Array.isArray(s.data.cast) ? s.data.cast : []).some((n) => isNamed(c, n));
  // A Higgsfield element only works in the account that made it, so each person has their own, made from the same pictures.
  const elFor = (c, email) => { const m = c.data.els; return (m && typeof m === "object" && typeof m[email] === "string" && m[email]) || (c.data.element && c.data.elementBy === email ? c.data.element : ""); };
  const elNames = (c, notMe) => S.members.filter((m) => elFor(c, m.email) && !(notMe && m.email === S.me.email)).map((m) => m.name);
  const elNot = (c, email) => !!(c.data.elsNo && typeof c.data.elsNo === "object" && c.data.elsNo[email]);
  const andList = (l) => (l.length < 2 ? l.join("") : l.slice(0, -1).join(", ") + " and " + l[l.length - 1]);
  // Voices: a character's approved sample, and the audio made from it for a shot before its clip.
  const VOICE = 2;
  const sampleOf = (c) => { const f = doc(c.data.voiceFile); return f && isAud(f) ? f : null; };
  const shotVoice = (s) => { const f = doc(s.data.voice); return f && isAud(f) ? f : null; };
  const speakersOf = (s, chars) => { const line = String(s.data.line || ""); if (!line.trim()) return []; const names = [...line.matchAll(/^\s*([A-Za-z][A-Za-z .'-]{0,40}?)(?:\s*\([^)]*\))?\s*:/gm)].flatMap((m) => m[1].split(/\s*(?:,|&|\band\b)\s*/i)).filter(Boolean), cast = chars.filter((c) => inShot(c, s)); return names.length ? chars.filter((c) => names.some((n) => isNamed(c, n))) : cast.length === 1 ? cast : []; };
  const wantsVoice = (s, chars) => speakersOf(s, chars).some((c) => sampleOf(c) && !c.data.quiet);
  const voiceStale = (s) => { const v = shotVoice(s); return !!v && !!s.data.redoWhy && String(s.data.redoWhat || "").split(",").includes("voice") && v.created_at < (Number(s.data.redoAt) || 0); };
  const voicesLeft = (e, l) => { const chars = by("character").filter((c) => !e.show_id || c.show_id === e.show_id); return l.filter((s) => (!shotVoice(s) || voiceStale(s)) && wantsVoice(s, chars)).length; };
  const lookWait = (c) => !!c.data.newIn && !c.data.lookAt;
  const needsFace = (c) => !c.data.cover || (c.data.lookAskAt || 0) > (c.data.lookPicAt || 0);
  const newCast = (e) => by("character").filter((c) => c.data.newIn && (c.data.newIn === e.id || (lookWait(c) && shots(e.id).some((s) => inShot(c, s)))));
  const costOf = (e, l) => { const left = placesLeft(e), pics = [...new Set(l.map((s) => s.data.place || "the main place"))].filter((p) => left.includes(p)).length, faces = newCast(e).filter((c) => lookWait(c) && needsFace(c) && l.some((s) => inShot(c, s))).length; return round(l.reduce((n, s) => n + shotSecs(s), 0) * rateOf(e) + framesLeft(e, l) * FRAME + pics * 2 + faces * 2 + voicesLeft(e, l) * VOICE); };
  /** How long the person wants the episode, in minutes of story. The theme comes on top. */
  const minsOf = (e) => { const m = Number(e.data.mins); return m >= 0.5 && m <= 60 ? m : 0; };
  const LENGTHS = [[2, "A short", "about 2 minutes"], [7, "One part", "about 7 minutes"], [10, "A full episode", "about 10 minutes"]];
  function lengthSheet(e) {
    const cur = minsOf(e), other = h("input", { type: "number", min: "0.5", max: "60", step: "0.5", inputmode: "decimal", "aria-label": "Minutes", value: cur && !LENGTHS.some((x) => x[0] === cur) ? String(cur) : "" });
    const pick = guard(async (m) => { if (!(m >= 0.5 && m <= 60)) return toast("Put in a length from half a minute to 60 minutes."); await setField(e, "mins", m); d.close(); await sync(true); toast(`Set to about ${m} ${m === 1 ? "minute" : "minutes"}.`); });
    const d = modal("How long should it be?", h("div", { class: "stack oksheet" },
      h("p", { class: "sm muted" }, "This is the story itself. The show's theme comes on top. Claude writes the script and plans the shots to fit, and clips are priced by the second."),
      LENGTHS.map(([m, head, sub]) => h("button", { type: "button", class: "choice", "aria-pressed": String(cur === m), onclick: () => pick(m) }, h("strong", {}, head), h("span", { class: "sm muted" }, `${sub}, roughly ${Math.round(m * 60 * rateOf(e))} credits of clips before retakes`))),
      h("form", { class: "row nowrap lenother", onsubmit: (ev) => { ev.preventDefault(); pick(Number(other.value)); } }, h("label", { class: "grow" }, h("strong", {}, "Another length, in minutes"), other), h("button", { class: "btn" }, "Set"))), { light: true });
  }
  const lengthRow = (e) => { const m = minsOf(e); return h("div", { class: "row end lenrow" }, h("span", { class: "sm" }, m ? `Length: about ${m} ${m === 1 ? "minute" : "minutes"}` : "No length picked yet"), btn(m ? "Change" : "Pick a length", () => lengthSheet(e), "small")); };
  /** An OK is for a few test shots, for a part of the episode, or for all of it. */
  const testIds = (e) => (Array.isArray(e.data.run?.only) ? e.data.run.only.filter((id) => shots(e.id).some((s) => s.id === id)) : []);
  const runKind = (e) => (testIds(e).length ? (e.data.run.kind === "part" ? "part" : "test") : "all");
  const testDone = (e) => { const r = e.data.run, l = testIds(e); return !!r && r.on && !r.stale && l.length > 0 && l.every((id) => isDone(doc(id))) && shots(e.id).some((s) => !isDone(s)); };
  /** The test shots that still have no clip, and whether a test can still be offered: nothing is made yet, or a test was begun and is not finished. */
  const testOpen = (e) => (runKind(e) === "test" ? testIds(e).filter((id) => !isDone(doc(id))) : []);
  const canTest = (e) => { const all = shots(e.id); return all.filter((s) => !isDone(s)).length > 3 && (!all.some(isClip) || testOpen(e).length > 0); };
  /** A change someone asked for is only covered by an OK given after they asked, so a remake always gets its own yes. */
  const okFor = (e, s) => { const r = e.data.run; return !!r && r.on && !r.stale && (!redo(s) || r.at >= (Number(s.data.redoAt) || 0)) && (runKind(e) === "all" || r.only.includes(s.id)); };
  const fixWait = (e) => shots(e.id).filter((s) => redo(s) && !okFor(e, s));
  /** The shots the OK covers: the ones still to make, what the next paid step costs, and the clips that are in. */
  const okShots = (e) => shots(e.id).filter((s) => okFor(e, s));
  const openShots = (e) => okShots(e).filter((s) => !isDone(s));
  const nextCost = (e) => { const l = openShots(e); return l.length ? Math.min(...l.map((s) => shotCost(e, s))) : 0; };
  /** The cut is behind when clips newer than it are all in: a change was made after it was joined. */
  const cutBehind = (e) => { const v = videos(e), l = shots(e.id); if (!v.length || !l.length || !l.every(isDone)) return false; const last = Math.max(...v.map((f) => f.created_at)); return l.some((x) => doc(x.data.file).created_at > last) || Number(e.data.musicAt) > last || Number(e.data.polishAskAt) > last; };
  /** Sections for watching and approving: blocks of about half a minute (a minute on long episodes), cut where a shot ends. */
  function sectionsOf(e) {
    const l = shots(e.id), total = l.reduce((n, x) => n + shotSecs(x), 0), B = total > 240 ? 60 : 30; let out = [], t = 0;
    for (const x of l) { const i = Math.floor(t / B); (out[i] ||= { from: t, to: t, shots: [] }).shots.push(x); t += shotSecs(x); out[i].to = t; }
    out = out.filter(Boolean);
    if (out.length > 1 && out[out.length - 1].to - out[out.length - 1].from < B / 3) { const tail = out.pop(), prev = out[out.length - 1]; prev.shots.push(...tail.shots); prev.to = tail.to; }
    return out.map((x, i) => ({ ...x, n: i + 1, name: `${clock(x.from)} to ${clock(x.to)}` }));
  }
  const secState = (x) => (x.shots.some(redo) ? "redo" : x.shots.every(isDone) ? (x.shots.every(isOk) ? "ok" : "ready") : x.shots.some((y) => isClip(y) || hasPic(y)) ? "making" : "none");
  const jobOn = (e) => (S.jobs || []).find((j) => j.about === e.id && openJob(j.email)?.id === j.id);
  /** Three shots that say the most about the look: the one who talks most up close, two together, and one more face. */
  function testPicks(e) {
    const l = shots(e.id).filter((s) => !isClip(s)), saved = drafts.get("test" + e.id);
    if (saved) return saved.filter((id) => l.some((s) => s.id === id));
    const said = (s) => { const l = doc(s.data.say); return l ? ["", l.data.by || (doc(l.data.who) ? title(doc(l.data.who)) : ""), noAsides(l.data.text || "")] : (s.data.line || "").match(/^([^:]{1,40}):\s*(.+)$/) || []; }, cast = (s) => (Array.isArray(s.data.cast) ? s.data.cast : []);
    const words = (s) => (said(s)[2] || "").trim().split(/\s+/).filter(Boolean).length, short = (a, b) => shotSecs(a) - shotSecs(b), talk = {};
    for (const s of l) { const n = said(s)[1]; if (n) talk[n] = (talk[n] || 0) + 1; }
    const order = Object.keys(talk).sort((a, b) => talk[b] - talk[a]);
    const face = (n) => n && l.filter((s) => said(s)[1] === n && cast(s).length <= 1 && words(s) >= 3 && /close/i.test(s.data.what || "")).sort(short)[0];
    const out = [face(order[0]), l.filter((s) => cast(s).length >= 2 && words(s) >= 2).sort(short)[0], face(order[1])].filter(Boolean);
    for (const s of l) { if (out.length >= Math.min(3, l.length)) break; if (!out.includes(s)) out.push(s); }
    return out.slice(0, 3).sort((a, b) => l.indexOf(a) - l.indexOf(b)).map((s) => s.id);
  }
  const hop = (sel, back) => () => { const n = $(sel); if (n) n.scrollIntoView({ behavior: "smooth", block: "start" }); else if (back) go(back); };
  const sixPills = (e) => { const fin = e.data.stage === "Done", at = fin ? 6 : engineAt(e), base = "episode-" + e.id, cast = castIn(e);
    const to = [["a", base + "/script"], ["a", base + "/shots"], ["b", ".panel"], ["b", ".parts", base + "/files"], ["b", ".stagebox", base + "/files"]];
    const items = SIXP.map((n, j) => { const i = SIXAT[j], [k, x, back] = to[j], inner = [n, i < at && h("span", { class: "vh" }, " (done)")]; return h("li", { class: i < at ? "did" : i === at ? "here" : "", "aria-current": i === at ? "step" : null }, k === "a" ? h("a", { href: "#" + x }, inner) : h("button", { type: "button", onclick: hop(x, back) }, inner)); });
    items.splice(1, 0, h("li", { class: "side" + (cast.odd.length ? " warn" : cast.got.length ? " did" : "") }, h("button", { type: "button", onclick: hop(".castsec", showHash(e.show_id, "characters")) }, "Characters", cast.odd.length ? h("span", { class: "vh" }, ` (${cast.odd.length} with no page)`) : null)));
    return h("ol", { class: "pills go", "aria-label": stepsSay(at) }, items); };
  const sixBar = (e) => { const at = e.data.stage === "Done" ? 6 : engineAt(e); return h("span", { class: "sixbar", role: "img", "aria-label": stepsSay(at) }, SIXAT.map((i) => h("i", { class: i < at ? "did" : i === at ? "here" : "" }))); };
  /** One line on where an episode stands. */
  function whereLine(e) {
    if (e.data.stage === "Done") return "Finished";
    const at = engineAt(e), l = shots(e.id), r = e.data.run;
    if (jobOn(e)) return "Claude is working on it";
    if (fixWait(e).length) return "Changes are waiting for an OK";
    if (newCast(e).some((c) => lookWait(c) && !needsFace(c))) return "A new character is waiting for you to approve the look";
    if (at === 6) return "The cut is in";
    if (at === 3) return r?.stale ? "The plan changed. It needs an OK again" : "Step 3 of 5. Waiting for an OK";
    if (at === 4) return testDone(e) ? (runKind(e) === "test" ? "The test clips are in" : "A part is in. Watch it") : testIds(e).length ? `${runKind(e) === "test" ? "Test" : "This part"}: ${testIds(e).filter((id) => isDone(doc(id))).length} of ${count(testIds(e).length, "clip")} made` : `Step 4 of 5. ${l.filter(isClip).length} of ${l.length} clips made`;
    return ["Step 1 of 5. Needs a script", "Step 2 of 5. Needs a storyboard", "", "", "", "Step 5 of 5. Ready to put together"][at];
  }
  /** One press starts the person's own Claude on a job. Until that is set up, it opens their Claude with the request typed in. */
  function startBtn(label, text, about, cls = "hot big") {
    const all = "Use my Workhouse connector. " + text;
    if (!S.start) return h("a", { class: "btn " + cls, target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(all) }, label);
    return openJob() ? h("p", { class: "sm muted" }, "Your Claude is busy with the last thing. It can start this when that is done.") : btn(label, guard(async () => { await flush(); await startHere(all, about); }), cls);
  }
  const toNotes = () => { const t = $(".epnotes .say textarea"); if (!t) return; t.scrollIntoView({ block: "center", behavior: "smooth" }); t.focus({ preventScroll: true }); };
  function toolBox(e) {
    const note = h("span", { class: "saved" });
    const who = h("input", { value: e.data.clips || "Muse Video 2.0 on Higgsfield", maxlength: 80, onchange: guard(async () => { await setField(e, "clips", who.value.trim()); note.textContent = "Saved"; }) });
    const price = h("input", { type: "number", min: "0.1", step: "0.05", inputmode: "decimal", value: String(rateOf(e)), onchange: guard(async () => { const v = Number(price.value); if (!(v > 0)) return toast("Put in a price."); await setField(e, "rate", v); note.textContent = "Saved"; }) });
    modal("Which tool makes the clips", h("div", { class: "stack" }, h("p", { class: "sm muted" }, "This is only for the estimate. Claude checks the real price before every clip."), field("Tool", who), field("Credits a second", price), note), { light: true });
  }
  /** The one place credits get approved: a few test shots first or the whole episode, always with a limit. */
  /** Who talks in these shots and has no voice sample: each clip would make up a voice for them, so say it before the money is approved. */
  function noVoiceLine(e, l) {
    const chars = by("character").filter((c) => !e.show_id || c.show_id === e.show_id), who = [...new Set(l.flatMap((s) => speakersOf(s, chars)).filter((c) => !sampleOf(c) && !c.data.quiet))];
    if (!who.length) return null;
    return h("p", { class: "sm novoice" }, h("strong", {}, `${andList(who.map(title))} ${who.length === 1 ? "talks" : "talk"} in these shots with no voice sample. `), `Each clip makes up a voice for ${who.length === 1 ? "them" : "each of them"}, so it can change from shot to shot. To keep it the same, add a voice on `, who.slice(0, 3).map((c, i) => [i ? ", " : "", h("a", { href: "#character-" + c.id }, `${title(c)}'s page`)]), " first.");
  }
  function okSheet(e, rest) {
    const all = shots(e.id), left = all.filter((s) => !isDone(s)), used = usedOn(e), going = testOpen(e).length > 0, okTest = !rest && canTest(e);
    // A part is everything not made yet up to a point in time. The slider picks the point, shot by shot.
    const ends = []; { let t = 0; for (const s of all) { t += shotSecs(s); ends.push(t); } }
    const total = ends[ends.length - 1] || 0, first = Math.max(0, all.findIndex((s) => !isDone(s))), canPart = left.length > 1, upto = (k) => all.slice(0, k).filter((s) => !isDone(s));
    const far0 = () => { const goal = (first > 0 ? ends[first - 1] : 0) + Math.min(120, Math.max(15, total / 3)); let k = first + 1; while (k < all.length && ends[k - 1] < goal - 0.01) k++; return k; };
    let mode = okTest ? "test" : canPart ? "part" : "all", picks = okTest ? (going ? testIds(e) : testPicks(e)) : [], far = far0(), choosing = false, typed = null;
    const body = h("div", { class: "stack oksheet" }), tl = () => all.filter((s) => picks.includes(s.id) && !isDone(s)), mine = () => (mode === "test" ? tl() : mode === "part" ? upto(far) : left);
    const guess = () => Math.max(1, mode === "test" ? Math.ceil((costOf(e, mine()) * 1.15) / 5) * 5 : Math.ceil(costOf(e, mine()) * 1.3)) + Math.ceil(used);
    const say = (l) => { const x = l.map((s) => all.indexOf(s) + 1); return x.length > 1 ? `Shots ${x.slice(0, -1).join(", ")} and ${x[x.length - 1]}` : x.length ? `Shot ${x[0]}` : "No shots picked"; };
    const partLine = () => { const m = upto(far); return `${count(m.length, "shot")}, ${clock(m.reduce((n, s) => n + shotSecs(s), 0))} of video. About ${costOf(e, m)} credits if every shot works first time.`; };
    const paint = () => {
      const dl = d && $(".dlg", d), y = [d?.scrollTop, dl?.scrollTop, $(".picklist", body)?.scrollTop];
      const label = () => `${mode === "test" ? (going ? "Finish the test" : "Start the test") : mode === "part" && upto(far).length < left.length ? (first > 0 || used ? "Make this part" : "Start this part") : rest || used ? "Make the rest" : "Start the episode"}, up to ${typed ?? guess()} credits`;
      const choice = (k, head, sub) => h("button", { type: "button", class: "choice", "aria-pressed": String(mode === k), onclick: () => { mode = k; typed = null; choosing = false; paint(); } }, h("strong", {}, head), h("span", { class: "sm muted" }, sub));
      const num = h("input", { type: "number", min: "1", max: "20000", step: "1", inputmode: "numeric", "aria-label": "The most credits it may use", value: String(typed ?? guess()), oninput: () => { typed = Math.max(0, Math.floor(Number(num.value)) || 0); go1.textContent = label(); } });
      const bump = (n) => () => { typed = Math.min(20000, Math.max(Math.ceil(used) + 1, (typed ?? guess()) + n)); paint(); };
      const go1 = h("button", { type: "button", class: "btn hot big", onclick: guard(async () => {
        const cap = typed ?? guess(), m = mine();
        if (!m.length) return toast(mode === "test" ? "Pick at least one shot for the test." : "There is nothing left to make.");
        if (!(cap > used)) return toast(`The limit has to be more than the ${used} already used.`);
        go1.disabled = true;
        try { await flush(); await api(`doc/${e.id}/run`, { v: "go", cap, ...(mode === "test" ? { only: picks } : mode === "part" && m.length < left.length ? { only: m.map((s) => s.id), kind: "part" } : {}) }); } finally { go1.disabled = false; }
        drafts.delete("test" + e.id); d.close(); await sync(true);
        if (S.start && !openJob()) await startHere("Use my Workhouse connector. " + engineAsk(e) + ` I approved up to ${cap} credits.`, e.id); else toast(S.start ? "Approved. Your Claude starts it when it is free." : "Approved. Now start your Claude on it.");
      }) }, label());
      const list = h("div", { class: "picklist" }, left.map((s) => h("label", { class: "row nowrap" }, h("input", { type: "checkbox", checked: picks.includes(s.id), onchange: (ev) => {
        if (ev.target.checked && picks.length >= 6) { ev.target.checked = false; return toast("Six shots is the most for a test."); }
        picks = ev.target.checked ? [...picks, s.id] : picks.filter((x) => x !== s.id); drafts.set("test" + e.id, picks); typed = null; paint();
      } }), h("span", {}, `${all.indexOf(s) + 1}. ${s.data.what || "Shot"} (${shotSecs(s)}s)`))));
      // How far: a time on the finished video. Dragging only changes the numbers, so it stays smooth.
      const read = h("b", { class: "far" }, `${clock(ends[far - 1])} of ${clock(total)}`), sub = h("p", { class: "sm" }, partLine());
      const slider = h("input", { type: "range", min: String(first + 1), max: String(all.length), step: "1", value: String(far), "aria-label": "How far into the episode to make", "aria-valuetext": `${clock(ends[far - 1])} of ${clock(total)}`, oninput: () => { far = Number(slider.value); typed = null; read.textContent = `${clock(ends[far - 1])} of ${clock(total)}`; slider.setAttribute("aria-valuetext", read.textContent); sub.textContent = partLine(); num.value = String(guess()); go1.textContent = label(); } });
      const howfar = h("div", { class: "howfar" }, h("div", { class: "row end" }, h("strong", {}, "Make it up to"), read), slider, h("div", { class: "row end sm muted" }, h("span", {}, first > 0 ? `Made up to ${clock(ends[first - 1])}` : "0:00, the start"), h("span", {}, `${clock(total)}, the end`)), sub);
      const secs = left.reduce((n, s) => n + shotSecs(s), 0), whole = `${left.length === all.length ? "All " : "The other "}${count(left.length, "shot")}, ${clock(secs)}. About ${costOf(e, left)} credits if every shot works first time.`, fx = mine().filter(redo).length;
      body.replaceChildren(...[
        okTest || canPart ? h("div", { class: "stack", role: "group", "aria-label": "How much to make" },
          okTest && (going ? choice("test", "Finish the test", `${say(tl())} still to make. About ${costOf(e, tl())} credits if each works first time.`) : choice("test", `Test ${count(tl().length, "shot")} first`, `${say(tl())}. About ${costOf(e, tl())} credits. See the real look before paying for the rest.`)),
          canPart && choice("part", first > 0 ? "Make the next part" : "Start with the first part", "Pick how far into the episode with the slider. Watch that part, then decide on the rest."),
          choice("all", going || used ? "Make all the rest" : "Make the whole episode", whole)) : h("p", {}, whole + (used ? ` ${used} used so far.` : "")),
        mode === "test" && (choosing ? list : h("div", {}, h("button", { type: "button", class: "link", onclick: () => { choosing = true; paint(); } }, "Change the shots"))),
        mode === "part" && howfar,
        noVoiceLine(e, mine()),
        h("div", { class: "limit" }, h("div", { class: "grow" }, h("strong", {}, "The most it may spend"), h("p", { class: "sm muted" }, (used ? `Retakes count too, and so do the ${used} already used.` : "Retakes, start pictures and place pictures count too.") + (fx ? ` This includes the ${count(fx, "shot")} you asked to change.` : ""))), h("div", { class: "row nowrap" }, btn("\u2212", bump(-5), "sq", { "aria-label": "Lower the limit" }), num, btn("+", bump(5), "sq", { "aria-label": "Raise the limit" }))),
        go1, h("p", { class: "sm muted" }, "Claude stops at the limit and you can stop it sooner. Each shot gets a start picture first, and three bad tries at one shot and it asks you."),
      ].filter(Boolean));
      if (d) { d.scrollTop = y[0] || 0; if (dl) dl.scrollTop = y[1] || 0; } if ($(".picklist", body)) $(".picklist", body).scrollTop = y[2] || 0;
    };
    let d = null; paint();
    d = modal(`OK to make "${title(e)}"?`, body, { light: true });
  }
  /** The OK for changes someone asked for. A remake costs credits, so it never starts without this. */
  function fixSheet(e) {
    const r = e.data.run, all = shots(e.id), fix = fixWait(e), used = usedOn(e), live = !!r && r.on && !r.stale, keep = live ? openShots(e) : [], cover = all.filter((s) => fix.includes(s) || keep.includes(s)), whole = live && runKind(e) === "all", least = Math.floor(used) + 1;
    let cap = Math.max(live ? r.cap : 0, Math.ceil(used + costOf(e, cover) * 1.3)), d = null;
    const body = h("div", { class: "stack oksheet" }), label = () => `Make the changes, up to ${cap} credits`;
    const paint = () => {
      const num = h("input", { type: "number", min: String(least), max: "20000", step: "1", inputmode: "numeric", "aria-label": "The most credits it may use", value: String(cap), oninput: () => { cap = Math.max(0, Math.floor(Number(num.value)) || 0); go1.textContent = label(); } });
      const bump = (n) => () => { cap = Math.min(20000, Math.max(least, cap + n)); paint(); };
      const go1 = h("button", { type: "button", class: "btn hot big", onclick: guard(async () => {
        if (!(cap > used)) return toast(`The limit has to be more than the ${used} already used.`);
        go1.disabled = true;
        try { await flush(); await api(`doc/${e.id}/run`, { v: "go", cap, ...(whole ? {} : { only: cover.map((s) => s.id), kind: "part" }) }); } finally { go1.disabled = false; }
        d.close(); await sync(true);
        if (S.start && !openJob()) await startHere("Use my Workhouse connector. " + engineAsk(e) + ` I approved up to ${cap} credits.`, e.id); else toast(S.start ? "Approved. Your Claude starts it when it is free." : "Approved. Now start your Claude on it.");
      }) }, label());
      body.replaceChildren(
        h("p", {}, `${count(fix.length, "shot")} to make again. About ${costOf(e, fix)} credits if each works first time: a new start picture and a new clip for each.` + (keep.length ? ` The ${count(keep.length, "shot")} already approved and not made yet ${keep.length === 1 ? "stays" : "stay"} approved.` : "")),
        h("ul", { class: "sm fixes" }, fix.slice(0, 8).map((s) => h("li", {}, h("b", {}, `Shot ${all.indexOf(s) + 1}: `), s.data.redoWhy))),
        h("div", { class: "limit" }, h("div", { class: "grow" }, h("strong", {}, "The most it may spend"), h("p", { class: "sm muted" }, used ? `Retakes count too, and so do the ${used} already used.` : "Retakes count too.")), h("div", { class: "row nowrap" }, btn("\u2212", bump(-5), "sq", { "aria-label": "Lower the limit" }), num, btn("+", bump(5), "sq", { "aria-label": "Raise the limit" }))),
        go1, h("p", { class: "sm muted" }, "The clips that are there now stay until the new ones are in."));
    };
    paint();
    d = modal(`OK the changes to "${title(e)}"?`, body, { light: true });
  }
  /** Change the limit of an OK that is already given, without stopping it. The same shots stay approved. */
  function limitSheet(e) {
    const r = e.data.run, t = testIds(e), kind = runKind(e), open = openShots(e), used = usedOn(e), cost = costOf(e, open), nc = nextCost(e), per = open.length ? Math.min(...open.map((s) => shotCost(e, s))) : 0, least = Math.floor(used) + 1;
    let cap = Math.max(r.cap, Math.ceil(used + cost * 1.5)), d = null;
    const body = h("div", { class: "stack oksheet" });
    const canGo = () => open.length > 0 && cap - used >= nc && !!S.start && !openJob();
    const label = () => (cap > r.cap ? `Raise the limit to ${cap}` : cap < r.cap ? `Lower the limit to ${cap}` : `Keep the limit at ${cap}`) + (canGo() ? " and keep going" : "");
    const room = () => (cap > used ? `${round(cap - used)} left to spend at this limit.${per ? ` Room for ${count(Math.floor((cap - used) / per), "shot")}, retakes included.` : ""}` : `The limit has to be more than the ${used} already used.`);
    const paint = () => {
      const note = h("p", { class: "sm muted" }, room());
      const num = h("input", { type: "number", min: String(least), max: "20000", step: "1", inputmode: "numeric", "aria-label": "The most credits it may use", value: String(cap), oninput: () => { cap = Math.max(0, Math.floor(Number(num.value)) || 0); go1.textContent = label(); note.textContent = room(); } });
      const bump = (n) => () => { cap = Math.min(20000, Math.max(least, cap + n)); paint(); };
      const go1 = h("button", { type: "button", class: "btn hot big", onclick: guard(async () => {
        if (!(cap > used)) return toast(`The limit has to be more than the ${used} already used.`);
        const go = canGo(); go1.disabled = true;
        try { await flush(); await api(`doc/${e.id}/run`, { v: "go", cap, ...(t.length ? { only: t, ...(kind === "part" ? { kind: "part" } : {}) } : {}) }); } finally { go1.disabled = false; }
        d.close(); await sync(true);
        if (go) await startHere("Use my Workhouse connector. " + engineAsk(e) + ` I approved up to ${cap} credits.`, e.id); else toast(`The limit is now ${cap} credits.`);
      }) }, label());
      body.replaceChildren(
        h("p", {}, `${used} of ${r.cap} credits are used. ` + (open.length ? `${count(open.length, kind === "test" ? "test shot" : "shot")} still to make${kind === "part" ? " in this part" : ""}, about ${cost} credits if each works first time.` : "Every clip is made.")),
        h("div", { class: "limit" }, h("div", { class: "grow" }, h("strong", {}, "The most it may spend"), note), h("div", { class: "row nowrap" }, btn("\u2212", bump(-5), "sq", { "aria-label": "Lower the limit" }), num, btn("+", bump(5), "sq", { "aria-label": "Raise the limit" }))),
        go1, h("p", { class: "sm muted" }, "The same shots stay approved, and Claude still stops at the limit."));
    };
    paint();
    d = modal(`The limit for "${title(e)}"`, body, { light: true });
  }
  /** What is next on an episode, with the one button that moves it on. */
  function panel(e) {
    const at = engineAt(e), l = shots(e.id), r = e.data.run, used = usedOn(e), made = l.filter(isDone).length, job = jobOn(e), mine = r?.by === S.me.email, only = testIds(e), kind = runKind(e), fix = fixWait(e), inn = only.filter((id) => isDone(doc(id))).length;
    const box = (t, ok, ...kids) => h("section", { class: "panel", "aria-label": "What is next" }, h("p", { class: "eyebrow" + (ok ? " ok" : "") }, t), kids);
    const stat = (n, t) => h("div", {}, h("b", {}, String(n)), h("span", {}, t));
    const meter = () => r && h("div", { class: "stack meter" }, h("div", { class: "bar", role: "img", "aria-label": `${used} of ${r.cap} credits used` }, h("i", { css: { width: Math.min(100, (used / r.cap) * 100) + "%" } })), h("div", { class: "row end sm" }, h("span", {}, kind === "test" ? `${inn} of ${count(only.length, "test clip")} made` : kind === "part" ? `${inn} of ${only.length} clips made in this part` : `${made} of ${l.length} clips made`), h("span", {}, `${used} of ${r.cap} credits used`)));
    /** The test clips that are in, right on the episode, so nobody has to go looking for them. Parts are watched in Sections. */
    const sofar = () => { const c = kind === "test" ? okShots(e).filter(isClip) : []; return c.length ? h("div", { class: "stack sofar" }, h("strong", { class: "sm" }, c.length === 1 ? "The test clip so far" : "The test clips so far"), clipCards(e, c)) : null; };
    const away = () => !S.start && h("p", { class: "sm muted" }, "This opens your Claude in a new tab. ", h("a", { href: "#people" }, "Set it up to start from here."));
    const changes = () => btn("Ask for changes", toNotes, "wide");
    const toSecs = () => btn("Watch it in Sections", () => $(".parts")?.scrollIntoView({ block: "start", behavior: "smooth" }), "wide");
    const stop = () => btn("Stop the clips", guard(async () => { await api(`doc/${e.id}/run`, { v: "stop" }); await sync(true); }), "wide");
    if (e.data.stage === "Done") return box("FINISHED", 1, h("p", { class: "lead" }, "This one is done."));
    if (job) return box("CLAUDE IS ON IT", 1, crewNow(e), h("p", { class: "lead" }, job.said || "Working on it"), at >= 4 && meter(), at === 4 && sofar(), h("p", { class: "sm muted" }, "You can close this. Home will say when there is something to look at."), at === 4 && mine && stop());
    if (fix.length) return box("CHANGES ASKED", 0, h("p", { class: "lead" }, `${count(fix.length, "shot")} to make again, about ${costOf(e, fix)} credits. Nothing is made until you say OK.`),
      h("ul", { class: "sm fixes" }, fix.slice(0, 4).map((s) => h("li", {}, h("b", {}, `Shot ${l.indexOf(s) + 1}: `), s.data.redoWhy))), r && meter(),
      btn("OK the changes", () => fixSheet(e), "hot big"), btn("Take the changes back", guard(async () => { await api(`doc/${e.id}/part`, { shots: fix.map((s) => s.id), v: "" }); await sync(true); }), "wide"));
    if (at < 3) return box(`STEP ${at + 1} OF 5`, 0, h("p", { class: "lead" }, ["Claude can write the script from the pitch.", "The script is in. Claude can split it into shots."][at]), lengthRow(e), startBtn(["Write the script", "Make the storyboard"][at], engineAsk(e), e.id), away(), at === 0 && h("a", { class: "btn wide", href: `#episode-${e.id}/script` }, "I'll write it myself"));
    if (at === 3) { const runs = l.reduce((a, x) => a + shotSecs(x), 0), want = minsOf(e) * 60, left = l.filter((x) => !isDone(x)), test = canTest(e), going = testOpen(e).length > 0, ids = test ? (going ? testOpen(e) : testPicks(e)) : [], ts = l.filter((x) => ids.includes(x.id)), n = ts.length;
      return box("WAITING FOR YOUR OK", 0, h("p", { class: "lead" }, r?.stale ? "The plan changed after it was approved, so it needs an OK again." : r ? "The clips were stopped. Say go to carry on." : test ? `Play the storyboard. If the story works, test ${count(n, "shot")} first to see the real look.` : "Play the storyboard. If the story works, say go and Claude makes the real clips."),
        h("div", { class: "stats" }, stat(l.length, l.length === 1 ? "shot" : "shots"), stat(clock(runs), "of video"), test ? stat(costOf(e, ts), going ? "credits to finish the test" : `credits, ${n} shot test`) : null, stat(costOf(e, left), test ? "credits, whole episode" : "credits, no retakes"), used ? stat(used, "used so far") : null),
        want && Math.abs(runs - want) > want * 0.15 ? h("p", { class: "sm" }, `The storyboard runs ${clock(runs)} and you asked for about ${clock(want)}. `, h("button", { type: "button", class: "link", onclick: () => lengthSheet(e) }, "Change the length"), " or ask for changes.") : null,
        sofar(),
        btn(test ? (going ? "Finish the test" : `Test ${count(n, "shot")} first`) : "OK, make it", () => okSheet(e), "hot big"), changes(), h("p", { class: "sm muted" }, test ? "Nothing is spent until you set a limit on the next screen. You can pick a part of the episode or all of it there instead." : "Nothing is spent until you set a limit on the next screen. You can make just a part of it first.")); }
    if (at === 4 && testDone(e) && kind === "test") return box("THE TEST IS IN", 1, h("p", { class: "lead" }, `Watch the ${count(only.length, "test clip")}. If one is wrong, press Needs changes on that clip. If you like the look, make the rest.`), clipCards(e, only.map((id) => doc(id)).filter((x) => x && isClip(x))), meter(), btn("Make the next part", () => okSheet(e, true), "hot big"), roughPanel(e));
    if (at === 4 && testDone(e)) return box("THIS PART IS IN", 1, h("p", { class: "lead" }, "Watch it in Sections below. Approve it or say what to change, then make the next part."), meter(), btn("Make the next part", () => okSheet(e, true), "hot big"), roughPanel(e), toSecs());
    // A clip the checker threw out comes first: the person looks before anything more is spent on that shot, and before any talk of the limit.
    const lw = at === 4 && mine ? lookWaits(e) : [];
    if (lw.length) { const s0 = lw[0], rest = openShots(e).filter((s) => !lw.includes(s)), oc = rest.length ? Math.min(...rest.map((s) => shotCost(e, s))) : 0, can = rest.length > 0 && round(r.cap - used) >= oc;
      return box("LOOK AT THIS FIRST", 0, h("p", { class: "lead" }, lw.length === 1 ? `The checker threw out the clip of shot ${l.indexOf(s0) + 1}. It is paid for, so watch it before more is spent on that shot.` : `The checker threw out the clips of ${count(lw.length, "shot")}. They are paid for, so watch them before more is spent on those shots.`), meter(), sofar(),
        btn(lw.length === 1 ? "Watch it and decide" : `Watch shot ${l.indexOf(s0) + 1} and decide`, () => keepSheet(e, s0, triesOf(s0)), "hot big"), h("p", { class: "sm muted" }, "If it is fine, use it and nothing more is spent. If only the end is wrong, keep the good part and only the ending is made again."),
        can ? startBtn(`Keep going with the other ${count(rest.length, "shot")}`, engineAsk(e) + ` I approved up to ${r.cap} credits.`, e.id, "wide") : null, stop()); }
    if (at === 4) { const bad = takesFor(e.id).filter((x) => x.status === "bad"), test = kind === "test" ? only.length : 0, nc = nextCost(e), short = nc > 0 && round(r.cap - used) < nc, next = openShots(e).some((s) => hasPic(s) && shotCost(e, s) === nc) ? "clip" : "shot";
      return box(short ? "THE LIMIT IS USED UP" : test ? "THE TEST IS APPROVED" : kind === "part" ? "THIS PART IS APPROVED" : "THE CLIPS ARE APPROVED", short ? 0 : 1, h("p", { class: "lead" }, !mine ? `${name(r.by)} approved this one with their own credits.` : short ? `${used} of ${r.cap} credits are spent and the next ${next} costs about ${nc}. Raise the limit to carry on.` : made || used ? "Claude can carry on where it stopped." : test ? `Claude can make the ${count(test, "test shot")} now.` : "Claude can make the clips now."), meter(), sofar(),
        mine && (short ? btn("Raise the limit", () => limitSheet(e), "hot big") : startBtn(made || used ? "Keep going" : test ? "Start the test" : "Start the clips", engineAsk(e) + ` I approved up to ${r.cap} credits.`, e.id)), mine && !short && away(), mine && !short && btn("Change the limit", () => limitSheet(e), "wide"), stop(),
        bad.length ? h("details", {}, h("summary", {}, `Tries that got thrown out (${bad.length})`), h("ul", { class: "sm" }, bad.slice(0, 6).map((x) => h("li", {}, `${x.what}: ${x.why}`)))) : null); }
    if (at === 5) return box("STEP 5 OF 5", 0, h("p", { class: "lead" }, cutBehind(e) ? "The changed clips are in. Claude can put the cut together again." : "Every shot has its clip. Claude can put the cut together."), meter(), startBtn(cutBehind(e) ? "Put the new cut together" : "Put the cut together", engineAsk(e), e.id), away());
    const secs = sectionsOf(e).filter((x) => x.shots.some(isClip)), okd = secs.filter((x) => secState(x) === "ok").length;
    return box("THE CUT IS IN", 1, h("p", { class: "lead" }, secs.length ? `Watch it, then approve it section by section below, or say what to change. ${okd} of ${secs.length} approved.` : "Watch it, then approve it or say what to change."), meter(), secs.length ? toSecs() : null);
  }
  /** Watch one section: its clips, one after the other, the way they will sit in the finished video. */
  /** One clip, answered right where it is: watch it, say it looks good, or say what should change in that exact clip. */
  const oneClip = (e, s) => ({ name: `Shot ${shots(e.id).indexOf(s) + 1}`, shots: [s], one: true });
  const clipSay = async (e, s, body) => { await flush(); await api(`doc/${e.id}/part`, { shots: [s.id], name: `shot ${shots(e.id).indexOf(s) + 1}`, ...body }); await sync(true); };
  const WHATS = [["voice", "The voice"], ["look", "How they look"], ["move", "What happens"]];
  function askClip(e, s, then) {
    const n = shots(e.id).indexOf(s) + 1, f = doc(s.data.file), t = h("textarea", { rows: 3, maxlength: 2000, "aria-label": "What should change?", placeholder: "Such as: the voice sounds too old, she should sound like a little girl" }), picked = new Set();
    const chips = h("div", { class: "row whats", role: "group", "aria-label": "What is it about" }, WHATS.map(([k, label]) => { const b = h("button", { type: "button", class: "btn small", "aria-pressed": "false", onclick: () => { picked.has(k) ? picked.delete(k) : picked.add(k); b.setAttribute("aria-pressed", String(picked.has(k))); b.classList.toggle("on", picked.has(k)); } }, label); return b; }));
    const d = modal(`What should change in shot ${n}?`, h("form", { class: "stack", onsubmit: guard(async (ev) => { ev.preventDefault(); if (!t.value.trim()) { t.focus(); return toast("Say what should change."); }
      await clipSay(e, s, { v: "no", why: t.value.trim(), what: [...picked] }); d.close(); then?.(); toast("Written down. Nothing is made again until you OK the price."); $(".panel")?.scrollIntoView({ block: "start", behavior: "smooth" }); }) },
      f && thumb(f) ? h("div", { class: "row nowrap askclip" }, pic(f), h("span", { class: "sm muted" }, s.data.what || "")) : null,
      h("strong", { class: "sm" }, "What is it about? Pick any that fit."), chips, t,
      h("p", { class: "sm muted" }, "Only this shot is made again, and only after you OK its price. If you pick The voice, Claude makes a new voice for it. The old clip stays in the episode's files."), h("div", { class: "row" }, h("button", { class: "btn hot" }, "Ask for the change"), f && isVid(f) && !isPiece(s) && shotSecs(s) >= 6 ? btn("Only one part is wrong: pick it", () => { d.close(); spotSheet(e, s, then); }) : null)), { light: true });
    t.focus();
  }
  /** The answers for one clip: looks good, needs changes, or what was asked and a way to take it back. */
  function clipAnswer(e, s, then) {
    const done = () => then?.();
    if (redo(s)) return h("div", { class: "stack clipans" }, h("p", { class: "sm" }, h("span", { class: "sstate redo" }, "Changes asked"), " ", s.data.redoWhy), h("div", { class: "row" }, btn("Change what I asked", () => askClip(e, s, done), "small"), btn("Take it back", guard(async () => { await clipSay(e, s, { v: "" }); done(); }), "small")));
    return h("div", { class: "row clipans" }, isOk(s) ? h("button", { type: "button", class: "btn small", "aria-pressed": "true", onclick: guard(async () => { await clipSay(e, s, { v: "" }); done(); }) }, "Approved") : btn("Looks good", guard(async () => { await clipSay(e, s, { v: "yes" }); done(); }), "small"), btn("Needs changes", () => askClip(e, s, done), "small"));
  }
  function clipCards(e, list, wide) {
    const all = shots(e.id);
    return h("div", { class: "clipcards" + (wide ? " wide" : "") }, list.map((s) => { const f = doc(s.data.file), n = all.indexOf(s) + 1;
      return h("div", { class: "clipcard" + (redo(s) ? " redo" : isOk(s) ? " ok" : "") }, h("button", { type: "button", class: "cpic2", "aria-label": `Watch shot ${n}`, onclick: () => watchPart(e, oneClip(e, s)) }, pic(f) || icon("play"), h("i")),
        h("div", { class: "stack grow" }, h("strong", { class: "sm" }, `Shot ${n}`, s.data.what ? h("span", { class: "muted" }, ". " + s.data.what) : null), pieceSay(e, s), clipAnswer(e, s))); }));
  }
  function watchPart(e, x) {
    const all = shots(e.id), list = x.shots.filter(isClip); if (!list.length) return; let i = 0, d = null, stopAt = 0;
    const cap = h("p", { class: "sm" }), v = h("video", { controls: true, playsinline: true, preload: "auto" }), dots = h("div", { class: "row shotdots" });
    const show = (n, play) => { i = Math.max(0, Math.min(list.length - 1, n)); const s2 = list[i], f = doc(s2.data.file); v.poster = thumb(f) || ""; v.src = src(f) + fromAt(s2); stopAt = Number(s2.data.cutAt) || 0; cap.replaceChildren(h("b", {}, `Shot ${all.indexOf(s2) + 1} of ${all.length}. `), s2.data.what || "", capOf(s2) ? h("span", { class: "muted" }, ` "${capOf(s2)}"`) : null);
      dots.replaceChildren(...list.map((y, k) => h("button", { type: "button", class: "shotdot", "aria-pressed": String(k === i), "aria-label": `Shot ${all.indexOf(y) + 1}`, onclick: () => show(k, true) }, String(all.indexOf(y) + 1)))); if (play) v.play().catch(() => {}); };
    v.addEventListener("ended", () => { if (i < list.length - 1) show(i + 1, true); });
    // A shot that keeps only the first part of its clip plays up to there, then goes on to the next one.
    v.addEventListener("timeupdate", () => { if (stopAt && v.currentTime >= stopAt && !v.paused) { v.pause(); if (i < list.length - 1) show(i + 1, true); } });
    const st = secState(x), ans = h("div", { class: "row" }, st === "ready" ? btn("Looks good", guard(async () => { d.close(); await partSay(e, x, { v: "yes" }); }), "hot") : null, st !== "redo" ? btn("Needs changes", () => { v.pause(); d.close(); x.one ? askClip(e, list[i]) : askPart(e, x, list[i]); }) : null);
    show(0, false);
    d = modal(`${x.name}`, h("div", { class: "stack watch" }, h("div", { class: "stage" }, v), cap, list.length > 1 ? dots : null, ans), { light: true });
    d.addEventListener("close", () => { v.pause(); v.removeAttribute("src"); v.load(); });
  }
  const partSay = async (e, x, body) => { await flush(); const r2 = await api(`doc/${e.id}/part`, { shots: x.shots.map((s) => s.id), name: x.one ? x.name.toLowerCase() : `the part from ${x.name}`, ...body }); await sync(true); return r2; };
  /** Say what should change in a section. It is written down, and nothing is made again until the OK. */
  function askPart(e, x, at) {
    const all = shots(e.id), list = x.shots.filter(isClip), t = h("textarea", { rows: 3, maxlength: 2000, "aria-label": "What should change?", placeholder: "What should change?" });
    const boxes = list.map((s) => [s, h("input", { type: "checkbox", checked: !at || at === s })]);
    const d = modal(`What should change in ${x.name}?`, h("form", { class: "stack", onsubmit: guard(async (ev) => { ev.preventDefault(); const ids = boxes.filter((b) => b[1].checked).map((b) => b[0].id);
      if (!t.value.trim()) return toast("Say what should change."); if (!ids.length) return toast("Pick at least one shot.");
      await flush(); await api(`doc/${e.id}/part`, { shots: ids, v: "no", why: t.value.trim(), name: `the part from ${x.name}` }); d.close(); await sync(true); toast("Written down. Nothing is made again until you say OK."); }) },
      t, h("div", { class: "stack" }, h("strong", { class: "sm" }, list.length > 1 ? "Which shots" : "The shot"), h("div", { class: "picklist" }, boxes.map(([s, b]) => h("label", { class: "row nowrap" }, b, h("span", {}, `${all.indexOf(s) + 1}. ${s.data.what || "Shot"}`))))),
      h("p", { class: "sm muted" }, "Making a shot again costs credits, so it waits for your OK with the price."), h("button", { class: "btn hot" }, "Ask for changes")), { light: true });
    t.focus();
  }
  /** The episode in sections of about half a minute: watch each one, approve it or say what to change. */
  /** Someone new in this episode: their page, their picture, and a person's yes before anyone animates them. */
  function askLook(c) {
    const t = h("textarea", { rows: 3, maxlength: 1000, "aria-label": "What should change?", placeholder: "What should change about the look?" });
    const d = modal(`What should change about ${title(c)}?`, h("form", { class: "stack", onsubmit: guard(async (ev) => { ev.preventDefault(); if (!t.value.trim()) return toast("Say what should change."); await api(`doc/${c.id}/look`, { v: "no", why: t.value.trim() }); d.close(); await sync(true); toast("Written down. Press \"Have Claude redo it now\" on their card to start it."); }) },
      t, h("p", { class: "sm muted" }, "Your note is saved on their card, with a link that has Claude redo the picture in a chat right away. Nothing with this character is animated until you or someone else approves the look."), h("button", { class: "btn hot" }, "Save what should change")), { light: true });
    t.focus();
  }
  // Everyone in an episode: who talks in the script and who stands in a shot, with what Claude will use for each.
  const NOT_CAST = new Set(["all", "everyone", "everybody", "kids", "someone", "narrator", "both", "voice", "crowd"]);
  const nice = (n) => { const s = String(n).trim(); return s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s-])[a-z]/g, (m) => m.toUpperCase()) : s; };
  /** A character page in the trash that a name or an id still points at. */
  const goneChar = (n, e) => (S.gone || []).find((g) => (!e?.show_id || g.show_id === e.show_id) && (g.id === n || (!!flatName(n) && (flatName(n) === flatName(g.title) || String(g.aka || "").split(/[,;\n]/).map(flatName).includes(flatName(n))))));
  function castIn(e) {
    const chars = by("character").filter((c) => !e.show_id || c.show_id === e.show_id), skip = new Set([...NOT_CAST, ...(Array.isArray(e.data.notCast) ? e.data.notCast : []).map(flatName)]);
    const got = new Map(), odd = new Map();
    const find = (n) => { const c = doc(String(n)); if (c?.kind === "character") return c; const f = flatName(n), same = chars.find((x) => isNamed(x, n)); if (same) return same; const word = chars.filter((x) => flatName(title(x)).split(" ").includes(f)); return word.length === 1 ? word[0] : word.length ? "many" : null; };
    const split = (n) => (find(n) ? [n] : String(n).split(/\s*(?:,|&|\/|\band\b)\s*/i).map((x) => x.trim()).filter(Boolean));
    const see = (n, k, once) => { for (const part of split(n)) { const f = flatName(part); if (!f || skip.has(f)) continue; const c = find(part); if (c === "many") continue; const key = c ? c.id : "?" + f; if (once.has(key)) continue; once.add(key); const map = c ? got : odd, x = map.get(key) || (c ? { c, shots: 0, lines: 0 } : { name: nice(part), shots: 0, lines: 0 }); x[k]++; map.set(key, x); } };
    // A line that points at a page that is gone (in the trash) counts by the name written on it, never by the page's id.
    for (const l of linesOf(e.id)) if (l.data.t === "say" && (l.data.who || l.data.by)) see(doc(String(l.data.who || ""))?.kind === "character" ? l.data.who : l.data.by || (goneChar(l.data.who, e) || {}).title || l.data.who, "lines", new Set());
    for (const s of shots(e.id)) { const once = new Set(); for (const n of Array.isArray(s.data.cast) ? s.data.cast : []) see(n, "shots", once); }
    const big = (x, y) => y.shots + y.lines - x.shots - x.lines;
    return { got: [...got.values()].sort(big), odd: [...odd.values()].sort(big) };
  }
  /** The episodes a character talks or stands in, so nobody retires one that is still needed. */
  const usedIn = (c) => by("episode").filter((e) => !e.show_id || !c.show_id || e.show_id === c.show_id).map((e) => { const x = castIn(e).got.find((g) => g.c.id === c.id); return x ? { e, shots: x.shots, lines: x.lines } : null; }).filter(Boolean);
  const usedHow = (u) => [u.shots ? count(u.shots, "shot") : "", u.lines ? count(u.lines, "line") : ""].filter(Boolean).join(", ");
  /** Taking a character out of one episode: who takes their part, how much changes, then Claude writes it again. */
  function outSheet(e, x) {
    const c = x.c, others = by("character").filter((o) => o.id !== c.id && (!e.show_id || o.show_id === e.show_id)).sort((a, b) => title(a).localeCompare(title(b))), made = shots(e.id).filter((s) => isClip(s) || hasPic(s)).length;
    let who = "none", how = "light";
    const pick = h("select", { "aria-label": "Who takes their part" }, others.map((o) => h("option", { value: o.id }, title(o)))), fresh_ = h("input", { maxlength: 60, placeholder: "Their name", "aria-label": "The new character's name" }), note = h("textarea", { rows: 3, maxlength: 600, placeholder: "Optional. Such as: keep the rainbow joke, Dad says her last line", "aria-label": "Anything else Claude should know" });
    const pickRow = h("label", { class: "stack" }, "Which character", pick), freshRow = h("label", { class: "stack" }, "What are they called", fresh_), paint = () => { pickRow.hidden = who !== "other"; freshRow.hidden = who !== "new"; };
    const d = modal(`Remove ${title(c)} from this episode`, h("form", { class: "stack", onsubmit: guard(async (ev) => { ev.preventDefault();
        if (who === "new" && !fresh_.value.trim()) return toast("Type the new character's name.");
        await api(`doc/${e.id}/recast`, { v: "go", out: c.id, to: who === "other" ? pick.value : "", toName: who === "new" ? fresh_.value.trim() : "", how, note: note.value.trim() }); d.close(); await sync(true); toast(`Claude writes the script again without ${title(c)} the next time it runs on this episode.`); }) },
      h("p", {}, `${title(c)} ${[x.lines ? `talks ${count(x.lines, "time")}` : "", x.shots ? `is in ${x.shots} of ${count(shots(e.id).length, "shot")}` : ""].filter(Boolean).join(" and ")} here. The character stays, and so does every other episode they are in.`),
      h("p", { class: "sm muted" }, `Taking them out means Claude writes this episode's script again, then the storyboard. That costs no credits, and the old versions are kept.${e.data.run ? " The plan changes, so it needs your OK again afterwards." : ""}${made ? ` ${count(made, "shot")} already ${made === 1 ? "has" : "have"} a picture or clip: a shot that does not change keeps it, and a shot that changes needs a new one.` : ""}`),
      h("strong", {}, "1. Who takes their part?"), seg("Who takes their part", [["none", "Nobody"], ...(others.length ? [["other", "Another character"]] : []), ["new", "Someone new"]], who, (v) => { who = v; paint(); }), pickRow, freshRow,
      h("strong", {}, "2. How much should change?"), seg("How much should change", [["light", "As little as possible"], ["deep", "Rework the story"]], how, (v) => { how = v; }),
      h("strong", {}, "3. Anything else Claude should know?"), note,
      h("div", { class: "row" }, h("button", { class: "btn hot" }, "Have Claude redo the episode"), btn("Cancel", () => d.close()))), { light: true });
    paint();
  }
  function recastBar(e) {
    const rc = e.data.recast; if (!rc || !rc.step) return null;
    const steps = { script: "writes the script again first", board: "has the new script and redoes the storyboard next", wire: "is finishing up" };
    return h("div", { class: "castwarn stack" }, h("p", { class: "sm" }, `${name(rc.by)} is taking ${rc.outName} out of this episode${rc.toName ? `, with ${rc.toName} in their part` : ""}. Claude ${steps[rc.step] || "is on it"}. No credits.`),
      h("div", { class: "row" }, startBtn("Do it now", engineAsk(e), e.id, "small hot"), rc.step === "script" ? btn("Never mind", guard(async () => { await api(`doc/${e.id}/recast`, { v: "" }); await sync(true); }), "small") : null));
  }
  /** The story in 8 lines, saved with the script, so anyone can judge the story in half a minute before reading it all. */
  function storyBox(e) {
    const lines = String(e.data.spine || "").split("\n").map((x) => x.trim()).filter(Boolean); if (!lines.length) return linesOf(e.id).length ? h("section", { class: "stack storysec" }, h("h2", {}, "The story in 8 lines"), h("p", { class: "sm muted narrow" }, "This script was written before stories came with their 8 lines. The next script Claude writes for this episode will have them.")) : null;
    const cut = (x) => { const m = /^((?:and )?(?:once upon a time|every day|but one day|because of that|until finally|ever since then|ever since))[,:]?\s*/i.exec(x); return m ? [h("strong", {}, m[1] + " "), x.slice(m[0].length)] : x; };
    return h("section", { class: "stack storysec" }, h("div", { class: "row end" }, h("h2", {}, "The story in 8 lines"), h("a", { class: "sm", href: `#episode-${e.id}/script` }, "Read the script")),
      e.data.lesson ? h("p", { class: "lessonline" }, h("span", { class: "tchip on" }, "What kids learn"), " ", e.data.lesson) : null,
      h("ol", { class: "spine" }, lines.map((x) => h("li", {}, cut(x)))),
      h("p", { class: "sm muted narrow" }, "Read it out loud with \"and then\" between two lines. If it still sounds fine there, that part of the story is not holding, and the script will not either."));
  }
  /** What Claude is told about the model when it draws several pictures at once. Free must come out at 0 credits, anything else waits for a yes on the total. */
  const modelWordsMany = (m) => (m.other ? `Make each picture with the Higgsfield model "${m.other}" (look it up in Higgsfield's model list). Get the price first. If it is not 0 credits, tell me the price of all of them together and how many credits I will have left, and wait for my yes before you make any.`
    : m.free ? `Make each picture with ${m.name} (model ${m.id}) and use_unlim true. Get the price first. Each one must be 0 credits: if it is not, make none, tell me the price and stop.`
    : `Make each picture with ${m.name} (model ${m.id}${m.res ? ", " + m.res : ""}). They cost credits: get the price first, tell me the price of all of them together and how many credits I will have left, and wait for my yes before you make any.`);
  const castAllAsk = (e, names, m) => `Use my Workhouse connector and my Higgsfield connector. My episode "${title(e)}" (id ${e.id}) has ${names.length === 1 ? "a name" : names.length + " names"} with no character yet: ${names.join("; ")}. Make ${names.length === 1 ? "that character" : "those characters"} now: the page first, then one picture${names.length === 1 ? "" : " each"}.
1. Read get_episode for that id, look_guide, and get_character for two or three of the cast, so the new ones belong with them.
2. For each name we will see on screen, save_character with episode_id ${e.id}: the name exactly as it is written here, who they are, how they sound, and their look as a prompt, from what the script and the shots say about them. If a name is not someone new (a narrator, a crowd, or another name for someone who already has a page), make no page and pass the name to save_episode in skip_names.
3. Make ONE picture of each new character: alone, whole body, front view, standing, on a plain soft background, no words. Attach two or three pictures of the cast for the style, not to copy. ${modelWordsMany(m)} Make several at the same time when you can.
4. Save each one with save_character (character_id, new_look, prompt, model).
Then tell me they are on the episode page, under Characters in this episode, where I approve each look. Make no shots and no clips, and change nothing else in the Workhouse.`;
  const firstNewAsk = (c, m) => `Use my Workhouse connector and my Higgsfield connector. Make the picture of my new character "${title(c)}" (character id ${c.id}). Read get_character for that id: it has the look and what to make. Read look_guide, so they match our other characters. Make ONE picture: alone, whole body, front view, on a plain soft background, no words. ${modelWords(m)} Then save it with save_character (character_id, new_look, prompt, model) and tell me it is on the episode page to approve. Change nothing else in the Workhouse.`;
  const redoLookAsk = (c, m) => `Use my Workhouse connector and my Higgsfield connector. I asked for a change to the picture of my new character "${title(c)}" (character id ${c.id}). Read get_character for that id: it has what I asked for, the look and the picture. Read look_guide. Make ONE new picture, with their picture as the reference, and change only what I asked for. ${modelWords(m)} Then save it with save_character (character_id, new_look, prompt, model) and tell me it is on the episode page to approve. Change nothing else in the Workhouse.`;
  /** Have Claude make the characters that have no page: pick the model, press once, and a Claude chat starts on it right away. */
  function makeCast(e, odd) {
    const names = odd.map((x) => x.name), mp = modelPick("new"), one = names.length === 1;
    const go1 = h("a", { class: "btn hot", target: "_blank", rel: "noopener", href: "https://claude.ai/new", onclick: () => { go1.href = "https://claude.ai/new?q=" + encodeURIComponent(castAllAsk(e, names, mp.get()));
      api(`doc/${e.id}/cast`, { v: "go" }).then(() => sync(true)).catch((x) => toast(x.message || "That did not save.")); d.close(); toast(one ? "Claude is on it in the chat. Their picture shows up here to approve." : "Claude is on it in the chat. The pictures show up here to approve."); } }, one ? "Make them now" : `Make all ${names.length} now`);
    const d = modal(one ? `Have Claude make ${names[0]}` : `Have Claude make ${names.length} characters`, h("div", { class: "stack" },
      h("p", { class: "muted" }, `Claude writes ${one ? "their page" : "a page for each one"} from the script, then draws one picture${one ? "" : " of each"}. ${one ? "It shows" : "They show"} up here, under Characters in this episode, and nothing with them is animated until you press Looks good.`),
      one ? null : h("ul", { class: "sm castnames" }, odd.map((x) => h("li", {}, h("strong", {}, x.name), x.shots || x.lines ? h("span", { class: "muted" }, " · " + [x.shots ? `in ${count(x.shots, "shot")}` : "", x.lines ? `talks ${count(x.lines, "time")}` : ""].filter(Boolean).join(", ")) : null))),
      mp.el,
      h("p", { class: "sm muted" }, "It opens a Claude chat and starts right away. A free model costs nothing and does not touch the limit you approved. A paid one tells you the price for all of them first and waits for your yes there."),
      h("div", { class: "row" }, go1, btn("Cancel", () => d.close()))), { light: true });
  }
  function castBox(e) {
    const fresh = newCast(e), { got, odd } = castIn(e), rest = got.filter((x) => !fresh.includes(x.c)); if (!fresh.length && !rest.length && !odd.length) return null;
    const wait = fresh.filter((c) => lookWait(c) && !needsFace(c)).length, used = (x) => (x.shots ? `In ${count(x.shots, "shot")}` : `Talks ${count(x.lines, "time")}`);
    const rich = fresh.length ? h("div", { class: "newcast" }, fresh.map((c) => {
      const p = charPic(c), ok = !!c.data.lookAt, ask = !ok && c.data.lookWhy, ready = !ok && !needsFace(c);
      return h("div", { class: "newchar" + (ready ? " ready" : "") }, h("a", { class: "ncpic", href: "#character-" + c.id, "aria-label": "Open " + title(c) }, p || h("span", { class: "muted sm" }, "No picture yet")),
        h("div", { class: "stack grow" }, h("div", { class: "row" }, h("a", { href: "#character-" + c.id }, h("strong", {}, title(c))), h("span", { class: "tchip" }, "New"), h("span", { class: "tchip " + (ok ? "ok" : ready ? "on" : "") }, ok ? `Look approved by ${name(c.data.lookBy)}` : ask ? "Change asked" : ready ? "Waiting for your eye" : "Not drawn yet")),
          c.data.prompt ? h("p", { class: "sm muted nclook" }, c.data.prompt) : null,
          ok ? h("p", { class: "sm muted" }, elNames(c).length ? `Saved in Higgsfield as a character (${andList(elNames(c))}'s account), so every shot uses the same one.` : elNot(c, S.me.email) ? "Could not be saved in Higgsfield as a character, so their picture is used as the reference." : "Next, Claude saves them in Higgsfield as a character, so every shot uses the same one.") : null,
          ask ? h("p", { class: "sm" }, `${name(c.data.lookAskBy)} asked: ${c.data.lookWhy} `, h("a", { class: "sm", target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(redoLookAsk(c, modelOf("new"))) }, "Have Claude redo it now")) : null,
          !ok && !p ? h("p", { class: "sm muted" }, "No picture yet. ", h("a", { target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(firstNewAsk(c, modelOf("new"))) }, "Have Claude draw them now"), ". Nothing with them is animated until you or someone else approves the look.") : null,
          p && !ask ? h("div", { class: "row" }, !ok && btn("Looks good", guard(async () => { await api(`doc/${c.id}/look`, { v: "yes" }); await sync(true); toast(`${title(c)} is approved.`); }), "hot small"), btn(ok ? "Change the look" : "Needs changes", () => askLook(c), "small")) : null));
    })) : null;
    const chip = (x) => { const c = x.c, p = charPic(c), mine = !!elFor(c, S.me.email), others = elNames(c, true), smp = sampleOf(c);
      const [cls, what, more] = mine ? ["on", "In your Higgsfield", others.length ? `Claude uses the saved character. Also in ${andList(others)}'s` : "Claude uses the saved character"] : !p ? ["bad", "No picture yet", others.length ? `It is in ${andList(others)}'s Higgsfield, but your Claude has nothing to go by` : "Claude would make them up"] : elNot(c, S.me.email) ? ["", "Picture only", "Could not be saved in your Higgsfield, so Claude uses their picture"] : ["", "Not in your Higgsfield yet", `${others.length ? `It is in ${andList(others)}'s. ` : ""}Your Claude saves its own copy from their pictures before their first shot`];
      const says = c.data.quiet ? "Never talks, sounds go in at the edit" : smp ? "Voice from their sample" : x.lines ? "No voice sample, so each clip makes one up" : "";
      const going = e.data.recast && e.data.recast.out === c.id;
      return h("div", { class: "castwrap" }, h("a", { class: "castchip" + (going ? " going" : ""), href: "#character-" + c.id }, h("span", { class: "cpic" }, p || "?"), h("span", { class: "stack grow" }, h("strong", {}, title(c), locked(c) ? [" ", lockTag(c)] : null), going ? h("span", { class: "sm hfline bad" }, "Being taken out of this episode") : h("span", { class: "sm hfline " + cls }, what), h("span", { class: "sm muted" }, `${more}. ${used(x)}.`), says ? h("span", { class: "sm " + (smp || c.data.quiet ? "hfline on" : "muted") }, says + ".") : null)),
        e.data.recast ? null : ibtn("more", `More for ${title(c)}`, (ev) => menu(ev, [["file", "Open the character", () => go("character-" + c.id)], locked(c) ? ["unlock", "Unlock the look", () => unlockIt(c)] : ["draw", "Change the look", () => lookSheet(c)], !locked(c) && c.data.cover ? ["lock", "Lock this look", () => lockIt(c)] : null, ["back", "Remove from this episode", () => outSheet(e, x)]]))); };
    const usedAll = (x) => [x.shots ? `In ${count(x.shots, "shot")}` : "", x.lines ? `${x.shots ? "talks" : "Talks"} ${count(x.lines, "time")}` : ""].filter(Boolean).join(", ");
    const stray = (x) => { const g = goneChar(x.name, e); return h("div", { class: "castchip odd" }, h("span", { class: "cpic" }, "?"), h("span", { class: "stack grow" }, h("strong", {}, x.name), h("span", { class: "sm hfline bad" }, g ? "This character is in the trash" : "No character yet"), h("span", { class: "sm muted" }, g ? `${name(g.by)} moved it there ${ago(g.at)}. This episode still uses them. ${usedAll(x)}.` : `Claude would make them up fresh in every shot. ${usedAll(x)}.`),
      h("span", { class: "row" }, g ? btn("Bring the character back", guard(async () => { await api(`doc/${g.id}/restore`, {}); await sync(true); toast(`${g.title} is back, with everything on the page.`); }), "small hot") : btn("Create character", () => newCharSheet({ show_id: e.show_id, data: { name: x.name }, auto: () => makeCast(e, [x]) }), "small hot"), btn("Not a character", guard(async () => { await api("doc/" + e.id, { set: { notCast: [...new Set([...(Array.isArray(e.data.notCast) ? e.data.notCast : []), x.name])] } }); await sync(true); }), "small")))); };
    const lostN = odd.filter((x) => goneChar(x.name, e)).length, todo = odd.filter((x) => !goneChar(x.name, e));
    const n = fresh.length + rest.length + odd.length, any = rest.length + fresh.length > 0;
    return h("section", { class: "stack castsec" }, h("div", { class: "row end" }, h("h2", {}, "Characters in this episode"), h("span", { class: "muted sm" }, wait ? `${count(wait, "look")} to approve` : odd.length ? `${odd.length} with no character` : count(n, "character"))),
      odd.length ? h("div", { class: "castwarn stack" }, h("p", { class: "sm" }, `${odd.length === 1 ? `${odd[0].name} has` : `${odd.length} names have`} no character ${lostN === odd.length ? "right now" : "yet"}. With nothing to go by, Claude draws them differently in every shot.`),
        lostN ? h("p", { class: "sm muted" }, `${lostN === odd.length ? (lostN === 1 ? "The character is" : "The characters are") : `${lostN} of them ${lostN === 1 ? "is" : "are"}`} in the trash, with the look and pictures still there. Claude makes no second one for a name like that and waits for you: bring the character back, or say it is not a character.`)
        : e.data.castAskAt ? h("div", { class: "row" }, h("p", { class: "sm grow" }, `${name(e.data.castAskBy)} asked Claude to make them. Press Make them now to pick the model and start Claude on it in a chat. You approve each look here before any shot with them is made.`), btn("Make them now", () => makeCast(e, todo), "small hot"), btn("Never mind", guard(async () => { await api(`doc/${e.id}/cast`, { v: "" }); await sync(true); }), "small"))
        : h("div", { class: "row" }, h("p", { class: "sm grow" }, e.data.run ? "This plan is already approved, so Claude does not add them by itself. Have Claude make them now: you pick the model, and you approve each look before any shot with them is made." : "Have Claude make them now, with the model you pick, and approve each look before anything is animated. Or create one yourself."), btn(todo.length === 1 ? "Have Claude make them" : "Have Claude make them all", () => makeCast(e, todo), "small hot"))) : null,
      recastBar(e), rich, odd.length ? h("div", { class: "epcast" }, odd.map(stray)) : null, rest.length ? h("div", { class: "epcast" }, rest.map(chip)) : null,
      any ? h("p", { class: "sm muted" }, "A character saved in Higgsfield only works in the account that made it. So each person's Claude saves its own copy, made from the same pictures on the character's page, before the first shot with them.") : null);
  }
  /** Preview pictures: free, one for each framing, made before the OK so people see the episode first. */
  function askPreview(s) {
    const t = h("textarea", { rows: 3, maxlength: 2000, "aria-label": "What should change?", placeholder: "What should change in this picture?" });
    const d = modal("What should change?", h("form", { class: "stack", onsubmit: guard(async (ev) => { ev.preventDefault(); if (!t.value.trim()) return toast("Say what should change."); await api(`doc/${s.id}/preview`, { v: "no", why: t.value.trim() }); d.close(); await sync(true); toast("Written down. The picture maker gets your note before anything is paid for."); }) },
      t, h("p", { class: "sm muted" }, "Nothing is made again now. Your note goes to the picture maker, who makes the real start picture after you approve the plan."), h("button", { class: "btn hot" }, "Save the note")), { light: true });
    t.focus();
  }
  const previewAsk = (e) => `Use my Workhouse connector and my Higgsfield connector. Make the free preview pictures for my episode "${title(e)}" (id ${e.id}). Call next_step and do the preview picture jobs it hands out, then call it again, until it stops handing them out. Do them yourself if you cannot start agents, several at a time when you can. Pay with the free allowance (use_unlim true) and get the price first: each one has to cost 0 credits. Make nothing that costs credits, and stop if a price is not 0.`;
  /** One tap. Higgsfield gives its free pictures in the Claude chat app and not to a background helper, so this always opens a chat, never the Start task.
   *  On the way it asks for previews where a plan was approved, and clears an earlier "not free" so the chat gets its try. */
  function previewBtn(e, label, cls = "small hot") {
    const ask = async () => { if (e.data.run && !e.data.previewsAskAt) await api(`doc/${e.id}/previews`, { v: "go" }); else if (e.data.previewsNo || e.data.noPreviews) await api(`doc/${e.id}/previews`, { v: "again" }); await sync(true); };
    return h("a", { class: "btn " + cls, target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(previewAsk(e)), onclick: () => { ask().catch(() => {}); } }, label);
  }
  const CHATONLY = "It opens a Claude chat, because Higgsfield only gives its free pictures there, not to the helper that runs in the background.";
  /** Redo the free previews with changes: one note that goes into every picture, then a Claude chat remakes them. */
  function redoSheet(e) {
    const l = shots(e.id), withPrev = l.filter((s) => doc(s.data.preview)), n = new Set(withPrev.map((s) => s.data.preview)).size, okN = new Set(withPrev.filter((s) => s.data.previewOk).map((s) => s.data.preview)).size;
    let keep = false;
    const note = h("textarea", { rows: 4, maxlength: 1000, placeholder: "Such as: softer morning light, the small one is half as tall as the tall one, keep the house in the background", "aria-label": "What should change in every picture" }); note.value = e.data.previewNote || "";
    const go = h("a", { class: "btn hot", target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(previewAsk(e)), onclick: (ev) => { const text = note.value.trim(); if (!text) { ev.preventDefault(); note.focus(); return toast("Say what should change first."); }
      api(`doc/${e.id}/previews`, { v: "redo", note: text, keepOk: keep }).then(() => sync(true)).catch((x) => toast(x.message || "That did not save.")); d.close(); } }, "Redo them with Claude, free");
    const d = modal("Redo the preview pictures with changes", h("div", { class: "stack" },
      h("p", { class: "muted" }, `Write what should change. It goes into every picture of this episode from now on, the real start pictures too. Then Claude makes ${n === 1 ? "the preview" : `the ${n} previews`} again in a chat, for free. The old pictures stay in the episode's files.`),
      h("label", { class: "stack" }, "What should change in every picture?", note),
      okN ? seg("Which ones", [["all", `All ${n}`], ["rest", `Keep the ${okN} I said look right`]], "all", (v) => { keep = v === "rest"; }) : null,
      h("p", { class: "sm muted" }, `A note you left on one picture with Needs changes is used for that picture as well. ${CHATONLY}`),
      h("div", { class: "row" }, go, btn("Cancel", () => d.close()))), { light: true });
  }
  /** One preview again, with the note left on it. */
  const redoOne = (e, s) => h("a", { class: "btn small", target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(previewAsk(e)), onclick: () => { api(`doc/${e.id}/previews`, { v: "redo", only: s.id }).then(() => sync(true)).catch((x) => toast(x.message || "That did not save.")); } }, "Redo it now, free");
  /** The same offer on the storyboard, where people look for it. */
  function previewCall(e, list) {
    if (!list.length) return null;
    const bare = list.filter((s) => !doc(s.data.file) && !doc(s.data.preview)).length, wait = new Set(list.filter((s) => !doc(s.data.file) && doc(s.data.preview) && !s.data.previewOk && !s.data.previewWhy).map((s) => s.data.preview)).size;
    const made = new Set(list.filter((s) => doc(s.data.preview)).map((s) => s.data.preview)).size;
    if (!bare && !wait && !made) return null;
    return h("div", { class: "prevcall" }, h("p", { class: "sm grow" }, bare ? [h("strong", {}, `${count(bare, "shot")} ${bare === 1 ? "has" : "have"} no picture yet. `), `Preview pictures are free: Claude makes one for each framing with the free picture model, so you can see the storyboard before anything is paid for. ${e.data.previewsNo ? `The last try from ${name(e.data.previewsNo)}'s background helper could not get them free. ` : ""}${CHATONLY}`] : null,
      wait ? h("span", {}, `${bare ? " " : ""}${count(wait, "preview")} to look at. `, h("a", { href: "#episode-" + e.id }, "Say Looks right or Needs changes on the episode page.")) : null, !bare && !wait ? `${count(made, "preview picture")} on this storyboard.` : null, e.data.previewNote ? h("span", { class: "muted" }, ` Your note for every picture: ${e.data.previewNote}`) : null), made ? btn("Redo all with changes", () => redoSheet(e), "small") : null, bare ? previewBtn(e, wait || list.some((s) => doc(s.data.preview)) ? "Make the rest, free" : "Make preview pictures, free", "hot") : null);
  }
  /** One preview picture with its two answers. Used in the list of all previews and in "Answer these first". */
  function prevCard(e, g) {
    const s = g.shots[0], ok = !!s.data.previewOk, ask = s.data.previewWhy, used = g.shots.some((x) => x.data.file === g.f.id);
    const say = (v) => guard(async () => { await api(`doc/${s.id}/preview`, { v }); await sync(true); if (v === "yes") toast("It is the start picture now, so that one is not paid for."); });
    return h("div", { class: "prev" + (ok ? " ok" : ask ? " ask" : "") }, h("button", { type: "button", class: "prevpic", "aria-label": "Open the picture", onclick: () => openFile(g.f.id) }, still(g.f) || icon("file")),
      h("div", { class: "stack" }, h("strong", {}, g.nums.length > 1 ? `Shots ${andList(g.nums.map(String))}` : `Shot ${g.nums[0]}`), h("span", { class: "sm muted what" }, s.data.what || ""),
        ok ? h("span", { class: "sm hfline on" }, `${name(s.data.previewOk)} says it looks right.${used ? " It is the start picture, so that one is not paid for." : ""}`) : ask ? h("span", { class: "sm" }, `${name(s.data.previewAskBy)} asked: ${ask}`) : null,
        h("div", { class: "row" }, !ok && btn("Looks right", say("yes"), "small hot"), !ask && btn("Needs changes", () => askPreview(s), "small"), ask ? redoOne(e, s) : null, (ok || ask) && btn("Undo", say(""), "small"))));
  }
  /** The previews that hold up what was approved: Claude pays for nothing on a shot whose preview nobody answered. They sit at the top of the episode
   *  with both answers, so a test or a plan is one or two taps from starting. */
  function previewNeed(e) {
    const r = e.data.run; if (!r || !e.data.previewsAskAt) return null;
    const l = shots(e.id), only = Array.isArray(r.only) && r.only.length ? r.only : null, groups = new Map();
    l.forEach((s, i) => { if (only && !only.includes(s.id)) return; const f = doc(s.data.preview); if (!f || !isImg(f) || doc(s.data.file) || s.data.previewOk || s.data.previewWhy) return; const g = groups.get(f.id) || { f, shots: [], nums: [] }; g.shots.push(s); g.nums.push(i + 1); groups.set(f.id, g); });
    const list = [...groups.values()]; if (!list.length) return null;
    const all = guard(async () => { for (const g of list) await api(`doc/${g.shots[0].id}/preview`, { v: "yes" }); await sync(true); toast("They are the start pictures now, so those are not paid for. Press the button to go on."); });
    return h("section", { class: "stack prevneed" }, h("div", { class: "row end" }, h("h2", {}, "Answer these first"), list.length > 1 ? btn("They all look right", all, "small hot") : null),
      h("p", { class: "sm narrow" }, `${only ? "The shots you approved" : "Shots in your plan"} have ${list.length === 1 ? "a free preview picture" : `${list.length} free preview pictures`} nobody answered yet, so Claude is waiting. Looks right makes the preview the start picture, and that picture is not paid for. Needs changes leaves a note, and Claude makes a new start picture with it. Then press the button again.`),
      h("div", { class: "prevgrid" }, list.map((g) => prevCard(e, g))));
  }
  function previewBox(e) {
    const l = shots(e.id); if (!l.length) return null;
    const groups = new Map();
    l.forEach((s, i) => { const f = doc(s.data.preview); if (!f || !isImg(f)) return; const g = groups.get(f.id) || { f, shots: [], nums: [] }; g.shots.push(s); g.nums.push(i + 1); groups.set(f.id, g); });
    const list = [...groups.values()], bare = l.filter((s) => !hasPic(s) && !isClip(s) && !doc(s.data.preview)).length, run = !!e.data.run, off = !!e.data.noPreviews;
    if (!list.length && run && !bare) return null;
    const askd = !!e.data.previewsAskAt, want = (v) => guard(async () => { await api(`doc/${e.id}/previews`, { v }); await sync(true); toast(v ? "Claude makes them first the next time it runs on this episode." : "Taken back."); });
    const flip = (v) => guard(async () => { await api("doc/" + e.id, { set: { noPreviews: v } }); await sync(true); });
    const card = (g) => prevCard(e, g);
    const notFree = () => h("div", { class: "row" }, h("p", { class: "sm grow" }, `The last try, from ${name(e.data.previewsNo)}'s background helper, could not get them free, so none were made. ${CHATONLY}`), previewBtn(e, list.length ? "Make the rest" : "Make preview pictures"));
    const okN = list.filter((g) => g.shots[0].data.previewOk).length;
    return h("section", { class: "stack prevsec" }, h("div", { class: "row end" }, h("h2", {}, "Preview pictures"), h("div", { class: "row" }, h("span", { class: "muted sm" }, list.length ? `${okN} of ${list.length} look right` : "Free"), list.length ? btn("Redo all with changes", () => redoSheet(e), "small") : null)),
      e.data.previewNote ? h("p", { class: "sm prevnote" }, h("strong", {}, "For every picture: "), e.data.previewNote, " ", h("span", { class: "muted" }, `(${name(e.data.previewNoteBy)})`)) : null,
      h("p", { class: "sm muted narrow" }, run ? "A free picture of each framing that is not made yet, so you can see a shot before its real picture is paid for. Looks right makes it the start picture, and that picture is not paid for. Needs changes leaves a note for the picture maker." : "A free picture of each framing, so you can see the episode before you approve it. Looks right makes it the start picture, and that picture is not paid for. Needs changes leaves a note for the picture maker."),
      list.length ? h("div", { class: "prevgrid" }, list.map(card)) : null,
      run ? (e.data.previewsNo && bare ? notFree()
          : askd ? h("div", { class: "row" }, h("p", { class: "sm grow" }, bare ? `You asked for previews. ${count(bare, "shot")} still ${bare === 1 ? "has" : "have"} none, and Claude makes them first the next time it runs here. A shot with a preview waits for your answer before its real picture is paid for.` : "Every shot that is not made yet has its preview. A shot waits for your answer before its real picture is paid for."), bare ? previewBtn(e, "Make them now") : null, btn("Never mind", want(""), "small"))
          : bare ? h("div", { class: "row" }, h("p", { class: "sm grow" }, `${e.data.run.on ? "This plan is already approved, so Claude does not make previews by itself. " : ""}They are free and do not touch your limit. ${count(bare, "shot")} ${bare === 1 ? "is" : "are"} not made yet.`), previewBtn(e, list.length ? "Make the rest" : "Make preview pictures")) : null)
        : off ? h("div", { class: "row" }, h("p", { class: "sm muted grow" }, "Preview pictures are off for this episode."), btn("Turn them on", flip(false), "small"))
        : e.data.previewsNo && bare ? notFree()
        : bare ? h("div", { class: "row" }, h("p", { class: "sm grow" }, list.length ? `${count(bare, "shot")} still ${bare === 1 ? "has" : "have"} no preview.` : "None yet. Claude makes them with the free picture model, several at a time. No credits."), previewBtn(e, list.length ? "Make the rest" : "Make preview pictures"), btn("Skip them", flip(true), "small")) : null);
  }
  function sectionsBox(e) {
    const secs = sectionsOf(e), l = shots(e.id); if (!secs.length || !l.some((s) => isClip(s) || hasPic(s))) return null;
    const okd = secs.filter((x) => secState(x) === "ok").length, final = videos(e)[0];
    const jump = (x) => { const v = $(".stagebox video"); if (!v) return; v.currentTime = x.from; v.play().catch(() => {}); v.scrollIntoView({ block: "center", behavior: "smooth" }); };
    const row = (x) => { const st = secState(x), clips = x.shots.filter(isClip).length, n = x.shots.length, a = l.indexOf(x.shots[0]) + 1, b = l.indexOf(x.shots[n - 1]) + 1, why = x.shots.find(redo)?.data.redoWhy;
      const chip = { ok: "Approved", ready: "Ready to watch", redo: "Changes asked", making: `${clips} of ${n} clips made`, none: "Not made yet" }[st];
      return h("li", { class: "sec " + st }, h("div", { class: "grow stack" }, h("div", { class: "row" }, h("strong", {}, x.name), h("span", { class: "sstate " + st }, chip)), h("span", { class: "sm muted" }, a === b ? `Shot ${a}` : `Shots ${a} to ${b}`), why ? h("p", { class: "sm" }, `"${why}"`) : null),
        h("div", { class: "row" }, clips ? btn([icon("play"), "Watch"], () => watchPart(e, x), "small") : null, final && clips ? btn("In the video", () => jump(x), "small") : null,
          st === "ready" ? btn("Looks good", guard(() => partSay(e, x, { v: "yes" })), "small hot") : st === "ok" ? h("button", { type: "button", class: "btn small", "aria-pressed": "true", onclick: guard(() => partSay(e, x, { v: "" })) }, "Approved") : null,
          clips && st !== "redo" ? btn("Needs changes", () => askPart(e, x), "small") : null)); };
    return h("section", { class: "stack parts" }, h("div", { class: "row end" }, h("h2", {}, "Sections"), h("span", { class: "sm muted" }, `${okd} of ${secs.length} approved`)),
      h("p", { class: "sm muted" }, "Watch each part of the video, then approve it or say what to change. A change is only made after you OK its price."), h("ul", { class: "seclist" }, secs.map(row)));
  }
  const CLAIM = 2 * 24 * 3600e3;
  const makerOf = (s) => (s.data.maker && s.data.status === "Making it" && Date.now() - s.data.makerAt < CLAIM ? s.data.maker : "");
  /** "I'm making this", so two people never make (or pay for) the same shot. */
  const claimBtn = (s, then, label = doc(s.data.file) ? "I'll make the clip" : "I'll make this") => { const m = makerOf(s), take = (on) => guard(async (ev) => { ev?.stopPropagation(); await flush(); await api(`doc/${s.id}/claim`, { on }); await sync(true); then?.(); }); return m === S.me.email ? h("span", { class: "row" }, h("span", { class: "claim mine" }, "You're making this"), btn("Give it back", take(false), "small")) : m ? h("span", { class: "claim" }, face(m), `${name(m)} is making this`) : btn(label, take(true), "small"); };
  /** A request for the person's own Claude: one press opens it there, typed in and ready to send. */
  function askClaude(heading, text, type) {
    const key = "ask" + heading, more = type && h("textarea", { rows: 1, placeholder: type, "aria-label": type, value: drafts.get(key) || "" }), all = () => "Use my Workhouse connector. " + text + (more ? " " + more.value.trim() : ""), go2 = h("a", { class: S.start ? "btn small" : "btn hot", target: "_blank", rel: "noopener" }, "Open in my Claude");
    const set = () => { go2.href = "https://claude.ai/new?q=" + encodeURIComponent(all()); }; set();
    if (more) more.oninput = () => { drafts.set(key, more.value); set(); };
    const busy = openJob(), about = route().key === "episode" ? route().id : "";
    const here = S.start && (busy ? h("span", { class: "sm muted" }, "Your Claude is busy with the last thing") : btn("Start it here", guard(async () => { await flush(); await startHere(all(), about); drafts.delete(key); }), "hot"));
    return h("div", { class: "ask" }, h("div", { class: "stack" }, h("strong", {}, heading), more || (S.start ? null : h("p", { class: "sm" }, `"${text}"`))), h("div", { class: "row" }, here, go2, btn([icon("copy"), "Copy"], copy(all), "small"), !S.start && h("a", { class: "sm", href: "#people" }, "Do it without leaving")));
  }

  // ---- start your own Claude from here ------------------------------------
  // The button starts a task saved in the person's own Claude account. How it is going comes back through the connector.
  const QUIET = 30 * 60e3;
  const openJob = (email = S.me.email) => (S.jobs || []).find((j) => j.email === email && ["waiting", "working"].includes(j.status) && Date.now() - j.updated_at < QUIET);
  async function startHere(text, about) { await api("start/go", { text, about }); await sync(true); toast("Started. You can close this, it keeps going."); }
  const closed = new Set(JSON.parse((() => { try { return localStorage.getItem("wh-jobs-seen") || "[]"; } catch { return "[]"; } })()));
  function jobBar() {
    const l = (S.jobs || []).filter((j) => (openJob(j.email)?.id === j.id) || (j.email === S.me.email && j.id === S.jobs.find((x) => x.email === S.me.email).id && !closed.has(j.id) && Date.now() - j.updated_at < 24 * 3600e3)).slice(0, 4);
    if (!l.length) return null;
    return h("div", { class: "jobs", role: "status" }, l.map((j) => {
      const me = j.email === S.me.email, e = doc(j.about), on = openJob(j.email)?.id === j.id, quiet = !on && ["waiting", "working"].includes(j.status), who = me ? "Your Claude" : `${name(j.email)}'s Claude`;
      return h("div", { class: "job " + (on ? "on" : quiet ? "failed" : j.status) }, h("div", { class: "grow" }, h("strong", {}, on ? `${who} is working` : quiet ? `${who} went quiet` : j.status === "done" ? `${who} is finished` : j.status === "stopped" ? "Stopped" : `${who} could not finish`, e && [" on ", h("a", { href: "#episode-" + e.id }, title(e))]), h("p", { class: "sm" }, quiet ? `The last thing it said was "${j.said}". You can start it again, it picks up where it stopped.` : j.said)),
        me && h("div", { class: "row" }, j.link && h("a", { class: "btn small", href: j.link, target: "_blank", rel: "noopener" }, "See its work"), on ? btn("Stop", guard(async () => { await api("start/stop", { id: j.id }); await sync(true); }), "small") : btn("Got it", () => { closed.add(j.id); try { localStorage.setItem("wh-jobs-seen", JSON.stringify([...closed].slice(-60))); } catch {} draw(); }, "small"))); }));
  }
  const TASK = "You are started by a button in the Workhouse. First call next_request on my Workhouse connector. It gives you what I just asked for there, signed in as myself, so do exactly that request and nothing else. If nothing is waiting, stop.\n\nHow to work:\n- Use only my Workhouse, Higgsfield and ElevenLabs connectors.\n- Call report each time you start a new part, in one short plain sentence. If report says the request was stopped, stop at once.\n- For an episode, call next_step, do what it says, and call it again, until it says it is waiting for a person.\n- Every job from next_step names its own agent. Give each job to a fresh agent with exactly the brief it hands you, and use a second fresh agent as the checker when it asks for one. The one who makes something never checks it.\n- I approve paid clips in the Workhouse with a spending limit. Inside that limit you do not need to ask me again. Before each paid picture or clip, check the real price and call start_take. If it says no, do not make it. Never spend credits any other way, and never buy credits.\n- Nobody is here to answer questions. When you need me, finish with report, done: true, and say what you need.\n- When you are finished, call report with done: true and say what you made and the credits used.";
  function startBox() {
    const url = h("input", { placeholder: "https://api.anthropic.com/.../fire", autocomplete: "off", spellcheck: "false" }), code = h("input", { type: "password", placeholder: "sk-ant-...", autocomplete: "off" });
    if (S.start) return h("div", { class: "box" }, h("h3", {}, "Start Claude from here"), h("p", {}, "It is on. The orange Start it here buttons run your own Claude in the background, on your own plan."), h("div", { class: "row" }, btn("Test it, no credits", guard(async () => { await startHere("This is only a test and costs nothing. Do not open any episode and do not make anything. Call report once with done: true and this text: It works.", ""); }), "small hot"), btn("Turn it off", guard(async () => { await api("start/off", {}); await sync(true); toast("Turned off"); }), "small")));
    return h("div", { class: "box" }, h("h3", {}, "Start Claude from here"), h("p", {}, "Press a button in the Workhouse and your own Claude does the work in the background, on your own plan. Set it up once, on a computer. Connect your Claude first."),
      h("ol", { class: "steps2" }, h("li", {}, "Open ", h("a", { href: "https://claude.ai/code/routines", target: "_blank", rel: "noopener" }, "your Claude tasks"), " and make a new one called Workhouse helper. ", "Paste these instructions into it:", h("div", { class: "row" }, btn([icon("copy"), "Copy the instructions"], copy(TASK), "small"))), h("li", {}, "Under Trigger, add ", h("strong", {}, "API"), ". Keep the Workhouse and Higgsfield connectors on, and ElevenLabs if you use it. Take the others off."), h("li", {}, "Copy the ", h("strong", {}, "Fire URL"), ", press ", h("strong", {}, "Generate token"), ", and put both here. The token is only shown once.")),
      h("form", { class: "stack", onsubmit: guard(async (ev) => { ev.preventDefault(); await api("start/save", { url: url.value.trim(), code: code.value.trim() }); code.value = ""; await sync(true); toast("It is on"); }) }, field("Fire URL", url), field("Token", code), h("p", { class: "sm muted" }, "The token can only start this one task. It is stored encrypted and never shown again. Use your own, never someone else's."), h("div", {}, h("button", { class: "btn hot" }, "Turn it on"))));
  }

  // ---- The crew: the agents that make an episode, who is working right now, and what each one made ----
  // What each one does is written here in plain words. The exact brief each one gets lives in the engine.
  const CREW = [
    { k: "script", n: "The script writer", step: "Step 1", c: "#7c3aed", does: "I write the script from the pitch: one lesson, short lines, and real pauses where a child can answer.", gets: "The pitch, the length you picked and the Good to know pages.", can: "Save the script. Nothing else.", by: "A checker reads it first. Then you do." },
    { k: "cast", n: "The character designer", step: "When someone is new", c: "#b0489a", does: "I give anyone new in a script a page and a look that fits the cast. After your OK I make their picture, and once you approve the look I save them in Higgsfield so every shot uses the same character.", gets: "The script, the look guide and the cast pages.", can: "Write a character page, and make one picture inside your limit.", by: "The checker, and then you. Nothing with a new character is animated until a person approves the look." },
    { k: "board", n: "The storyboard artist", step: "Step 2", c: "#2447e0", does: "I turn the finished script into shots. Each one gets a full prompt, a place and a framing.", gets: "The finished script and the look guide.", can: "Save shots. I do not change the story or the lines.", by: "You, when you play the storyboard." },
    { k: "wire", n: "The rough cartoon maker", gone: true, step: "Not used any more", c: "#00796f", does: "I make the rough cartoon, so you can judge the story and the timing before any credits are spent.", gets: "The script and the storyboard.", can: "Save the rough cartoon.", by: "You, before you give your OK." },
    { k: "place", n: "The set painter", step: "Step 4", c: "#2f8f5b", does: "I paint one empty picture of each place. Every clip there copies it.", gets: "The name of the place, the look and the style pictures.", can: "Make one picture, inside your limit.", by: "The checker." },
    { k: "frame", n: "The picture maker", step: "Step 4", c: "#d3146a", does: "I make the start picture of a shot. How everyone looks is decided here, where a mistake is cheap.", gets: "The shot, the cast, the place picture and what went wrong before.", can: "Make one picture, inside your limit.", by: "The checker." },
    { k: "voice", n: "The voice actor", step: "Step 4", c: "#0e7490", does: "I make the spoken lines of a shot before its clip, from each character's approved voice sample, so everyone always sounds the same.", gets: "The shot's lines and the voice samples on the character pages.", can: "Make one audio for the shot, inside your limit.", by: "You, by ear, when you watch the section. Nobody in the crew can hear." },
    { k: "clip", n: "The clip maker", step: "Step 4", c: "#e07a00", does: "I bring the start picture to life: what moves, who talks and the sounds. When the voices are already made, the clip follows them.", gets: "The checked start picture, the voices and the shot.", can: "Make one clip, once, inside your limit.", by: "The checker." },
    { k: "cut", n: "The editor", step: "Step 5", c: "#5b5bd6", does: "I join the clips in order, with the theme first. I make nothing new.", gets: "Every clip and the show's theme.", can: "Save the cut. I spend no credits.", by: "You, section by section." },
    { k: "check", n: "The checker", step: "Every step", c: "#0b7a4b", does: "I judge what the others make. I never see the prompt and I never check my own work.", gets: "Only the finished script, picture or clip, and the cast pictures.", can: "Say good or bad, and why. I make nothing.", by: "You. My reasons are written down for you to read." },
  ];
  const CREW_IC = {
    script: '<path d="M4 20l4-1L19 8l-3-3L5 16z"/><path d="M14 7l3 3"/>',
    board: '<rect x="3" y="4" width="8" height="7" rx="1.5"/><rect x="13" y="4" width="8" height="7" rx="1.5"/><rect x="3" y="13" width="8" height="7" rx="1.5"/><rect x="13" y="13" width="8" height="7" rx="1.5"/>',
    wire: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9l5 3-5 3z"/>',
    place: '<path d="M3 20h18M5 20v-8l7-6 7 6v8"/><path d="M10 20v-5h4v5"/>',
    frame: '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="M4 18l5-5 4 4 3-3 4 4"/>',
    clip: '<rect x="3" y="9" width="18" height="11" rx="2"/><path d="M3 9l3-5 4 5 3-5 4 5 3-5"/>',
    cut: '<circle cx="6" cy="7" r="2.5"/><circle cx="6" cy="17" r="2.5"/><path d="M8 8.5L20 18M8 15.5L20 6"/>',
    check: '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l3 3 5-6"/>',
    cast: '<circle cx="12" cy="9" r="4"/><path d="M5 20c1-4 4-6 7-6s6 2 7 6"/>',
    voice: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>',
  };
  const crew = (k) => CREW.find((r) => r.k === k);
  const turns = () => S.turns || [];
  const turnOn = (t) => t.status === "on" && S.now - t.at < 20 * 60e3;
  const castFor = (k) => by("character").find((c) => c.data.agent === k);
  let crewEp = "";
  /** The face of one of the crew: the character who plays it, or a plain picture until one is picked. */
  function crewFace(k, cls = "") {
    const r = crew(k), c = castFor(k), p = c && charPic(c), el = h("span", { class: "cface " + cls, css: { "--c": r.c }, title: c ? `${r.n}, played by ${title(c)}` : r.n });
    if (p) el.append(p); else { const s = h("span", { class: "ic", "aria-hidden": "true" }); s.innerHTML = `<svg viewBox="0 0 24 24">${CREW_IC[k]}</svg>`; el.append(s); }
    return el;
  }
  const low = (s) => s.slice(0, 1).toLowerCase() + s.slice(1);
  const DOING = { script: "Writing the script", board: "Drawing the storyboard", wire: "Making the rough cartoon", place: "Painting a place", frame: "Making a start picture", clip: "Making a clip", cut: "Putting the cut together", check: "Checking", cast: "Designing a character", voice: "Making the voices" };
  const turnText = (t) => (t.role === "check" ? `${t.status === "bad" ? "Threw out" : "Passed"}: ${low(t.what || "the work")}` : t.status === "on" ? (t.what ? `Making ${low(t.what).replace(/^shot /, "the clip for shot ").replace(/^start picture/, "the start picture").replace(/^picture of/, "a picture of")}` : DOING[t.role]) : t.what || "Finished a job");
  function turnRow(t, o = {}) {
    const r = crew(t.role); if (!r) return null;
    const e = doc(t.episode_id), f = doc(t.ref), on = turnOn(t), quiet = t.status === "on" && !on, bad = t.status === "bad";
    const state = on ? ["on", "Working now"] : quiet ? ["", "Went quiet"] : t.role === "check" ? null : bad ? ["bad", "Thrown out"] : ["ok", f || ["script", "board", "wire"].includes(t.role) ? "Saved" : "Done"];
    return h("div", { class: "turn" + (on ? " on" : "") },
      o.face !== false && h("a", { href: "#crew-" + t.role, "aria-label": r.n }, crewFace(t.role, "sm")),
      h("div", { class: "grow" },
        h("div", { class: "row" }, h("strong", {}, o.who ? `${r.n}. ` : "", turnText(t)), state && h("span", { class: "tchip " + state[0] }, state[1]), t.own === 2 ? h("span", { class: "tchip ok", title: "The saved agent for this job did it, with its own locked tools" }, "Saved agent") : t.own === 1 ? h("span", { class: "tchip", title: "A separate agent, started just for this job, did it. It was not the saved one, so its tools were not locked" }, "A fresh agent") : t.own === 0 ? h("span", { class: "tchip bad", title: "The helper did this job itself and did not start a separate agent" }, "Done by the helper itself") : null),
        t.why && h("p", { class: "sm why" }, t.role === "check" || bad ? "Why: " : "", t.why),
        h("p", { class: "sm muted" }, o.ep !== false && e ? [h("a", { href: "#episode-" + e.id }, title(e)), ", "] : null, on ? `started ${ago(t.created_at)}` : ago(t.done_at || t.at), `, in ${t.email === S.me.email ? "your" : name(t.email) + "'s"} Claude`)),
      f && h("button", { type: "button", class: "tpic", "aria-label": "Open " + title(f), onclick: () => openFile(f.id) }, pic(f) || icon("play")));
  }
  /** On an episode: who has it right now. */
  function crewNow(e) {
    const l = turns().filter((x) => x.episode_id === e.id && turnOn(x)), t = l[0], r = t && crew(t.role), ks = [...new Set(l.map((x) => x.role))].filter(crew);
    if (!r) return null;
    return ks.length > 1 ? h("a", { class: "crewnow", href: "#crew" }, ks.slice(0, 4).map((k) => crewFace(k, "sm")), h("span", {}, h("strong", {}, `${l.length} helpers`), " are on it at once")) : h("a", { class: "crewnow", href: "#crew-" + r.k }, crewFace(r.k, "sm"), h("span", {}, h("strong", {}, r.n), l.length > 1 ? ` has it, ${l.length} at once` : " has it"));
  }
  function castSheet(k) {
    const r = crew(k), cur = castFor(k), s = doc(myShow()), list = by("character").filter((c) => !s || c.show_id === s.id || c.id === cur?.id).sort((a, b) => title(a).localeCompare(title(b)));
    const set = guard(async (c) => {
      m.close();
      if (cur && cur.id !== c?.id) await api("doc/" + cur.id, { set: { agent: "" } });
      if (c && c.id !== cur?.id) await api("doc/" + c.id, { set: { agent: k } });
      await sync(true); toast(c ? `${title(c)} plays ${low(r.n)} now` : "Back to the plain picture");
    });
    const m = modal(`Who plays ${low(r.n)}?`, [h("p", { class: "muted" }, "Only the picture changes. The job stays the same."),
      list.length ? h("div", { class: "castgrid" }, list.map((c) => h("button", { type: "button", class: "castpick" + (cur?.id === c.id ? " on" : ""), onclick: () => set(c) }, h("span", { class: "cface" }, charPic(c) || title(c).slice(0, 1)), h("strong", {}, title(c)), c.data.agent && c.data.agent !== k && crew(c.data.agent) ? h("span", { class: "sm muted" }, `Plays ${low(crew(c.data.agent).n)} now`) : null))) : h("p", {}, "This show has no characters yet. Add some on the Cast page."),
      cur && h("div", { class: "row" }, btn("Use the plain picture", () => set(null), "small"))]);
  }
  /** One episode from the first job to the last, with a button that plays it back. */
  function crewStory() {
    const eps = [...new Set(turns().map((t) => t.episode_id))].map(doc).filter((e) => e && e.kind === "episode");
    if (!eps.length) return null;
    const e = eps.find((x) => x.id === crewEp) || eps[0], list = turns().filter((t) => t.episode_id === e.id).reverse();
    const box = h("div", { class: "turns" }, list.map((t) => turnRow(t, { who: true, ep: false })));
    const sel = eps.length > 1 ? pick("Episode", eps.map((x) => [x.id, title(x)]), e.id) : null;
    if (sel) sel.onchange = () => { crewEp = sel.value; draw(); };
    const play = btn([icon("play"), "Play it back"], () => {
      const rows = [...box.children]; if (crewPlaying || rows.length < 2) return;
      if (matchMedia("(prefers-reduced-motion: reduce)").matches) return toast("It is all here, first job at the top.");
      crewPlaying = true; rows.forEach((x) => x.classList.add("wait")); let i = 0;
      const step = () => {
        if (!box.isConnected || i >= rows.length) { crewPlaying = false; rows.forEach((x) => x.classList.remove("wait")); if (stale) draw(); return; }
        rows[i].classList.remove("wait"); rows[i].classList.add("pop"); rows[i].scrollIntoView({ block: "nearest", behavior: "smooth" }); i++; setTimeout(step, 800);
      };
      step();
    }, "small");
    return sect("How an episode got made", null, h("div", { class: "row storybar" }, sel || h("a", { href: "#episode-" + e.id }, title(e)), list.length > 1 && play, h("span", { class: "muted sm" }, "First job at the top.")), box);
  }
  function priceSheet() {
    const me = S.members.find((x) => x.email === S.me.email) || {}, now_ = priceOf(S.me.email);
    let key = now_.how === "own" ? "own" : now_.key, yearly = !!me.hf_yearly;
    const one = h("input", { type: "number", min: "0", step: "0.0001", inputmode: "decimal", value: me.credit_usd || "", placeholder: "0.049", "aria-label": "Dollars for one credit" }), own = h("label", { class: "stack" }, "One credit costs me, in dollars", one), out = h("p", { class: "sm" });
    const paint = () => { own.hidden = key !== "own"; bill.hidden = key === "own"; const P = PLANS[key]; out.textContent = P ? `${P[0]}: $${P[yearly ? 3 : 2]} a month for ${P[1].toLocaleString()} credits, so one credit is ${cent(P[yearly ? 3 : 2] / P[1])}.` : "Use this when your price is not one of the plans."; };
    const bill = seg("How you pay", [["m", "Monthly"], ["y", "Yearly"]], yearly ? "y" : "m", (v) => { yearly = v === "y"; paint(); });
    const d = modal("Your Higgsfield plan", h("form", { class: "stack", onsubmit: guard(async (ev) => { ev.preventDefault(); if (key === "own") { if (!(Number(one.value) > 0)) return toast("Type what one credit costs, or pick a plan."); await api("me/price", { usd: Number(one.value) }); } else await api("me/plan", { plan: key, yearly }); d.close(); await sync(true); toast("Saved."); }) },
      h("p", { class: "muted" }, me.hf_at ? `Your Claude read this from Higgsfield ${ago(me.hf_at)}: ${me.hf_plan || "no plan name"}. Change it here if it is wrong.` : "Your Claude reads this from Higgsfield the next time it works on an episode. You can also pick it here. Until then the Spend page uses Plus as a guess."),
      seg("Your plan", [...Object.entries(PLANS).map(([k, P]) => [k, P[0]]), ["own", "Other"]], key, (v) => { key = v; paint(); }), bill, own, out,
      h("p", { class: "sm muted" }, "Dollars are your plan's price divided by its credits, times the credits spent. Higgsfield does not say if you pay monthly or yearly, so that part is yours to pick."),
      h("button", { class: "btn hot" }, "Save")), { light: true });
    paint();
  }
  function spendPage() {
    const who = VIEW.get("spendwho", "all"), span = VIEW.get("spendspan", "30"), from = span === "all" ? 0 : S.now - Number(span) * 864e5;
    const all = (S.takes || []).filter((t) => t.status !== "free" && t.credits > 0 && t.created_at >= from && (who === "all" || t.email === who));
    const sum = (l) => round(l.reduce((n, t) => n + t.credits, 0)), usd = (l) => l.reduce((n, t) => n + t.credits * usdOf(t.email), 0), guessed = [...new Set(all.map((t) => t.email))].filter((em) => priceOf(em).how === "guess"), mine = S.members.find((x) => x.email === S.me.email) || {}, myP = priceOf(S.me.email);
    const total = sum(all), bad = all.filter((t) => t.status === "bad"), clips = all.filter((t) => takeKind(t) === "Clips" && t.status === "good"), secs = clips.reduce((n, t) => n + (Number(doc(t.shot_id)?.data.secs) || 0), 0);
    const both = (l) => `${sum(l)} credits${usd(l) > 0 ? `, ${cash(usd(l))}` : ""}`;
    const tile = (big, small, note, cls = "") => h("div", { class: "spendtile " + cls }, h("strong", {}, big), h("span", {}, small), note ? h("span", { class: "sm muted" }, note) : null);
    const bars = (rows, max) => h("div", { class: "spendrows" }, rows.map(([label, l, href, color, extra]) => h(href ? "a" : "div", { class: "spendrow", href: href || null }, h("span", { class: "sl" }, label), h("span", { class: "sbar", "aria-hidden": "true" }, h("i", { css: { width: Math.max(2, (sum(l) / (max || 1)) * 100) + "%", background: color || "var(--sun)" } })), h("span", { class: "sv" }, both(l)), extra ? h("span", { class: "sm muted sx" }, extra) : null)));
    const group = (key) => { const m = new Map(); for (const t of all) { const k = key(t); m.set(k, [...(m.get(k) || []), t]); } return [...m.entries()].sort((a, b) => sum(b[1]) - sum(a[1])); };
    // Day by day
    const days = Math.min(30, span === "all" ? 30 : Number(span)), day0 = new Date(S.now); day0.setHours(0, 0, 0, 0);
    const perDay = Array.from({ length: days }, (_, i) => { const a = day0.getTime() - (days - 1 - i) * 864e5, l = all.filter((t) => t.created_at >= a && t.created_at < a + 864e5); return { a, good: sum(l.filter((t) => t.status !== "bad")), bad: sum(l.filter((t) => t.status === "bad")) }; });
    const top = Math.max(1, ...perDay.map((d) => d.good + d.bad)), dl = (a) => new Date(a).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    const chart = h("div", { class: "spendchart", role: "img", "aria-label": `Credits spent each day for the last ${days} days. The most in one day was ${top}.` }, h("div", { class: "cols" }, perDay.map((d) => h("div", { class: "col", title: `${dl(d.a)}: ${round(d.good + d.bad)} credits${d.bad ? `, ${d.bad} of them thrown out` : ""}` }, h("i", { class: "bad", css: { height: (d.bad / top) * 100 + "%" } }), h("i", { css: { height: (d.good / top) * 100 + "%" } })))),
      h("div", { class: "axis sm muted" }, h("span", {}, dl(perDay[0].a)), h("span", {}, `Most in a day: ${round(top)} credits`), h("span", {}, "Today")));
    // Claude's time, from the crew's diary
    const worked = turns().filter((t) => t.done_at && t.created_at >= from && (who === "all" || t.email === who)), mins = (l) => Math.round(l.reduce((n, t) => n + Math.min(30 * 60e3, Math.max(0, t.done_at - t.created_at)), 0) / 60e3);
    const eps = group((t) => t.episode_id), kinds = group(takeKind), people = group((t) => t.email);
    return [h("div", { class: "row end" }, h("h1", {}, "Spend"), btn(`Your plan: ${planLine(S.me.email)}`, priceSheet, "small")),
      h("p", { class: "lead narrow" }, "Every paid try is written down before it is made, so this is what the Workhouse really spent, in Higgsfield credits and in dollars. Dollars are each person's plan price divided by its credits."),
      mine.hf_left !== null && mine.hf_left !== undefined ? h("div", { class: "box narrow stack planleft" }, h("div", { class: "row" }, h("strong", { class: "grow" }, `${Math.round(mine.hf_left).toLocaleString()} credits left in your Higgsfield`), h("span", { class: "sm muted" }, `as of ${ago(mine.hf_at)}`)),
        myP.credits ? h("span", { class: "sbar", role: "img", "aria-label": `${Math.min(100, Math.round((mine.hf_left / myP.credits) * 100))} percent of a month's credits left` }, h("i", { css: { width: Math.min(100, Math.max(2, (mine.hf_left / myP.credits) * 100)) + "%", background: "var(--sun)" } })) : null,
        h("span", { class: "sm muted" }, myP.credits ? `Your plan gives ${myP.credits.toLocaleString()} a month. What is left is worth about ${cash(mine.hf_left * myP.usd)}.` : `Worth about ${cash(mine.hf_left * myP.usd)} at your price.`)) : null,
      h("div", { class: "row" }, seg("How far back", [["7", "7 days"], ["30", "30 days"], ["all", "All time"]], span, (v) => VIEW.set("spendspan", v)), seg("Whose", [["all", "Everyone"], ...S.members.map((m) => [m.email, m.email === S.me.email ? "You" : m.name])], who, (v) => VIEW.set("spendwho", v))),
      h("div", { class: "spendtiles" }, tile(String(total), "credits spent", `${all.length} paid ${all.length === 1 ? "try" : "tries"}`),
        tile(cash(usd(all)), "in dollars", guessed.length ? `a guess for ${andList(guessed.map(name))}: no plan known yet, so it uses Plus` : "at each person's plan price"),
        tile(total ? Math.round((sum(bad) / total) * 100) + "%" : "0%", "thrown out", bad.length ? `${sum(bad)} credits on ${bad.length} ${bad.length === 1 ? "try" : "tries"} the checker said no to` : "Nothing wasted", bad.length ? "warn" : ""),
        tile(secs ? String(round((total / secs) * 60)) : "0", "credits for a finished minute", secs ? `${Math.floor(secs / 60)}:${String(Math.round(secs % 60)).padStart(2, "0")} of finished clips, everything counted` : "No finished clips in this time")),
      total ? [sect("Day by day", h("span", { class: "sm muted" }, h("i", { class: "key" }), " kept ", h("i", { class: "key bad" }), " thrown out"), chart),
        sect("By episode", null, bars(eps.map(([id, l]) => { const e = doc(id), r = e?.data.run; return [e ? title(e) : "An episode in the trash", l, e ? "#episode-" + id : "", "", r?.cap ? `limit ${r.cap}` : ""]; }), sum(eps[0][1]))),
        sect("By what was made", null, bars(kinds.map(([k, l]) => [k, l, "", KIND_C[k], `${l.length} ${l.length === 1 ? "try" : "tries"}, ${l.filter((t) => t.status === "bad").length} thrown out`]), sum(kinds[0][1]))),
        people.length > 1 || who === "all" ? sect("By person", null, bars(people.map(([em, l]) => [name(em), l, "", "", `${planLine(em)}, so ${cent(usdOf(em))} a credit`]), sum(people[0][1]))) : null]
        : h("p", { class: "muted pad8" }, "Nothing was spent in this time."),
      sect("Claude's time", null, h("div", { class: "box narrow stack" }, h("p", {}, worked.length ? `The helpers worked about ${mins(worked)} ${mins(worked) === 1 ? "minute" : "minutes"} across ${count(worked.length, "job")}.` : "No jobs in this time."),
        worked.length ? h("div", { class: "spendrows" }, CREW.map((r) => [r, worked.filter((t) => t.role === r.k)]).filter(([, l]) => l.length).map(([r, l]) => h("a", { class: "spendrow", href: "#crew-" + r.k }, h("span", { class: "sl" }, r.n), h("span", { class: "sbar", "aria-hidden": "true" }, h("i", { css: { width: Math.max(2, (mins(l) / Math.max(1, mins(worked))) * 100) + "%", background: r.c } })), h("span", { class: "sv" }, `${mins(l)} min, ${count(l.length, "job")}`)))) : null,
        h("p", { class: "sm muted" }, "Claude runs on each person's own Claude plan, which is one price a month, so there is no bill for each job. The Workhouse cannot see Claude's tokens. What it can show is how long the helpers worked."))),
      (S.takes || []).length >= 1000 ? h("p", { class: "sm muted" }, "This counts the newest 1,000 tries.") : null];
  }
  function crewPage(k) {
    const r = k && crew(k);
    if (k && !r) return null;
    if (r) {
      const mine = turns().filter((t) => t.role === k), on = mine.find(turnOn), c = castFor(k), done = mine.filter((t) => t.status !== "on"), own = done.filter((t) => t.own === 2).length, apart = done.filter((t) => t.own === 1).length, said = done.filter((t) => t.own !== null && t.own !== undefined).length;
      const line = (label, text) => h("div", { class: "line" }, h("strong", {}, label), h("p", {}, text));
      return [h("div", { class: "top" }, crumb("crew", "The crew"), h("div", { class: "crewhead" }, crewFace(k, "big" + (on ? " on" : "")), h("div", { class: "grow" }, h("p", { class: "steptag" }, r.step), h("h1", {}, r.n), h("div", { class: "row" }, h("span", { class: "muted" }, c ? `Played by ${title(c)}` : "No character plays this one yet"), btn(c ? "Change" : "Pick a character", () => castSheet(k), "small"))))),
        on && h("div", { class: "box crewon" }, h("strong", {}, turnText(on)), h("p", { class: "sm muted" }, doc(on.episode_id) ? [h("a", { href: "#episode-" + on.episode_id }, title(doc(on.episode_id))), ", "] : null, `started ${ago(on.created_at)}`)),
        h("div", { class: "narrow stack" }, h("div", { class: "box" }, h("p", { class: "lead" }, r.does), line("What I am given", r.gets), line("What I can do", r.can), line("Who checks my work", r.by)),
          h("p", { class: "sm muted" }, k === "check" ? "A fresh Claude is started for each thing to judge. It is never the one that made it." : "A fresh Claude is started for each job, with only these instructions. It stops when the job is done.", said ? ` Of ${count(said, "job")}: ${own} by the saved agent, ${apart} by a fresh agent, ${said - own - apart} by the helper itself.` : "")),
        sect(k === "check" ? "What I judged" : "What I made", done.length ? h("span", { class: "muted sm" }, count(done.length, "job")) : null, done.length ? h("div", { class: "turns" }, done.slice(0, 80).map((t) => turnRow(t, { face: false }))) : h("p", { class: "muted pad8" }, "No jobs yet. The first one will show up here while it happens."))];
    }
    const live = turns().filter(turnOn), day0 = new Date(S.now); day0.setHours(0, 0, 0, 0);
    const today = turns().filter((t) => t.status !== "on" && (t.done_at || t.at) >= day0.getTime()), spentToday = round((S.takes || []).filter((t) => t.status !== "free" && t.created_at >= day0.getTime()).reduce((n, t) => n + t.credits, 0));
    const card = (r) => {
      const mine = turns().filter((t) => t.role === r.k), ons = mine.filter(turnOn), on = ons[0], last = mine.find((t) => t.status !== "on"), e = on && doc(on.episode_id), c = castFor(r.k), n = mine.filter((t) => t.status !== "on").length;
      return h("a", { class: "crewcard" + (on ? " on" : ""), href: "#crew-" + r.k, css: { "--c": r.c } }, h("span", { class: "steptag" }, r.step),
        h("span", { class: "stagepic" }, crewFace(r.k, "big" + (on ? " on" : "")), ons.length > 1 ? h("b", { class: "many", title: `${ons.length} of them working at once` }, "x" + ons.length) : null),
        h("strong", {}, r.n), c ? h("span", { class: "sm muted" }, `Played by ${title(c)}`) : null,
        on ? h("span", { class: "bubble" }, turnText(on), ons.length > 1 ? `, and ${ons.length - 1} more` : "") : h("p", { class: "sm" }, r.does.replace(/^I /, "").replace(/^./, (x) => x.toUpperCase())),
        h("span", { class: "cstate" + (on ? " on" : "") }, on ? `Working now${e ? " on " + title(e) : ""}` : last ? `Last job ${ago(last.done_at || last.at)}` : "No jobs yet", !on && n ? h("span", { class: "muted" }, `, ${count(n, "job")}`) : null));
    };
    const you = h("div", { class: "crewcard you" }, h("span", { class: "steptag" }, "Step 3"), h("span", { class: "stagepic" }, face(S.me.email, "big")), h("strong", {}, "You"), h("p", { class: "sm" }, "Play the storyboard, give your OK and set the spending limit. Nothing is paid for before this."), h("span", { class: "cstate" }, "Only a person can do this"));
    const line = CREW.filter((r) => r.k !== "check" && !r.gone);
    const fresh = turns().filter((t) => t.status === "done" && doc(t.ref) && (isImg(doc(t.ref)) || isVid(doc(t.ref)))).slice(0, 14);
    return [h("div", { class: "floorhead" + (live.length ? " on" : "") },
        h("div", { class: "grow" }, h("h1", {}, "The crew"), h("p", { class: "lead" }, "Nine helpers take an episode from a pitch to a finished video. Each one is a fresh Claude with one job and only its own instructions. They run in your own Claude, on your own plan, and stop when the job is done.")),
        h("div", { class: "floornow" }, h("span", { class: "livepill" + (live.length ? " on" : "") }, h("i"), live.length ? `${live.length} working now` : "Everyone is resting"),
          h("div", { class: "floorstats" }, h("span", {}, h("strong", {}, String(today.length)), ` ${today.length === 1 ? "job" : "jobs"} today`), h("a", { href: "#spend" }, h("strong", {}, String(spentToday)), " credits today")))),
      h("div", { class: "crewgrid" }, line.slice(0, 3).map(card), you, line.slice(3).map(card), card(crew("check"))),
      foldable(scoreBox(), "score"),
      live.length ? sect("Happening now", live.length > 6 ? h("span", { class: "muted sm" }, `Showing 6 of ${live.length}`) : null, h("div", { class: "turns two" }, live.slice(0, 6).map((t) => turnRow(t, { who: true })))) : null,
      fresh.length ? sect("Fresh from the crew", null, h("div", { class: "freshrow" }, fresh.map((t) => { const f = doc(t.ref), r = crew(t.role); return h("button", { type: "button", class: "freshpic", "aria-label": `${t.what}, by ${r.n}`, title: `${t.what}, by ${low(r.n)}`, onclick: () => openFile(f.id) }, pic(f) || icon("play"), isVid(f) ? h("i") : null, h("span", { class: "who" }, crewFace(t.role, "sm"))); }))) : null,
      crewStory() || h("p", { class: "muted pad8" }, "Nobody has had a job yet. When Claude works on an episode, each job shows up here while it happens.")];
  }

  const pages = {
    pick: pickPage,
    home() {
      const show = doc(myShow()), inn = (d) => !show || d.show_id === show.id, me = S.me.email;
      if (!by("show").length) return [h("h1", {}, `Hey ${S.me.name}`), none("shows", "Everything lives inside a show. Make one, then fill it with episodes, characters and pictures.", "New show", () => add("show"))];
      const eps = by("episode").filter((e) => inn(e) && e.data.stage !== "Done" && ekind(e) !== "intro").sort((a, b) => b.updated_at - a.updated_at), need = [];
      // What is waiting on this person, most pressing first. Each is one line and one place to go.
      for (const e of eps) {
        const at = engineAt(e), l = shots(e.id), r = e.data.run, T = title(e), own = e.created_by === me, okd = !!r && r.on && !r.stale && r.by === me, busy = !!jobOn(e), hash = "#episode-" + e.id;
        const cut = videos(e).find((f) => !(f.data.yes || []).includes(me) && !(f.data.no || []).includes(me));
        const stuck = okd ? l.filter((s) => !isClip(s) && takesFor(e.id).filter((t) => t.shot_id === s.id && t.status === "bad" && t.created_at >= r.at).length >= 3).length : 0;
        const put = (rank, line, label, short, tail, sub = "") => need.push({ e, rank, hash, head: T, line, label, short, tail, sub });
        if (fixWait(e).length) put(0, "You asked for changes. Look at the price and say OK, and Claude makes them.", "Open it", `${T} has changes waiting for your OK`, "Say OK to the changes", `${count(fixWait(e).length, "shot")}, about ${costOf(e, fixWait(e))} credits.`);
        else if (cut) put(1, cut.created_by === me ? "The cut is in. Watch it, then approve it or say what to change." : `${name(cut.created_by)} finished a cut. Watch it and leave a note.`, "Watch the cut", cut.created_by === me ? `The cut of ${T} is in` : `${name(cut.created_by)} finished a cut of ${T}`, "Watch it and leave a note");
        else if (busy) continue;
        else if (at === 4 && okd && lookWaits(e).length) put(0, "The checker threw out a clip. It is paid for, so watch it before more is spent on that shot.", "Watch it and decide", `${T} has a thrown out clip to look at`, "Watch it and decide", `${count(lookWaits(e).length, "shot")} waiting for you.`);
        else if (at === 4 && okd && testDone(e) && runKind(e) === "part") put(0, "A new part is in. Watch it, approve it or say what to change, then make the next part.", "Watch the part", `A new part of ${T} is in`, "Watch it", `${usedOn(e)} of ${r.cap} credits used.`);
        else if (at === 4 && okd && testDone(e)) put(0, "The test clips are in. Watch them, then make the rest or say what to change.", "Watch the test", `The test clips of ${T} are in`, "Watch them", `${usedOn(e)} of ${r.cap} credits used.`);
        else if (stuck) put(0, `${count(stuck, "shot")} did not work after 3 tries. Say what to change.`, "Open it", `${T} is stuck on ${count(stuck, "shot")}`, "Say what to change");
        else if (at === 3 && own) put(0, r?.stale ? "The plan changed, so it needs your OK again." : "The plan is ready. Play the storyboard, then say go.", "Watch the plan", `${T} is ready for your OK`, "Watch the plan", `${count(l.length, "shot")}, about ${costOf(e, l.filter((s) => !isDone(s)))} credits. ${usedOn(e) ? usedOn(e) + " used so far." : "Nothing spent yet."}`);
        else if (at === 4 && okd) put(2, "It is approved. Start Claude on the clips.", "Open it", `${T} is approved`, "Start the clips");
        else if (at === 5 && own) put(2, "Every shot has its clip. Claude can put the cut together.", "Open it", `${T} is ready to put together`, "Start the cut");
        else if (at < 3 && own) put(3, ["Claude can write the script.", "Claude can make the storyboard."][at], "Open it", `${T} needs ${["a script", "a storyboard"][at]}`, "Claude can make it");
      }
      const ideas = toPick().length, mine = by("task").filter((t) => !t.data.done && (!t.data.who || t.data.who === me));
      if (ideas) need.push({ rank: 2, hash: "#pick", head: `${count(ideas, "episode idea")} to pick from`, line: "Keep the good ones, tweak the close ones, toss the rest.", label: "Pick ideas", short: `${count(ideas, "episode idea")} to pick from`, tail: "Keep, tweak or toss" });
      if (mine.length) need.push({ rank: 4, hash: "#todo", head: count(mine.length, "to-do"), line: title(mine[0]), label: "Open the to-dos", short: `${count(mine.length, "to-do")} open`, tail: title(mine[0]) });
      need.sort((a, b) => a.rank - b.rank);
      const top = need[0], rest = need.slice(1, 6), img = top?.e && pic(doc(top.e.data.cover) || files((f) => f.episode_id === top.e.id && f.data.thumb)[0]);
      const hero = top ? h("section", { class: "hero" + (img ? "" : " nopic") }, img && h("a", { class: "pic", href: top.hash, "aria-label": top.head }, img), h("div", { class: "stack" }, h("h2", {}, top.head), h("p", { class: "lead" }, top.line), top.sub && h("p", { class: "sm muted" }, top.sub), h("div", {}, h("a", { class: "btn hot big", href: top.hash }, top.label))))
        : h("section", { class: "hero nopic" }, h("div", { class: "stack" }, h("h2", {}, "Nothing needs you right now"), h("p", { class: "lead" }, eps.length ? "Everything in the works is moving, or waiting on someone else." : "Pick an idea to start an episode."), h("div", {}, h("a", { class: "btn hot big", href: "#pick" }, "Go to Ideas"))));
      const base = show ? "show-" + show.id : "show-all";
      return [h("h1", {}, `Hey ${S.me.name}`),
        h("div", { class: "stack" }, h("p", { class: "eyebrow" + (top && top.rank > 1 ? " ok" : "") }, !top ? "ALL CLEAR" : top.rank <= 1 ? "ONE THING NEEDS YOU" : "NEXT UP"), hero),
        rest.length ? sect("When you have a minute", null, h("div", { class: "rows" }, rest.map((n) => h("a", { class: "rowlink", href: n.hash }, h("span", { class: "grow" }, h("strong", {}, n.short), h("span", { class: "muted" }, " " + n.tail)), icon("next"))))) : null,
        eps.length ? sect("In the works", eps.length > 6 ? h("a", { href: `#${base}/episodes` }, `See all ${eps.length}`) : null, h("div", { class: "works" }, eps.slice(0, 6).map((e) => h("a", { class: "work", href: "#episode-" + e.id }, h("strong", {}, title(e)), sixBar(e), h("span", { class: "sm muted" }, (e.created_by !== me ? name(e.created_by) + ". " : "") + whereLine(e)))))) : null,
        h("p", { class: "sm muted morenote" }, "Finished videos, files, chat, to-dos and your other shows are under ", h("a", { href: "#more" }, "More"), ". Nothing was deleted.")];
    },
    more() {
      const s = doc(myShow()), base = s ? "show-" + s.id : "show-all", inn = (d) => !s || d.show_id === s.id, me = S.me.email;
      const seen = Number(ls.get("chat") || 0), fresh = comments("chat").filter((c) => c.id > seen && c.email !== me).length, todo = by("task").filter((t) => !t.data.done && (!t.data.who || t.data.who === me)).length;
      const inner = (ic, t, sub) => [icon(ic), h("span", { class: "grow" }, h("strong", {}, t), sub ? h("span", { class: "muted" }, " " + sub) : null), icon("next")];
      const link = (hash, ic, t, sub) => h("a", { class: "rowlink", href: "#" + hash }, inner(ic, t, sub)), act = (fn, ic, t, sub) => h("button", { type: "button", class: "rowlink", onclick: fn }, inner(ic, t, sub));
      return [h("h1", {}, "More"),
        sect(s ? title(s) : "All shows", null, h("div", { class: "rows" }, link(base + "/files", "file", "Files", count(files(inn).length, "file")), link(base + "/prompts", "prompt", "Prompts", "Ones that worked"), s && link(base + "/about", "shows", "About this show", "Its name, cover and rules"))),
        sect("Everyone", null, h("div", { class: "rows" }, link("chat", "chat", "Chat", fresh ? `${fresh} new` : "For anything not about one episode"), link("todo", "todo", "To-dos", todo ? `${todo} open` : "All clear"), link("know", "book", "Good to know", "What we've learned"), link("crew", "star", "The crew", turns().some(turnOn) ? "Working now" : "Who does what, and what they made"), link("spend", "clock", "Spend", "Credits, dollars and Claude's time"))),
        sect("Add", null, h("div", { class: "rows" }, act(() => upload(ctx()), "up", "Upload files", "Videos, pictures, songs"), act(addMenu, "plus", "Add something else", "An episode, a character, a prompt, a show"))),
        sect("Shows", null, h("div", { class: "cards trio" }, by("show").map(showCard), newShow())),
        sect("Settings", null, h("div", { class: "rows" }, link("people", "star", "People and settings", "Who's in, your Claude, trash and backups"))),
        noteLog(), S.log.length ? sect("What's new", null, h("div", { class: "news" }, S.log.slice(0, 8).map((l) => newsRow(l, false)))) : null];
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
    know() {
      const all = guides(), topics = [...new Set(all.map(topicOf))];
      return [h("div", { class: "row end" }, h("div", { class: "grow" }, h("h1", {}, "Good to know"), h("p", { class: "muted" }, "What we've learned about making the shows and running the channel.")), btn([icon("plus"), "New page"], () => add("guide"), "hot")),
        all.length ? topics.map((t) => sect(t, null, h("div", { class: "know" }, all.filter((d) => topicOf(d) === t).map(knowRow)))) : none("book", "Write down anything you'd want to look up again: rules, research, how you do things.", "Write the first page", () => add("guide"))];
    },
    people() {
      const nm = h("input", { value: S.me.name, maxlength: 40 }), al = h("input", { type: "checkbox", checked: S.me.alerts }), e1 = h("input", { type: "email", placeholder: "name@example.com", autocomplete: "off", required: true }), n1 = h("input", { placeholder: "Their name", maxlength: 40 });
      const link = location.origin + "/workhouse/";
      return [h("h1", {}, "People and settings"), h("div", { class: "two even" }, h("div", { class: "stack gap" }, sect("Who's in", null, S.members.map((m) => h("div", { class: "row nowrap person" }, face(m.email), h("div", { class: "grow" }, h("strong", {}, m.name), h("div", { class: "sm muted" }, m.email), h("div", { class: "sm muted" }, m.last_seen ? "Last here " + ago(m.last_seen) : "Has not opened it yet")), S.me.admin && m.email !== S.me.email && btn("Remove", guard(async () => { if (await sure(`Remove ${m.name}? Their work stays.`, "Remove")) { await api("members/remove", { email: m.email }); await sync(true); } }), "small bad")))),
        S.me.admin && h("form", { class: "box", onsubmit: act(async (e) => { e.preventDefault(); await api("members", { email: e1.value, name: n1.value }); toast("Added. Now send them the link."); }) }, h("h3", {}, "Let someone in"), field("Name", n1), field("Email they will sign in with", e1), h("div", { class: "row" }, h("button", { class: "btn hot" }, "Add them"), btn([icon("copy"), "Copy the link"], copy(link))), h("p", { class: "sm muted" }, "They open the link, type that email, and get a code. No password. They cannot see your clients."))),
        h("div", { class: "stack gap" }, h("form", { class: "box", onsubmit: act(async (e) => { e.preventDefault(); await api("me", { name: nm.value, alerts: al.checked }); toast("Saved"); }) }, h("h3", {}, "You"), field("Your name", nm), S.mail && h("label", { class: "row nowrap" }, al, h("span", {}, "Email me when the others add or say something (at most every 15 minutes)")), h("div", {}, h("button", { class: "btn hot" }, "Save"))),
          claudeBox(), startBox(), h("details", { class: "box" }, h("summary", {}, "Make videos with your own Higgsfield"), h("div", { class: "stack" }, h("ol", { class: "steps2" },
            h("li", {}, "In Claude, add one more custom connector with this address, and sign in to your own Higgsfield account. It needs a paid Higgsfield plan.", h("div", { class: "row nowrap addr" }, h("code", {}, "https://mcp.higgsfield.ai/mcp"), btn([icon("copy"), "Copy"], copy("https://mcp.higgsfield.ai/mcp"), "small"))),
            h("li", {}, "Add our skills. Your Claude can do it for you:", h("div", { class: "row" }, h("a", { class: "btn small hot", href: "https://claude.ai/new?q=" + encodeURIComponent(SKILL_ASK), target: "_blank", rel: "noopener" }, "Open in my Claude"), btn([icon("copy"), "Copy"], copy(SKILL_ASK), "small")), h("p", { class: "sm muted" }, "Or download them and add each file in Claude under Customize, Skills: ", [["workhouse-videos", "how we work"], ["video-prompting", "video prompts"], ["reference-sheets", "character sheets"]].flatMap(([f, t], i) => [i ? ", " : "", h("a", { href: `/api/work/kit/${f}.zip`, download: "" }, t)]), ".")),
            h("li", {}, "Press \"I'll make this\" on a shot, then ask your Claude to make it.")), h("p", { class: "sm muted" }, "Your Claude reads our look guide from here, so your videos and everyone else's match. It uses your credits, and it should always tell you the cost first."))), h("div", { class: "box" }, h("h3", {}, "Trash and backups"), h("p", { class: "sm muted" }, "Files are on the Synology in GenvydClients/_Workhouse. Scripts, notes and comments are copied there every night."), h("div", { class: "row" }, btn([icon("trash"), "Open the trash"], guard(trashBox), "small"), h("a", { class: "btn small", href: "/api/work/export", download: "" }, icon("down"), "Download all writing"), btn("Load a starter pack", starter, "small")))))];
    },
  };
  /** Connect your own Claude account. The address and the list come from the server. */
  const SKILL_ASK = "Use my Workhouse connector to get the team's skills, all three, and install them for me.";
  let claude = null;
  function claudeBox() {
    const box = h("div", { class: "box" }, h("h3", {}, "Connect your Claude"), h("p", { class: "sm muted" }, "One moment..."));
    const paint = () => { if (!claude.address) return box.remove(); box.replaceChildren(h("h3", {}, "Connect your Claude"), h("p", {}, "Your own Claude can read everything here and save new work back: scripts, storyboards, characters and prompts."),
      h("ol", { class: "steps2" }, h("li", {}, "In Claude, open ", h("strong", {}, "Customize"), ", then ", h("strong", {}, "Connectors"), ", then ", h("strong", {}, "Add custom connector"), "."), h("li", {}, "Paste this address and press Add:", h("div", { class: "row nowrap addr" }, h("code", {}, claude.address), btn([icon("copy"), "Copy"], copy(claude.address), "small"))), h("li", {}, "Press ", h("strong", {}, "Connect"), ", sign in with your Workhouse email, and press ", h("strong", {}, "Allow"), ".")),
      h("p", { class: "sm muted" }, "Then try: \"Look at the Workhouse and write the script for my hospital episode.\""),
      claude.list.length ? h("div", { class: "stack" }, h("strong", {}, "Connected"), claude.list.map((g) => h("div", { class: "row end" }, h("span", { class: "sm" }, `${g.app}, last used ${ago(g.last_used)}`), btn("Disconnect", guard(async () => { await api("connect/off", { id: g.id }); claude = await api("connect/list"); paint(); toast("Disconnected"); }), "small bad")))) : null); };
    if (claude) paint(); api("connect/list").then((x) => { claude = x; paint(); }).catch(() => box.remove());
    return box;
  }
  async function trashBox() {
    const r = await api("trash");
    modal("Trash", r.docs.length ? r.docs.map((d) => h("div", { class: "row end nowrap" }, h("span", { class: "grow" }, `${title(d)} (${{ task: "to-do", line: "script line", guide: "page" }[d.kind] || d.kind})`), btn("Bring back", guard(async (e) => { const b = e.target; await api(`doc/${d.id}/restore`, {}); b.closest(".row").remove(); }), "small"))) : h("p", {}, "The trash is empty."));
  }

  // ---- good to know: pages to read, written in light Markdown ----------------
  let editing = null; // the page being changed right now
  const topicOf = (d) => (d.data.topic || "").trim() || "Everything else";
  const guides = () => by("guide").sort((a, b) => (a.data.ord ?? 1e9) - (b.data.ord ?? 1e9) || a.created_at - b.created_at);
  const knowRow = (d) => { const n = comments(d.id).filter((c) => !c.done).length; return h("a", { href: "#guide-" + d.id }, icon("book"), h("span", { class: "grow" }, h("strong", {}, title(d)), d.data.sum && h("span", { class: "muted" }, d.data.sum), n ? h("span", { class: "sm muted" }, count(n, "comment")) : null), icon("next")); };
  /** Words with **bold** and [links](https://...). Everything becomes text nodes; only https links open. */
  function inline(t) {
    const out = [], re = /\*\*(.+?)\*\*|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)/g; let at = 0, m;
    while ((m = re.exec(t))) { out.push(t.slice(at, m.index), m[1] ? h("strong", {}, inline(m[1])) : h("a", { href: m[3], target: "_blank", rel: "noopener noreferrer" }, m[2])); at = re.lastIndex; }
    return [...out, t.slice(at)];
  }
  /** Headings (##), lists (- or 1.), tables (| a | b |), a box (>) and paragraphs. */
  function prose(text) {
    const L = String(text || "").replace(/\r/g, "").split("\n"), out = []; let i = 0;
    const run = (re) => { const a = []; while (i < L.length && re.test(L[i])) a.push(L[i++].replace(re, "")); return a; };
    const cells = (r) => r.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
    while (i < L.length) {
      const l = L[i], hd = l.match(/^(#{1,4})\s+(.*)/);
      if (!l.trim()) i++;
      else if (hd) { out.push(h(hd[1].length > 2 ? "h3" : "h2", {}, inline(hd[2]))); i++; }
      else if (/^\s*[-*]\s+/.test(l)) out.push(h("ul", {}, run(/^\s*[-*]\s+/).map((x) => h("li", {}, inline(x)))));
      else if (/^\s*\d+[.)]\s+/.test(l)) out.push(h("ol", {}, run(/^\s*\d+[.)]\s+/).map((x) => h("li", {}, inline(x)))));
      else if (/^>\s?/.test(l)) out.push(h("aside", {}, run(/^>\s?/).filter((x) => x.trim()).map((x) => h("p", {}, inline(x)))));
      else if (/^\s*\|/.test(l)) {
        const rows = []; while (i < L.length && /^\s*\|/.test(L[i])) rows.push(cells(L[i++]));
        const ruled = rows[1]?.every((c) => /^:?-+:?$/.test(c)), top = ruled ? rows[0] : null, body = ruled ? rows.slice(2) : rows;
        // On a phone each row stacks, and the column name shows beside the value.
        out.push(h("table", {}, top && h("thead", {}, h("tr", {}, top.map((c) => h("th", { scope: "col" }, inline(c))))), h("tbody", {}, body.map((r) => h("tr", {}, r.map((c, n) => h(n ? "td" : "th", { scope: n ? null : "row", "data-of": top?.[n] || null }, h("div", {}, inline(c)))))))));
      } else { const p = [L[i++]]; while (i < L.length && L[i].trim() && !/^(#{1,4}\s|\s*[-*]\s|\s*\d+[.)]\s|>|\s*\|)/.test(L[i])) p.push(L[i++]); out.push(h("p", {}, inline(p.join(" ")))); }
    }
    return h("div", { class: "prose" }, out);
  }
  function guidePage(g) {
    const note = h("span", { class: "saved" }), on = editing === g.id, mates = others(), flip = (v) => guard(async () => { await flush(); editing = v; draw(); });
    const body = on && quiet(g, "text", note, { class: "quiet sheet tall", placeholder: "Write it here...", "aria-label": "The page" }, true);
    const topic = on && quiet(g, "topic", note, { class: "", list: "topics", placeholder: "Money, Making episodes...", "aria-label": "Topic" });
    const top = h("div", { class: "top" }, crumb("know", "Good to know"), h("div", { class: "row nowrap" }, h("div", { class: "grow" }, on ? quiet(g, "title", note, { class: "quiet h1", "aria-label": "Title" }) : h("h1", {}, title(g))), note,
      on ? btn("Done", flip(null), "hot") : btn([icon("draw"), "Edit"], flip(g.id)), ibtn("more", "More", (e) => menu(e, [["send", "Send this to someone", () => tell(doc(g.id) || g)], ["copy", "Copy the page", copy(() => `# ${title(g)}\n\n${doc(g.id)?.data.text || ""}`)], on && ["clock", "Older versions", older(g, "text", () => body)], ["trash", "Move to trash", trashIt(g, () => { editing = null; go("know"); }), "bad"]]))),
      on ? null : g.data.sum && h("p", { class: "sum" }, g.data.sum), h("p", { class: "sm muted" }, `${name(g.updated_by)}, ${ago(g.updated_at)}`));
    return [top, on ? h("div", { class: "stack narrow" }, field("The point of it, in one line", quiet(g, "sum", note, { class: "" })), field("Topic", topic), h("datalist", { id: "topics" }, [...new Set(guides().map((d) => d.data.topic).filter(Boolean))].map((t) => h("option", { value: t }))), body, h("p", { class: "sm muted" }, "Start a line with ## for a heading, - for a list, or > for a box. Put ** around words to make them bold."))
      : g.data.text ? prose(g.data.text) : h("p", { class: "muted" }, "Nothing written yet. Press Edit to start."),
      h("div", { class: "narrow" }, sect("Talk about it", mates.length ? h("button", { type: "button", class: "link", onclick: () => tell(doc(g.id) || g) }, mates.length > 1 ? "Send it to someone" : `Send it to ${mates[0].name}`) : null, talk(g.id)))];
  }

  // ---- a show ---------------------------------------------------------------
  const tabs = (base, list, on) => h("nav", { class: "tabs", "aria-label": "Inside this page" }, list.map(([k, t, n]) => h("a", { class: "t-" + k, href: `#${base}/${k}`, "aria-current": k === on ? "page" : null }, t, n ? h("span", {}, String(n)) : null)));
  function showPage(s, tab) {
    const all = !s, inn = (d) => all || d.show_id === s.id, kit = s ? { show_id: s.id } : {}, base = s ? "show-" + s.id : "show-all";
    const l = { episodes: by("episode").filter(inn), characters: by("character").filter(inn), files: files(inn), ideas: by("idea").filter((d) => inn(d) && !isConcept(d)), prompts: by("prompt").filter(inn) };
    const list = [["episodes", "Episodes"], ["characters", "Characters"], ["files", "Files"], ["ideas", "Ideas"], ["prompts", "Prompts"]].map(([k, t]) => [k, t, l[k].length]);
    if (s) list.push(["about", "About", comments(s.id).filter((c) => !c.done).length]);
    if (!list.some((x) => x[0] === tab)) tab = "episodes";
    const showFilter = ["show", "Show", by("show").map((x) => [x.id, title(x)]), (d, v) => d.show_id === v];
    const body = {
      episodes() {
        if (!l.episodes.length) return [none("episode", "No episodes yet. Start one, or turn an idea into one.", "New episode", () => add("episode"))];
        const cards = (x) => h("div", { class: "cards" }, x.map((e) => epCard(e, all)));
        return listTools(base + "eps", l.episodes, { tab: "episodes", find: "Search episodes", kinds: Object.entries(EKIND).map(([k, t]) => [k, t + "s"]), kind: ekind, sorts: ["changed", "name", "newest", "oldest", "liked", "talk", "date"], text: (e) => [title(e), e.data.pitch, scriptOf(e)].join(" "),
          more: [["cut", "Video", [["yes", "Has a video"], ["vers", "Has versions"], ["no", "No video yet"]], (e, v) => { const x = videos(e); return v === "no" ? !x.length : v === "yes" ? !!x.length : x.some((f) => stackOf(f).list.length > 1); }], all && showFilter],
          buttons: btn([icon("plus"), "New episode"], () => add("episode"), "hot"),
          show(list, at) {
            if (at.kind === "intro") { const v = newest(files((f) => inn(f) && fkind(f) === "intro")).filter((f) => !at.on || !picks.get(base + "eps").fav || list.some((e) => e.id === f.episode_id) || fans(f).has(S.me.email)).sort((a, b) => nat(title(a), title(b))); return [list.length && cards(list), v.length && sect("Intro videos", null, grid(v))]; }
            if (at.kind) return list.length && cards(list);
            // Everything: episodes first, then shorts, intros and what is finished, each under its own heading.
            const live = list.filter((e) => e.data.stage !== "Done"), groups = [["", live.filter((e) => ekind(e) === "episode")], ["Shorts", live.filter((e) => ekind(e) === "short")], ["Intros and themes", live.filter((e) => ekind(e) === "intro")], ["Finished", list.filter((e) => e.data.stage === "Done")]].filter((x) => x[1].length);
            return groups.map(([t, x]) => (t && groups.length > 1 ? sect(t, null, cards(x)) : cards(x)));
          } });
      },
      characters: () => (l.characters.length ? listTools(base + "chars", l.characters, { tab: "characters", find: "Search characters", sorts: ["oldest", "name", "newest", "changed", "liked"], more: [all && showFilter], buttons: btn([icon("plus"), "New character"], () => newCharSheet(), "hot"), show: (list) => list.length && h("div", { class: "cards faces" }, list.map((c) => card(c, "#character-" + c.id, h("span", { class: "pic" }, charPic(c) || blank(c.show_id, "character")), {}, h("span", { class: "sm muted" }, c.data.role || ""), lockTag(c), doc(c.data.lookNew) ? h("span", { class: "sm hfline bad" }, "A new look to check") : null, h("span", { class: "sm hfline" + (elFor(c, S.me.email) ? " on" : "") }, c.data.newIn && !c.data.lookAt ? "New, look not approved yet" : elFor(c, S.me.email) ? "In your Higgsfield" : elNames(c, true).length ? `In ${andList(elNames(c, true))}'s Higgsfield` : c.data.element ? "In Higgsfield" : "Not in Higgsfield yet"), all && showTag(c.show_id)))) }) : [none("character", "Keep everyone's look, voice and habits here so they stay the same in every episode.", "New character", () => add("character"))]),
      files() {
        if (!l.files.length) return [none("file", "Pictures, drawings, clips and finished episodes go here. You can also drop files anywhere on this page.", "Upload", () => upload(kit))];
        const own = (kind, k) => by(kind).filter((d) => l.files.some((f) => (k === "episode_id" ? f.episode_id : f.data[k]) === d.id)).sort((a, b) => nat(title(a), title(b))).map((d) => [d.id, title(d)]);
        const every = VIEW.get("vers", "new") === "all", shown = every ? l.files : newest(l.files), folded = l.files.length - newest(l.files).length;
        return listTools(base + "files", shown, { tab: "files", find: "Search files", kinds: Object.entries(TYPES), kind: fkind, sorts: ["newest", "name", "oldest", "liked", "talk"], text: (f) => [stackOf(f).list.map(title).join(" "), f.data.prompt, doc(f.episode_id) && title(doc(f.episode_id)), doc(f.data.character) && title(doc(f.data.character))].join(" "),
          more: [["ep", "Episode", own("episode", "episode_id"), (f, v) => f.episode_id === v], ["ch", "Character", own("character", "character"), (f, v) => f.data.character === v], all && showFilter],
          buttons: [btn([icon("draw"), "Draw"], () => sketch(kit)), btn([icon("up"), "Upload"], () => upload(kit), "hot")],
          show: (list) => [folded > 0 && h("label", { class: "row sm" }, h("input", { type: "checkbox", checked: every, onchange: (e) => { e.target.blur(); VIEW.set("vers", e.target.checked ? "all" : "new"); } }), `Show ${count(folded, "older version")} too`), list.length ? grid(list, null, every) : h("p", { class: "muted pad8" }, "Nothing matches. Try clearing a filter.")] });
      },
      ideas: () => [quickAdd("Type an idea. Bad ones count.", "idea" + base, (v) => ({ kind: "idea", ...kit, data: { title: v } })), l.ideas.length ? listTools(base + "ideas", l.ideas, { tab: "ideas", find: "Search ideas", sorts: ["liked", "newest", "oldest", "name", "talk"], more: [["used", "Status", [["no", "Still an idea"], ["yes", "Now an episode"]], (d, v) => !!doc(d.data.used) === (v === "yes")], all && showFilter], show: (list) => list.length && h("div", { class: "notes" }, list.map((d) => h("article", { class: doc(d.data.used) ? "used" : "" }, h("button", { type: "button", class: "open", onclick: () => ideaBox(d) }, h("strong", {}, title(d)), d.data.text && h("span", { class: "clamp" }, d.data.text)), h("div", { class: "row end nowrap" }, h("span", { class: "sm muted" }, doc(d.data.used) ? "Now an episode" : name(d.created_by)), h("div", { class: "row nowrap" }, comments(d.id).length ? h("span", { class: "sm muted meta" }, h("span", {}, icon("chat"), comments(d.id).length)) : null, heart(d))), all && showTag(d.show_id)))) }) : none("idea", "No ideas here yet.")],
      prompts: () => (l.prompts.length ? listTools(base + "prompts", l.prompts, { tab: "prompts", find: "Search prompts", sorts: ["liked", "newest", "name", "oldest"], more: [["model", "Tool or model", [...new Set(l.prompts.map((p) => (p.data.model || "").trim()).filter(Boolean))].sort(nat).map((m) => [m, m]), (p, v) => (p.data.model || "").trim() === v], all && showFilter], buttons: btn([icon("plus"), "Save a prompt"], () => add("prompt"), "hot"), show: (list) => list.length && h("div", { class: "stack narrow" }, list.map((p) => h("article", { class: "box prompt" }, h("div", { class: "row end nowrap" }, h("div", { class: "grow" }, h("h3", {}, title(p)), h("span", { class: "sm muted" }, p.data.model || "")), heart(p), btn([icon("copy"), "Copy"], copy(p.data.prompt || ""), "small hot")), h("button", { type: "button", class: "open", title: "Open and edit", onclick: () => promptBox(p) }, h("span", { class: "clamp" }, p.data.prompt || ""), p.data.notes && h("span", { class: "sm muted" }, p.data.notes)), all && showTag(p.show_id)))) }) : [none("prompt", "Save the prompts that worked, and what you learned from the ones that didn't.", "Save a prompt", () => add("prompt"))]),
      about() { const note = h("span", { class: "saved" }, "Saves by itself"); return [h("div", { class: "two" }, h("div", { class: "stack" }, h("div", { class: "row end" }, h("h2", {}, "What this show is"), note), quiet(s, "about", note, { class: "quiet sheet", placeholder: "What is it, who is it for, what are the rules?", "aria-label": "About the show" }, true)), sect("Talk", null, talk(s.id)))]; },
    }[tab]();
    const note = h("span", { class: "saved" });
    const names = { episodes: "Episodes", characters: "Cast", files: "Files", ideas: "One-line ideas", prompts: "Prompts" }, main = tab === "episodes" || tab === "characters";
    const about = s && tab === "about" && h("div", { class: "row nowrap" }, h("span", { class: "badge" }, pic(doc(s.data.cover)) || blank(s.id, "shows")), h("div", { class: "grow" }, quiet(s, "title", note, { class: "quiet h1", "aria-label": "Show name" })), note, ibtn("more", "More", (e) => menu(e, [["file", "Change the cover", () => chooseFile("Pick a cover", async (id) => { await api("doc/" + s.id, { set: { cover: id } }); await sync(true); }, { ...kit, type: "concept" })], S.me.admin && ["trash", "Move show to trash", trashIt(s, () => { ls.set("show", ""); go("home"); }), "bad"]])));
    return [h("div", { class: "top" }, !main && crumb(tab === "ideas" ? "pick" : "more", tab === "ideas" ? "Ideas" : "More"), about || h("div", { class: "row" }, h("h1", {}, names[tab]), s ? showTag(s.id) : h("span", { class: "muted" }, "All shows"))), body];
  }

  // ---- an episode -------------------------------------------------------------
  function brief(e) {
    const list = shots(e.id), open = comments(e.id).filter((c) => !c.done);
    return [`EPISODE: ${title(e)}`, doc(e.show_id) && `SHOW: ${title(doc(e.show_id))}`, e.data.pitch && `\nPITCH\n${e.data.pitch}`, `\nCHARACTERS\n${by("character").filter((c) => c.show_id === e.show_id).map((c) => `- ${title(c)}: ${[c.data.role, c.data.about, c.data.voice && "Voice: " + c.data.voice, c.data.prompt && "Look: " + c.data.prompt].filter(Boolean).join(". ")}`).join("\n")}`, scriptOf(e) && `\nSCRIPT\n${scriptOf(e)}`, list.length && `\nSHOTS\n${list.map((s, i) => `${i + 1}. ${s.data.what || ""}${s.data.secs ? ` (${s.data.secs}s)` : ""}${capOf(s) ? `\n   Line: ${capOf(s)}` : ""}${s.data.prompt ? `\n   Prompt: ${s.data.prompt}` : ""}`).join("\n")}`, open.length && `\nOPEN NOTES\n${open.map((c) => `- ${name(c.email)}: ${c.body}`).join("\n")}`].filter(Boolean).join("\n");
  }
  function detailsBox(e) {
    const show = showPick(e.show_id || ""), note = h("span", { class: "saved" }); show.onchange = guard(async () => { await api("doc/" + e.id, { show_id: show.value || null }); note.textContent = "Saved"; });
    const kind = pick("Kind", Object.entries(EKIND), ekind(e)); kind.onchange = guard(async () => { await api("doc/" + e.id, { set: { type: kind.value } }); note.textContent = "Saved"; });
    modal("Kind, show and release date", [field("Kind", kind), field("Show", show), field("Release date", auto(e, "date", h("input", { type: "date", value: e.data.date || "" }), note)), note]);
  }
  /** Clips that were paid for and thrown out are kept off their shot. The newest first. */
  const triesOf = (s) => files((f) => f.data.tryOf === s.id && f.data.rejected && isVid(f)).sort((a, b) => b.created_at - a.created_at);
  /** Shots whose last clip was thrown out and that wait for a person to look, before anything more is spent on them. */
  const lookWaits = (e) => (e.data.autoRetry ? [] : shots(e.id).filter((s) => { const t = triesOf(s); return !isClip(s) && t.length && t[0].created_at > (Number(s.data.retryAt) || 0); }));
  const lastWhy = (e, s) => { const t = takesFor(e.id).filter((x) => x.shot_id === s.id && x.status === "bad").sort((a, b) => b.created_at - a.created_at)[0]; return t ? String(t.why || "") : ""; };
  /** Where the checker said a try went wrong, in seconds, when its words name a moment. A place to start looking, nothing more. */
  const goodTo = (f, why) => { if (Number(f.data.goodUntil) > 0) return Number(f.data.goodUntil); const m = why.match(/before about ([\d.]+) seconds/i) || why.match(/\bat (?:about )?([\d.]+) seconds/i); return m ? Math.max(0, Number(m[1]) - (/^before/i.test(m[0]) ? 0 : 0.3)) : 0; };
  /** The picture a video is showing right now, full size. */
  /** A piece that is the later part of a longer clip starts playing where it was cut. */
  const fromAt = (s) => (Number(s.data.cutFrom) > 0 ? "#t=" + Number(s.data.cutFrom) : "");
  const isPiece = (s) => Number(s.data.cutAt) > 0 || Number(s.data.cutFrom) > 0 || !!s.data.tailOf || !!s.data.startOf;
  /** The shots a clip was cut into: the one that holds the whole length, the new part, and what goes on after it. */
  const cutOf = (e, s) => { const all = shots(e.id), root = all.find((x) => x.id === (s.data.tailOf || s.data.restOf)) || s; return { root, tail: all.find((x) => x.data.tailOf === root.id), rest: all.find((x) => x.data.restOf === root.id) }; };
  const canUndo = (e, s) => { const c = cutOf(e, s), part = c.root.data.startOf ? c.root : c.tail; return Number(c.root.data.wholeSecs) > 0 && !(part && isClip(part)); };
  const undoCut = (e, s) => guard(async () => { const c = cutOf(e, s), n = shots(e.id).indexOf(c.root) + 1; await api(`doc/${c.root.id}/cut`, { v: "undo" }); await sync(true); toast(`Shot ${n} is one clip again.`); });
  const pieceSay = (e, s) => { const all = shots(e.id), n = all.indexOf(s) + 1, c = cutOf(e, s), rn = all.indexOf(c.root) + 1;
    const t = Number(s.data.cutAt) > 0 ? `Only the first ${Number(s.data.cutAt)} seconds are used.` + (c.tail ? ` The next part is shot ${n + 1}.` : c.rest ? ` A part is cut out, and the clip goes on in shot ${n + 1}.` : " The rest is cut off.") : Number(s.data.cutFrom) > 0 ? (s.data.restOf ? `The same clip as shot ${rn}, from second ${Number(s.data.cutFrom)} on.` : `Only from second ${Number(s.data.cutFrom)} on is used. The start is cut off.`) : s.data.tailOf ? (s.data.endPic ? `One part from the middle of shot ${rn}, made again.` : `The ending of shot ${rn}.`) : s.data.startOf ? "Only the start of the clip, made again. The rest of the clip is the next shot." : "";
    return t ? h("span", { class: "sm muted" }, t, canUndo(e, s) ? [" ", h("button", { type: "button", class: "linkish", onclick: undoCut(e, s) }, "Undo the cut")] : null) : null; };
  const seekTo = (v, t) => new Promise((ok) => { const done = () => { v.removeEventListener("seeked", done); ok(); }; v.addEventListener("seeked", done); v.currentTime = t; setTimeout(done, 4000); });
  /** Have one spot inside a clip made again: pick where it starts and ends, and everything before and after it is kept. A change a person asked for, so it waits for its own OK with a price. */
  function spotSheet(e, s, then) {
    const n = shots(e.id).indexOf(s) + 1, f = doc(s.data.file), rate = rateOf(e), lines = String(s.data.line || "").split("\n").filter((x) => x.trim()); let len = shotSecs(s), a = 0, b = 0, typed = false, touched = false;
    const v = h("video", { controls: true, playsinline: true, preload: "auto", src: src(f), poster: thumb(f) || "" }), say = h("strong", {}), price = h("p", { class: "sm" }), sel = h("i"), bar = h("div", { class: "spotbar", "aria-hidden": "true" }, sel);
    const mk = (label) => h("input", { type: "range", min: 0, max: len, step: 0.1, "aria-label": label }), from = mk("Where the part starts"), to = mk("Where the part ends");
    const what = h("textarea", { rows: 3, maxlength: 2000, "aria-label": "What should happen in this part", placeholder: "Such as: Milo keeps walking to the gate. He does not jump back to where he started." });
    const secsIn = h("input", { type: "number", min: 4, max: 30, step: 1, "aria-label": "Seconds for this part", oninput: () => { typed = true; paint(); } });
    const where = lines.map((x) => h("select", { "aria-label": `Where this line is said: ${x.slice(0, 60)}`, onchange: () => { touched = true; paint(); } }, [["0", "Before this part"], ["1", "In this part"], ["2", "After this part"]].map(([k, l]) => h("option", { value: k }, l))));
    const ends = () => ({ start: a < 2, end: b > len - 0.6 });
    const paint = () => { const { start, end } = ends(), A = start ? 0 : a, B = end ? len : b, span = Math.max(0, Math.round((B - A) * 10) / 10), rest = Math.max(4, Math.round(span));
      if (!touched) where.forEach((w, k) => { const mid = ((k + 0.5) / lines.length) * len; w.value = mid < A ? "0" : mid > B ? "2" : "1"; });
      if (!typed) secsIn.value = String(rest); const secs = Math.min(30, Math.max(4, Number(secsIn.value) || rest)), talks = where.some((w) => w.value === "1");
      sel.style.left = (A / len) * 100 + "%"; sel.style.width = Math.max(0, ((B - A) / len) * 100) + "%";
      say.textContent = start && end ? "That is the whole shot. Move one end in." : `Make again: ${start ? "the start" : `second ${A}`} to ${end ? "the end of the shot" : `second ${B}`} (${span} seconds)`;
      price.replaceChildren(h("b", {}, `About ${round(secs * rate)} credits`), ` for this part${talks ? `, plus about ${VOICE} for its voice` : ""}. The whole shot again would be about ${round(len * rate)}.`); };
    const set = (el, t) => { el.value = String(Math.round(Math.max(0, Math.min(len, t)) * 10) / 10); a = Number(from.value); b = Number(to.value); if (b < a + 4) { if (el === from) { b = Math.min(len, a + 4); to.value = String(b); } else { a = Math.max(0, b - 4); from.value = String(a); } } paint(); };
    from.addEventListener("input", () => { set(from, Number(from.value)); v.pause(); v.currentTime = a; }); to.addEventListener("input", () => { set(to, Number(to.value)); v.pause(); v.currentTime = Math.min(b, (v.duration || len) - 0.05); });
    v.addEventListener("loadedmetadata", () => { if (v.duration > 0 && isFinite(v.duration)) { len = Math.round(v.duration * 10) / 10; from.max = to.max = String(len); } to.value = String(Math.round(Math.min(len, Math.max(len * 0.8, len * 0.4 + 4)) * 10) / 10); set(from, len * 0.4); });
    const here = (el, label) => btn(label, () => { v.pause(); set(el, v.currentTime); }, "small");
    const d = modal(`Make one part of shot ${n} again`, h("form", { class: "stack keepsheet", onsubmit: guard(async (ev) => { ev.preventDefault(); v.pause(); const { start, end } = ends(), A = start ? 0 : a, B = end ? len : b;
      if (start && end) return toast("That is the whole shot. Move one end in, or use Needs changes for the whole clip."); if (!what.value.trim()) { what.focus(); return toast("Say what should happen in this part."); }
      const w = where.map((x) => Number(x.value)); if (w.some((x, k) => k && x < w[k - 1])) return toast("The lines have to stay in their order: before, in, after.");
      const up = async (t, name) => { await seekTo(v, Math.min(t, (v.duration || len) - 0.05)); return sendFile(new File([await frameNow(v)], `${name}.png`, { type: "image/png" }), { title: name, show_id: e.show_id || null, episode_id: e.id, data: { type: "shot" } }); };
      const frame = await up(A, `Shot ${n} part start`), endFrame = end ? "" : await up(B, `Shot ${n} part end`);
      await api(`doc/${s.id}/cut`, { file: f.id, frame, until: A, ...(end ? {} : { to: B, endFrame }), secs: Number(secsIn.value) || 0, what: what.value.trim(), lines: w.filter((x) => x === 0).length, mid: w.filter((x) => x === 1).length });
      await sync(true); d.close(); then?.(); toast("Written down. Only that part is made again, and only after you OK its price."); $(".panel")?.scrollIntoView({ block: "start", behavior: "smooth" }); }) },
      h("p", { class: "sm muted" }, "Mark the part that is wrong, at least 4 seconds. Everything before it and after it stays as it is, and only that part is made again, joined on the same frames so it reads as one shot."),
      h("div", { class: "stage" }, v), bar, h("label", { class: "spotrow sm" }, h("span", {}, "Starts"), from, here(from, "Here")), h("label", { class: "spotrow sm" }, h("span", {}, "Ends"), to, here(to, "Here")), say,
      field("What should happen in this part", what), lines.length ? h("div", { class: "stack" }, h("strong", { class: "sm" }, "Where each line is said"), lines.map((x, k) => h("label", { class: "spotrow sm" }, h("span", { class: "grow" }, x.slice(0, 90)), where[k]))) : null, field("Seconds for this part", secsIn), price,
      h("p", { class: "sm muted" }, "Nothing is spent here. The part waits in Changes asked until you OK its price. Until it is made you can undo the cut."),
      h("div", { class: "row" }, h("button", { class: "btn hot" }, "Make only this part again"), btn("Cut this part out, make nothing new", guard(async () => { v.pause(); const { start, end } = ends(), A = start ? 0 : a, B = end ? len : b;
        if (start && end) return toast("That is the whole shot. Move one end in."); const w = where.map((x) => Number(x.value)); if (w.some((x, k) => k && x < w[k - 1])) return toast("The lines have to stay in their order: before, in, after.");
        await api(`doc/${s.id}/cut`, { v: "trim", file: f.id, until: A, ...(end ? {} : { to: B }), lines: w.filter((x) => x === 0).length, mid: w.filter((x) => x === 1).length }); await sync(true); d.close(); then?.();
        toast(end ? `Shot ${n} ends at second ${A} now. Nothing was spent.` : start ? `Shot ${n} starts at second ${B} now. Nothing was spent.` : `Seconds ${A} to ${B} are cut out of shot ${n}. Nothing was spent.`); })), btn("Cancel", () => d.close())),
      h("p", { class: "sm muted" }, "Cutting a part out is free and can be undone. Lines said in that part are left out of the shot.")), { light: true });
    d.addEventListener("close", () => { v.pause(); v.removeAttribute("src"); v.load(); }); paint();
  }
  const frameNow = (v) => new Promise((ok, no) => { try { const c = document.createElement("canvas"); c.width = v.videoWidth; c.height = v.videoHeight; c.getContext("2d").drawImage(v, 0, 0); c.toBlob((b) => (b ? ok(b) : no(new Error("That frame could not be read."))), "image/png"); } catch (x) { no(x); } });
  /** Keep the good part of a clip that was thrown out, and have only the rest made again: play it, stop right before it goes wrong, press the button.
   *  The shot keeps those first seconds, and a new shot after it is the ending, starting on the very frame you stopped at. */
  function keepSheet(e, s, list) {
    const n = shots(e.id).indexOf(s) + 1, whole = shotSecs(s), rate = rateOf(e), lines = String(s.data.line || "").split("\n").filter((x) => x.trim()), why = lastWhy(e, s), has = isClip(s); let f = list[0], typed = false;
    const v = h("video", { controls: true, playsinline: true, preload: "auto" }), at = h("strong", {}), price = h("p", { class: "sm" });
    const hint = ((why.match(/Next try:\s*([\s\S]*?)(?=\s+Right as it is|\s+Everything before|$)/i) || [])[1] || "").trim();
    const what = h("textarea", { rows: 3, maxlength: 2000, "aria-label": "What happens in the ending" }); what.value = (hint || s.data.what || "").slice(0, 900);
    const secsIn = h("input", { type: "number", min: 4, max: 30, step: 1, "aria-label": "Seconds for the ending", oninput: () => { typed = true; paint(); } });
    const say = lines.length ? h("select", { "aria-label": "What the ending still has to say", onchange: () => paint() }, lines.map((_, k) => h("option", { value: k }, k ? `From line ${k + 1}: ${lines.slice(k).join(" / ").slice(0, 70)}` : "Every line of the shot")).concat(h("option", { value: lines.length }, "Nothing, every line is in the part I keep"))) : null;
    if (say) say.value = String(Math.max(0, lines.length - 1));
    const until = () => Math.round(v.currentTime * 10) / 10;
    const paint = () => { const u = until(), rest = Math.max(4, Math.round(whole - u)); if (!typed) secsIn.value = String(rest); const secs = Math.min(30, Math.max(4, Number(secsIn.value) || rest)), talks = say && Number(say.value) < lines.length;
      at.textContent = u >= 2 ? `Keep the first ${u} seconds` : "Play it, and stop right before it goes wrong"; price.replaceChildren(h("b", {}, `About ${round(secs * rate)} credits`), ` for ${count(secs, "second")} of ending${talks ? `, plus about ${VOICE} for its voice` : ""}. The whole shot again would be about ${round(whole * rate)}.`); };
    const load = () => { v.src = src(f); v.poster = thumb(f) || ""; };
    v.addEventListener("loadedmetadata", () => { const g = goodTo(f, why); if (g > 0 && g < v.duration) v.currentTime = g; paint(); }); ["timeupdate", "seeked", "pause"].forEach((k) => v.addEventListener(k, paint));
    const nudge = (by) => btn(by < 0 ? "Back half a second" : "On half a second", () => { v.pause(); v.currentTime = Math.max(0, Math.min((v.duration || whole) - 0.05, v.currentTime + by)); }, "small");
    const pickTry = list.length > 1 ? h("label", { class: "stack sm" }, "Which try", h("select", { onchange: (ev) => { f = list[Number(ev.target.value)] || list[0]; load(); } }, list.map((x, k) => h("option", { value: k }, k ? `An earlier try (${k + 1})` : "The newest try")))) : null;
    const d = modal(`Keep the good part of shot ${n}`, h("form", { class: "stack keepsheet", onsubmit: guard(async (ev) => { ev.preventDefault(); v.pause(); const u = until();
      if (u < 2) return toast("Play it and stop right before it goes wrong first."); if (!what.value.trim()) { what.focus(); return toast("Say what happens in the ending."); }
      const blob = await frameNow(v), frame = await sendFile(new File([blob], `Shot ${n} ending start.png`, { type: "image/png" }), { title: `Start of the ending of shot ${n}`, show_id: e.show_id || null, episode_id: e.id, data: { type: "shot" } });
      await api(`doc/${s.id}/cut`, { file: f.id, frame, until: u, secs: Number(secsIn.value) || 0, what: what.value.trim(), lines: say ? Number(say.value) : 0 }); await sync(true); d.close();
      toast(`Shot ${n} keeps its first ${u} seconds. The ending is shot ${n + 1} now.`); $(".panel")?.scrollIntoView({ block: "start", behavior: "smooth" }); }) },
      h("p", { class: "sm muted" }, has ? "This try was thrown out, and the shot has another clip now. Watch it to see what the checker did. You can still use this one in its place." : "The checker threw this clip out, and it is paid for. Watch it. If it is fine, use it. If most of it is right, stop right before it goes wrong and keep that part: only the rest is made again, starting on the very frame you stop at."),
      pickTry, h("div", { class: "stage" }, v), h("div", { class: "row" }, at, nudge(-0.5), nudge(0.5)),
      why ? h("details", { class: "sm" }, h("summary", {}, "What the checker said"), h("p", { class: "sm muted" }, why)) : null,
      field("What happens in the ending", what), say ? field("What the ending still has to say", say) : null, field("Seconds for the ending", secsIn), price,
      h("p", { class: "sm muted" }, "Where the two meet, the ending starts on the same picture, so it reads as one shot. Nothing is spent here: Claude makes the ending when you start it, inside your limit. Or cut the rest off: the shot just ends there, nothing new is made, and you can undo it."),
      h("div", { class: "row" }, h("button", { class: "btn hot" }, "Keep this part, make only the ending"), btn("Keep this part, cut off the rest", guard(async () => { v.pause(); const u = until(), kept = say ? Number(say.value) : 0;
        if (u < 2) return toast("Play it and stop where the good part ends first."); if (v.duration && u > v.duration - 0.3) return toast("That is the whole clip. Stop it where the good part ends, or use all of it.");
        await api(`doc/${s.id}/cut`, { v: "trim", file: f.id, until: u, lines: kept }); await sync(true); d.close();
        toast(`Shot ${n} is the first ${u} seconds of this clip now. Nothing was spent.` + (kept < lines.length ? " The lines after the cut are left out of it." : "")); })), btn(has ? "Use this one instead" : "It is good, use all of it", guard(async () => { v.pause(); await api(`doc/${s.id}/cut`, { v: "whole", file: f.id }); await sync(true); d.close(); toast(`Shot ${n} uses this clip now. Nothing was spent.`); })),
        has ? null : btn(`Make the whole shot again, about ${round(whole * rate)}`, guard(async () => { v.pause(); await api(`doc/${s.id}/cut`, { v: "again" }); await sync(true); d.close(); toast(`Shot ${n} will be made again the next time Claude runs.`); })), btn("Cancel", () => d.close()))), { light: true });
    d.addEventListener("close", () => { v.pause(); v.removeAttribute("src"); v.load(); }); load(); paint();
  }
  /** Every clip the checker threw out, on the episode: a person watches it and says it is fine, keeps its good part, or has the shot made again. It is also how they check the checker. */
  function triesBox(e) {
    const all = shots(e.id), rows = all.map((s) => ({ s, t: triesOf(s) })).filter((x) => x.t.length); if (!rows.length) return null;
    const wait = lookWaits(e).length;
    return h("section", { class: "stack triesec" }, h("div", { class: "row end" }, h("h2", {}, "Tries that were not kept"), h("span", { class: "muted sm" }, wait ? `${count(wait, "shot")} waiting for you` : count(rows.length, "shot"))),
      h("p", { class: "sm muted narrow" }, e.data.autoRetry ? "The checker threw these clips out, and they are paid for. Watch one to see if you agree. Claude makes a thrown out shot again by itself." : "The checker threw these clips out, and they are paid for. Nothing more is spent on a shot until you have looked: use the clip if it is fine, keep its good part and have only the ending made again, or have the whole shot made again."),
      h("div", { class: "clipcards wide" }, rows.map(({ s, t }) => { const n = all.indexOf(s) + 1, why = lastWhy(e, s), has = isClip(s), again = !has && Number(s.data.retryAt) > t[0].created_at;
        return h("div", { class: "clipcard" + (has || again ? "" : " redo") }, h("button", { type: "button", class: "cpic2", "aria-label": `Watch the try at shot ${n}`, onclick: () => keepSheet(e, s, t) }, pic(t[0]) || icon("play"), h("i")),
          h("div", { class: "stack grow" }, h("strong", { class: "sm" }, `Shot ${n}`, h("span", { class: "muted" }, `, ${count(shotSecs(s), "second")}${t.length > 1 ? `, ${t.length} tries` : ""}`)), has ? h("span", { class: "sm muted" }, "This shot has a clip now.") : again ? h("span", { class: "sm muted" }, "You asked for the whole shot again.") : null,
            why && !has ? h("p", { class: "sm clamp3" }, why) : null, h("div", { class: "row" }, btn(has ? "Watch it" : "Watch it and decide", () => keepSheet(e, s, t), has || again ? "small" : "small hot")))); })));
  }
  // ---- a rough cut of what is made so far, and the episode's music ----------------
  const roughs = (e) => files((f) => f.episode_id === e.id && f.data.type === "rough" && isVid(f)).sort((a, b) => b.created_at - a.created_at);
  const roughWords = (e) => "Use my Workhouse connector and my Higgsfield connector. " + engineAsk(e) + " I asked for a rough cut of the clips that are made so far. It is free: spend no credits and make nothing new.";
  /** One tap: writes the ask down and starts Claude on it. It costs nothing, so there is no price to approve. */
  function roughBtn(e, label, cls = "small") {
    const ask = () => api(`doc/${e.id}/rough`, { v: "go" }).then(() => sync(true));
    if (!S.start) return h("a", { class: "btn " + cls, target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(roughWords(e)), onclick: () => { ask().catch(() => {}); } }, label);
    return openJob() ? h("span", { class: "sm muted" }, "Your Claude is busy. Ask for the rough cut when it is done.") : btn(label, guard(async () => { await ask(); await flush(); await startHere(roughWords(e), e.id); }), cls);
  }
  // ---- what the finished video would look like, with the clips made so far ----------
  const polishWords = (e) => "Use my Workhouse connector and my Higgsfield connector. " + engineAsk(e) + " I asked to see the clips that are made so far as a finished video: have a checker go over every clip first, take out what went wrong, write down everything you take out, and join it like the real one. It is free: spend no credits and make nothing new.";
  const polishBtn = (e, label, cls = "small") => btn(label, () => polishSheet(e), cls);
  const cutSecs = (c) => `${Math.round(c.from * 10) / 10} to ${Math.round(c.to * 10) / 10} seconds`;
  const backOf = (e) => (e.data.polishBack || []).filter((c) => { const s = doc(c.shot); return s && s.data.file === c.file; });
  /** Ask for it: what was taken out last time with a tick on each, and a line for anything else. */
  function polishSheet(e) {
    const fin = videos(e).slice(-1)[0], last = fin || roughs(e).find((f) => f.data.polish), cuts = ((last && last.data.cuts) || []).filter((c) => { const s = doc(c.shot); return s && s.data.file === c.file; }), stay = backOf(e), want = new Set(), gone = new Set(), list = shots(e.id), made = list.filter(isClip);
    const note = h("textarea", { rows: 2, maxlength: 1000, "aria-label": "Anything to change", placeholder: "For example: let the ending breathe a little longer" }); note.value = e.data.polishNote || "";
    const body = () => ({ v: "polish", note: note.value.trim(), back: [...stay.filter((c) => !gone.has(c)), ...want].map(({ shot, file, from, to }) => ({ shot, file, from, to })) });
    const label = fin ? "Put it together again, free" : "Make it look finished, free", busy = S.start && openJob();
    const go = busy ? h("span", { class: "sm muted" }, "Your Claude is busy. Ask when it is done.") : !S.start ? h("a", { class: "btn hot", target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(polishWords(e)), onclick: () => { api(`doc/${e.id}/rough`, body()).then(() => sync(true)).catch((x) => toast(x.message || "That did not save.")); d.close(); } }, label)
      : btn(label, guard(async () => { await api(`doc/${e.id}/rough`, body()); await flush(); d.close(); await startHere(polishWords(e), e.id); }), "hot");
    const d = modal(fin ? "Change the cut" : "See it as a finished video", h("div", { class: "stack" },
      h("p", { class: "muted" }, fin ? "The editor puts the video together again with the same clips." : `The ${count(made.length, "clip")} made so far, out of ${list.length} shots. A checker goes over every clip first. The editor takes out what went wrong, evens out the voices and joins it like the real one. It makes nothing new and spends no credits.`),
      fin || e.data.musicFile ? null : h("p", { class: "sm muted" }, "No music is picked for this episode yet, so it will have none."),
      cuts.length ? h("div", { class: "stack" }, h("strong", {}, "Taken out last time"), h("p", { class: "sm muted" }, "Tick anything you want back in."), cuts.map((c) => h("label", { class: "row nowrap cutrow" }, h("input", { type: "checkbox", onchange: (ev) => { ev.target.checked ? want.add(c) : want.delete(c); } }), h("span", {}, `Shot ${list.findIndex((s) => s.id === c.shot) + 1}, ${cutSecs(c)}: ${c.why}`)))) : null,
      stay.length ? h("div", { class: "stack" }, h("strong", {}, "You put these back before"), h("p", { class: "sm muted" }, "Untick one to let the editor take it out again."), stay.map((c) => h("label", { class: "row nowrap cutrow" }, h("input", { type: "checkbox", checked: true, onchange: (ev) => { ev.target.checked ? gone.delete(c) : gone.add(c); } }), h("span", {}, `Shot ${list.findIndex((s) => s.id === c.shot) + 1}, ${cutSecs(c)}`)))) : null,
      h("label", { class: "stack" }, "Anything to change? (optional)", note), h("div", { class: "row" }, go, btn("Cancel", () => d.close()))), { light: true });
  }
  /** Under a cut: what the editor took out, and what is still wrong, each with a way to the clip. */
  function cutsBox(e, f) {
    const cuts = f.data.cuts || [], flags = f.data.flags || []; if (!f.data.polish && !cuts.length && !flags.length) return null;
    const list = shots(e.id), line = (c, text) => { const i = list.findIndex((s) => s.id === c.shot), old = i < 0 || list[i].data.file !== c.file; return h("div", { class: "row nowrap cutrow" }, h("span", { class: "sm grow" }, h("strong", {}, i < 0 ? `Shot ${c.n}` : `Shot ${i + 1}`), text, old ? h("span", { class: "muted" }, " This shot has changed since.") : null), i < 0 ? null : btn("See the clip", () => openShot(c.shot), "small")); };
    return h("div", { class: "stack cutsbox" },
      flags.length ? [h("strong", {}, "Still wrong, and could not be cut out"), h("p", { class: "sm muted" }, "Open the clip and press Needs changes to have it made again. You see the price first."), flags.map((c) => line(c, `${c.at ? ` at ${c.at} seconds` : ""}: ${c.why}`))] : null,
      cuts.length ? h("details", { class: "stack" }, h("summary", {}, `Taken out: ${count(cuts.length, "piece")}, ${Math.round(cuts.reduce((n, c) => n + c.to - c.from, 0) * 10) / 10} seconds in all`), cuts.map((c) => line(c, `, ${cutSecs(c)}: ${c.why}`)), h("div", { class: "row" }, polishBtn(e, "Put something back"))) : h("p", { class: "sm muted" }, "The editor took nothing out."));
  }
  // ---- the scoreboard: how often each step gets it right the first time ------------
  /** Read from the tries that are written down: nothing is typed in. It says which steps are ready to run without a person watching. */
  function scoreBox() {
    const span = VIEW.get("scorespan", "30"), from = span === "all" ? 0 : S.now - Number(span) * 864e5;
    const takes = (S.takes || []).filter((t) => t.created_at >= from && (t.status === "good" || t.status === "bad")).sort((a, b) => a.created_at - b.created_at);
    const things = new Map(); for (const t of takes) things.set(t.shot_id, [...(things.get(t.shot_id) || []), t]);
    const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0), sum = (l) => round(l.reduce((n, t) => n + t.credits, 0));
    const row = (kind) => { const l = [...things.values()].filter((x) => takeKind(x[0]) === kind), first = l.filter((x) => x[0].status === "good").length, done = l.filter((x) => x.some((t) => t.status === "good")), all = l.flat();
      return { kind, n: l.length, first, rate: pct(first, l.length), tries: done.length ? Math.round((done.flat().length / done.length) * 10) / 10 : 0, lost: sum(all.filter((t) => t.status === "bad")), spent: sum(all) }; };
    const rows = ["Places", "New characters", "Start pictures", "Voices", "Clips"].map(row).filter((r) => r.n);
    const verdict = (r) => (r.kind === "Voices" ? ["Not judged", "Nobody in the crew can hear, so only the length is checked. Listen to a few yourself.", ""] : r.n < 8 ? ["Too few to tell", `Needs about ${8 - r.n} more before this means much.`, ""] : r.rate >= 85 ? ["Ready to run by itself", "It gets it right first time almost every time.", "ok"] : r.rate >= 65 ? ["Close", "Most work first time. Keep watching a little longer.", "near"] : ["Needs work", "Too many first tries are thrown out. Keep your eyes on this step.", "warn"]);
    // Clips by length: long shots are where the money goes when one fails.
    const clipTakes = takes.filter((t) => takeKind(t) === "Clips"), lens = [["4 to 8 seconds", 0, 8.5], ["9 to 15 seconds", 8.5, 15.5], ["16 to 30 seconds", 15.5, 999]].map(([label, a, b]) => { const l = clipTakes.filter((t) => t.credits > a && t.credits <= b); return { label, n: l.length, good: l.filter((t) => t.status === "good").length, lost: sum(l.filter((t) => t.status === "bad")) }; }).filter((x) => x.n);
    // The checker against you: clips it threw out that a person used anyway.
    const thrown = clipTakes.filter((t) => t.status === "bad"), over = files((f) => f.data.overruled && Number(f.data.overruledAt) >= from).length, kept = by("shot").filter((s) => Number(s.data.wholeSecs) > 0 && Number(s.data.cutAt) > 0 && doc(s.data.file)?.data.tryOf && doc(s.data.file).created_at >= from).length;
    const spent = sum(takes), lost = sum(takes.filter((t) => t.status === "bad")), clips = rows.find((r) => r.kind === "Clips");
    const say = !takes.length ? "No paid tries in this time, so there is nothing to score yet." : clips ? `${clips.first} of ${count(clips.n, "clip")} passed first try. ${lost} of ${spent} credits went to tries that were thrown out (${pct(lost, spent)}%).` : `${lost} of ${spent} credits went to tries that were thrown out (${pct(lost, spent)}%).`;
    const why = thrown.slice(-4).reverse();
    return h("section", { class: "stack scoresec" }, h("div", { class: "row end" }, h("h2", {}, "How well it is working"), seg("How far back", [["7", "7 days"], ["30", "30 days"], ["all", "All time"]], span, (v) => VIEW.set("scorespan", v))),
      h("p", { class: "lead narrow" }, say),
      rows.length ? h("div", { class: "scorerows" }, rows.map((r) => { const [v, note, cls] = verdict(r); return h("div", { class: "scorerow" }, h("div", { class: "stack grow" }, h("strong", {}, r.kind), h("span", { class: "sm muted" }, `${r.first} of ${r.n} right first time` + (r.tries ? `, ${r.tries} ${r.tries === 1 ? "try" : "tries"} for each one finished` : "") + (r.lost ? `, ${r.lost} credits thrown out` : ""))),
        h("span", { class: "sbar", role: "img", "aria-label": `${r.rate} percent right first time` }, h("i", { css: { width: Math.max(2, r.rate) + "%" } })), h("strong", { class: "srate" }, r.kind === "Voices" ? "" : r.rate + "%"), h("div", { class: "stack sverd" }, h("span", { class: "sstate " + cls }, v), h("span", { class: "sm muted" }, note))); })) : null,
      lens.length > 1 || (lens[0] && lens[0].lost) ? h("div", { class: "box narrow stack" }, h("strong", {}, "Clips by length"), lens.map((x) => h("div", { class: "row" }, h("span", { class: "grow" }, x.label), h("span", { class: "sm" }, `${x.good} of ${x.n} ${x.n === 1 ? "try" : "tries"} kept`), h("span", { class: "sm muted" }, x.lost ? `${x.lost} credits thrown out` : "nothing thrown out"))), h("p", { class: "sm muted" }, "A thrown out clip costs its whole length, so long shots are where a miss hurts most.")) : null,
      thrown.length ? h("div", { class: "box narrow stack" }, h("strong", {}, "The checker and you"), h("p", {}, `The checker threw out ${count(thrown.length, "clip")}.` + (over || kept ? ` You used ${over} of them as they were and kept the good part of ${kept}.` : " You have not used any of them.") + (thrown.length >= 4 && over / thrown.length > 0.25 ? " That is a lot of good clips thrown out, so the checker may be too strict." : "")),
        h("details", { class: "sm" }, h("summary", {}, "Why the last ones were thrown out"), why.map((t) => h("p", { class: "sm" }, h("a", { href: "#episode-" + t.episode_id }, `${t.what}${doc(t.episode_id) ? " in " + title(doc(t.episode_id)) : ""}`), ": ", String(t.why || "").slice(0, 260))))) : null,
      h("p", { class: "sm muted narrow" }, "A step is ready to run by itself when at least 8 came out and 85 in 100 were right first time. Until then, keep the stop in front of it. " + ((S.takes || []).length >= 1000 ? "This counts the newest 1,000 tries." : "")));
  }
  const roughPanel = (e) => { const made = shots(e.id).filter(isClip); if (videos(e).length || made.length < 2) return null; const rc = roughs(e)[0];
    return rc ? btn([icon("play"), rc.data.polish ? "Watch the finished look" : "Watch the rough cut"], () => openFile(rc.id, roughs(e).map((x) => x.id)), "wide") : roughBtn(e, e.data.roughAskAt ? "Start Claude on the rough cut" : "Join it into a rough cut, free", "wide"); };
  /** The rough cut on the episode: watch it, or have the clips that are made joined, for free. */
  function roughRow(e, made) {
    if (videos(e).length || made.length < 2) return null;
    const rc = roughs(e)[0], newer = rc ? made.filter((x) => doc(x.data.file).created_at > rc.created_at).length : 0;
    return h("div", { class: "row roughrow" }, rc ? [btn([icon("play"), rc.data.polish ? "Watch the finished look" : "Watch the rough cut"], () => openFile(rc.id, roughs(e).map((x) => x.id)), "small hot"), h("span", { class: "sm muted" }, title(rc) + (newer ? `. ${count(newer, "clip")} changed since.` : "")), newer || Number(e.data.musicAt) > rc.created_at ? roughBtn(e, "Join it again, free") : null]
      : e.data.roughAskAt ? [h("span", { class: "sm muted" }, "A rough cut is asked for."), roughBtn(e, "Start Claude on it")]
      : [roughBtn(e, "Join these into a rough cut, free"), h("span", { class: "sm muted" }, "One video of what is made so far. No credits.")]);
  }
  const MUSIC_HOW = "Gentle, warm and slow, for a calm kids' cartoon. Soft marimba, ukulele and light bells. No words, no singing, nothing sudden or loud.";
  const musicAskWords = (e, note, secs, n) => `Use my Workhouse connector and my Higgsfield connector. Make background music for my episode "${title(e)}" (episode id ${e.id}). How it should sound: ${note} Length: ${secs} seconds. Takes to choose from: ${n}. It plays quietly under the whole episode, under the voices, so it has no words and no singing, stays steady with no sudden loud parts, and loops cleanly from its end back to its start. Read what look_guide says about music. Use Higgsfield's music model for a music bed without words (use_case music_bed, instrumental). Get the price for all the takes first, tell me the price and how many credits I will have left, and wait for my yes before you make anything. Then save each take with save_music (episode_id, url, title, prompt, model) and tell me they are on the episode to listen to. Change nothing else in the Workhouse.`;
  /** Ask Claude for the episode's music: how it sounds, how long, how many takes. It has its own price, said in the chat first. */
  function musicSheet(e) {
    const note = h("textarea", { rows: 3, maxlength: 1000, "aria-label": "How the music should sound" }); note.value = e.data.musicAsk || MUSIC_HOW;
    let secs = 60, n = 1;
    const go = h("a", { class: "btn hot", target: "_blank", rel: "noopener", href: "https://claude.ai/new", onclick: (ev) => { const a = note.value.trim(); if (!a) { ev.preventDefault(); note.focus(); return toast("Say how the music should sound first."); }
      go.href = "https://claude.ai/new?q=" + encodeURIComponent(musicAskWords(e, a, secs, n)); api(`doc/${e.id}/music`, { v: "ask", note: a, secs, n }).then(() => sync(true)).catch((x) => toast(x.message || "That did not save.")); d.close(); } }, "Have Claude make it");
    const d = modal(`Music for ${title(e)}`, h("div", { class: "stack" },
      h("p", { class: "muted" }, "Claude makes the music in a chat and puts each take on this episode. You listen and pick one. It then goes under the whole cut, always well under the voices."),
      h("label", { class: "stack" }, "How should it sound?", note),
      h("strong", {}, "How long"), seg("How long", [["30", "30 seconds"], ["60", "1 minute"], ["120", "2 minutes"]], "60", (v) => { secs = Number(v); }),
      h("p", { class: "sm muted" }, "One piece loops under the whole episode, so it does not have to be as long as the episode."),
      h("strong", {}, "How many to choose from"), seg("How many takes", [["1", "One"], ["2", "Two"]], "1", (v) => { n = Number(v); }),
      h("p", { class: "sm muted" }, "A minute of music cost about 9 credits on December 30, 2026. Claude tells you the real price first and waits for your yes."),
      h("div", { class: "row" }, go, btn("Cancel", () => d.close()))), { light: true });
  }
  /** The music of an episode, on the episode: what is picked, takes to listen to, and the ways to get one. */
  function musicBox(e) {
    if (!shots(e.id).length) return null;
    const f = doc(e.data.musicFile), has = f && isAud(f), asked = e.data.musicAsk, kit = { episode_id: e.id, show_id: e.show_id || "" };
    const tries = asked ? files((x) => x.episode_id === e.id && x.data.musicTry && isAud(x) && x.id !== e.data.musicFile && x.created_at >= (Number(e.data.musicAskAt) || 0)).reverse() : [];
    const use = (id, say) => guard(async () => { await api(`doc/${e.id}/music`, { v: "use", file: id }); await sync(true); toast(say || "That is this episode's music now. It goes under the next cut."); });
    const own = () => { const all = files((x) => isAud(x) && !x.data.voiceTry && !x.data.character && (x.episode_id === e.id || x.data.musicTry || /music|song|theme/i.test(title(x))));
      const d = modal("Pick the music", [h("p", { class: "muted" }, "A sound file with no talking in it. It plays quietly under the whole cut."), h("div", { class: "row" }, btn([icon("file"), "Upload new"], () => { d.close(); chooseFiles({ ...kit, type: "audio", then: async (id) => { await api(`doc/${e.id}/music`, { v: "use", file: id }); await sync(true); } }); }, "hot")),
        all.map((x) => h("div", { class: "row voicerow" }, h("div", { class: "grow stack" }, h("strong", {}, title(x)), h("audio", { controls: true, preload: "none", src: src(x) })), btn("Use this", guard(async () => { await api(`doc/${e.id}/music`, { v: "use", file: x.id }); d.close(); await sync(true); }), "small hot")))], { cls: "wide" }); };
    const waiting = asked ? h("div", { class: "lookbox voicebox" }, h("strong", {}, tries.length ? `${count(tries.length, "new piece")} of music to listen to` : "Claude was asked for music"), h("p", { class: "sm muted" }, `Asked for: ${asked}`),
      tries.map((x, i) => h("div", { class: "row voicerow" }, h("div", { class: "grow stack" }, h("span", { class: "sm" }, `Take ${i + 1}`), h("audio", { controls: true, preload: "none", src: src(x) })), btn("Use this music", use(x.id), "small hot"))),
      h("div", { class: "row" }, tries.length ? btn("Try again", () => musicSheet(e), "small") : h("a", { class: "btn small", target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(musicAskWords(e, asked, Number(e.data.musicAskSecs) || 60, Number(e.data.musicAskN) || 1)) }, "Open the chat again"),
        btn(tries.length ? (has ? "Keep the one it has" : "None of these") : "Never mind", guard(async () => { await api(`doc/${e.id}/music`, { v: "" }); await sync(true); }), "small"))) : null;
    return h("section", { class: "stack musicsec" }, h("div", { class: "row end" }, h("h2", {}, "Music"), h("span", { class: "muted sm" }, has ? "Picked" : asked ? "Asked for" : "None yet")),
      has ? [h("audio", { controls: true, preload: "none", src: src(f) }), h("p", { class: "sm muted narrow" }, `${title(f)}. It goes under the whole cut, always well under the voices.` + (videos(e).length && cutBehind(e) ? " The cut was joined before this was picked, so Claude can join it again." : ""))]
        : h("p", { class: "sm muted narrow" }, "No music yet. The clips are made without music on purpose, so one piece can go under the whole cut. Until one is picked, the cut has none."),
      waiting,
      h("div", { class: "row" }, asked ? null : btn(has ? "Make a new one with Claude" : "Have Claude make the music", () => musicSheet(e), has ? "small" : "small hot"), btn(has ? "Change" : "Use a file of my own", own, "small"), has ? btn("Take it off", guard(async () => { await api(`doc/${e.id}/music`, { v: "none" }); await sync(true); }), "small") : null));
  }
  /** Every shot that has its clip, in story order, right on the episode: watch one, say it looks good, or ask for a change on that exact clip. */
  function clipsBox(e) {
    const all = shots(e.id), made = all.filter(isClip); if (!made.length) return null;
    const asked = made.filter(redo).length, okd = made.filter(isOk).length;
    return h("section", { class: "stack clipsec" }, h("div", { class: "row end" }, h("h2", {}, "Clips made"), h("span", { class: "muted sm" }, `${made.length} of ${count(all.length, "shot")}` + (asked ? `, ${asked} with changes asked` : okd ? `, ${okd} approved` : ""))),
      h("p", { class: "sm muted narrow" }, "Every shot that has its clip, in story order. Tap one to watch it. Looks good and Needs changes are about that exact clip."), roughRow(e, made), clipCards(e, made, true));
  }
  /** A section of the episode page that folds down to its heading. The choice is kept on this device, for every episode. */
  function foldable(sec, key) {
    if (!sec) return null;
    let head = sec.firstElementChild; if (!head) return sec;
    if (head.tagName === "H2") { const row2 = h("div", { class: "row end" }); sec.insertBefore(row2, head); row2.append(head); head = row2; }
    const name2 = head.querySelector("h2")?.textContent || "this part", k = "fold-" + key;
    const b = h("button", { type: "button", class: "btn small foldbtn", onclick: () => { const shut = !sec.classList.contains("folded"); ls.set(k, shut ? "1" : ""); paint(shut); } });
    const paint = (shut) => { sec.classList.toggle("folded", shut); b.setAttribute("aria-expanded", String(!shut)); b.setAttribute("aria-label", `${shut ? "Show" : "Hide"} ${name2}`); b.replaceChildren(icon("caret"), h("span", { class: "foldword" }, shut ? "Show" : "Hide")); };
    head.classList.add("foldhead"); head.append(b); paint(ls.get(k) === "1"); return sec;
  }
  function episodePage(e, tab) {
    const note = h("span", { class: "saved" }), list = shots(e.id), fs = files((f) => f.episode_id === e.id), finals = videos(e), kit = { episode_id: e.id, show_id: e.show_id || "" }, base = "episode-" + e.id, fin = e.data.stage === "Done";
    const open = comments(e.id).filter((c) => !c.done).length, tasks = by("task").filter((t) => t.episode_id === e.id).sort((a, b) => Number(!!a.data.done) - Number(!!b.data.done));
    const tools = [["script", "Script"], ["shots", "Storyboard", list.length], ...(tab === "wire" && e.data.wire ? [["wire", "Old rough cartoon"]] : []), ["files", "Files", fs.length]];
    // The tools for changing things by hand each get a page of their own, one tap from the episode.
    if (tools.some((x) => x[0] === tab)) {
      const side = () => [sect("Notes", null, talk(e.id)), sect("To-dos", null, h("div", {}, taskAdd(kit), tasks.map(taskRow)))];
      const rail = () => { const v = VIEW.get("rail", "pics"); return [seg("Beside the board", [["pics", "Pictures"], ["talk", open ? `Notes ${open}` : "Notes"]], v, (x) => VIEW.set("rail", x)), v === "talk" ? side() : picTray(e, kit)]; };
      const body = {
        script: () => scriptPage(e, note),
        shots: () => storyboard(e, list, kit),
        wire: () => wirePage(e, note),
        files: () => [h("div", { class: "row end" }, h("p", { class: "muted" }, "Drawings, stills and clips for this episode."), h("div", { class: "row" }, btn([icon("draw"), "Draw"], () => sketch(kit)), btn([icon("up"), "Upload"], () => upload(kit), "hot"))), grid(fs, none("file", "Nothing here yet. You can drop files anywhere on this page."))],
      }[tab]();
      const top = h("div", { class: "top" }, h("div", { class: "row end" }, crumb(base, title(e)), note), tabs(base, tools, tab));
      return [top, tab === "shots" ? boardDrag(h("div", { class: isWide() ? "withside" : "" }, h("div", { class: "stack gap" }, body), isWide() && h("aside", { class: "rail", "data-ykeep": "rail" }, rail())), e) : h("div", { class: "stack gap" }, body)];
    }
    const more = (ev) => menu(ev, [["send", "Send this to someone", () => tell(doc(e.id) || e)], ["up", "Add files", () => upload(kit)], ["copy", "Copy it all for Claude", copy(() => brief(doc(e.id) || e))],
      ["file", "Change the cover", () => chooseFile("Pick a cover", async (id) => { await api("doc/" + e.id, { set: { cover: id } }); await sync(true); }, { ...kit, type: "concept" })],
      ["clock", e.data.date ? `Out ${dateText(e.data.date)}` : "Set the kind, show or release date", () => detailsBox(e)], ["prompt", "Which tool makes the clips", () => toolBox(e)], ["clock", minsOf(e) ? `Length: about ${minsOf(e)} min` : "Pick a length", () => lengthSheet(e)],
      e.data.wire ? ["play", "Old rough cartoon", () => go(base + "/wire")] : null,
      ["clock", e.data.autoRetry ? "Thrown out clips: wait for me to look" : "Thrown out clips: make them again without asking", () => setField(e, "autoRetry", !e.data.autoRetry)],
      ["play", e.data.noRough ? "When a part is in: join a rough cut by itself" : "When a part is in: do not join a rough cut", () => setField(e, "noRough", !e.data.noRough)],
      [fin ? "back" : "star", fin ? "Not finished after all" : "Mark it finished", () => setField(e, "stage", fin ? "Edit" : "Done")], ["trash", "Move to trash", trashIt(e, () => go(showHash(e.show_id, "episodes"))), "bad"]]);
    const stage = finals.length ? finals.map(playerFor)
      : roughs(e).length ? [roughStage(e), list.length ? boardStage(e, list) : null]
      : list.length ? boardStage(e, list)
      : h("div", { class: "stack" }, h("h2", {}, "What happens"), quiet(e, "pitch", note, { class: "quiet sheet", placeholder: "Tell it like you'd tell a friend. A few lines is plenty.", "aria-label": "What happens in this episode" }, true));
    const scenes = scenesOf(e.id).filter((s) => s.head).length, secs = list.reduce((n, s) => n + shotSecs(s), 0);
    const row = (tabName, t, sub) => h("a", { class: "rowlink", href: `#${base}/${tabName}` }, h("strong", { class: "grow" }, t), h("span", { class: "muted" }, sub), icon("next"));
    return [h("div", { class: "top" }, crumb(showHash(e.show_id, "episodes"), "Episodes"), h("div", { class: "row nowrap" }, h("div", { class: "grow" }, quiet(e, "title", note, { class: "quiet h1", "aria-label": "Episode title" })), note, ibtn("more", "More", more)), sixPills(e)),
      h("div", { class: "epmain" }, h("div", { class: "stack stagebox" }, stage), panel(e)), previewNeed(e), foldable(triesBox(e), "tries"), foldable(storyBox(e), "story"), foldable(castBox(e), "cast"), foldable(clipsBox(e), "clips"), foldable(musicBox(e), "music"), foldable(previewBox(e), "previews"), foldable(sectionsBox(e), "parts"),
      h("div", { class: "rows" }, row("script", "Script", scriptOf(e) ? (scenes ? count(scenes, "scene") : "Written") : "Not written yet"), row("shots", "Storyboard", list.length ? `${count(list.length, "shot")}, ${clock(secs)}` : "No shots yet"),
        fs.length ? row("files", "Files", count(fs.length, "file")) : null),
      foldable(h("section", { class: "stack epnotes" }, h("div", { class: "row end" }, h("h2", {}, "Notes"), others().length ? h("button", { type: "button", class: "link", onclick: () => tell(doc(e.id) || e) }, others().length > 1 ? "Send it to someone" : `Send it to ${others()[0].name}`) : null),
        h("p", { class: "sm muted" }, "One place for notes and changes on this episode. Everyone sees it, and so does Claude."), talk(e.id, null, "What should change?"), h("div", { class: "todos" }, tasks.map(taskRow), taskAdd(kit))), "notes")];
  }
  /** Approve or ask for changes. One answer per person, on each version. */
  function verdict(f, player, then = () => {}) {
    const yes = f.data.yes || [], no = f.data.no || [], me = S.me.email, all = S.members.map((m) => m.email), wait = all.filter((e) => !yes.includes(e) && !no.includes(e)), said = (l) => l.map((e) => (e === me ? "you" : name(e))).join(" and ");
    const set = guard(async (body) => { await api(`doc/${f.id}/verdict`, body); await sync(true); then(); });
    const ask = () => { const at = player && player.currentTime > 0 ? player.currentTime : null, t = h("textarea", { rows: 3, maxlength: 5000, "aria-label": "What should change?", placeholder: "What should change?" }), pin = at != null && h("input", { type: "checkbox" }); player?.pause();
      const d = modal("What should change?", h("form", { class: "stack", onsubmit: guard(async (e) => { e.preventDefault(); if (!t.value.trim()) return toast("Say what should change."); await set({ v: "no", why: t.value, timecode: pin && pin.checked ? at : null }); d.close(); toast("Sent. It is on the list of changes to make."); }) }, t, pin && h("label", { class: "row nowrap" }, pin, h("span", {}, `This is about ${clock(at)} in the video`)), h("button", { class: "btn hot" }, "Ask for changes")), { light: true }); t.focus(); };
    const done = !no.length && !wait.length;
    return h("div", { class: "verdict" + (done ? " done" : no.length ? " redo" : "") }, h("div", { class: "row" }, h("button", { type: "button", class: "btn small", "aria-pressed": String(yes.includes(me)), onclick: () => set({ v: yes.includes(me) ? "" : "yes" }) }, yes.includes(me) ? "Approved" : "Approve"), h("button", { type: "button", class: "btn small", "aria-pressed": String(no.includes(me)), onclick: () => (no.includes(me) ? set({ v: "" }) : ask()) }, "Needs changes")),
      h("p", { class: "sm" }, done ? "Approved by everyone" : [no.length && `Changes asked by ${said(no)}`, yes.length && `Approved by ${said(yes)}`, wait.length && (yes.length || no.length) && `Waiting on ${said(wait)}`].filter(Boolean).join(". ") || "Not approved yet"));
  }
  /** The newest rough cut, first thing on the episode until there is a finished video. The storyboard stays right under it. */
  function roughStage(e) {
    const all = roughs(e), rc = all[0], made = shots(e.id).filter(isClip), newer = made.filter((x) => (doc(x.data.file) || {}).created_at > rc.created_at).length, stale = newer || Number(e.data.musicAt) > rc.created_at;
    const video = h("video", { src: src(rc), controls: true, playsinline: true, preload: "metadata", poster: thumb(rc) });
    return h("figure", { class: "player roughstage" }, video, h("figcaption", { class: "stack" },
      h("div", { class: "row end" }, h("strong", { class: "grow" }, rc.data.polish ? "Finished look" : "Rough cut"), h("div", { class: "row" }, btn([icon("chat"), comments(rc.id).length ? `Comments ${comments(rc.id).length}` : "Comment on it"], () => openFile(rc.id, all.map((x) => x.id)), "small"), stale && !rc.data.polish ? roughBtn(e, "Join it again, free") : null)),
      h("p", { class: "sm muted" }, rc.data.polish ? `What the finished video would look like with the clips it has so far. Added ${ago(rc.created_at)}.` : `The clips that are made so far, joined in story order. Added ${ago(rc.created_at)}.`, newer ? ` ${count(newer, "clip")} changed since.` : "", !newer && stale ? " The music changed since." : "", all.length > 1 ? ` ${count(all.length - 1, "older cut")} in Files.` : "", " Not the finished video."),
      cutsBox(e, rc),
      e.data.polishAskAt ? h("div", { class: "row" }, h("span", { class: "sm muted" }, "You asked to see it as a finished video."), openJob() ? null : polishBtn(e, "Start Claude on it")) : rc.data.polish && !stale ? null : h("div", { class: "row" }, polishBtn(e, rc.data.polish ? "Make it look finished again, free" : "Make it look finished, free", "hot"))));
  }
  /** What you watch before the clips exist: the storyboard played in order, with its pictures (previews count), its lines and its timing. */
  function boardStage(e, list) {
    const withPic = list.filter((s) => doc(s.data.file) || doc(s.data.preview)), first = withPic[0], f = first && (doc(first.data.file) || doc(first.data.preview)), secs = list.reduce((n, s) => n + shotSecs(s), 0);
    const poster = h("button", { type: "button", class: "boardstage" + (e.data.shape === "tall" ? " tallf" : ""), "aria-label": "Play the storyboard", onclick: () => playThrough(e) }, f ? still(f) : null, h("span", { class: "btn hot big" }, icon("play"), "Play the storyboard"));
    return [poster, h("p", { class: "sm muted" }, `The storyboard, played in order with its lines and its timing: ${count(list.length, "shot")}, ${clock(secs)}. `, withPic.length === list.length ? "Every shot has a picture." : withPic.length ? `${withPic.length} of ${list.length} shots have a picture so far.` : "No pictures yet, so it plays as cards. ", withPic.length < list.length ? previewBtn(e, "Make preview pictures, free", "small") : null)];
  }
  // ---- wireframes: plain text the Workhouse plays as a rough cartoon. No longer a step: old ones still open from the episode's menu. --------
  let kit0 = null; const wires = new Map(); // the player of each episode, kept so a refresh does not stop it
  function wirePage(e, note) {
    const text = e.data.wire || "";
    let w = wires.get(e.id);
    if (!w) {
      const frame = h("iframe", { sandbox: "allow-scripts", title: "Wireframe", class: "wire", allow: "autoplay" }), msg = h("p", { class: "sm" });
      w = { frame, msg, sent: null, ready: false, send(t) { if (!w.ready || w.sent === t) return; w.sent = t; frame.contentWindow.postMessage({ script: t }, "*"); } };
      wires.clear(); wires.set(e.id, w);
    }
    w.want = text;
    const box = quiet(e, "wire", note, { placeholder: "The wireframe text goes here", "aria-label": "Wireframe text", class: "wiretext" }, true);
    const edit = h("details", { class: "stack", open: w.open || !text }, h("summary", {}, "The text behind it"), h("div", { class: "stack" }, h("p", { class: "sm muted" }, "Change it and press Play it. Your Claude can write this for you (People and settings, Connect your Claude)."), box, h("div", { class: "row" }, btn("Play it", guard(async () => { await flush(); w.sent = null; w.want = box.value; w.open = true; if (!w.frame.isConnected) { await sync(true); draw(); } else w.send(box.value); }), "hot"), btn([icon("clock"), "Older versions"], older(e, "wire", () => box)), btn([icon("file"), "How to write one"], guard(async () => { modal("How to write a wireframe", h("pre", { class: "guide" }, await wireFile("guide.md")), { cls: "wide" }); })))));
    edit.ontoggle = () => { w.open = edit.open; };
    const stage = h("div", { class: "stack wirebox" }, text ? w.frame : none("episode", "No wireframe yet. It is a rough cartoon to test the story: simple drawings, computer voices and sounds."), w.msg);
    // An iframe starts over whenever it is moved, so put the script back in each time it wakes up.
    if (text) loadWire(w).catch((x) => { w.msg.textContent = x.message; });
    return [stage, edit];
  }
  const wirePlaying = () => [...wires.values()].some((w) => w.play && w.frame.isConnected);
  const wireFile = async (n) => { const r = await fetch("/api/work/kit/" + n); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "Could not load the wireframe player."); return r.text(); };
  async function loadWire(w) {
    kit0 ||= Promise.all([wireFile("frame.html"), wireFile("kit.js")]).then(([f, k]) => `${f}<script>${k.replace(/<\/script/gi, "<\\/script")}<\/script>`).catch((x) => { kit0 = null; throw x; });
    const page = await kit0; if (!w.frame.srcdoc) w.frame.srcdoc = page;
  }
  addEventListener("message", (m) => { for (const [id, w] of wires) if (m.source === w.frame.contentWindow && m.data?.wire) { if ("play" in m.data) { w.play = m.data.play; if (!w.play && stale && !typing()) draw(); } else if (m.data.ready) { w.play = false; w.ready = true; w.sent = null; w.send(w.want); } else if (!m.data.bad) w.msg.textContent = "";
      // It cannot play until the text is right, so offer the way to get it fixed.
      else w.msg.replaceChildren("Something in the text needs fixing. " + m.data.bad + " ", startBtn("Have Claude fix it", `The rough cartoon of the episode with id ${id} does not play. The player says: ${String(m.data.bad).slice(0, 400)} Read wireframe_guide, get the text with get_episode, fix that and any other word the guide does not list, change nothing else, and save it with save_wireframe.`, id, "small")); } });
  const watching = new Map(); // which version is showing, by its newest version
  /** A finished video with a switch for its versions. */
  function playerFor(f) {
    const st = stackOf(f), on = st.list.find((x) => x.id === watching.get(f.id)) || f, fig = h("figure", { class: "player" });
    const swap = (id) => { watching.set(f.id, id); fig.replaceWith(playerFor(f)); };
    const video = h("video", { src: src(on), controls: true, playsinline: true, preload: "metadata", poster: thumb(on) });
    fig.append(video, h("figcaption", { class: "stack" }, h("div", { class: "row end" }, h("strong", { class: "grow" }, title(on)), h("div", { class: "row" }, heart(on), btn([icon("send"), "Send"], () => tell(on), "small"), btn([icon("chat"), comments(on.id).length ? `Comments ${comments(on.id).length}` : "Comment on it"], () => openFile(on.id), "small"), btn([icon("plus"), "New version"], () => newVersion(on, () => watching.delete(f.id)), "small"))),
      st.list.length > 1 && h("div", { class: "row" }, seg("Version", st.list.map((x) => [x.id, `v${st.no(x)}`]).reverse(), on.id, swap), h("span", { class: "sm muted" }, on === st.last ? `Newest, added ${ago(on.created_at)}` : `Older version, added ${ago(on.created_at)}`)), on.episode_id && doc(on.episode_id) ? cutsBox(doc(on.episode_id), on) : null, verdict(on, video)));
    return fig;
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
    const real = doc(s.data.file), f = real || doc(s.data.preview), n = comments(s.id).length;
    return h("button", { type: "button", class: "frame", "data-shot": s.id, onclick: () => openShot(s.id, ids) },
      h("span", { class: "pic" }, still(f) || h("span", { class: "todo" }, icon("file"), "Needs a picture"), !real && f ? h("u", { class: "pretag" }, "Preview") : null, i != null && h("b", {}, String(i + 1)), f && isVid(f) && h("i"), h("em", {}, `${s.data.secs || 0}s`)), h("span", { class: "what" }, s.data.what || "Describe this shot"), capOf(s) && h("q", {}, capOf(s)), h("span", { class: "sm muted meta" }, h("span", { class: "dot2 " + (DOT[s.data.status] || "") }, makerOf(s) ? `${makerOf(s) === S.me.email ? "You are" : name(makerOf(s)) + " is"} making it` : s.data.status || "To do"), n ? h("span", {}, icon("chat"), n) : null));
  }
  /** The pictures you can drag onto the board. */
  function picTray(e, kit, strip) {
    const used = new Set(shots(e.id).map((s) => s.data.file)), key = "pt", box = h("div", { class: strip ? "strip2" : "tray2", "data-keep": strip ? "strip" : null });
    const all = files((f) => thumb(f) && !isFinal(f) && !f.data.rejected), fk = "ptfrom-" + e.id, from = () => drafts.get(fk) || "here";
    const eps = by("episode").filter((x) => x.id !== e.id && all.some((f) => f.episode_id === x.id)).sort((a, b) => (a.show_id === e.show_id ? 0 : 1) - (b.show_id === e.show_id ? 0 : 1) || title(a).localeCompare(title(b)));
    const inScope = (f) => { const v = from(); return v === "all" ? true : v === "cast" ? !!doc(f.data.character) && (!e.show_id || f.show_id === e.show_id) : f.episode_id === (v === "here" ? e.id : v); };
    const paint = () => { const q = (drafts.get(key) || "").toLowerCase(), l = all.filter(inScope).filter((f) => !q || [title(f), f.data.prompt, doc(f.data.character) && title(doc(f.data.character))].join(" ").toLowerCase().includes(q)).sort((a, b) => b.created_at - a.created_at).slice(0, 80); box.replaceChildren(...(l.length ? l.map((f) => h("button", { type: "button", class: "drag" + (used.has(f.id) ? " used" : ""), "data-pic": f.id, title: title(f), onclick: () => openFile(f.id, l.map((x) => x.id)) }, h("span", { class: "pic" }, still(f), used.has(f.id) && h("u", {}, "Used"), isVid(f) && h("i")), !strip && h("span", { class: "sm" }, title(f)))) : [h("p", { class: "muted sm" }, q ? "Nothing matches here." : from() === "here" ? "No pictures in this episode yet. Add one, or pick another episode above to use its pictures." : "No pictures there.")])); };
    paint();
    if (strip) return box;
    const q = h("input", { type: "search", placeholder: "Search pictures", "aria-label": "Search pictures", value: drafts.get(key) || "", oninput: () => { drafts.set(key, q.value); paint(); } });
    const pickFrom = h("select", { "aria-label": "Pictures from", onchange: () => { drafts.set(fk, pickFrom.value); paint(); } }, h("option", { value: "here" }, "This episode"), h("option", { value: "cast" }, "The characters"), eps.length ? h("optgroup", { label: "Another episode" }, eps.map((x) => h("option", { value: x.id }, title(x)))) : null, h("option", { value: "all" }, "Everything"));
    pickFrom.value = from(); if (pickFrom.value !== from()) { drafts.set(fk, "here"); pickFrom.value = "here"; paint(); }
    return h("div", { class: "stack" }, h("p", { class: "sm muted" }, "Drag one onto a frame, or between two frames to make a new shot."), h("div", { class: "row" }, btn([icon("plus"), "Add"], () => upload(kit), "small hot"), btn([icon("draw"), "Draw"], () => sketch(kit), "small")), h("label", { class: "stack sm" }, "Pictures from", pickFrom), q, box);
  }
  function storyboard(e, list, kit) {
    const newShot = guard(async () => { const id = await makeShot(e, null); openShot(id); }), parked = aside(e.id), tall = e.data.shape === "tall", big = VIEW.get("board", "small") === "big", ids = list.map((s) => s.id), off = parked.map((s) => s.id);
    const secs = list.reduce((n, s) => n + (Number(s.data.secs) || 0), 0), bare = list.filter((s) => !doc(s.data.file)).length, shelf = !isWide() && VIEW.get("shelf", "") === "on";
    const back = h("button", { type: "button", class: "btn small", disabled: !undo.length, onclick: guard(async () => { const f = undo.pop(); if (f) await f(); }) }, icon("undo"), isWide() ? "Undo" : ""); back.setAttribute("aria-label", "Undo the last move");
    const root = h("div", { class: "stack gap boardroot" },
      h("div", { class: "stack" }, h("div", { class: "row end" }, h("div", { class: "row" }, btn([icon("play"), "Play it through"], () => playThrough(e), "hot", { disabled: !list.length }), back, !isWide() && btn([icon("file"), "Pictures"], () => VIEW.set("shelf", shelf ? "" : "on"), shelf ? "on" : "", { "aria-pressed": String(shelf) })),
        h("div", { class: "row" }, seg("Shape", [["wide", "Wide"], ["tall", "Tall"]], tall ? "tall" : "wide", (v) => setField(e, "shape", v)), isWide() && seg("Size", [["small", "Small"], ["big", "Big"]], big ? "big" : "small", (v) => VIEW.set("board", v)), ibtn("more", "Storyboard options", (ev) => menu(ev, [["copy", "Copy all prompts", copy(() => list.map((s, i) => `Shot ${i + 1}\n${s.data.prompt || "(no prompt yet)"}`).join("\n\n"))], ["plus", "Add an empty shot", newShot]])))),
        previewCall(e, list),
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
    const say = (s) => { hush(); if (!aloud || !capOf(s)) return; try { speechSynthesis.speak(new SpeechSynthesisUtterance(capOf(s))); } catch { /* no voices here */ } };
    const show = (n) => {
      i = Math.max(0, Math.min(list.length - 1, n)); t = 0; const s = list[i], f = doc(s.data.file) || doc(s.data.preview), small = f && thumb(f);
      screen.querySelectorAll("video").forEach((v) => v.pause());
      if (f && isVid(f)) { const v = h("video", { src: src(f) + fromAt(s), poster: small, playsinline: true }); screen.replaceChildren(v); v.volume = aloud ? 0.25 : 1; if (going) v.play().catch(() => { v.muted = true; v.play().catch(() => {}); }); }
      else screen.replaceChildren(f ? h("img", { src: src(f), alt: "", css: small ? { "background-image": `url("${small}")` } : {} }) : h("div", { class: "card2" }, h("strong", {}, `Shot ${i + 1}`), h("p", {}, s.data.what || "Nothing here yet")));
      cap.textContent = capOf(s); cap.hidden = !capOf(s); const nx = doc(list[i + 1]?.data.file); if (nx && isImg(nx)) new Image().src = src(nx); say(s); paint();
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
      // A shot that only has its free preview so far shows that picture, the same one the storyboard shows.
      const real = doc(s.data.file), f = real || doc(s.data.preview), note = h("span", { class: "saved" }), order = shots(s.episode_id), i = order.findIndex((x) => x.id === s.id), kit = { episode_id: s.episode_id, show_id: s.show_id || "", type: "shot" };
      const swap = () => chooseFile("Picture or clip for this shot", async (fid) => { await api("doc/" + s.id, { set: { file: fid } }); await sync(true); again(); }, kit);
      const p = auto(s, "prompt", h("textarea", { class: "tall", "aria-label": "Prompt", value: s.data.prompt || "", rows: 4 }), note);
      return [h("div", { class: "head" }, h("div", { class: "row nowrap" }, nav.prev(), h("h2", {}, i < 0 ? "Set aside" : `Shot ${i + 1}`), i >= 0 && h("span", { class: "muted sm" }, `of ${order.length}`), nav.next()), h("div", { class: "row nowrap" }, note, ibtn("more", "More", (ev) => menu(ev, [i > 0 && ["back", "Move earlier", guard(async () => { await placeShot(s.episode_id, s.id, i - 1); again(); })], i >= 0 && i < order.length - 1 && ["next", "Move later", guard(async () => { await placeShot(s.episode_id, s.id, i + 1); again(); })], i >= 0 ? ["down", "Set aside", guard(async () => { await change([[s.id, { aside: true }]]); nav.dlg.close(); })] : ["plus", "Put back on the board", guard(async () => { await putShot(s.episode_id, s.id, null); again(); })], ["trash", "Remove shot", trashIt(s, () => nav.dlg.close()), "bad"]])), nav.close())),
        h("div", { class: "two even" }, h("div", { class: "stack" }, h("div", { class: "stage" }, f ? (isVid(f) ? h("video", { src: src(f), poster: thumb(f), controls: true, playsinline: true, preload: "metadata" }) : h("button", { type: "button", class: "plain", "aria-label": "Open the picture full size", onclick: () => openFile(f.id) }, isImg(f) ? h("img", { src: src(f), alt: title(f), css: thumb(f) ? { "background-image": `url("${thumb(f)}")`, "background-size": "cover" } : {} }) : pic(f, { loading: null }) || title(f))) : h("button", { type: "button", class: "plain todo", onclick: swap }, icon("file"), "Add a picture or clip")), real && isVid(real) && doc(s.episode_id) ? clipAnswer(doc(s.episode_id), s, again) : null, f && !real ? h("p", { class: "sm muted" }, h("u", { class: "pretag inline" }, "Preview"), " A free preview. It becomes the start picture when one of you says it looks right on the episode page.") : null, f && h("div", {}, btn(real ? "Swap it" : "Use another picture or clip", swap, "small")), seg("Status", Object.keys(DOT).map((x) => [x, x]), s.data.status || "To do", guard(async (v) => { s.data.status = v; await api("doc/" + s.id, { set: { status: v } }); })), ),
          h("div", { class: "stack fields" }, f && isVid(f) ? null : h("div", { class: "row" }, claimBtn(s, again)), field("What we see", auto(s, "what", h("textarea", { value: s.data.what || "", rows: 2 }), note)), shotLine(s, note, again), h("div", { class: "stack" }, h("div", { class: "row end" }, h("strong", {}, "Prompt"), btn([icon("copy"), "Copy"], copy(() => p.value), "small")), p), h("div", { css: { width: "120px" } }, field("Seconds", auto(s, "secs", h("input", { type: "number", min: 0, max: 600, inputmode: "numeric", value: s.data.secs ?? "" }), note)))), h("div", { class: "stack" }, h("h3", {}, "Talk"), talk(s.id)))];
    });
  }

  // ---- a character ------------------------------------------------------------
  const charPic = (c, props) => pic(doc(c.data.cover) || files((f) => f.data.character === c.id && (isImg(f) || f.data.thumb))[0], props);
  /** The approved voice sample: every line of theirs is made from it, so they always sound the same. */
  function pickVoice(c, kit) {
    const all = files((f) => isAud(f)), mine = all.filter((f) => f.data.character === c.id || isNamed(c, String(title(f)).replace(/\s*voice sample.*$/i, ""))), rest = all.filter((f) => !mine.includes(f) && (!c.show_id || f.show_id === c.show_id));
    const use = (id) => guard(async () => { await api("doc/" + c.id, { set: { voiceFile: id } }); d.close(); await sync(true); });
    const row = (f) => h("div", { class: "row voicerow" }, h("div", { class: "grow stack" }, h("strong", {}, title(f)), h("audio", { controls: true, preload: "none", src: src(f) })), btn("Use this", use(f.id), "small hot"));
    const d = modal("Pick a voice sample", [h("p", { class: "muted" }, "A clean recording of just this character talking, 2 to 30 seconds, no music."), h("div", { class: "row" }, btn([icon("file"), "Upload new"], () => { d.close(); chooseFiles({ ...kit, type: "audio", then: async (id) => { await api("doc/" + c.id, { set: { voiceFile: id } }); await sync(true); } }); }, "hot")), mine.length ? [h("h3", {}, "Looks like theirs"), mine.map(row)] : null, rest.length ? [h("h3", {}, "Other sounds in this show"), rest.map(row)] : null, !all.length && h("p", { class: "muted" }, "No sounds in the Workhouse yet.")], { cls: "wide" });
  }
  const voiceAskWords = (c) => `Use my Workhouse connector and my Higgsfield connector. Make a voice for my character "${title(c)}" (character id ${c.id}). Read get_character for that id: it has how they should sound, the line to say and how many takes I want. Read the Voices part of look_guide, and the voices page in good_to_know if there is one, and make it the way we make our other voices. Each take is one sound file of only this character talking, no music and no background sound. Get the price for all the takes first, tell me the price and how many credits I will have left, and wait for my yes before you make anything. Then save each take with save_character (character_id, new_voice, voice_words, prompt, model) and tell me they are on the character's page to listen to. Change nothing else in the Workhouse.`;
  /** Ask Claude for a voice: how they sound, a line to say, how many takes. The takes wait on the page until someone has listened and picked one. */
  function voiceSheet(c) {
    const note = h("textarea", { rows: 3, maxlength: 1000, placeholder: "Such as: a real, natural seven year old girl, a little husky, funny and matter of fact, warm underneath", "aria-label": `How ${title(c)} should sound` }); note.value = c.data.voiceAsk || c.data.voice || "";
    const say = h("textarea", { rows: 3, maxlength: 600, "aria-label": "A line for them to say" }); say.value = c.data.voiceAskLine || "Hi! It's me. I'm so happy you're here today. Do you want to see something funny? Watch this. One, two, three!";
    let n = 1;
    const go = h("a", { class: "btn hot", target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(voiceAskWords(c)), onclick: (ev) => { const a = note.value.trim(), b = say.value.trim(); if (!a) { ev.preventDefault(); note.focus(); return toast("Say how they should sound first."); } if (!b) { ev.preventDefault(); say.focus(); return toast("Give them a line to say."); }
      api(`doc/${c.id}/charvoice`, { v: "ask", note: a, line: b, n }).then(() => sync(true)).catch((x) => toast(x.message || "That did not save.")); d.close(); } }, "Have Claude make it");
    const d = modal(`A voice for ${title(c)}`, h("div", { class: "stack" },
      h("p", { class: "muted" }, `Claude makes the voice in a chat and puts each take on this page. You listen and pick one. The one you pick becomes ${title(c)}'s voice sample, and everyone's Claude makes ${title(c)}'s lines from it, so they sound the same whoever makes the episode.`),
      h("label", { class: "stack" }, "How should they sound?", note), h("label", { class: "stack" }, "A line for them to say (10 to 20 seconds works best)", say),
      h("strong", {}, "How many to choose from"), seg("How many takes", [["1", "One"], ["3", "Three"]], "1", (v) => { n = Number(v); }),
      h("p", { class: "sm muted" }, "A take cost about 1.3 credits on December 29, 2026. Claude tells you the real price first and waits for your yes."),
      h("div", { class: "row" }, go, btn("Cancel", () => d.close()))), { light: true });
  }
  function voiceLine(c, kit, line, note) {
    const asked = c.data.voiceAsk, tries = asked ? files((x) => x.data.character === c.id && x.data.voiceTry && isAud(x) && x.id !== c.data.voiceFile && x.created_at >= (Number(c.data.voiceAskAt) || 0)).reverse() : [];
    const pickTry = (x) => guard(async () => { await api(`doc/${c.id}/charvoice`, { v: "use", file: x.id }); await sync(true); toast(`That is ${title(c)}'s voice now, for everyone here.`); });
    const waiting = asked ? h("div", { class: "lookbox voicebox" }, h("strong", {}, tries.length ? `${count(tries.length, "new voice")} to listen to` : "Claude was asked for a voice"), h("p", { class: "sm muted" }, `Asked for: ${asked}`),
      tries.map((x, i) => h("div", { class: "row voicerow" }, h("div", { class: "grow stack" }, h("span", { class: "sm" }, `Take ${i + 1}`), h("audio", { controls: true, preload: "none", src: src(x) })), btn("Use this voice", pickTry(x), "small hot"))),
      h("div", { class: "row" }, tries.length ? btn("Try again", () => voiceSheet(c), "small") : h("a", { class: "btn small", target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(voiceAskWords(c)) }, "Open the chat again"), btn(tries.length ? (sampleOf(c) ? "Keep the one they have" : "None of these") : "Never mind", guard(async () => { await api(`doc/${c.id}/charvoice`, { v: "" }); await sync(true); }), "small"))) : null;
    const f = sampleOf(c), hush = h("label", { class: "row sm" }, h("input", { type: "checkbox", checked: c.data.quiet ? true : null, onchange: guard(async (ev) => { await api("doc/" + c.id, { set: { quiet: ev.target.checked } }); await sync(true); }) }), "Never talks. Their sounds are added in the edit.");
    return line("Voice sample", h("div", { class: "stack" }, f ? [h("audio", { controls: true, preload: "none", src: src(f) }), h("p", { class: "sm muted" }, c.data.quiet ? "Their sounds are cut from this sample in the edit, never made new." : "Every line of theirs is made from this sample, before the clip, so they always sound the same. It is shared: whoever makes an episode, their Claude uses this same recording.")] : h("p", { class: "sm muted" }, "None yet, so each clip makes up a voice for them."), waiting, hush,
      f && !c.data.quiet ? h("label", { class: "stack sm" }, "Words every voice prompt for them starts with (optional)", quiet(c, "voiceSay", note, { placeholder: "The same voice as @Audio 1, exactly the same voice, acting in a family cartoon. No music, no background sound.", "aria-label": "Voice words" })) : null),
      h("div", { class: "row" }, f ? btn("Remove", guard(async () => { await api("doc/" + c.id, { set: { voiceFile: "" } }); await sync(true); }), "small") : null, asked || c.data.quiet ? null : btn(f ? "Make a new one with Claude" : "Have Claude make a voice", () => voiceSheet(c), f ? "small" : "small hot"), btn(f ? "Change" : "Pick a sample", () => pickVoice(c, kit), f || asked || c.data.quiet ? "small hot" : "small")));
  }
  // ---- one character's look: change it, then lock it -----------------------------
  const locked = (c) => !!(c && c.data.lockAt);
  const lockTag = (c) => (locked(c) ? h("span", { class: "locktag", title: `Look locked by ${name(c.data.lockBy || "")}` }, icon("lock"), "Locked") : null);
  /** The picture models a person can pick for a character, with what each is good for. Prices were read from Higgsfield on December 29, 2026 and change:
   *  Claude always gets the real price first, and anything that is not free waits for a yes. */
  const PIC_MODELS = [
    { id: "nano_banana", name: "Nano Banana", free: true, price: "Free in a Claude chat", tag: "Recommended", note: "What we use for the free preview pictures. Good at keeping a picture and changing only what you ask." },
    { id: "seedream_v4_5", name: "Seedream 4.5", free: true, price: "Free in a Claude chat", note: "Also free. Sharper, and it takes more reference pictures. We have not tried it on our characters yet, so it is worth a test." },
    { id: "nano_banana_3", name: "Nano Banana 3", res: "2k", price: "About 0.75 credits", note: "The newest. The most exact with reference pictures, for when the free ones keep missing." },
    { id: "nano_banana_2", name: "Nano Banana 2", res: "2k", price: "About 2 credits", tag: "Matches the episodes", note: "What the paid start pictures of an episode are made with, so the character looks the same there." },
  ];
  const savedModel = (task) => { try { return localStorage.getItem("wh-model-" + task) || ""; } catch { return ""; } };
  const modelOf = (task) => { const v = savedModel(task); return PIC_MODELS.find((m) => m.id === v) || (v.startsWith("other:") && v.length > 6 ? { other: v.slice(6) } : PIC_MODELS[0]); };
  /** What Claude is told about the model and the money. A free model must come out at 0 credits, anything else waits for a yes. */
  const modelWords = (m) => (m.other ? `Make it with the Higgsfield model "${m.other}" (look it up in Higgsfield's model list). Get the price first. If it is not 0 credits, tell me the price and how many credits I will have left, and wait for my yes before you make it.`
    : m.free ? `Make it with ${m.name} (model ${m.id}) and use_unlim true. Get the price first. It must be 0 credits: if it is not, tell me the price and stop.`
    : `Make it with ${m.name} (model ${m.id}${m.res ? ", " + m.res : ""}). It costs credits: get the price first, tell me the price and how many credits I will have left, and wait for my yes before you make it.`);
  /** Pick the picture model, with a line on what each one is good for. The choice is remembered on this device, one per kind of job. */
  function modelPick(task) {
    let cur = modelOf(task);
    const other = h("input", { maxlength: 60, placeholder: "The model's name, such as Seedream 5.5", "aria-label": "Another model", value: cur.other || "", hidden: !cur.other });
    const keep = () => { try { localStorage.setItem("wh-model-" + task, cur.other != null ? "other:" + cur.other : cur.id); } catch {} };
    const box = h("div", { class: "mpick", role: "radiogroup", "aria-label": "Which model draws it" });
    const paint = () => { box.replaceChildren(...PIC_MODELS.map((m) => h("button", { type: "button", role: "radio", "aria-checked": String(cur.id === m.id), class: "mopt" + (cur.id === m.id ? " on" : ""), onclick: () => { cur = m; other.hidden = true; keep(); paint(); } },
        h("span", { class: "row" }, h("strong", {}, m.name), h("span", { class: "tchip" + (m.free ? " ok" : "") }, m.price), m.tag ? h("span", { class: "tchip on" }, m.tag) : null), h("span", { class: "sm muted" }, m.note))),
      h("button", { type: "button", role: "radio", "aria-checked": String(cur.other != null), class: "mopt" + (cur.other != null ? " on" : ""), onclick: () => { cur = { other: other.value.trim() }; other.hidden = false; keep(); paint(); other.focus(); } }, h("span", { class: "row" }, h("strong", {}, "Another model")), h("span", { class: "sm muted" }, "Any picture model Higgsfield has. Claude tells you the price first.")), other); };
    other.oninput = () => { cur = { other: other.value.trim() }; keep(); };
    paint();
    return { el: h("div", { class: "stack" }, h("strong", {}, "Which model draws it?"), box, h("p", { class: "sm muted" }, "Free means free on a Higgsfield plan with unlimited pictures. Prices are from December 29, 2026. Claude checks the real price first and asks before anything that costs credits.")), get: () => (cur.other != null && !cur.other ? PIC_MODELS[0] : cur) };
  }
  const lookAsk = (c, m = modelOf("change")) => `Use my Workhouse connector and my Higgsfield connector. Change how my character "${title(c)}" looks (character id ${c.id}). Read get_character for that id: it has what I asked for, the look and the main picture. Read look_guide. Make ONE new picture, with the main picture as the reference picture. Change only what I asked for and keep everything else the same. ${modelWords(m)} Then save it with save_character (character_id, new_look, prompt, model) and tell me it is ready on the character's page. Change nothing else in the Workhouse.`;
  const firstAsk = (id, name, m) => `Use my Workhouse connector and my Higgsfield connector. Make the first picture of my new character "${name}" (character id ${id}). Read get_character for that id: it has the look I wrote and what to make. Read look_guide, so they match our other characters. Make ONE picture: whole body, front view, on a plain soft background, nobody else in it. ${modelWords(m)} Then save it with save_character (character_id, new_look, prompt, model) and tell me it is on the character's page. Change nothing else in the Workhouse.`;
  /** A new character: who they are, how they look, and where the first picture comes from (Claude draws it with the model you pick, or you bring your own). */
  function newCharSheet(preset = {}) {
    preset = { ...ctx(), ...preset };
    const id = uid(), nameIn = h("input", { maxlength: 80, value: preset.data?.name || "", "aria-label": "Name" }), role = h("input", { maxlength: 200, "aria-label": "Who are they" }), look = h("textarea", { rows: 4, maxlength: 20000, placeholder: "Body shape, fur or skin, colors, face, hair, clothes, size next to the others", "aria-label": "How they look" });
    const show = showPick(preset.show_id), mp = modelPick("new"), mbox = h("div", {}, mp.el);
    let how = "claude", busy2 = false;
    const make = async () => { const data = { name: nameIn.value.trim(), role: role.value.trim(), prompt: look.value.trim() }; await api("doc", { id, kind: "character", data, show_id: show.value || null }); if (how === "claude") await api(`doc/${id}/charlook`, { v: "ask", note: "The first picture, from the look on the page." }); await sync(true); await preset.then?.(id); d.close(); go("character-" + id); if (how === "own" && doc(id)) ownPic(doc(id)); };
    const check = () => (!nameIn.value.trim() ? (toast("Give them a name first."), nameIn.focus(), false) : how === "claude" && !look.value.trim() ? (toast("Describe how they look first. Claude draws from that."), look.focus(), false) : !busy2);
    const fail = (x) => { busy2 = false; toast(x.message || "That did not save."); };
    const go1 = h("a", { class: "btn hot", target: "_blank", rel: "noopener", href: "https://claude.ai/new", onclick: (ev) => { if (!check()) return ev.preventDefault(); busy2 = true; go1.href = "https://claude.ai/new?q=" + encodeURIComponent(firstAsk(id, nameIn.value.trim(), mp.get())); make().catch(fail); } }, "Create and have Claude draw them");
    const go2 = btn("Create character", () => { if (!check()) return; busy2 = true; make().catch(fail); }, "hot"); go2.hidden = true;
    const d = modal("New character", h("div", { class: "stack" }, preset.auto ? h("p", { class: "sm" }, "Would you rather not write the look yourself? ", h("button", { type: "button", class: "link", onclick: () => { d.close(); preset.auto(); } }, "Have Claude write and draw them from the script"), ".") : null, field("Name", nameIn), field("Who are they? (the grump, the hero...)", role), field("How they look", look),
      by("show").length ? field("Show", show) : null,
      h("strong", {}, "The first picture"), seg("The first picture", [["claude", "Claude draws it"], ["own", "I have my own"], ["later", "Later"]], "claude", (v) => { how = v; mbox.hidden = v !== "claude"; go1.hidden = v !== "claude"; go2.hidden = v === "claude"; }),
      mbox, h("div", { class: "row" }, go1, go2, btn("Cancel", () => d.close()))), { light: true });
    nameIn.focus();
  }
  const setLook = (c, b, done) => guard(async () => { await api(`doc/${c.id}/charlook`, b); await sync(true); if (done) toast(done); })();
  /** Say what should change about one character, then a Claude chat makes one new picture, free. */
  function lookSheet(c, again) {
    if (locked(c)) return toast(`${title(c)}'s look is locked. Unlock it first.`);
    const note = h("textarea", { rows: 4, maxlength: 1000, placeholder: "Such as: bigger ears, a lighter green, no hat, a little shorter", "aria-label": `What should change about ${title(c)}` }); note.value = c.data.fixAsk || "";
    const mp = modelPick("change");
    const go = h("a", { class: "btn hot", target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(lookAsk(c)), onclick: (ev) => { const text = note.value.trim(); if (!text) { ev.preventDefault(); note.focus(); return toast("Say what should change first."); }
      go.href = "https://claude.ai/new?q=" + encodeURIComponent(lookAsk(c, mp.get()));
      api(`doc/${c.id}/charlook`, { v: again ? "again" : "ask", note: text }).then(() => sync(true)).catch((x) => toast(x.message || "That did not save.")); d.close(); } }, "Have Claude change it");
    const d = modal(again ? `Try ${title(c)} again` : `Change how ${title(c)} looks`, h("div", { class: "stack" },
      h("p", { class: "muted" }, `Write what should change. Claude makes one new picture from ${title(c)}'s main picture in a chat and changes only that. The new picture waits here next to the old one, and nothing uses it until you pick it.`),
      h("label", { class: "stack" }, "What should change?", note), mp.el,
      h("p", { class: "sm muted" }, "Only this character changes. Episodes, other characters and clips that are already made stay as they are."),
      h("div", { class: "row" }, go, btn("Cancel", () => d.close()))), { light: true });
  }
  const lockIt = (c) => sure(`Lock how ${title(c)} looks?`, "Lock this look", `Claude will match this picture in every picture and clip, and nobody can change the picture or the words of the look, not Claude and not by accident, until one of you unlocks it here.`).then((y) => y && setLook(c, { v: "lock" }, `${title(c)}'s look is locked.`));
  const unlockIt = (c) => sure(`Unlock how ${title(c)} looks?`, "Unlock", "The look can be changed again. Nothing changes until someone changes it.").then((y) => y && setLook(c, { v: "unlock" }, "Unlocked."));
  /** A picture you made yourself as the main picture: upload it, draw it, or pick one that is already here. */
  const ownPic = (c) => (locked(c) ? toast(`${title(c)}'s look is locked. Unlock it first.`) : chooseFile(`A picture of ${title(c)}`, async (id) => { await api(`doc/${c.id}/charlook`, { v: "own", file: id }); await sync(true); toast(`That is ${title(c)}'s main picture now.`); }, { character: c.id, show_id: c.show_id || "", type: "character" }));
  /** Take a wrong main picture off the character. It goes to the trash (nothing is erased), and if other pictures are there the next step is picking the right one. */
  function removePic(c) {
    if (locked(c)) return toast(`${title(c)}'s look is locked. Unlock it first.`);
    const cov = doc(c.data.cover); if (!cov) return;
    const rest = files((f) => f.data.character === c.id && f.id !== cov.id && isImg(f)).length;
    sure(`Remove this picture of ${title(c)}?`, "Remove it", `It stops being ${title(c)}'s main picture and goes to the trash, where you can get it back. ${rest ? "Then you pick the right one from the pictures that are left." : "There is no other picture yet, so you can add one after."}`).then(guard(async (y) => {
      if (!y) return;
      await api(`doc/${c.id}/charlook`, { v: "nopic" }); await api(`doc/${cov.id}/trash`, {}); await sync(true);
      if (rest && doc(c.id)) ownPic(doc(c.id)); else toast("Removed.");
    }));
  }
  const sheetAsk = (c, m = modelOf("angles")) => `Use my Workhouse connector and my Higgsfield connector. Make the four angles of my character "${title(c)}" (character id ${c.id}). Read get_character for that id and read look_guide. Make ONE wide picture (16:9), with the main picture as the reference picture: exactly the same character four times in a row on a plain soft cream studio background, full body, all the same size, evenly spaced, not touching: front view, three-quarter view, side view, back view. Same colors, shapes and clothes, nothing added and nothing left out. ${modelWords(m)} Then save it with save_character (character_id, sheet, prompt, model) and tell me it is on the character's page. Change nothing else in the Workhouse.`;
  const setSheet = (c, id) => guard(async () => { await api("doc/" + c.id, { set: { sheet: id } }); await sync(true); })();
  /** The four angles of a character: front, three-quarter, side and back in one picture, so they look the same from every side. */
  function anglesBox(c) {
    const f = doc(c.data.sheet), lock = locked(c), kit = { character: c.id, show_id: c.show_id || "", type: "character" };
    const claude = (label, cls) => btn(label, () => { const mp = modelPick("angles");
      const a = h("a", { class: "btn hot", target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(sheetAsk(c)), onclick: () => { a.href = "https://claude.ai/new?q=" + encodeURIComponent(sheetAsk(c, mp.get())); d.close(); } }, "Have Claude make them");
      const d = modal(`The four angles of ${title(c)}`, h("div", { class: "stack" }, h("p", { class: "muted" }, `Claude makes one wide picture from ${title(c)}'s main picture in a chat: front, three-quarter, side and back. It lands in this box, and you can replace it or take it off.`), mp.el, h("div", { class: "row" }, a, btn("Cancel", () => d.close()))), { light: true }); }, "small " + (cls || ""));
    const pickOne = () => chooseFile(`The four angles of ${title(c)}`, (id) => setSheet(c, id), kit);
    if (f) return h("div", { class: "lookbox angles" }, h("strong", {}, "Four angles"),
      h("button", { type: "button", class: "sheetpic", "aria-label": "Open the four angles", onclick: () => openFile(f.id, [f.id]) }, pic(f, { loading: null })),
      h("p", { class: "sm muted" }, "Front, three-quarter, side and back. Claude uses it with the main picture for every shot that is not from the front, and when it saves the character in Higgsfield."),
      lock ? null : h("div", { class: "row" }, btn("Replace", pickOne, "small"), claude("Make again"), btn("Take it off", () => setSheet(c, ""), "small")));
    return h("div", { class: "lookbox angles" }, h("strong", {}, "Four angles"),
      h("p", { class: "sm muted" }, lock ? "None yet. Unlock the look to add them." : c.data.cover ? "None yet. One picture with the front, three-quarter, side and back keeps them looking the same from every side." : "Add a main picture first. The four angles are made from it."),
      lock || !c.data.cover ? null : h("div", { class: "row" }, claude("Have Claude make them", "hot"), btn([icon("file"), "Add my own"], pickOne, "small")));
  }
  /** Under a character's picture: locked or not, what was asked, and a new look waiting to be picked. */
  function lookBox(c) {
    const fresh = doc(c.data.lookNew), cov = doc(c.data.cover), others = files((f) => f.data.character === c.id && isImg(f)).length;
    if (locked(c)) return h("div", { class: "lookbox on" }, h("div", { class: "row nowrap" }, icon("lock"), h("div", { class: "stack grow" }, h("strong", {}, "This look is locked"), h("span", { class: "sm" }, `${name(c.data.lockBy || "")} locked it ${ago(c.data.lockAt)}. Claude matches this picture in every picture and clip, and nobody can change it until it is unlocked.`))), h("div", { class: "row" }, btn([icon("unlock"), "Unlock"], () => unlockIt(c), "small")));
    if (fresh) return h("div", { class: "lookbox" }, h("strong", {}, "A new look to check"), c.data.fixAsk ? h("p", { class: "sm muted" }, `Asked for: ${c.data.fixAsk}`) : null,
      h("div", { class: "lookpair" }, h("figure", {}, cov ? h("button", { type: "button", class: "portrait", "aria-label": "Open the look as it is now", onclick: () => openFile(cov.id, [cov.id, fresh.id]) }, pic(cov, { loading: null })) : h("span", { class: "portrait" }, blank(c.show_id, "character")), h("figcaption", { class: "sm muted" }, "Now")), h("figure", {}, h("button", { type: "button", class: "portrait", "aria-label": "Open the new look", onclick: () => openFile(fresh.id, cov ? [cov.id, fresh.id] : [fresh.id]) }, pic(fresh, { loading: null })), h("figcaption", { class: "sm" }, h("strong", {}, "New")))),
      h("div", { class: "row" }, btn("Use the new one", () => setLook(c, { v: "use" }, `${title(c)} has the new look. Lock it when it is right.`), "hot small"), btn("Try again", () => lookSheet(c, true), "small"), btn("Keep the old one", () => setLook(c, { v: "keep" }), "small")),
      h("p", { class: "sm muted" }, "Using the new one also has each of your Claudes save the character in Higgsfield again, from the new picture, before the next shot. That is free."));
    return h("div", { class: "lookbox" }, c.data.fixAsk ? h("p", { class: "sm" }, h("strong", {}, cov ? "Change asked for: " : "Claude was asked to draw them: "), c.data.fixAsk, " ", h("a", { class: "sm", target: "_blank", rel: "noopener", href: "https://claude.ai/new?q=" + encodeURIComponent(cov ? lookAsk(c) : firstAsk(c.id, title(c), modelOf("new"))) }, "Open the chat again"), " · ", h("button", { type: "button", class: "link sm", onclick: () => setLook(c, { v: "" }) }, "Never mind")) : null,
      h("div", { class: "row" }, cov ? btn([icon("draw"), "Change the look"], () => lookSheet(c), "small") : null, btn([icon("file"), cov ? "Pick another picture" : others ? "Pick the main picture" : "Add a picture"], () => ownPic(c), cov ? "small" : "small hot"), cov ? btn([icon("trash"), "Remove this picture"], () => removePic(c), "small") : null, cov ? btn([icon("lock"), "Lock this look"], () => lockIt(c), "small hot") : null),
      h("p", { class: "sm muted" }, cov ? "Change it with Claude, pick another picture (one that is here, or your own), or remove this one if it is wrong. Happy with how they look? Lock it, and it stays this way in every picture and clip." : others ? "No main picture is picked, so the first one is shown. Pick the one Claude should copy, or upload your own." : "Upload a picture you made, draw one, or pick one that is already here. Then you can change it or lock it."));
  }
  function characterPage(c) {
    const pics = files((f) => f.data.character === c.id), note = h("span", { class: "saved" }), kit = { character: c.id, show_id: c.show_id || "", type: "character" }, cov = doc(c.data.cover) || pics.find((f) => thumb(f));
    const p = locked(c) ? h("div", { class: "stack" }, h("p", { class: "lockedtext" }, c.data.prompt || "No words for the look yet."), h("p", { class: "sm muted" }, "Locked with the look. Unlock to change these words.")) : quiet(c, "prompt", note, { placeholder: "Describe the look the way you would type it into the image tool", "aria-label": "Look, as a prompt" }, true);
    const line = (label, el, more) => h("div", { class: "line" }, h("div", { class: "row end" }, h("strong", {}, label), more), el);
    const back = showHash(c.show_id, "characters");
    return [h("div", { class: "top" }, crumb(back, doc(c.show_id) ? title(doc(c.show_id)) + " characters" : "All characters"), h("div", { class: "row nowrap" }, h("div", { class: "grow" }, quiet(c, "name", note, { class: "quiet h1", "aria-label": "Name" })), note, ibtn("send", "Send this to someone", () => tell(doc(c.id) || c)), heart(c), lockTag(c), ibtn("more", "More", (e) => menu(e, [locked(c) ? ["unlock", "Unlock the look", () => unlockIt(c)] : ["draw", "Change the look", () => lookSheet(c)], !locked(c) && c.data.cover ? ["lock", "Lock this look", () => lockIt(c)] : null, ["file", "Change the main picture", () => (locked(c) ? toast(`${title(c)}'s look is locked. Unlock it first.`) : ownPic(c))], ["shows", "Move to another show", () => { const s = showPick(c.show_id || ""); s.onchange = guard(() => api("doc/" + c.id, { show_id: s.value || null })); modal("Which show?", field("Show", s)); }], ["trash", "Move to trash", trashIt(c, () => go(back)), "bad"]])))),
      h("div", { class: "two flip" }, h("div", { class: "stack" }, cov ? h("button", { type: "button", class: "portrait", "aria-label": "Open the picture", onclick: () => openFile(cov.id, pics.map((f) => f.id)) }, pic(cov, { loading: null })) : h("span", { class: "portrait" }, blank(c.show_id, "character")), lookBox(c), anglesBox(c)),
        h("div", { class: "stack gap fields" }, h("div", { class: "lines" }, line("In episodes", (() => { const u = usedIn(c); return u.length ? h("div", { class: "usedin" }, u.map((x) => h("a", { class: "tchip", href: "#episode-" + x.e.id }, `${title(x.e)}, ${usedHow(x)}`))) : h("p", { class: "sm muted" }, "Not in any episode yet."); })()), line("In Higgsfield", h("p", { class: "sm" }, `${elFor(c, S.me.email) ? "Saved in your Higgsfield as a character. Claude references it in every picture and clip you make with them." : "Not in your Higgsfield yet. Your Claude saves a copy from the pictures here before the first shot with them."}${elNames(c, true).length ? ` Also saved in ${andList(elNames(c, true))}'s.` : ""} A saved character only works in the account that made it, so each of you gets your own, made from the same pictures.`)), line("Also called", quiet(c, "aka", note, { placeholder: "Other names in scripts, with commas", "aria-label": "Also called" })), line("Who they are", quiet(c, "role", note, { placeholder: "The grump, the hero...", "aria-label": "Who they are" })), line("Personality, habits, running jokes", quiet(c, "about", note, { placeholder: "What are they like?", "aria-label": "Personality" }, true)), line("How they sound", quiet(c, "voice", note, { placeholder: "High and bouncy, slow and sleepy...", "aria-label": "How they sound" })), voiceLine(c, kit, line, note), line("Look, as a prompt", p, h("div", { class: "row" }, btn([icon("clock"), "Older"], older(c, "prompt", () => p), "small"), btn([icon("copy"), "Copy"], copy(() => p.value), "small hot")))),
          sect("Pictures", h("div", { class: "row" }, btn([icon("draw"), "Draw"], () => sketch(kit), "small"), btn([icon("plus"), "Add"], () => upload(kit), "small hot")), grid(pics, h("p", { class: "muted" }, "Sheets, sketches and test clips go here.")))), sect("Talk", null, talk(c.id)))];
  }

  // ---- the script: scenes made of lines ---------------------------------------
  // Every line is its own document, so two people can write at once. `t` is what it is: scene, say, do or pause.
  const linesOf = (ep) => by("line").filter((l) => l.episode_id === ep).sort((a, b) => (a.data.ord || 0) - (b.data.ord || 0));
  const plainName = (n) => n.replace(/\s*\([^)]*\)\s*$/, "");
  const cast = (e) => by("character").filter((c) => c.show_id === e.show_id);
  const speaker = (l) => (doc(l.data.who) ? plainName(title(doc(l.data.who))) : l.data.by || "");
  const noAsides = (t) => (t || "").replace(/\s*\([^)]*\)\s*/g, " ").trim();
  /** What a shot's caption says: its script line if it has one, or its own words. */
  const capOf = (s) => { const l = doc(s.data.say); return l ? noAsides(l.data.text) : s.data.line || ""; };
  const words = (t) => noAsides(t).split(/\s+/).filter(Boolean).length;
  const secsOf = (l) => (l.data.t === "scene" ? 0 : l.data.t === "pause" ? Number(l.data.secs) || 0 : !l.data.text ? 0 : l.data.t === "say" ? 0.5 + words(l.data.text) / 2.6 : Math.min(6, 1.5 + words(l.data.text) / 5));
  const folded = new Set();
  const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);

  /** Scenes in order. Anything before the first scene is notes, and does not count toward the length. */
  function scenesOf(ep) {
    const out = [];
    for (const l of linesOf(ep)) { if (l.data.t === "scene") out.push({ head: l, lines: [] }); else { if (!out.length) out.push({ head: null, lines: [] }); out[out.length - 1].lines.push(l); } }
    let n = 0; for (const s of out) { s.n = s.head ? ++n : 0; s.secs = s.lines.reduce((a, l) => a + secsOf(l), 0); }
    return out;
  }
  function toText(ep) {
    let n = 0;
    return linesOf(ep).map((l) => { const d = l.data; return d.t === "scene" ? `\nSCENE ${++n}.${d.title ? " " + d.title : ""}` : d.t === "say" ? `${(speaker(l) || "SOMEONE").toUpperCase()}${d.how ? ` (${d.how})` : ""}: ${d.text || ""}` : d.t === "pause" ? `(${Number(d.secs) || 0} second pause)` : d.text || ""; }).join("\n").trim();
  }
  const scriptOf = (e) => (by("line").some((l) => l.episode_id === e.id) ? toText(e.id) : e.data.script || "");

  /** Reads a normal typed script into scenes and lines. */
  function parseScript(e, text) {
    const out = [], used = new Set(linesOf(e.id).map((l) => l.data.who)), nice = (n) => n.toLowerCase().replace(/(^|[\s'-])\S/g, (c) => c.toUpperCase());
    const who = (n) => { const m = cast(e).filter((c) => plainName(title(c)).toLowerCase() === n.toLowerCase()); return (m.find((c) => used.has(c.id)) || m.find((c) => title(c).toLowerCase() === n.toLowerCase()) || m[0])?.id || ""; };
    const one = (line) => {
      let m;
      if ((m = line.match(/^(?:#+\s*)?scene\s*\d*\s*[.:)-]?\s*(.*)$/i)) && /^(#+\s*)?scene\b/i.test(line)) { const rest = m[1].trim(), body = /^[A-Z][A-Z0-9 .'&-]*(\([^)]*\))?\s*:/.test(rest) || rest.length > 48 || /[.!?]\s+\S/.test(rest); out.push({ t: "scene", title: body ? "" : rest.replace(/\.$/, "") }); if (body && rest) one(rest); return; }
      if (/^(INT|EXT)[. ]/.test(line)) { out.push({ t: "scene", title: line }); return; }
      if (/^[([]?[^)\]]*\bpause\b[^)\]]*[)\]]?$/i.test(line) && line.length < 60 && /^[([]/.test(line)) { out.push({ t: "pause", secs: Number(line.match(/\d+(\.\d+)?/)?.[0]) || 2 }); return; }
      if ((m = line.match(/^([A-Z][A-Z0-9 .'&-]{0,28}?)\s*(?:\(([^)]*)\))?\s*:\s*(.*)$/))) { out.push({ t: "say", by: nice(m[1]), who: who(m[1]), text: m[3], ...(m[2] ? { how: m[2] } : {}) }); return; }
      out.push({ t: "do", text: line });
    };
    for (const line of text.replace(/\r/g, "").split("\n").map((x) => x.trim()).filter(Boolean)) one(line);
    return out;
  }

  /** Change many lines in one go. Shows it at once, saves it as one step, and can be undone. */
  async function bulkLines(ep, ops, canUndo = true) {
    await flush();
    const { add: more = [], set = [], trash = [], back = [] } = ops;
    if (canUndo) {
      const inv = { trash: more.map((x) => x.id), back: trash, set: set.map(({ id, set: v }) => ({ id, set: Object.fromEntries(Object.keys(v).map((k) => [k, doc(id)?.data[k] ?? null])) })) };
      undo.push(() => bulkLines(ep, inv, false)); if (undo.length > 30) undo.shift();
    }
    for (const x of set) { const d = doc(x.id); if (d) Object.assign(d.data, x.set); }
    const e = doc(ep), t = Date.now();
    for (const x of more) S.docs.push({ id: x.id, kind: "line", episode_id: ep, show_id: e?.show_id, data: { ...x.data }, created_by: S.me.email, created_at: t, updated_at: t });
    const gone = new Set(trash); if (gone.size) { S.docs = S.docs.filter((d) => !gone.has(d.id)); gone.forEach((id) => fresh.delete(id)); }
    draw();
    try { await Promise.all([...made.values()]); await api("bulk", { episode_id: ep, add: more, set, trash, back }); } finally { await sync(true); }
  }
  /** Order numbers for a run of things placed in front of `before` (or last). */
  function orders(rest, before, n) {
    const i = before ? rest.findIndex((l) => l.id === before) : rest.length, a = rest[i - 1]?.data.ord, b = rest[i]?.data.ord;
    const at = Array.from({ length: n }, (_, k) => (a == null && b == null ? k + 1 : a == null ? b - n + k : b == null ? a + 1 + k : a + ((b - a) * (k + 1)) / (n + 1)));
    if (at.every((v, k) => Number.isFinite(v) && v !== a && v !== b && (!k || v > at[k - 1]))) return [at, []];
    return [at.map((_, k) => i + 1 + k), rest.map((l, k) => ({ id: l.id, set: { ord: k < i ? k + 1 : k + 1 + n } }))];
  }
  async function addLines(e, before, list) {
    const [at, rest] = orders(linesOf(e.id), before, list.length), more = list.map((data, k) => ({ id: uid(), data: { ...data, ord: at[k] } }));
    await bulkLines(e.id, { add: more, set: rest }); return more.map((x) => x.id);
  }
  const lineAfter = (ep, id) => { const l = linesOf(ep); return l[l.findIndex((x) => x.id === id) + 1]?.id || null; };
  const setLine = (l, set) => bulkLines(l.episode_id, { set: [{ id: l.id, set }] });
  const rowOf = (id) => app.querySelector(`[data-line="${id}"]`);
  function showLine(id) { const s = scenesOf(doc(id)?.episode_id).find((x) => x.lines.some((l) => l.id === id)); if (s?.head && folded.delete(s.head.id)) draw(); const r = rowOf(id); if (!r) return; r.scrollIntoView({ block: "center" }); r.classList.add("flash"); setTimeout(() => r.classList.remove("flash"), 1600); }
  function focusLine(id, end = true) { const t = rowOf(id)?.querySelector("textarea,input"); if (!t) return; t.focus(); if (t.setSelectionRange && t.type !== "number") { const p = end ? t.value.length : 0; t.setSelectionRange(p, p); } }

  /** Scripts written before this editor are sorted into lines the first time they are opened. The original is kept. */
  const sorting = new Set();
  async function sortScript(e) {
    if (sorting.has(e.id)) return; sorting.add(e.id);
    try {
      const add = parseScript(e, e.data.script).map((data, i) => ({ id: `${e.id}-l${i + 1}`, data: { ...data, ord: i + 1 } })), heads = add.filter((x) => x.data.t === "scene"), list = shots(e.id), set = [];
      const norm = (t) => noAsides(t).toLowerCase().replace(/[^a-z0-9]/g, "");
      if (heads.length === list.length) list.forEach((s, i) => {
        const a = add.indexOf(heads[i]), b = heads[i + 1] ? add.indexOf(heads[i + 1]) : add.length, c = norm(s.data.line);
        const hit = c && add.slice(a, b).find((x) => { const t = norm(x.data.text); return x.data.t === "say" && t && (t.includes(c) || c.includes(t)); });
        set.push({ id: s.id, set: { scene: heads[i].id, ...(hit ? { say: hit.id } : {}) } });
      });
      await api("bulk", { episode_id: e.id, add, set, quiet: true }); await api("doc/" + e.id, { set: { split: true } }); await sync(true);
    } catch (x) { toast(x.message); setTimeout(() => sorting.delete(e.id), 5000); }
  }
  /** Puts a whole typed script in place. Lines that did not change keep their notes, versions and shots. */
  async function useText(e, text) {
    const old = linesOf(e.id), was = toText(e.id), want = parseScript(e, text), key = (d) => [d.t, (d.by || "").toLowerCase(), d.title || "", d.text || "", d.secs || ""].join("|"), left = new Set(old), keep = new Array(want.length), oldKey = (l) => key({ ...l.data, by: speaker(l) });
    want.forEach((d, i) => { const k = key({ ...d, by: d.who ? plainName(title(doc(d.who))) : d.by }); for (const l of left) if (oldKey(l) === k) { keep[i] = l; left.delete(l); break; } });
    const bag = (t) => new Set((t || "").toLowerCase().split(/\W+/).filter(Boolean));
    want.forEach((d, i) => { if (keep[i]) return; const a = bag(d.text || d.title); let best = null, top = 0.5; for (const l of left) { if (l.data.t !== d.t) continue; const b = bag(l.data.text || l.data.title), same = [...a].filter((w) => b.has(w)).length / Math.max(1, a.size, b.size); if (same > top) { top = same; best = l; } } if (best) { keep[i] = best; left.delete(best); } });
    const set = [], add = [];
    want.forEach((d, i) => { const data = { ...d, ord: i + 1 }, l = keep[i]; if (!l) return add.push({ id: uid(), data }); if (l.data.who && speaker(l).toLowerCase() === (d.who ? plainName(title(doc(d.who))) : d.by || "").toLowerCase()) delete data.who; if (l.data.how && !d.how) data.how = null; const diff = Object.fromEntries(Object.entries(data).filter(([k, v]) => (l.data[k] ?? null) !== v)); if (Object.keys(diff).length) set.push({ id: l.id, set: diff }); });
    if (was) await api(`doc/${e.id}/keep`, { field: "script", value: was });
    if (!e.data.split) await api("doc/" + e.id, { set: { split: true } });
    await bulkLines(e.id, { add, set, trash: [...left].map((l) => l.id) });
  }
  function textBox(e) {
    const t = h("textarea", { class: "plaintext", value: toText(e.id), "aria-label": "The whole script", placeholder: "SCENE 1. The suitcase shakes\nMist puffs out.\nSMUDGE: Uh oh.\n(2 second pause)" });
    const d = modal("Plain text", [h("p", { class: "sm muted" }, "Paste or type the whole script. SCENE 1 starts a scene, ZIP: is someone talking, (3 second pause) is a pause, and anything else is action."), t, h("div", { class: "row" }, btn("Use this script", guard(async () => { const v = t.value; d.close(); if (v.trim() !== toText(e.id).trim()) { await useText(e, v); toast("Done. The one before is under Older versions."); } }), "hot"), btn([icon("copy"), "Copy it"], copy(() => t.value)))], { cls: "wide" });
  }
  const oldScripts = (e) => guard(async () => {
    await flush(); const r = await api(`versions/${e.id}?field=script`), list = [...r.versions.map((v) => [`${name(v.email)}, ${new Date(v.created_at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`, v.value]), ...(e.data.script ? [["The script as it was first written", e.data.script]] : [])];
    const m = modal("Older versions", [h("p", { class: "sm muted" }, "Whole scripts, saved each time one is replaced. To see one line's older wording, open that line's menu."), ...(list.length ? list.map(([when, v]) => h("div", { class: "box" }, h("div", { class: "row end" }, h("strong", {}, when), btn("Bring back", guard(async () => { m.close(); await useText(e, v); toast("Brought back. The newer one is saved here too."); }), "small")), h("div", { class: "pre" }, v))) : [h("p", {}, "None yet.")])]);
  });

  /** Enter makes the next line right away, without waiting for the server. */
  function typeNext(e, l, data) {
    const all = linesOf(e.id), before = lineAfter(e.id, l.id), [[ord], rest] = orders(all, before, 1), id = uid(), t = Date.now();
    rest.forEach((x) => { doc(x.id).data.ord = x.set.ord; });
    const d = { id, kind: "line", episode_id: e.id, show_id: e.show_id, data: { ...data, ord }, created_by: S.me.email, created_at: t, updated_at: t };
    S.docs.push(d); fresh.set(id, d);
    const first = made.get(l.id), body = { episode_id: e.id, add: [{ id, data: { ...d.data } }], set: rest };
    const post = () => api("bulk", body).catch(async (x) => { toast(x.message); await new Promise((r) => setTimeout(r, 5000)); return post(); });
    made.set(id, Promise.resolve(first).then(post).then(() => { made.delete(id); }));
    undo.push(() => bulkLines(e.id, { trash: [id] }, false)); if (undo.length > 30) undo.shift();
    return d;
  }
  const faceOf = (l) => { const c = doc(l.data.who), p = c && charPic(c); return h("span", { class: "face2" }, p || h("b", {}, (speaker(l) || "?").slice(0, 1).toUpperCase())); };
  function pickSpeaker(ev, e, l) {
    const used = new Set(linesOf(e.id).map((x) => x.data.who)), list = cast(e).sort((a, b) => Number(used.has(b.id)) - Number(used.has(a.id))), names = list.map((c) => plainName(title(c)));
    const to = (who, by) => async () => {
      // Picking another look for the same character changes all of their lines.
      const same = who && doc(l.data.who) && who !== l.data.who && plainName(title(doc(who))) === speaker(l) ? linesOf(e.id).filter((x) => x.data.who === l.data.who) : [l];
      await bulkLines(e.id, { set: same.map((x) => ({ id: x.id, set: { who, by, t: "say" } })) }); focusLine(l.id); if (same.length > 1) toast(`Changed ${same.length} of their lines`);
    };
    menu(ev, [...list.map((c, i) => [h("span", { class: "face2" }, charPic(c) || h("b", {}, names[i].slice(0, 1))), names.indexOf(names[i]) !== names.lastIndexOf(names[i]) ? title(c) : names[i], guard(to(c.id, names[i]))]), ["people", "Everyone", guard(to("", "All"))], ["voice", "Narrator", guard(to("", "Narrator"))], ["plus", "Someone else", () => { const i = h("input", { maxlength: 40, placeholder: "Name" }), d = modal("Who is talking?", h("form", { class: "stack", onsubmit: guard(async (x) => { x.preventDefault(); const n = i.value.trim(); if (!n) return; d.close(); await to("", n)(); }) }, i, h("button", { class: "btn hot" }, "Save")), { light: true }); i.focus(); }]]);
  }
  const noteBox = (l, what) => modal(what, [l.data.text && h("p", { class: "quote" }, l.data.text), talk(l.id)]);

  function lineRow(e, l, note) {
    const d = l.data, t = d.t === "say" || d.t === "pause" ? d.t : "do", n = comments(l.id).filter((c) => !c.done).length;
    const gone = guard(async () => { await bulkLines(e.id, { trash: [l.id] }); });
    const below = (data) => guard(async () => { const [id] = await addLines(e, lineAfter(e.id, l.id), [data]); focusLine(id); });
    const tools = h("div", { class: "tools" }, n ? h("button", { type: "button", class: "notes2", "aria-label": count(n, "note"), title: count(n, "note"), onclick: () => noteBox(l, "Notes on this line") }, icon("chat"), String(n)) : null,
      ibtn("more", "Line options", (ev) => menu(ev, [["chat", n ? `Notes (${n})` : "Leave a note", () => noteBox(l, "Notes on this line")], t === "say" && ["draw", d.how ? "Change how they say it" : "Add how they say it", () => { const i = h("input", { maxlength: 80, value: d.how || "", placeholder: "singing, whispering, to camera..." }), m = modal("How do they say it?", h("form", { class: "stack", onsubmit: guard(async (x) => { x.preventDefault(); m.close(); await setLine(l, { how: i.value.trim() || null }); }) }, i, h("button", { class: "btn hot" }, "Save")), { light: true }); i.focus(); }],
        t !== "say" && t !== "pause" && ["voice", "Make it someone talking", guard(() => setLine(l, { t: "say", by: "", who: "" }))], t === "say" && ["action", "Make it action", guard(() => setLine(l, { t: "do" }))], ["plus", "Add a line below", below({ t: "say", text: "", ...guessWho(e, l) })], ["clock", "Add a pause below", below({ t: "pause", secs: 2 })], t !== "pause" && ["undo", "Older wording", () => older(l, "text", () => rowOf(l.id).querySelector("textarea"))()], ["voice", "Table read from here", () => tableRead(e, l.id)], ["trash", "Delete line", gone, "bad"]])));
    const grab = h("span", { class: "grab", "data-grab": l.id, title: "Drag to move" }, icon("grip"));
    if (t === "pause") return h("div", { class: "ln pause", "data-line": l.id }, grab, h("span", { class: "who" }, h("span", { class: "face2" }, icon("clock")), "Pause"), h("label", { class: "row nowrap" }, auto(l, "secs", h("input", { type: "number", min: 0, max: 120, step: "0.5", inputmode: "decimal", value: d.secs ?? "", "aria-label": "Seconds" }), note), "seconds"), tools);
    const box = h("textarea", { class: "quiet", rows: 1, value: d.text || "", placeholder: t === "say" ? "What do they say?" : "What happens?", "aria-label": t === "say" ? `${speaker(l) || "Someone"} says` : "Action", enterkeyhint: "next" });
    const whoEl = (x) => h("button", { type: "button", class: "who", title: "Change who is talking", onclick: (ev) => pickSpeaker(ev, e, doc(l.id) || l) }, faceOf(x), h("span", {}, speaker(x) || "Who?", x.data.how && h("small", {}, x.data.how)));
    const row = h("div", { class: `ln ${t}`, "data-line": l.id }, grab, t === "say" ? whoEl(l) : h("span", { class: "who" }, h("span", { class: "face2" }, icon("action")), h("span", { class: "kind" }, scenesOf(e.id).find((x) => x.lines.some((q) => q.id === l.id))?.head ? "Action" : "Note")), box, tools);
    box.addEventListener("keydown", (k) => {
      const rows = () => [...app.querySelectorAll(".script [data-line]")], hop = (by) => { const r = rows(), x = r[r.indexOf(row) + by]?.querySelector("textarea,input"); if (x) { k.preventDefault(); x.focus(); if (x.type !== "number") { const p = by < 0 ? x.value.length : 0; x.setSelectionRange(p, p); } } };
      if (k.key === "Enter" && !k.shiftKey && !k.isComposing) {
        k.preventDefault(); if (!box.value.trim()) return;
        const tail = box.value.slice(box.selectionEnd).trimStart(), split = tail && box.selectionStart > 0;
        if (split) { box.value = box.value.slice(0, box.selectionStart).trimEnd(); box.dispatchEvent(new Event("input", { bubbles: true })); }
        const cur = doc(l.id) || l, nl = typeNext(e, cur, split ? { t, text: tail, ...(t === "say" ? { who: cur.data.who || "", by: cur.data.by || "" } : {}) } : { t: "say", text: "", ...guessWho(e, cur) }), el = lineRow(e, nl, note);
        row.after(el); const b = el.querySelector("textarea"); if (!canGrow) fit(b); b.focus(); b.setSelectionRange(0, 0);
      } else if (k.key === "Backspace" && !box.value) {
        k.preventDefault(); const r = rows(), p = r[r.indexOf(row) - 1]?.querySelector("textarea");
        saves.delete(l.id + "text"); S.docs = S.docs.filter((x) => x.id !== l.id); const was = made.get(l.id); fresh.delete(l.id); row.remove(); if (p) { p.focus(); p.setSelectionRange(p.value.length, p.value.length); }
        guard(async () => { await was; await api("bulk", { episode_id: e.id, trash: [l.id] }); })(); undo.push(() => bulkLines(e.id, { back: [l.id] }, false));
      } else if (k.key === "ArrowUp" && box.selectionEnd === 0) hop(-1); else if (k.key === "ArrowDown" && box.selectionStart === box.value.length) hop(1);
    });
    // Typing "zip:" at the start of a line picks who is talking.
    box.addEventListener("input", () => {
      const m = box.value.match(/^([A-Za-z][\w' ]{0,24}):\s/); if (!m) return; const c = parseScript(e, m[1].toUpperCase() + ": x")[0], known = c?.who || /^(all|everyone|narrator)$/i.test(m[1]); if (!known) return;
      // In place, without redrawing, so fast typing is never interrupted.
      const d = doc(l.id) || l, set = { t: "say", who: c.who || "", by: /^everyone$/i.test(m[1]) ? "All" : c.by }; for (const x of new Set([d, l])) Object.assign(x.data, set);
      box.value = box.value.slice(m[0].length); row.className = "ln say"; row.replaceChild(whoEl(d), row.children[1]);
      guard(async () => { await made.get(l.id); await api("doc/" + l.id, { set }); })();
    });
    box.addEventListener("paste", guard(async (p) => { const text = p.clipboardData?.getData("text/plain") || ""; if (text.split("\n").filter((x) => x.trim()).length < 2) return; p.preventDefault(); const list = parseScript(e, text), empty = !box.value.trim(); await addLines(e, lineAfter(e.id, l.id), list); if (empty) await bulkLines(e.id, { trash: [l.id] }, false); toast(`Added ${count(list.length, "line")}`); }));
    return auto(l, "text", box, note) && row;
  }
  /** In a conversation the next line is usually the other person's. */
  function guessWho(e, l) {
    const all = linesOf(e.id), i = all.findIndex((x) => x.id === l.id), back = [];
    for (let k = i; k >= 0 && all[k].data.t !== "scene"; k--) if (all[k].data.t === "say") back.push(all[k]);
    const last = back[0], other = back.find((x) => speaker(x) !== speaker(last)); const x = l.data.t === "say" ? other || last : last; return x ? { who: x.data.who || "", by: x.data.by || speaker(x) } : { who: "", by: "" };
  }

  function sceneBox(e, s, note) {
    const head = s.head, shut = head && folded.has(head.id), pics = head ? shots(e.id).filter((x) => x.data.scene === head.id) : [], ids = shots(e.id).map((x) => x.id), n = head ? comments(head.id).filter((c) => !c.done).length : 0, all = scenesOf(e.id), after = all[all.indexOf(all.find((x) => x.head?.id === head?.id)) + 1]?.head?.id || null;
    const put = (data) => guard(async () => { const [id] = await addLines(e, after, [data]); focusLine(id); }), last = s.lines[s.lines.length - 1] || head;
    const adders = h("div", { class: "row adders" }, btn([icon("plus"), "Line"], put({ t: "say", text: "", ...(last ? guessWho(e, last) : { who: "", by: "" }) }), "small"), btn([icon("action"), "Action"], put({ t: "do", text: "" }), "small"), btn([icon("clock"), "Pause"], put({ t: "pause", secs: 2 }), "small"));
    const top = head ? h("div", { class: "schead", "data-line": head.id, "data-head": "" }, h("span", { class: "grab", "data-grab": head.id, title: "Drag to move the whole scene" }, icon("grip")), ibtn("next", shut ? "Open this scene" : "Fold this scene", () => { if (!folded.delete(head.id)) folded.add(head.id); draw(); }, "caret", { "aria-expanded": String(!shut) }), h("b", {}, `Scene ${s.n}`), h("div", { class: "grow" }, quiet(head, "title", note, { class: "quiet big", placeholder: "Name this scene", "aria-label": `Name of scene ${s.n}` })), h("span", { class: "sm muted secs" }, s.secs ? `${Math.round(s.secs)}s` : ""), n ? h("button", { type: "button", class: "notes2", "aria-label": count(n, "note"), onclick: () => noteBox(head, `Notes on scene ${s.n}`) }, icon("chat"), String(n)) : null,
      ibtn("more", "Scene options", (ev) => menu(ev, [["chat", n ? `Notes (${n})` : "Leave a note", () => noteBox(head, `Notes on scene ${s.n}`)], ["file", pics.length ? "Choose its shots" : "Choose its shots", () => pickShots(e, head, s.n)], ["plus", pics.length ? "Make another shot for it" : "Make a shot for it", guard(async () => { await shotFor(e, s); toast("Added to the storyboard"); })], ["episode", "Add a scene below", guard(async () => { const [id] = await addLines(e, after, [{ t: "scene", title: "" }]); focusLine(id); })], ["voice", "Table read from here", () => tableRead(e, head.id)], ["trash", "Delete scene and its lines", guard(async () => { await bulkLines(e.id, { trash: [head.id, ...s.lines.map((l) => l.id)] }); toast("Deleted. Undo brings it back."); }), "bad"]]))) : h("div", { class: "schead" }, h("b", {}, "Notes"), h("span", { class: "sm muted" }, "Not counted in the length"));
    return h("section", { class: "scene" + (shut ? " shut" : ""), "data-scene": head?.id || "" }, top, shut ? h("p", { class: "sm muted peek" }, count(s.lines.length, "line")) : h("div", { class: "scbody" }, h("div", { class: "lns" }, s.lines.map((l) => lineRow(e, l, note)), adders), pics.length ? h("div", { class: "scpics" }, pics.map((x) => h("button", { type: "button", "aria-label": `Open shot ${ids.indexOf(x.id) + 1}`, onclick: () => openShot(x.id, ids) }, h("span", { class: "pic" }, pic(doc(x.data.file) || doc(x.data.preview)) || h("span", { class: "todo" }, icon("file"), "Needs a picture"), h("b", {}, String(ids.indexOf(x.id) + 1)))))) : null));
  }
  function pickShots(e, head, n) {
    const list = shots(e.id), on = new Set(list.filter((s) => s.data.scene === head.id).map((s) => s.id));
    if (!list.length) return toast("There are no shots yet. Make one from the scene's menu.");
    const d = modal(`Shots for scene ${n}`, [h("p", { class: "sm muted" }, "Tick the shots that belong to this scene."), h("div", { class: "grid small" }, list.map((s, i) => { const b = h("button", { type: "button", class: "tile choose", "aria-pressed": String(on.has(s.id)), onclick: () => { if (!on.delete(s.id)) on.add(s.id); b.setAttribute("aria-pressed", String(on.has(s.id))); } }, h("span", { class: "pic" }, pic(doc(s.data.file)) || icon("file")), h("span", { class: "sm" }, `${i + 1}. ${s.data.what || "Shot"}`)); return b; })), h("div", {}, btn("Save", guard(async () => { const set = list.filter((s) => on.has(s.id) !== (s.data.scene === head.id)).map((s) => ({ id: s.id, set: { scene: on.has(s.id) ? head.id : null } })); d.close(); if (set.length) await bulkLines(e.id, { set }); }), "hot"))], { cls: "wide" });
  }
  /** A new shot for a scene, placed after the shots of the scenes before it. */
  async function shotFor(e, s) {
    const heads = scenesOf(e.id).filter((x) => x.head).map((x) => x.head.id), at = heads.indexOf(s.head.id), list = shots(e.id), prev = list.filter((x) => heads.indexOf(x.data.scene) >= 0 && heads.indexOf(x.data.scene) <= at).pop(), say = s.lines.find((l) => l.data.t === "say" && l.data.text), act2 = s.lines.find((l) => l.data.t === "do" && l.data.text);
    const next = prev ? list[list.indexOf(prev) + 1]?.id : list.find((x) => heads.indexOf(x.data.scene) > at)?.id;
    return makeShot(e, next || null, { scene: s.head.id, what: act2?.data.text || s.head.data.title || "", secs: Math.max(3, Math.round(s.secs)), ...(say ? { say: say.id, line: noAsides(say.data.text) } : {}) });
  }
  /** The Line box in the shot window. It can be a line of the script, and then changing it here changes the script. */
  function shotLine(s, note, again) {
    const all = scenesOf(s.episode_id), mine = all.filter((x) => x.head && x.head.id === s.data.scene), pool = (mine.length ? mine : all).flatMap((x) => x.lines).filter((l) => l.data.t === "say" && l.data.text), l = doc(s.data.say); if (l && !pool.includes(l)) pool.unshift(l);
    const pickL = pool.length ? pick("Which script line", pool.map((x) => [x.id, `${speaker(x) || "Someone"}: ${x.data.text}`.slice(0, 90)]), l ? l.id : "", "Not from the script") : null;
    if (pickL) pickL.onchange = guard(async () => { await flush(); const x = doc(pickL.value); await api("doc/" + s.id, { set: { say: pickL.value, ...(x ? { line: noAsides(x.data.text) } : {}) } }); await sync(true); again(); });
    return h("div", { class: "stack" }, field(l ? `Line, ${speaker(l) || "someone"} (also changes the script)` : "Line", l ? auto(l, "text", h("textarea", { value: l.data.text || "", rows: 1 }), note) : auto(s, "line", h("textarea", { value: s.data.line || "", rows: 1 }), note)), pickL);
  }

  /** Moving lines and whole scenes by their handle, with a mouse or a finger. */
  function lineDrag(root, e) {
    root.addEventListener("pointerdown", (ev) => {
      const g = ev.target.closest("[data-grab]"); if (!g || ev.button || dragging) return; ev.preventDefault(); document.activeElement?.blur?.();
      const id = g.dataset.grab, l = doc(id); if (!l) return; const whole = l.data.t === "scene", block = whole ? scenesOf(e.id).find((s) => s.head?.id === id) : null, moving = whole ? [l, ...block.lines] : [l], y0 = ev.clientY; let x = ev.clientX, y = y0, on = false, ghost, drop, raf;
      const clear = () => root.querySelectorAll(".m-before,.m-after").forEach((n) => n.classList.remove("m-before", "m-after"));
      const aim = () => {
        clear(); drop = undefined;
        const cells = [...root.querySelectorAll(whole ? '.scene:not([data-scene=""])' : "[data-line]")]; if (!cells.length) return;
        const far = (r) => Math.max(r.top - y, 0, y - r.bottom), cell = cells.reduce((a, c) => (far(c.getBoundingClientRect()) < far(a.getBoundingClientRect()) ? c : a)), r = cell.getBoundingClientRect(), first = y < r.top + r.height / 2;
        if (whole) { const i = cells.indexOf(cell); drop = first ? cell.dataset.scene : cells[i + 1]?.dataset.scene || null; cell.classList.add(first ? "m-before" : "m-after"); }
        else if (cell.dataset.head != null) { const s = scenesOf(e.id), i = s.findIndex((q) => q.head?.id === cell.dataset.line); drop = folded.has(cell.dataset.line) ? s[i + 1]?.head?.id || null : lineAfter(e.id, cell.dataset.line); cell.classList.add("m-after"); }
        else { drop = first ? cell.dataset.line : lineAfter(e.id, cell.dataset.line); cell.classList.add(first ? "m-before" : "m-after"); }
      };
      const tick = () => { const up = 90 - y, down = y - (innerHeight - (innerWidth < 900 ? 130 : 70)); if (up > 0) scrollBy(0, -Math.min(16, up / 3)); else if (down > 0) scrollBy(0, Math.min(16, down / 3)); if (up > 0 || down > 0) aim(); raf = requestAnimationFrame(tick); };
      const lift = () => {
        on = dragging = true; document.body.classList.add("grabbing");
        if (whole) { const r = g.getBoundingClientRect().top; root.classList.add("sorting"); scrollBy(0, g.getBoundingClientRect().top - r); }
        root.querySelectorAll(whole ? ".scene" : "[data-line]").forEach((n) => { if ((whole ? n.dataset.scene : n.dataset.line) === id) n.classList.add("lifted"); });
        ghost = h("div", { class: "ghost lineghost" }, whole ? `Scene ${block.n}. ${l.data.title || ""}` : `${l.data.t === "say" ? speaker(l) + ": " : ""}${l.data.t === "pause" ? "Pause" : l.data.text || ""}`); document.body.append(ghost); navigator.vibrate?.(12); raf = requestAnimationFrame(tick);
      };
      const move = (m) => { if (m.pointerId !== ev.pointerId) return; x = m.clientX; y = m.clientY; if (!on) { if (Math.abs(y - y0) < 5) return; lift(); } ghost.style.transform = `translate(${Math.min(x + 14, innerWidth - 240)}px,${y - 20}px)`; aim(); };
      const end = () => { cancelAnimationFrame(raf); clear(); ghost?.remove(); root.classList.remove("sorting"); root.querySelectorAll(".lifted").forEach((n) => n.classList.remove("lifted")); document.body.classList.remove("grabbing"); removeEventListener("pointermove", move); removeEventListener("pointerup", done); removeEventListener("pointercancel", stop); removeEventListener("keydown", key); dragging = false; };
      const stop = () => { drop = undefined; end(); }, key = (k) => { if (k.key === "Escape") stop(); };
      const done = guard(async (u) => {
        if (u.pointerId !== ev.pointerId) return; const to = drop, was = on; end(); if (!was || to === undefined) return;
        const mine = new Set(moving.map((q) => q.id)); let before = to; const flat = linesOf(e.id); if (before && mine.has(before)) { if (whole) return; before = lineAfter(e.id, id); }
        const i = flat.findIndex((q) => q.id === moving[moving.length - 1].id); if ((flat[i + 1]?.id || null) === (before || null)) return;
        const [at, rest] = orders(flat.filter((q) => !mine.has(q.id)), before, moving.length); await bulkLines(e.id, { set: [...rest, ...moving.map((q, k) => ({ id: q.id, set: { ord: at[k] } }))] });
      });
      addEventListener("pointermove", move); addEventListener("pointerup", done); addEventListener("pointercancel", stop); addEventListener("keydown", key);
    });
    return root;
  }

  /** Reads the script out loud, a different voice for each character, following along on the page. */
  function tableRead(e, from) {
    reading?.(); folded.clear(); draw();
    const all = linesOf(e.id), firstScene = all.findIndex((l) => l.data.t === "scene"), start = from ? all.findIndex((l) => l.id === from) : Math.max(0, firstScene), list = all.slice(start).filter((l) => l.data.t === "pause" || l.data.text);
    if (!list.length) return toast("Nothing to read yet.");
    let i = -1, timer, wait = null, off = false, held = false, acts = ls.get("readacts") !== "0"; const synth = window.speechSynthesis, people = [...new Set(list.filter((l) => l.data.t === "say").map(speaker))];
    const voices = () => (synth?.getVoices() || []).filter((v) => /^en/i.test(v.lang) && !/novelty|bells|bad news|good news|bubbles|cellos|organ|trinoids|whisper|zarvox|wobble|jester|boing|albert|superstar/i.test(v.name));
    const PITCH = [1.35, 0.7, 1.6, 0.9, 0.5, 1.15, 1.8], RATE = [1.08, 0.9, 1.02, 0.82, 1.12, 1];
    const where = h("span", { class: "grow sm" }), hold = ibtn("pause", "Pause", () => { held = !held; hold.replaceChildren(icon(held ? "play" : "pause")); hold.setAttribute("aria-label", held ? "Go on" : "Pause"); if (held) { clearTimeout(timer); wait = null; synth?.cancel(); } else { i--; next(); } });
    const both = h("button", { type: "button", class: "btn small", "aria-pressed": String(acts), onclick: () => { acts = !acts; ls.set("readacts", acts ? "1" : "0"); both.setAttribute("aria-pressed", String(acts)); } }, "Read the action too");
    const bar = h("div", { class: "reader", role: "region", "aria-label": "Table read" }, hold, where, both, ibtn("close", "Stop reading", () => stop()));
    const mark = (id) => { app.querySelectorAll(".now").forEach((n) => n.classList.remove("now")); const r = id && rowOf(id); if (r) { r.classList.add("now"); const b = r.getBoundingClientRect(); if (b.top < 120 || b.bottom > innerHeight - 190) r.scrollIntoView({ block: "center", behavior: "smooth" }); } };
    const stop = () => { if (off) return; off = true; clearTimeout(timer); wait = null; synth?.cancel(); mark(null); bar.remove(); reading = null; if (stale) draw(); };
    const next = () => {
      if (off || held) return; clearTimeout(timer); i++; if (i >= list.length) return stop();
      const l = doc(list[i].id); if (!l) return next(); const d = l.data; mark(l.id); where.textContent = d.t === "say" ? `${speaker(l) || "Someone"} is talking` : d.t === "pause" ? "Pause" : "Action";
      if (d.t === "pause") { timer = setTimeout(next, (Number(d.secs) || 1) * 1000); return; }
      const vs = voices(), quietly = d.t === "do" && !acts;
      if (quietly || !vs.length) { timer = setTimeout(next, quietly ? 900 : secsOf(l) * 1000); return; }
      const say = d.t === "say", p = people.indexOf(speaker(l)), u = new SpeechSynthesisUtterance(noAsides(d.text) || d.text); u.voice = say ? vs[(p + 1) % vs.length] : vs[0]; u.lang = u.voice.lang; u.pitch = say ? PITCH[p % PITCH.length] : 1; u.rate = say ? RATE[p % RATE.length] : 1.05;
      const me = (wait = {}), go2 = () => { if (wait === me) { wait = null; timer = setTimeout(next, 180); } }; u.onend = go2; u.onerror = go2; synth.speak(u); timer = setTimeout(() => { if (wait === me) { synth.cancel(); go2(); } }, secsOf(l) * 2500 + 5000);
    };
    reading = stop; document.body.append(bar); synth?.getVoices(); if (voices().length || !synth) next(); else setTimeout(next, 700);
  }

  function scriptPage(e, note) {
    const pitch = h("div", { class: "stack" }, h("h3", {}, "Pitch"), quiet(e, "pitch", note, { placeholder: "What happens, and why is it funny?", "aria-label": "Pitch" }, true)), list = linesOf(e.id);
    if (!list.length && e.data.script && !e.data.split) { sortScript(e); return [pitch, h("p", { class: "muted" }, "Sorting your script into scenes...")]; }
    const startOver = guard(async () => { const ids = await addLines(e, null, [{ t: "scene", title: "" }, { t: "say", text: "", who: "", by: "" }]); focusLine(ids[0]); });
    const more = (ev) => menu(ev, [["clock", "Older versions", oldScripts(e)], ["copy", "Copy the script", copy(() => toText(e.id))]]);
    if (!list.length) return [pitch, none("episode", "No script yet. Start with a scene, or paste one you already have.", "Start the first scene", startOver), h("div", { class: "row mid" }, btn([icon("text"), "Paste a script"], () => textBox(e)), e.data.script || e.data.split ? btn([icon("clock"), "Older versions"], oldScripts(e)) : null)];
    const sc = scenesOf(e.id), heads = sc.filter((s) => s.head), secs = heads.length ? heads.reduce((a, s) => a + s.secs, 0) : sc[0].secs, has = new Set(shots(e.id).map((s) => s.data.scene)), bare = heads.filter((s) => !has.has(s.head.id)), allShut = heads.length && heads.every((s) => folded.has(s.head.id));
    const back = h("button", { type: "button", class: "btn small", disabled: !undo.length, "aria-label": "Undo the last change", onclick: guard(async () => { const f = undo.pop(); if (f) await f(); }) }, icon("undo"), isWide() ? "Undo" : "");
    const root = h("div", { class: "script stack" }, h("div", { class: "row end" }, h("div", { class: "row" }, btn([icon("voice"), "Table read"], () => tableRead(e), "hot"), back, btn([icon("text"), "Plain text"], () => textBox(e), "small")), h("div", { class: "row" }, heads.length > 1 && btn(allShut ? "Open all" : "Fold all", () => { if (allShut) folded.clear(); else heads.forEach((s) => folded.add(s.head.id)); draw(); }, "small"), ibtn("more", "Script options", more))),
      h("p", { class: "muted sm" }, `${count(heads.length, "scene")}, about ${clock(Math.round(secs))} long. Press Enter for the next line. Drag the dots to move things.`),
      sc.map((s) => sceneBox(e, s, note)),
      h("div", { class: "row" }, btn([icon("plus"), "Add a scene"], guard(async () => { const [id] = await addLines(e, null, [{ t: "scene", title: "" }]); focusLine(id); }), "hot"), bare.length ? btn([icon("file"), bare.length === heads.length ? "Make a storyboard from this script" : `Make shots for ${count(bare.length, "scene")} without one`], guard(async () => { for (const s of bare) await shotFor(e, scenesOf(e.id).find((x) => x.head?.id === s.head.id)); toast(`Added ${count(bare.length, "shot")} to the storyboard`); })) : null));
    return [pitch, lineDrag(root, e)];
  }

  /** Loads a JSON file of shows, characters, episodes and links to finished files. Safe to run twice. */
  function starter() {
    const input = h("input", { type: "file", accept: ".json,application/json" }), out = h("div", { class: "stack" });
    input.onchange = guard(async () => {
      const pack = JSON.parse(await input.files[0].text());
      if (pack.app !== "workhouse-starter" || !Array.isArray(pack.docs)) throw new Error("That is not a starter pack file.");
      const all = [...(pack.docs || []), ...(pack.files || [])], bar = h("progress", { max: all.length, value: 0 }), msg = h("p"); out.replaceChildren(msg, bar);
      const bad = []; input.disabled = true;
      for (const d of all) {
        msg.textContent = `Adding ${d.data?.title || d.data?.name || d.name || "..."}`;
        try { await api(d.url ? "import" : "doc", { ...d, quiet: true }); } catch (e) { if (e.login) throw e; bad.push(`${d.name || d.data?.title}: ${e.message}`); }
        bar.value++;
      }
      for (const [name, text] of Object.entries(pack.kit || {})) { msg.textContent = `Adding the wireframe player: ${name}`; try { await api("kit", { name, text }); kit0 = null; } catch (e) { bad.push(`${name}: ${e.message}`); } }
      for (const c of pack.set || []) { try { const d = doc(c.id); if (d && !Object.keys(c.set).some((k) => d.data[k])) await api("doc/" + c.id, { set: c.set }); } catch (e) { bad.push(`${c.id}: ${e.message}`); } }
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
  /** The show the menu points at: the one picked, else the one worked on last. */
  const myShow = () => { const v = ls.get("show"); if (v === "all") return ""; if (doc(v)?.kind === "show") return v; return by("episode").filter((e) => e.data.stage !== "Done" && doc(e.show_id)).sort((a, b) => b.updated_at - a.updated_at)[0]?.show_id || by("show")[0]?.id || ""; };
  function head() {
    const r = route(), seen = Number(ls.get("chat") || 0), fresh = r.key === "chat" ? 0 : comments("chat").filter((c) => c.id > seen && c.email !== S.me.email).length, notes = waiting().length, s = doc(myShow()), base = s ? "show-" + s.id : "show-all";
    document.title = (notes ? `(${notes}) ` : "") + "The Workhouse";
    document.body.classList.add("one");
    const on = r.key === "home" ? "home" : r.key === "crew" ? "crew" : r.key === "pick" ? "pick" : r.key === "character" || (r.key === "show" && r.tab === "characters") ? "cast" : r.key === "episode" || r.key === "file" || (r.key === "show" && (!r.tab || r.tab === "episodes")) ? "eps" : "more";
    const faces = () => S.members.filter((m) => m.last_seen).sort((a, b) => Number(a.email === S.me.email) - Number(b.email === S.me.email)).map((m) => { const here = S.now - m.last_seen < 45000, f = face(m.email, here ? "" : "away"); f.title = here ? `${m.name} is here` : `${m.name} was here ${ago(m.last_seen)}`; return f; });
    const working = turns().filter(turnOn).length;
    const k = JSON.stringify([on, base, s && title(s), fresh, notes, working, toPick().length, by("show").map((x) => [x.id, title(x)]), S.members.map((m) => [m.email, m.name, S.now - m.last_seen < 45000])]);
    if (head.k === k) return; head.k = k;
    const item = (key, hash, ic, t, n) => h("a", { href: "#" + hash, "aria-current": on === key ? "page" : null }, icon(ic), h("span", {}, t), n ? h("b", {}, String(n)) : null);
    const nav = () => [item("home", "home", "home", "Home", notes), item("pick", "pick", "idea", "Ideas", toPick().length), item("eps", base + "/episodes", "episode", "Episodes"), item("cast", base + "/characters", "character", "Cast"), item("crew", "crew", "star", "Crew", working), item("more", "more", "more", "More", fresh)];
    const pickShow = (id) => () => { ls.set("show", id); head.k = null; if (route().key === "home") draw(); else go("home"); };
    const shows = by("show").length ? h("button", { type: "button", class: "showbtn", "aria-label": `Show: ${s ? title(s) : "All shows"}. Change it`, onclick: (ev) => menu(ev, [...by("show").map((x) => [h("span", { class: "chip" }, pic(doc(x.data.cover)) || blank(x.id, "shows")), title(x), pickShow(x.id)]), ["shows", "All shows", pickShow("all")], ["plus", "New show", () => add("show")]]) }, h("span", {}, s ? title(s) : "All shows"), icon("caret")) : null;
    $("#side").replaceChildren();
    $("#bar").replaceChildren(h("a", { class: "logo", href: "#home", "aria-label": "The Workhouse" }, h("img", { src: "/workhouse/icon.svg", alt: "", width: 34, height: 34 }), h("span", {}, "The Workhouse")), h("nav", { "aria-label": "Main" }, nav()), shows, ibtn("search", "Search", finder), h("a", { class: "here", href: "#people", "aria-label": "People and settings" }, faces()));
    $("#tabs").replaceChildren(...nav());
  }
  let lastHash;
  function draw() { stackMap = null;
    if (!S.me) return;
    stale = false;
    const hash = location.hash.slice(1) || "home", r = route();
    if (reading && hash !== lastHash) reading();
    if (lastHash && lastHash.split("/")[0] !== hash.split("/")[0]) undo.length = 0;
    let out;
    // The menu follows the show you are in.
    { const d0 = doc(r.id), sid = d0?.kind === "show" ? d0.id : d0?.show_id; if (sid && doc(sid)?.kind === "show" && ls.get("show") !== "all") ls.set("show", sid); }
    if (r.key === "file") { const f = doc(r.id); out = showPage(doc(f?.show_id), "files"); if (hash !== lastHash) setTimeout(() => openFile(r.id), 0); }
    else if (r.key === "show") out = r.id === "all" ? showPage(null, r.tab) : doc(r.id)?.kind === "show" ? showPage(doc(r.id), r.tab) : null;
    else if (r.key === "crew") out = crewPage(r.id);
    else if (r.key === "spend") out = spendPage();
    else if (r.id) { const d = doc(r.id); out = d?.kind === r.key ? { episode: episodePage, character: characterPage, guide: guidePage }[r.key]?.(d, r.tab) : null; }
    else out = (pages[r.key] || pages.home)();
    if (!out) out = [none("home", "That was moved to the trash or does not exist."), h("div", { class: "row mid" }, btn("Go home", () => go("home")))];
    head();
    if (r.key === "home") out.splice(1, 0, noteBar(true), jobBar()); else out.unshift(noteBar(), jobBar());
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
  addEventListener("beforeunload", (e) => { if (made.size) e.preventDefault(); });
  // Drop files anywhere on the page to add them.
  const hasFiles = (e) => e.dataTransfer?.types?.includes("Files");
  addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); document.body.classList.add("dropping"); } });
  addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("dropping"); });
  /** Files dropped or pasted: into the open Upload box, onto a shot, or into a new Upload box. */
  function arrive(list, f) {
    const open = [...document.querySelectorAll("dialog[open]")].pop();
    if (open?.take) return open.take(list);
    const c = ctx();
    if (f) return upload({ ...c, type: "shot", then: (id) => change([[f, { file: id }]]) }, [list[0]]);
    upload(c, list);
  }
  addEventListener("drop", (e) => { document.body.classList.remove("dropping"); if (!e.dataTransfer?.files?.length) return; e.preventDefault(); arrive([...e.dataTransfer.files], e.target.closest?.("[data-shot]")?.dataset.shot); });
  addEventListener("paste", (e) => { const l = [...(e.clipboardData?.files || [])]; if (!l.length || (e.target.closest?.("input,textarea") && e.clipboardData.getData("text/plain"))) return; e.preventDefault(); arrive(l); });

  sync().catch((e) => { document.body.classList.add("shut"); app.replaceChildren(h("div", { class: "empty" }, h("h2", {}, e.status === 403 ? "Not on the list yet" : "Could not open the Workhouse"), h("p", {}, e.message), btn("Try again", () => location.reload(), "hot"), h("a", { href: "/cdn-cgi/access/logout" }, "Sign in with a different email"))); });
  setInterval(() => { if (!document.hidden && S.me) sync().catch((e) => { if (e.login) toast(e.message); }); }, 12000);
})();
