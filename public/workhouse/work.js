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
  const TABS = [["home", "Home"], ["episodes", "Episodes"], ["ideas", "Ideas"], ["files", "Files"], ["characters", "Characters"], ["prompts", "Prompts"], ["todo", "To-do"], ["chat", "Chat"], ["people", "People"]];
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
  const shots = (ep) => by("shot").filter((s) => s.episode_id === ep).sort((a, b) => (a.data.ord || 0) - (b.data.ord || 0));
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
  let stale = false;
  const typing = () => { const a = document.activeElement; return !!document.querySelector("dialog[open]") || (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) || [...document.querySelectorAll("video,audio")].some((v) => !v.paused); };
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

  // ---- windows ------------------------------------------------------------
  function modal(heading, kids, o = {}) {
    const d = h("dialog", { class: o.wide ? "wide" : "", "aria-label": heading });
    d.append(h("div", { class: "dlg" }, h("div", { class: "head" }, h("h2", {}, heading), !o.stuck && btn("Close", () => d.close(), "small")), kids));
    d.addEventListener("cancel", (e) => { if (o.stuck) e.preventDefault(); });
    d.addEventListener("close", async () => { d.querySelectorAll("video,audio").forEach((v) => v.pause()); await flush(); if (d.contains($("#toast"))) document.body.append($("#toast")); d.remove(); o.closed?.(); if (!document.querySelector("dialog[open]")) sync(true).catch(() => {}); });
    document.body.append(d); d.showModal();
    return d;
  }
  const sure = (q, yes) => new Promise((r) => { let ok = false; const d = modal(q, h("div", { class: "row" }, btn(yes, () => { ok = true; d.close(); }, "hot"), btn("Cancel", () => d.close())), { closed: () => r(ok) }); });
  const pick = (label, list, val, none) => { const s = h("select", { "aria-label": label }, none && h("option", { value: "" }, none), list.map(([v, t]) => h("option", { value: v }, t))); s.value = val || ""; return s; };
  const showPick = (val) => pick("Show", by("show").map((s) => [s.id, title(s)]), val ?? curShow(), "No show yet");
  const epPick = (val) => pick("Episode", by("episode").map((e) => [e.id, title(e)]), val, "No episode");
  const curShow = () => { const v = ls.get("show") || ""; return doc(v) ? v : ""; };
  const inShow = (d) => !curShow() || d.show_id === curShow();
  function showFilter() {
    if (by("show").length < 2) return null;
    const s = pick("Which show", by("show").map((x) => [x.id, title(x)]), curShow(), "All shows");
    s.style.maxWidth = "260px"; s.onchange = () => { ls.set("show", s.value); draw(); };
    return s;
  }

  /** One small form for everything you can add. */
  const FORMS = {
    idea: ["Drop an idea", [["title", "The idea in one line"], ["text", "Say more (optional)", 1]]],
    episode: ["New episode", [["title", "Working title"], ["pitch", "What happens?", 1]]],
    character: ["New character", [["name", "Name"], ["role", "Who are they? (the grump, the hero...)"], ["about", "Personality, habits, running jokes", 1], ["voice", "How do they sound?"], ["prompt", "Look, written as a prompt", 1]]],
    prompt: ["Save a prompt", [["title", "What it makes"], ["prompt", "The prompt", 1], ["model", "Which tool or model"], ["notes", "What worked, what didn't", 1]]],
    task: ["New to-do", [["title", "What needs doing?"]]],
    show: ["New show", [["title", "Show name"], ["about", "What is it, and who is it for?", 1]]],
  };
  function add(kind, preset = {}) {
    const [head, fields] = FORMS[kind];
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
      const main = data.title || data.name;
      if (!main) { toast("Give it a name first."); return; }
      if (kind === "episode") data.stage = data.stage || "Idea";
      if (kind === "task") Object.assign(data, { who: who.value, due: due.value, done: false });
      const r = await api("doc", { kind, data, show_id: show ? show.value : null, episode_id: ep ? ep.value : preset.episode_id });
      d.close(); await refresh();
      if (kind === "episode" || kind === "character") location.hash = `${kind}-${r.id}`;
      else toast("Added");
      preset.then?.(r.id);
    }) }, inputs, show && field("Show", show), ep && field("Episode", ep), who && field("Who", who), due && field("Due", due), h("button", { class: "btn hot" }, "Save")));
    inputs[0].lastChild.focus();
  }
  function addMenu() {
    const go = (fn) => () => { d.close(); fn(); };
    const d = modal("What are you adding?", h("div", { class: "grid" }, [
      ["An idea", () => add("idea")], ["Pictures, clips or an episode", () => upload()], ["A drawing", () => sketch()], ["An episode", () => add("episode")],
      ["A character", () => add("character")], ["A prompt", () => add("prompt")], ["A to-do", () => add("task")], ["A show", () => add("show")],
    ].map(([t, fn]) => h("button", { type: "button", class: "card", onclick: go(fn) }, h("h3", {}, t)))));
  }

  // ---- uploading ----------------------------------------------------------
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
  function upload(preset = {}, list) {
    const show = showPick(preset.show_id), ep = epPick(preset.episode_id), type = pick("What is it", Object.entries(TYPES), preset.type || "", "Work it out for me");
    const out = h("div", { class: "stack" }), input = h("input", { type: "file", multiple: true, hidden: true });
    const go = async (fs) => {
      for (const f of fs) {
        const bar = h("progress", { max: 1, value: 0 }), line = h("div", {}, h("p", {}, `${f.name} (${size(f.size)})`), bar);
        out.append(line);
        try {
          const id = await sendFile(f, { show_id: show.value || null, episode_id: ep.value || null, title: f.name.replace(/\.[^.]+$/, ""), data: { type: type.value || guess(f), character: preset.character || "" } }, (p) => { bar.value = p; });
          line.replaceChildren(h("p", {}, `${f.name}: added`)); await preset.then?.(id);
        } catch (e) { line.replaceChildren(h("p", {}, `${f.name}: ${e.message}`), btn("Try again", () => { line.remove(); go([f]); }, "small")); }
      }
      input.value = "";
    };
    input.onchange = () => go([...input.files]);
    const link = h("input", { placeholder: "https://...", inputmode: "url" });
    const zone = h("div", { class: "drop", ondragover: (e) => { e.preventDefault(); zone.classList.add("over"); }, ondragleave: () => zone.classList.remove("over"), ondrop: (e) => { e.preventDefault(); zone.classList.remove("over"); go([...e.dataTransfer.files]); } },
      h("h3", {}, "Pictures, clips, sound, full episodes"), h("p", { class: "muted sm" }, "Up to 3 GB each. Keep this page open until it says added."), btn("Choose files", () => input.click(), "hot"), input);
    modal("Add files", h("div", { class: "stack" }, h("div", { class: "row" }, h("div", { class: "grow" }, field("Show", show)), h("div", { class: "grow" }, field("Episode", ep)), h("div", { class: "grow" }, field("What is it?", type))), zone, out,
      h("details", {}, h("summary", {}, "From a Higgsfield link, or a huge file on the Synology"), h("div", { class: "stack", css: { "margin-top": "12px" } },
        field("Higgsfield file link", link), btn("Bring it in", guard(async () => {
          toast("Copying it to the Synology..."); const r = await api("import", { url: link.value.trim(), show_id: show.value || null, episode_id: ep.value || null, data: { type: type.value || "concept" } });
          await refresh(); const f = doc(r.id); if (f) { f.data.type = f.data.type || guess({ type: f.data.mime }); await sendThumb(f.id, await makeThumb(src(f), f.data.mime)); } link.value = ""; toast("Added");
        })), btn("Look in the Synology drop folder", guard(async () => {
          const r = await api("drop"); dropBox.replaceChildren(h("p", { class: "sm muted" }, `Copy files into ${r.folder} with Finder, then look here.`), r.files.length ? r.files.map((f) => h("div", { class: "row end" }, `${f.name} (${size(f.size)})`, btn("Add", guard(async (e) => { const b = e.target; b.disabled = true; await api("drop", { name: f.name, show_id: show.value || null, episode_id: ep.value || null, data: { type: type.value || "episode" } }); b.textContent = "Added"; }), "small"))) : h("p", {}, "Nothing new in there."));
        })), dropBox))));
    if (list) go(list);
  }
  const dropBox = h("div", { class: "stack" });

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
      }), "hot"))], { wide: true });
  }

  // ---- shared pieces ------------------------------------------------------
  function talk(id, player, placeholder = "Say something") {
    const list = comments(id), box = h("textarea", { placeholder, rows: 2, maxlength: 5000, "aria-label": "Comment", css: { "min-height": "62px" } });
    box.value = drafts.get(id) || ""; box.oninput = () => drafts.set(id, box.value);
    const pin = player && h("input", { type: "checkbox" }), pinT = h("span", {}, "Pin to this moment in the video");
    if (pin) pin.onchange = () => { player.pause(); pinT.textContent = pin.checked ? `Pinned to ${clock(player.currentTime)}` : "Pin to this moment in the video"; };
    const msgs = h("div", { class: "msgs" });
    const paint = () => msgs.replaceChildren(...comments(id).map((c) => h("div", { class: "msg" + (c.done ? " done" : "") }, face(c.email), h("div", {}, h("p", { class: "sm muted" }, h("strong", {}, name(c.email)), " " + ago(c.created_at)),
      c.timecode != null && h("button", { type: "button", class: "link", onclick: () => { if (player) { player.currentTime = c.timecode; player.play(); } } }, "At " + clock(c.timecode)), h("div", { class: "body" }, c.body),
      h("div", { class: "row" }, id !== "chat" && h("button", { type: "button", class: "link", onclick: guard(async () => { await api(`comment/${c.id}/done`, {}); await sync(true); paint(); }) }, c.done ? "Reopen" : "Mark done"),
        c.email === S.me.email && h("button", { type: "button", class: "link", onclick: guard(async () => { await api(`comment/${c.id}/delete`, {}); await sync(true); paint(); }) }, "Delete"))))));
    paint();
    const send = btn("Send", guard(async () => {
      if (!box.value.trim()) return; send.disabled = true;
      try { await api("comment", { doc_id: id, body: box.value, timecode: pin?.checked ? player.currentTime : null }); box.value = ""; drafts.delete(id); if (pin) { pin.checked = false; pin.onchange(); } await sync(true); paint(); if (id === "chat") $("#chatend")?.scrollIntoView(); } finally { send.disabled = false; }
    }), "hot");
    box.onkeydown = (e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) send.click(); };
    return h("div", { class: "stack" }, list.length || id === "chat" ? null : h("p", { class: "muted sm" }, "No comments yet."), msgs, box, h("div", { class: "row end" }, pin ? h("label", { class: "row sm" }, pin, pinT) : h("span"), send));
  }
  const heart = (d) => { const v = votes(d.id), mine = v.some((x) => x.email === S.me.email); return btn(`${mine ? "Liked" : "Like"}${v.length ? " " + v.length : ""}`, act((e) => { e.preventDefault(); e.stopPropagation(); return api(`doc/${d.id}/vote`, {}); }), "small " + (mine ? "on" : ""), { title: v.map((x) => name(x.email)).join(", "), "aria-pressed": String(mine) }); };
  const copy = (text) => guard(async () => { await navigator.clipboard.writeText(text); toast("Copied"); });
  const trash = (d, then) => btn("Move to trash", guard(async () => { if (!(await sure(`Move "${title(d)}" to the trash?`, "Move to trash"))) return; await api(`doc/${d.id}/trash`, {}); then?.(); await refresh(); toast("In the trash. You can bring it back from People."); }), "small bad");
  const older = (d, key, el) => btn("Older versions", guard(async () => {
    await flush(); const r = await api(`versions/${d.id}?field=${key}`);
    const m = modal("Older versions", r.versions.length ? r.versions.map((v) => h("div", { class: "card" }, h("div", { class: "row end" }, h("strong", {}, `${name(v.email)}, ${new Date(v.created_at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`), btn("Bring back", () => { el.value = v.value; el.dispatchEvent(new Event("change")); m.close(); toast("Brought back. The newer one is saved here too."); }, "small")), h("div", { class: "pre" }, v.value))) : h("p", {}, "No older versions yet. They are saved as you write."));
  }), "small");
  function tile(f) {
    const t = thumb(f), n = comments(f.id).length;
    return h("button", { type: "button", class: "tile", onclick: () => openFile(f.id) }, h("div", { class: "pic" }, t ? h("img", { src: t, alt: "", loading: "lazy" }) : (f.data.path || "").split(".").pop().toUpperCase().slice(0, 5), isVid(f) && h("i", {}, "Play")), h("div", { class: "cap" }, h("strong", {}, title(f)), h("span", { class: "sm muted" }, [TYPES[f.data.type] || "File", n && `${n} comment${n > 1 ? "s" : ""}`].filter(Boolean).join(" · "))));
  }
  const grid = (list, none) => (list.length ? h("div", { class: "grid" }, list.map(tile)) : none);
  function openFile(id) {
    const f = doc(id); if (!f) return toast("That file is in the trash.");
    let player;
    const media = isImg(f) ? h("img", { src: src(f), alt: title(f) }) : isVid(f) ? (player = h("video", { src: src(f), controls: true, playsinline: true, preload: "metadata", poster: thumb(f) })) : isAud(f) ? (player = h("audio", { src: src(f), controls: true })) : h("p", { css: { padding: "24px", color: "#fff" } }, "No preview for this kind of file.");
    const set = (k) => (e) => guard(() => api("doc/" + f.id, k === "show_id" || k === "episode_id" ? { [k]: e.target.value || null } : { set: { [k]: e.target.value } }))();
    const type = pick("Kind", Object.entries(TYPES), f.data.type || "other"), show = showPick(f.show_id || ""), ep = epPick(f.episode_id), ch = pick("Character", by("character").map((c) => [c.id, title(c)]), f.data.character, "No character");
    type.onchange = set("type"); show.onchange = set("show_id"); ep.onchange = set("episode_id"); ch.onchange = set("character");
    const cover = (d, label) => d && isImg(f) || (d && f.data.thumb) ? btn(label, guard(async () => { await api("doc/" + d.id, { set: { cover: f.id } }); toast("Done"); }), "small") : null;
    const d = modal(title(f), [h("div", { class: "stage" }, media),
      h("div", { class: "row" }, heart(f), h("a", { class: "btn small", href: src(f) + "?download=1", download: "" }, "Download"), isImg(f) && btn("Draw on top", () => { d.close(); sketch({}, f); }, "small"), cover(doc(f.episode_id), "Use as episode cover"), cover(doc(f.data.character), "Use as character picture"), cover(doc(f.show_id), "Use as show cover"), trash(f, () => d.close())),
      h("p", { class: "sm muted" }, `Added by ${name(f.created_by)}, ${ago(f.created_at)} · ${size(f.data.size)}`),
      h("div", { class: "two" }, h("div", { class: "stack" }, h("h3", {}, "Talk about it"), talk(f.id, isVid(f) || isAud(f) ? player : null)), h("div", { class: "stack" }, h("h3", {}, "Details"), field("Name", auto(f, "name", h("input", { value: f.data.name || "" }))), field("Kind", type), field("Show", show), field("Episode", ep), field("Character", ch), field("Prompt that made it", auto(f, "prompt", h("textarea", { value: f.data.prompt || "" }))), f.data.prompt && btn("Copy prompt", copy(f.data.prompt), "small")))], { wide: true });
  }
  const chooseFile = (heading, then, preset) => { const list = files((f) => isImg(f) || isVid(f)); const d = modal(heading, [h("div", { class: "row" }, btn("Upload new", () => { d.close(); upload({ ...preset, then }); }, "hot"), btn("Draw it", () => { d.close(); sketch({ ...preset, then }); })), list.length ? h("div", { class: "grid" }, list.map((f) => { const t = tile(f), n = t.cloneNode(true); n.addEventListener("click", guard(async () => { await then(f.id); d.close(); })); return n; })) : h("p", { class: "muted" }, "No pictures yet.")], { wide: true }); };

  // ---- pages --------------------------------------------------------------
  const top = (t, ...kids) => h("div", { class: "row end" }, h("h1", {}, t), h("div", { class: "row" }, kids));
  const none = (t, label, fn) => h("div", { class: "empty" }, h("p", {}, t), label && btn(label, fn, "hot"));
  const epCard = (e, drag) => {
    const cov = doc(e.data.cover), n = comments(e.id).length, s = shots(e.id).length;
    return h("a", { class: "card", href: "#episode-" + e.id, draggable: drag ? "true" : null, ondragstart: drag && ((ev) => ev.dataTransfer.setData("text/plain", e.id)) }, cov && thumb(cov) && h("img", { class: "cover", src: thumb(cov), alt: "", loading: "lazy" }), h("strong", {}, title(e)), h("div", { class: "row" }, showTag(e.show_id), e.data.date && h("span", { class: "sm muted" }, dateText(e.data.date)), (n || s) ? h("span", { class: "sm muted" }, [s && `${s} shots`, n && `${n} comments`].filter(Boolean).join(" · ")) : null));
  };
  function taskRow(t) {
    const today = new Date(); const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    const late = t.data.due && !t.data.done && t.data.due < iso;
    return h("div", { class: "task" + (t.data.done ? " done" : "") }, h("input", { type: "checkbox", checked: t.data.done, "aria-label": "Done: " + title(t), onchange: act((e) => api("doc/" + t.id, { set: { done: e.target.checked } })) }), h("div", { class: "grow t" }, title(t), h("div", { class: "sm muted" }, [doc(t.episode_id) && title(doc(t.episode_id)), t.data.due && (late ? "Late, was due " : "Due ") + dateText(t.data.due)].filter(Boolean).join(" · "))), t.data.who && face(t.data.who), h("button", { type: "button", class: "link", "aria-label": "Remove " + title(t), onclick: act(() => api(`doc/${t.id}/trash`, {})) }, "Remove"));
  }
  const place = (l) => { if (l.doc_id === "chat") return "#chat"; const d = doc(l.doc_id); if (!d) return null; return { episode: "#episode-" + d.id, character: "#character-" + d.id, idea: "#ideas", prompt: "#prompts", task: "#todo", show: "#home", shot: "#episode-" + d.episode_id, file: "#file-" + d.id }[d.kind]; };

  const pages = {
    home() {
      const shows = by("show"), mine = by("task").filter((t) => !t.data.done && (!t.data.who || t.data.who === S.me.email)), eps = by("episode").filter((e) => e.data.stage !== "Done").sort((a, b) => b.updated_at - a.updated_at).slice(0, 4);
      const next = by("episode").filter((e) => e.data.date && e.data.stage !== "Done").sort((a, b) => a.data.date.localeCompare(b.data.date)).slice(0, 5), done = files((f) => f.data.type === "episode").slice(0, 6);
      return [top(`Hey ${S.me.name}`),
        shows.length ? h("div", { class: "shows" }, shows.map((s) => { const cov = doc(s.data.cover), p = cov && thumb(cov), n = by("episode").filter((e) => e.show_id === s.id).length; return h("a", { class: "show" + (p ? " pic" : ""), href: "#show-" + s.id, css: showCss(s.id) }, p && h("img", { src: isImg(cov) ? src(cov) : p, alt: "" }), h("h2", {}, title(s)), h("p", {}, `${n} episode${n === 1 ? "" : "s"}, ${files((f) => f.show_id === s.id).length} files`)); }))
          : h("div", { class: "empty" }, h("h2", {}, "Start with a show"), h("p", {}, "Make a show, then fill it with ideas, characters, scripts and clips. Got a starter pack file? Load it here."), h("div", { class: "row" }, btn("New show", () => add("show"), "hot"), btn("Load a starter pack", starter))),
        h("div", { class: "two" }, h("div", { class: "stack" }, h("h2", {}, "Working on now"), eps.length ? h("div", { class: "shows" }, eps.map((e) => epCard(e))) : none("No episodes in the works yet.", "New episode", () => add("episode")), done.length ? [h("h2", { css: { "margin-top": "14px" } }, "Watch"), grid(done)] : null, next.length ? [h("h2", { css: { "margin-top": "14px" } }, "Coming up"), next.map((e) => h("a", { class: "card", href: "#episode-" + e.id }, h("div", { class: "row end" }, h("strong", {}, title(e)), dateText(e.data.date))))] : null),
          h("div", { class: "stack" }, h("h2", {}, "Your to-dos"), mine.length ? h("div", {}, mine.slice(0, 6).map(taskRow)) : h("p", { class: "muted" }, "Nothing waiting on you."), h("div", {}, btn("Add a to-do", () => add("task"), "small")), h("h2", { css: { "margin-top": "14px" } }, "What's new"), h("div", { class: "log" }, S.log.slice(0, 14).map((l) => { const to = place(l); return h(to ? "a" : "div", to ? { href: to } : {}, face(l.email), h("span", {}, h("strong", {}, name(l.email)), " " + l.text, h("span", { class: "sm muted" }, " " + ago(l.created_at)))); })), !S.log.length && h("p", { class: "muted" }, "Everything you all do shows up here.")))];
    },
    episodes() {
      const list = by("episode").filter(inShow);
      return [top("Episodes", showFilter(), btn("New episode", () => add("episode"), "hot")), list.length ? h("div", { class: "board" }, STAGES.map((st) => { const l = list.filter((e) => (e.data.stage || "Idea") === st).sort((a, b) => b.updated_at - a.updated_at); const c = h("section", { class: "col", ondragover: (e) => { e.preventDefault(); c.classList.add("over"); }, ondragleave: () => c.classList.remove("over"), ondrop: act((e) => { e.preventDefault(); const id = e.dataTransfer.getData("text/plain"); if (doc(id)?.kind === "episode") return api("doc/" + id, { set: { stage: st } }); }) }, h("h3", {}, st, h("span", { class: "muted" }, String(l.length))), l.map((e) => epCard(e, true))); return c; })) : none("No episodes here yet. Turn an idea into one, or start fresh.", "New episode", () => add("episode"))];
    },
    ideas() {
      const list = by("idea").filter(inShow).sort((a, b) => votes(b.id).length - votes(a.id).length || b.created_at - a.created_at);
      const quick = h("input", { placeholder: "Type an idea and press Enter", maxlength: 200, "aria-label": "New idea", value: drafts.get("quick") || "", oninput: (e) => drafts.set("quick", e.target.value) });
      return [top("Ideas", showFilter()), h("form", { class: "row", onsubmit: act(async (e) => { e.preventDefault(); if (!quick.value.trim()) return; await api("doc", { kind: "idea", show_id: curShow() || null, data: { title: quick.value.trim() } }); drafts.delete("quick"); quick.value = ""; }) }, h("div", { class: "grow" }, quick), h("button", { class: "btn hot" }, "Add"), btn("Longer one", () => add("idea"))),
        list.length ? h("div", { class: "shows" }, list.map((d) => h("div", { class: "card" }, h("h3", {}, title(d)), d.data.text && h("p", { css: { "white-space": "pre-wrap", "overflow-wrap": "anywhere" } }, d.data.text), h("p", { class: "sm muted" }, `${name(d.created_by)}, ${ago(d.created_at)}`), h("div", { class: "row" }, showTag(d.show_id), d.data.used && h("span", { class: "tag" }, "Made into an episode")), h("div", { class: "row" }, heart(d), btn(`Talk${comments(d.id).length ? " " + comments(d.id).length : ""}`, () => ideaBox(d), "small"), !d.data.used && btn("Make it an episode", guard(() => add("episode", { show_id: d.show_id || "", data: { title: title(d), pitch: d.data.text || "" }, then: (id) => api("doc/" + d.id, { set: { used: id } }) })), "small"))))) : none("No ideas yet. Bad ones count.")];
    },
    files() {
      const q = (drafts.get("fq") || "").toLowerCase(), t = drafts.get("ft") || "";
      const match = (f) => inShow(f) && (!t || f.data.type === t) && (!q || [title(f), f.data.prompt, doc(f.episode_id) && title(doc(f.episode_id)), doc(f.data.character) && title(doc(f.data.character))].join(" ").toLowerCase().includes(q));
      const box = h("div"), paint = () => box.replaceChildren(grid(files(match), by("file").length ? h("p", { class: "empty" }, "Nothing matches.") : none("Pictures, concept drawings, clips and finished episodes live here, stored on the Synology.", "Add files", () => upload())));
      const s = h("input", { type: "search", placeholder: "Search files", "aria-label": "Search files", value: drafts.get("fq") || "", oninput: () => { drafts.set("fq", s.value); clearTimeout(s.t); s.t = setTimeout(() => { const v = s.value.toLowerCase(); box.replaceChildren(grid(files((f) => inShow(f) && (!t || f.data.type === t) && [title(f), f.data.prompt || "", doc(f.episode_id) ? title(doc(f.episode_id)) : ""].join(" ").toLowerCase().includes(v)), h("p", { class: "empty" }, "Nothing matches."))); }, 200); } });
      const ty = pick("Kind", Object.entries(TYPES), t, "Every kind"); ty.onchange = () => { drafts.set("ft", ty.value); draw(); };
      paint();
      return [top("Files", btn("Draw", () => sketch()), btn("Add files", () => upload(), "hot")), h("div", { class: "row" }, h("div", { class: "grow" }, s), h("div", { class: "grow" }, ty), h("div", { class: "grow" }, showFilter())), box];
    },
    characters() {
      const list = by("character").filter(inShow);
      return [top("Characters", showFilter(), btn("New character", () => add("character"), "hot")), list.length ? h("div", { class: "grid" }, list.map((c) => { const p = doc(c.data.cover) || files((f) => f.data.character === c.id && (isImg(f) || f.data.thumb))[0]; return h("a", { class: "tile", href: "#character-" + c.id, css: { color: "inherit", "text-decoration": "none" } }, h("div", { class: "pic", css: { "aspect-ratio": "1" } }, p && thumb(p) ? h("img", { src: thumb(p), alt: "", loading: "lazy" }) : title(c).slice(0, 1)), h("div", { class: "cap" }, h("h3", {}, title(c)), h("span", { class: "sm muted" }, c.data.role || ""))); })) : none("Keep everyone's look, voice and habits in one place so they stay the same in every episode.", "New character", () => add("character"))];
    },
    prompts() {
      const list = by("prompt").filter(inShow).sort((a, b) => votes(b.id).length - votes(a.id).length || b.created_at - a.created_at);
      return [top("Prompts", showFilter(), btn("Save a prompt", () => add("prompt"), "hot")), list.length ? h("div", { class: "stack" }, list.map((p) => h("div", { class: "card" }, h("div", { class: "row end" }, h("h3", {}, title(p)), h("div", { class: "row" }, p.data.model && h("span", { class: "tag" }, p.data.model), showTag(p.show_id))), h("div", { class: "pre" }, p.data.prompt || ""), p.data.notes && h("p", {}, p.data.notes), h("div", { class: "row" }, btn("Copy", copy(p.data.prompt || ""), "small hot"), heart(p), btn("Edit", () => editBox(p, FORMS.prompt), "small"), btn(`Talk${comments(p.id).length ? " " + comments(p.id).length : ""}`, () => modal(title(p), talk(p.id)), "small"), trash(p))))) : none("Save the prompts that worked, and what you learned from the ones that didn't.", "Save a prompt", () => add("prompt"))];
    },
    todo() {
      const all = by("task").filter(inShow), open = all.filter((t) => !t.data.done).sort((a, b) => (a.data.due || "9").localeCompare(b.data.due || "9")), done = all.filter((t) => t.data.done).slice(-20).reverse();
      return [top("To-do", showFilter(), btn("New to-do", () => add("task"), "hot")), open.length ? h("div", {}, open.map(taskRow)) : none("All clear."), done.length ? h("details", {}, h("summary", {}, `Finished (${done.length})`), done.map(taskRow)) : null];
    },
    chat() { ls.set("chat", String(Math.max(0, ...comments("chat").map((c) => c.id)))); setTimeout(() => $("#chatend")?.scrollIntoView({ block: "end" }), 30); return [top("Chat"), h("p", { class: "muted" }, "For anything that doesn't belong to one episode or picture."), talk("chat", null, "Message"), h("span", { id: "chatend" })]; },
    people() {
      const nm = h("input", { value: S.me.name, maxlength: 40 }), al = h("input", { type: "checkbox", checked: S.me.alerts }), e1 = h("input", { type: "email", placeholder: "name@example.com", autocomplete: "off" }), n1 = h("input", { placeholder: "Their name", maxlength: 40 });
      const link = location.origin + "/workhouse/";
      return [top("People"), h("div", { class: "two" }, h("div", { class: "stack" }, S.members.map((m) => h("div", { class: "row end card", css: { display: "flex" } }, h("div", { class: "row" }, face(m.email), h("div", {}, h("strong", {}, m.name), h("div", { class: "sm muted" }, m.email), h("div", { class: "sm muted" }, m.last_seen ? "Last here " + ago(m.last_seen) : "Has not opened it yet"))), S.me.admin && m.email !== S.me.email && btn("Remove", guard(async () => { if (await sure(`Remove ${m.name}? Their work stays.`, "Remove")) { await api("members/remove", { email: m.email }); await refresh(); } }), "small bad"))),
        S.me.admin && h("form", { class: "card", onsubmit: act(async (e) => { e.preventDefault(); await api("members", { email: e1.value, name: n1.value }); toast("Added. Now send them the link."); }) }, h("h3", {}, "Let someone in"), field("Name", n1), field("Email they will sign in with", e1), h("button", { class: "btn hot" }, "Add"), h("p", { class: "sm muted" }, "They open the link, type that email, and get a code. No password. They cannot see your clients."), btn("Copy the link", copy(link), "small"))),
        h("div", { class: "stack" }, h("form", { class: "card", onsubmit: act(async (e) => { e.preventDefault(); await api("me", { name: nm.value, alerts: al.checked }); toast("Saved"); }) }, h("h3", {}, "You"), field("Your name", nm), S.mail && h("label", { class: "row" }, al, h("span", { class: "grow" }, "Email me when the others add or say something (at most every 15 minutes)")), h("button", { class: "btn hot" }, "Save")),
          h("div", { class: "card" }, h("h3", {}, "Safe keeping"), h("p", { class: "sm" }, "Files are on the Synology in GenvydClients/_Workhouse. Scripts, notes and comments are copied there every night."), h("div", { class: "row" }, h("a", { class: "btn small", href: "/api/work/export", download: "" }, "Download all writing"), btn("Open the trash", guard(trashBox), "small"), btn("Load a starter pack", starter, "small")))))];
    },
  };

  const ideaBox = (d) => modal(title(d), [field("Idea", auto(d, "title", h("input", { value: d.data.title || "" }))), field("More", auto(d, "text", h("textarea", { value: d.data.text || "" }))), h("div", { class: "row" }, trash(d, () => document.querySelector("dialog[open]")?.close())), h("h3", {}, "Talk about it"), talk(d.id)]);
  const editBox = (d, [, fields]) => { const note = h("span", { class: "saved" }); const show = showPick(d.show_id || ""); show.onchange = guard(() => api("doc/" + d.id, { show_id: show.value || null })); modal(title(d), [fields.map(([k, l, big]) => field(l, auto(d, k, h(big ? "textarea" : "input", { value: d.data[k] || "" }), note))), field("Show", show), note]); };
  async function trashBox() {
    const r = await api("trash");
    modal("Trash", r.docs.length ? r.docs.map((d) => h("div", { class: "row end" }, h("span", { class: "grow" }, `${title(d)} (${d.kind === "task" ? "to-do" : d.kind})`), btn("Bring back", guard(async (e) => { await api(`doc/${d.id}/restore`, {}); e.target.closest(".row").remove(); }), "small"))) : h("p", {}, "The trash is empty."));
  }

  function episodePage(e) {
    const note = h("span", { class: "saved" }, "Saves by itself"), script = auto(e, "script", h("textarea", { id: "script", value: e.data.script || "", placeholder: "Scene 1.\n\nZIP: Hi, ice!" }), note), list = shots(e.id);
    const stage = pick("Stage", STAGES.map((s) => [s, s]), e.data.stage || "Idea"); stage.onchange = act(() => api("doc/" + e.id, { set: { stage: stage.value } }));
    const show = showPick(e.show_id || ""); show.onchange = act(() => api("doc/" + e.id, { show_id: show.value || null }));
    const secs = list.reduce((n, s) => n + (Number(s.data.secs) || 0), 0), fs = files((f) => f.episode_id === e.id), tasks = by("task").filter((t) => t.episode_id === e.id);
    const kit = { episode_id: e.id, show_id: e.show_id || "" };
    const brief = () => [`EPISODE: ${title(e)}`, doc(e.show_id) && `SHOW: ${title(doc(e.show_id))}`, e.data.pitch && `\nPITCH\n${e.data.pitch}`, `\nCHARACTERS\n${by("character").filter((c) => c.show_id === e.show_id).map((c) => `- ${title(c)}: ${[c.data.role, c.data.about, c.data.voice && "Voice: " + c.data.voice, c.data.prompt && "Look: " + c.data.prompt].filter(Boolean).join(". ")}`).join("\n")}`, script.value && `\nSCRIPT\n${script.value}`, list.length && `\nSHOTS\n${list.map((s, i) => `${i + 1}. ${s.data.what || ""}${s.data.secs ? ` (${s.data.secs}s)` : ""}${s.data.line ? `\n   Line: ${s.data.line}` : ""}${s.data.prompt ? `\n   Prompt: ${s.data.prompt}` : ""}`).join("\n")}`, comments(e.id).filter((c) => !c.done).length && `\nOPEN NOTES\n${comments(e.id).filter((c) => !c.done).map((c) => `- ${name(c.email)}: ${c.body}`).join("\n")}`].filter(Boolean).join("\n");
    const finals = fs.filter((f) => f.data.type === "episode");
    return [h("div", {}, h("a", { href: "#episodes" }, "All episodes")), 
      auto(e, "title", h("input", { value: e.data.title || "", "aria-label": "Title", css: { font: '800 clamp(24px,5vw,36px)/1.2 "Baloo 2",Figtree,sans-serif' } })),
      h("div", { class: "row" }, h("div", { class: "grow" }, field("Stage", stage)), h("div", { class: "grow" }, field("Show", show)), h("div", { class: "grow" }, field("Release date", auto(e, "date", h("input", { type: "date", value: e.data.date || "" })))), heart(e), btn("Copy it all for Claude", (ev) => copy(brief())(ev))),
      finals.length ? h("div", { class: "stack" }, h("h2", {}, "Watch"), grid(finals)) : null,
      h("div", { class: "two" }, h("div", { class: "stack" }, h("h2", {}, "Pitch"), auto(e, "pitch", h("textarea", { value: e.data.pitch || "", placeholder: "What happens, and why is it funny?", "aria-label": "Pitch" }), note), h("div", { class: "row end", css: { "margin-top": "12px" } }, h("h2", {}, "Script"), h("div", { class: "row" }, note, older(e, "script", script))), script),
        h("div", { class: "stack" }, h("h2", {}, "Talk"), talk(e.id), h("h2", { css: { "margin-top": "14px" } }, "To-dos"), h("div", {}, tasks.map(taskRow)), h("div", {}, btn("Add a to-do", () => add("task", kit), "small")))),
      h("div", { class: "row end" }, h("div", {}, h("h2", {}, "Shots"), list.length ? h("p", { class: "muted" }, `${list.length} shots, ${clock(secs)} long, about ${secs} credits at 1 per second`) : null), btn("Add a shot", act(() => api("doc", { kind: "shot", ...kit, data: { ord: Date.now(), what: "", secs: 5 } })), "hot")),
      list.length ? list.map((s, i) => shotBox(s, i, list, kit)) : none("Break the script into shots. Each one gets its line, its prompt and its picture or clip."),
      h("div", { class: "row end" }, h("h2", {}, "Files"), h("div", { class: "row" }, btn("Draw", () => sketch(kit)), btn("Add files", () => upload(kit), "hot"))), grid(fs, h("p", { class: "muted" }, "Concept drawings, stills and clips for this episode.")), h("div", {}, trash(e, () => { location.hash = "episodes"; }))];
  }
  function shotBox(s, i, list, kit) {
    const f = doc(s.data.file), note = h("span", { class: "saved" });
    const move = (dir) => act(async () => { const o = list[i + dir]; if (!o) return; const a = s.data.ord || 0, b = o.data.ord || 0; await api("doc/" + s.id, { set: { ord: b } }); await api("doc/" + o.id, { set: { ord: a === b ? a + dir : a } }); });
    const st = pick("Status", ["To do", "Making it", "Got it", "Redo"].map((x) => [x, x]), s.data.status || "To do"); st.onchange = act(() => api("doc/" + s.id, { set: { status: st.value } }));
    const set = async (id) => { await api("doc/" + s.id, { set: { file: id } }); await refresh(); };
    const p = auto(s, "prompt", h("textarea", { value: s.data.prompt || "" }), note);
    return h("div", { class: "shot" }, h("div", { class: "stack" }, h("button", { type: "button", class: "pic", onclick: () => (f ? openFile(f.id) : chooseFile("Picture or clip for this shot", set, { ...kit, type: "shot" })) }, f && thumb(f) ? h("img", { src: thumb(f), alt: title(f) }) : f ? title(f) : "Add picture"), f && btn("Swap", () => chooseFile("Swap it for", set, { ...kit, type: "shot" }), "small")),
      h("div", { class: "stack" }, h("div", { class: "row end" }, h("h3", {}, "Shot " + (i + 1)), h("div", { class: "row" }, note, btn("Up", move(-1), "small", { disabled: i === 0 }), btn("Down", move(1), "small", { disabled: i === list.length - 1 }))), field("What we see", auto(s, "what", h("textarea", { value: s.data.what || "", css: { "min-height": "62px" } }), note)), field("Line", auto(s, "line", h("input", { value: s.data.line || "" }), note)), field("Prompt", p),
        h("div", { class: "row" }, h("div", { css: { width: "110px" } }, field("Seconds", auto(s, "secs", h("input", { type: "number", min: 0, max: 600, inputmode: "numeric", value: s.data.secs ?? "" }), note))), h("div", { css: { width: "150px" } }, field("Status", st)), btn("Copy prompt", (e) => copy(p.value)(e), "small"), btn(`Talk${comments(s.id).length ? " " + comments(s.id).length : ""}`, () => modal("Shot " + (i + 1), talk(s.id)), "small"), btn("Remove", act(() => api(`doc/${s.id}/trash`, {})), "small bad"))));
  }
  function characterPage(c) {
    const pics = files((f) => f.data.character === c.id), note = h("span", { class: "saved" }, "Saves by itself"), kit = { character: c.id, show_id: c.show_id || "", type: "character" }, cov = doc(c.data.cover) || pics.find(isImg);
    const p = auto(c, "prompt", h("textarea", { value: c.data.prompt || "", css: { "min-height": "150px" } }), note), show = showPick(c.show_id || ""); show.onchange = act(() => api("doc/" + c.id, { show_id: show.value || null }));
    return [h("div", {}, h("a", { href: "#characters" }, "All characters")), h("div", { class: "row end" }, h("h1", {}, title(c)), h("div", { class: "row" }, heart(c), note)), h("div", { class: "two" }, h("div", { class: "stack" }, cov && h("div", { class: "stage" }, h("img", { src: src(cov), alt: title(c) })), h("div", { class: "row end" }, h("h2", {}, "Pictures"), h("div", { class: "row" }, btn("Draw", () => sketch(kit)), btn("Add", () => upload(kit), "hot"))), grid(pics, h("p", { class: "muted" }, "Sheets, sketches and test clips."))),
      h("div", { class: "stack" }, field("Name", auto(c, "name", h("input", { value: c.data.name || "" }), note)), field("Who they are", auto(c, "role", h("input", { value: c.data.role || "" }), note)), field("Personality, habits, running jokes", auto(c, "about", h("textarea", { value: c.data.about || "" }), note)), field("How they sound", auto(c, "voice", h("input", { value: c.data.voice || "" }), note)), field("Look, written as a prompt", p), h("div", { class: "row" }, btn("Copy prompt", (e) => copy(p.value)(e), "small"), older(c, "prompt", p)), field("Show", show), h("h2", { css: { "margin-top": "14px" } }, "Talk"), talk(c.id), h("div", {}, trash(c, () => { location.hash = "characters"; }))))];
  }
  function showPage(s) {
    const eps = by("episode").filter((e) => e.show_id === s.id), ch = by("character").filter((e) => e.show_id === s.id), fs = files((f) => f.show_id === s.id), kit = { show_id: s.id };
    return [h("div", {}, h("a", { href: "#home" }, "Home")), auto(s, "title", h("input", { value: title(s), "aria-label": "Show name", css: { font: '800 clamp(24px,5vw,38px)/1.2 "Baloo 2",Figtree,sans-serif' } })), auto(s, "about", h("textarea", { value: s.data.about || "", placeholder: "What is it, who is it for, what are the rules?", "aria-label": "About the show" })),
      h("div", { class: "row end" }, h("h2", {}, "Episodes"), btn("New episode", () => add("episode", kit), "hot")), eps.length ? h("div", { class: "shows" }, eps.map((e) => epCard(e))) : h("p", { class: "muted" }, "None yet."), h("div", { class: "row end" }, h("h2", {}, "Characters"), btn("New character", () => add("character", kit))), ch.length ? h("div", { class: "row" }, ch.map((c) => h("a", { class: "btn", href: "#character-" + c.id }, title(c)))) : h("p", { class: "muted" }, "None yet."), h("div", { class: "row end" }, h("h2", {}, "Files"), btn("Add files", () => upload(kit))), grid(fs.slice(0, 24), h("p", { class: "muted" }, "None yet.")), h("h2", {}, "Talk"), talk(s.id), S.me.admin && h("div", {}, trash(s, () => { location.hash = "home"; }))];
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
      out.replaceChildren(h("h3", {}, bad.length ? "Mostly loaded" : "All loaded"), bad.map((b) => h("p", {}, b)), bad.length ? h("p", { class: "muted" }, "Load the same file again to retry just the missing ones.") : null);
    });
    modal("Load a starter pack", [h("p", {}, "Pick the starter pack file. Keep this open until it finishes."), input, out]);
  }

  // ---- frame --------------------------------------------------------------
  function head() {
    const cur = (location.hash.slice(1) || "home").split("-")[0], tab = { episode: "episodes", character: "characters", show: "home", file: "files" }[cur] || cur;
    const seen = Number(ls.get("chat") || 0), fresh = tab === "chat" ? 0 : comments("chat").filter((c) => c.id > seen && c.email !== S.me.email).length;
    const nav = $("#nav"), want = tab + fresh;
    if (nav.dataset.k !== want) { nav.dataset.k = want; nav.replaceChildren(...TABS.map(([k, t]) => h("a", { href: "#" + k, "aria-current": k === tab ? "page" : null }, t, k === "chat" && fresh ? h("b", {}, String(fresh)) : null))); const a = nav.querySelector("[aria-current]"); if (a) nav.scrollLeft = a.offsetLeft - nav.clientWidth / 2 + a.offsetWidth / 2; }
    $("#here").replaceChildren(...S.members.filter((m) => m.last_seen).map((m) => { const on = S.now - m.last_seen < 45000; const f = face(m.email, on ? "" : "away"); f.title = on ? `${m.name} is here${m.last_at === (location.hash.slice(1) || "home") && m.email !== S.me.email ? ", on this page" : ""}` : `${m.name} was here ${ago(m.last_seen)}`; return f; }));
  }
  let lastHash;
  function draw() {
    if (!S.me) return;
    stale = false;
    const hash = location.hash.slice(1) || "home", dash = hash.indexOf("-"), key = dash > 0 ? hash.slice(0, dash) : hash, id = dash > 0 ? hash.slice(dash + 1) : "";
    head();
    let out;
    if (id) {
      const d = doc(id);
      if (key === "file") { out = pages.files(); if (hash !== lastHash) setTimeout(() => openFile(id), 0); }
      else if (!d || d.kind !== key) out = [none("That was moved to the trash or does not exist."), h("div", {}, btn("Go home", () => { location.hash = "home"; }))];
      else out = { episode: episodePage, character: characterPage, show: showPage }[key](d);
    } else out = (pages[key] || pages.home)();
    const y = scrollY;
    app.replaceChildren(...out.flat(3).filter(Boolean));
    if (hash !== lastHash) scrollTo(0, 0); else if (key !== "chat") scrollTo(0, y);
    lastHash = hash;
  }
  addEventListener("hashchange", guard(async () => { await flush(); draw(); await sync(true); }));
  $("#add").onclick = addMenu;
  // Drop files anywhere on the page to add them.
  addEventListener("dragover", (e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault(); });
  addEventListener("drop", (e) => { if (!e.dataTransfer?.files?.length || e.defaultPrevented) return; e.preventDefault(); const m = location.hash.match(/^#(episode|show|character)-(.+)$/), d = m && doc(m[2]); upload(d ? (d.kind === "episode" ? { episode_id: d.id, show_id: d.show_id } : d.kind === "show" ? { show_id: d.id } : { character: d.id, show_id: d.show_id }) : {}, [...e.dataTransfer.files]); });

  sync().catch((e) => { $("#add").hidden = true; app.replaceChildren(h("div", { class: "empty" }, h("h2", {}, e.status === 403 ? "Not on the list yet" : "Could not open the Workhouse"), h("p", {}, e.message), btn("Try again", () => location.reload(), "hot"), h("a", { href: "/cdn-cgi/access/logout" }, "Sign in with a different email"))); });
  setInterval(() => { if (!document.hidden && S.me) sync().catch((e) => { if (e.login) toast(e.message); }); }, 12000);
})();
