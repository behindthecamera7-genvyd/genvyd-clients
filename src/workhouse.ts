/**
 * The Workhouse (/workhouse): a private story room for Anthony and the people he makes
 * shows with. Same login and same Synology as the client portal, but its own member list,
 * its own tables (work_*) and its own folder. Members here get no access to any client,
 * and clients get no access here.
 *
 * Files: everything goes in WORK_DIR on the Synology. `put()` is the only write, and it can
 * only add new files and folders under WORK_DIR. Nothing is ever overwritten or erased
 * ("trash" only hides a file from the page), except the two files in FEED_DIR, which are
 * rewritten so Claude can read what people said, and the wireframe player in KIT_DIR.
 */

import { connectPage } from "./connect";
import { approveRun, askCast, askPreviews, askRecast, charLook, charVoice, askMusic, askRough, bringTry, keepPart, markLook, markPreview, markShots, markStale } from "./engine";
import { canStart, recentJobs, startRoute } from "./start";

export type WorkEnv = {
  /** The address people connect their Claude to, and its full origin when testing on this computer. */
  CONNECT_HOST?: string;
  CONNECT_ORIGIN?: string;
  DB: D1Database;
  ADMIN_EMAILS: string;
  TEAM_DOMAIN: string;
  MEDIA_ORIGIN: string;
  MEDIA_CLIENT_ID?: string;
  MEDIA_CLIENT_SECRET?: string;
  CLIENT_NOTIFY_FROM?: string;
  RESEND_API_KEY?: string;
  RESEND_API_URL?: string;
  PORTAL_URL?: string;
  DEV_EMAIL?: string;
};
export type Doc = {
  id: string; kind: string; show_id: string | null; episode_id: string | null; data: string; deleted: number;
  created_by: string; created_at: number; updated_by: string; updated_at: number;
};
export type Member = { email: string; name: string; alerts: number; last_seen: number | null; last_at: string | null; view?: string; focus?: string };
export type Data = Record<string, unknown>;
type Part = { p: string; s: number };

export const WORK_DIR = "_Workhouse";
const WORK_TABLES = ["work_members", "work_docs", "work_versions", "work_comments", "work_votes", "work_log", "work_takes", "work_turns", "work_rev"];
const DROP_DIR = "Drop big files here";
/** Claude puts finished files here, each with a small .json beside it saying where it belongs. */
const INBOX_DIR = "From Claude";
/** What Claude reads: feedback.md and workhouse.json, rewritten when something changed. */
const FEED_DIR = "For Claude";
/** The wireframe player and its guide. Kept on the Synology, not in this public repo, because it draws the characters. */
export const KIT_DIR = "Kit";
const KIT_FILES: Record<string, string> = { "kit.js": "text/plain", "frame.html": "text/plain", "guide.md": "text/plain", "look.md": "text/plain", "skill-workhouse-videos.md": "text/plain", "skill-video-prompting.md": "text/plain", "skill-reference-sheets.md": "text/plain" };
/** Claude skills the team shares, kept next to the player and only downloaded. */
const KIT_SKILLS = ["workhouse-videos.zip", "video-prompting.zip", "reference-sheets.zip"];
/** Cloudflare refuses request bodies over 100 MB, so the page sends bigger files in pieces. */
const PART = 80 * 1024 * 1024;
const MAX_PARTS = 40;
/** Bringing a file in from a link takes two requests a piece, and one visit may only make 50. */
const MAX_IMPORT_PARTS = 13;
export const KINDS = ["show", "episode", "line", "shot", "idea", "character", "prompt", "file", "task", "guide"];
export const LABEL: Record<string, string> = { show: "show", episode: "episode", line: "script line", shot: "shot", idea: "idea", character: "character", prompt: "prompt", file: "file", task: "to-do", guide: "page" };
/** Fields whose old wording is kept, so nobody's writing is ever lost. */
const KEEP = ["script", "pitch", "prompt", "text", "about", "wire", "spine"];
/** Set by the server only. */
const LOCKED = ["voiceAsk", "voiceAskLine", "voiceAskN", "voiceAskBy", "voiceAskAt", "voiceWas", "lockBy", "lockAt", "lockPic", "fixAsk", "fixAskBy", "fixAskAt", "lookNew", "lookNewPrompt", "lookNewBy", "lookNewAt", "lookWas", "lookTry", "path", "parts", "size", "mime", "thumb", "yes", "no", "maker", "makerAt", "keep", "tweak", "toss", "run", "okFile", "okBy", "okAt", "redoWhy", "redoWhat", "redoBy", "redoAt", "newIn", "lookBy", "lookAt", "lookWhy", "lookAskBy", "lookAskAt", "lookPicAt", "castAskBy", "castAskAt", "els", "elsNo", "previewOk", "previewOkAt", "previewWhy", "previewAskBy", "previewsNo", "previewSkip", "previewsAskBy", "previewsAskAt", "recast", "previewNote", "previewNoteBy", "previewNoteAt", "previewFix", "previewWas", "previewTouch", "rejected", "tryOf", "goodUntil", "cutAt", "tailOf", "retryAt", "keptFor", "overruled", "overruledBy", "overruledAt", "wholeSecs", "cutFrom", "restOf", "endPic", "startOf", "voiceFrom", "lineWas", "roughAskBy", "roughAskAt", "polishAskBy", "polishAskAt", "polishNote", "polishBack", "polish", "cuts", "flags", "musicAsk", "musicAskSecs", "musicAskN", "musicAskBy", "musicAskAt", "musicFile", "musicWas", "musicAt"];
/** "I'm making this" lasts two days, so a forgotten one does not block the other person. */
export const CLAIM_FOR = 2 * 24 * 3600_000;
const IMPORT_HOSTS = ["d8j0ntlcm91z4.cloudfront.net", "d2ol7oe51mr4n9.cloudfront.net"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const ID = /^[a-z0-9][a-z0-9-]{5,47}$/;

/** Only these ever open in the browser. Everything else (SVG, HTML...) is download only. */
export const TYPES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac",
};

export class Fail extends Error {
  constructor(public status: number, message: string, public extra: Data = {}) { super(message); }
}
const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
export const now = () => Date.now();
export const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
export const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
export const extOf = (n: string) => (n.includes(".") ? n.split(".").pop()!.toLowerCase() : "");

function safeName(raw: unknown, fallback = "file"): string {
  const n = String(raw ?? "").replace(/[\/\\:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").trim().replace(/^[.@#_\s-]+/, "");
  if (n.length <= 110) return n || fallback;
  const dot = n.lastIndexOf(".");
  const ext = dot > 0 && n.length - dot <= 8 ? n.slice(dot) : "";
  return n.slice(0, 110 - ext.length).trim() + ext;
}

export const nasHeaders = (env: WorkEnv, extra: Record<string, string> = {}) => {
  const h = { ...extra };
  if (env.MEDIA_CLIENT_ID && env.MEDIA_CLIENT_SECRET) {
    h["CF-Access-Client-Id"] = env.MEDIA_CLIENT_ID;
    h["CF-Access-Client-Secret"] = env.MEDIA_CLIENT_SECRET;
  }
  return h;
};
/** `rel` is always built or stored by the server, and always inside WORK_DIR. */
export function nasUrl(env: WorkEnv, rel: string, dir = false): string {
  if (!env.MEDIA_ORIGIN) throw new Fail(503, "File storage is not connected.");
  const segs = rel.split("/").filter(Boolean);
  if (segs.some((s) => /^[.@#]/.test(s) || s.includes("\\") || s.includes("\0"))) throw new Fail(400, "Bad path.");
  return `${env.MEDIA_ORIGIN.replace(/\/+$/, "")}/${[WORK_DIR, ...segs].map(encodeURIComponent).join("/")}${dir ? "/" : ""}`;
}
async function mkdirs(env: WorkEnv, rel: string) {
  const segs = rel.split("/").filter(Boolean);
  for (let i = 0; i <= segs.length; i++) {
    const r = await fetch(nasUrl(env, segs.slice(0, i).join("/"), true), { method: "MKCOL", headers: nasHeaders(env) });
    if (r.status !== 201 && r.status !== 405) throw new Fail(502, `The Synology answered ${r.status} when making a folder. Is it online?`);
  }
}
async function put(env: WorkEnv, rel: string, body: ReadableStream | ArrayBuffer | null, type: string) {
  const r = await fetch(nasUrl(env, rel), { method: "PUT", headers: nasHeaders(env, { "content-type": type }), body });
  if (r.status !== 201 && r.status !== 204) throw new Fail(502, `The Synology answered ${r.status} when saving the file. Is it online?`);
}
/** no-store: Cloudflare remembers a "not found" for minutes, which would hide a file saved right after this check. */
const head = (env: WorkEnv, rel: string) => fetch(nasUrl(env, rel), { method: "HEAD", cache: "no-store", headers: nasHeaders(env, { "accept-encoding": "identity" }) });
async function freePath(env: WorkEnv, dir: string, name: string): Promise<string> {
  const ext = extOf(name) ? "." + name.split(".").pop() : "";
  const stem = ext ? name.slice(0, -ext.length) : name;
  for (let i = 1; i < 40; i++) {
    const rel = `${dir}/${i === 1 ? name : `${stem} (${i})${ext}`}`;
    const [a, b] = await Promise.all([head(env, rel), head(env, `${rel}.parts/part-01`)]);
    if (a.status === 404 && b.status === 404) return rel;
    if (![200, 404].includes(a.status)) throw new Fail(502, `The Synology answered ${a.status}. Is it online?`);
  }
  throw new Fail(409, "Too many files with that name already.");
}

async function body(req: Request): Promise<Data> {
  try { return (await req.json()) as Data; } catch { throw new Fail(400, "Expected JSON."); }
}
export const bump = (env: WorkEnv) => env.DB.prepare("UPDATE work_rev SET n = n + 1 WHERE id = 1");
export const log = (env: WorkEnv, email: string, docId: string | null, text: string) =>
  env.DB.prepare("INSERT INTO work_log (email, doc_id, text, created_at) VALUES (?, ?, ?, ?)").bind(email, docId, text.slice(0, 300), now());
export const view = (d: Doc) => ({ ...d, data: JSON.parse(d.data) as Data });
export async function getDoc(env: WorkEnv, id: string, any = false): Promise<Doc> {
  const d = await env.DB.prepare("SELECT * FROM work_docs WHERE id = ?").bind(id).first<Doc>();
  if (!d || (!any && d.deleted)) throw new Fail(404, "That was moved to the trash or does not exist.");
  return d;
}
export const titleOf = (d: Data) => str(d.title || d.name || d.text || d.what || "untitled", 80);

export function cleanData(raw: unknown): Data {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Fail(400, "Nothing to save.");
  const out: Data = {};
  for (const [k, v] of Object.entries(raw as Data)) {
    if (!/^[a-z][a-zA-Z0-9]{0,29}$/.test(k) || LOCKED.includes(k)) continue;
    if (typeof v === "string") out[k] = v.slice(0, 200_000);
    else if (v === null || typeof v === "number" || typeof v === "boolean") out[k] = v;
    else if (Array.isArray(v)) out[k] = v.filter((x) => typeof x === "string" || typeof x === "number").slice(0, 100);
  }
  return out;
}
/** Which of these point at a real, live document of the right kind. */
export async function link(env: WorkEnv, v: unknown, kind: string): Promise<string | null> {
  const id = str(v, 48);
  if (!id) return null;
  const d = await env.DB.prepare("SELECT id FROM work_docs WHERE id = ? AND kind = ? AND deleted = 0").bind(id, kind).first();
  if (!d) throw new Fail(400, `That ${LABEL[kind]} does not exist.`);
  return id;
}

export async function workhouse(req: Request, env: WorkEnv, email: string, admin: boolean): Promise<Response> {
  try {
    return await handle(req, env, email, admin);
  } catch (e) {
    if (e instanceof Fail) return json({ error: e.message, ...e.extra }, e.status);
    throw e;
  }
}

async function handle(req: Request, env: WorkEnv, email: string, admin: boolean): Promise<Response> {
  const url = new URL(req.url);
  const seg = url.pathname.slice("/api/work/".length).split("/");
  const GET = req.method === "GET" || req.method === "HEAD";
  if (!GET && req.method !== "POST") throw new Fail(405, "Not allowed.");
  // Another website cannot make a signed-in browser change anything here.
  if (!GET) {
    const origin = req.headers.get("origin");
    if (origin && new URL(origin).host !== url.host) throw new Fail(403, "Not allowed from another site.");
  }

  let me = await env.DB.prepare("SELECT * FROM work_members WHERE email = ?").bind(email).first<Member>();
  if (!me && admin) {
    await env.DB.prepare("INSERT OR IGNORE INTO work_members (email, name, created_at) VALUES (?, 'Anthony', ?)").bind(email, now()).run();
    me = { email, name: "Anthony", alerts: 0, last_seen: null, last_at: null };
  }
  if (!me) throw new Fail(403, `${email} is not on the Workhouse list yet. Ask Anthony to add this email.`);

  if (seg[0] === "state" && GET) return state(env, url, me, admin);
  if (seg[0] === "media" && GET) return media(req, env, url, seg[1] || "");
  if (seg[0] === "trash" && GET) {
    // Script lines pile up fast, so everything else comes first.
    const r = await env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 1 ORDER BY (kind = 'line'), updated_at DESC LIMIT 100").all<Doc>();
    return json({ docs: r.results.map(view) });
  }
  if (seg[0] === "versions" && GET) {
    const r = await env.DB.prepare("SELECT id, field, value, email, created_at FROM work_versions WHERE doc_id = ? AND field = ? ORDER BY id DESC LIMIT 40")
      .bind(str(seg[1], 48), str(url.searchParams.get("field"), 30)).all();
    return json({ versions: r.results });
  }
  if (seg[0] === "drop" && GET) return dropList(env);
  if (seg[0] === "connect") return connectPage(req, env, me, seg[1] || "");
  if (seg[0] === "kit" && GET) {
    const name = seg[1] || "";
    if (KIT_SKILLS.includes(name)) {
      const z = await fetch(nasUrl(env, `${KIT_DIR}/${name}`), { headers: nasHeaders(env) }).catch(() => null);
      if (!z?.ok) throw new Fail(404, "That skill is not on the Synology yet.");
      return new Response(z.body, { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
    }
    if (!Object.hasOwn(KIT_FILES, name)) throw new Fail(404, "Not found.");
    const t = await readText(env, `${KIT_DIR}/${name}`);
    if (t === null) throw new Fail(404, "The wireframe player is not on the Synology yet.");
    return new Response(t, { headers: { "content-type": KIT_FILES[name], "cache-control": "no-store", "x-content-type-options": "nosniff" } });
  }
  if (seg[0] === "export" && GET) {
    const all = await exportAll(env);
    // Notes are between two people, so a download only holds your own.
    all.tables.work_docs = (all.tables.work_docs as Doc[]).filter((d) => d.kind !== "note" || d.created_by === email || (JSON.parse(d.data) as Data).to === email);
    const r = json(all);
    r.headers.set("content-disposition", `attachment; filename="workhouse-${new Date().toISOString().slice(0, 10)}.json"`);
    return r;
  }
  if (GET) throw new Fail(404, "Not found.");

  // ---- file bodies ---------------------------------------------------------
  if (seg[0] === "part") {
    const d = await getDoc(env, str(seg[1], 48), true);
    const data = JSON.parse(d.data) as Data & { path: string; parts?: Part[]; size: number };
    const n = Number(url.searchParams.get("n"));
    if (d.deleted !== 2 || d.created_by !== email) throw new Fail(409, "That upload is already finished.");
    const total = data.parts ? data.parts.length : 1;
    if (!Number.isInteger(n) || n < 0 || n >= total) throw new Fail(400, "Bad piece.");
    const want = data.parts ? data.parts[n].s : data.size;
    if (Number(req.headers.get("content-length") || 0) !== want) throw new Fail(400, "That piece arrived incomplete. Try again.");
    await put(env, data.parts ? data.parts[n].p : data.path, req.body, "application/octet-stream");
    return json({ ok: true });
  }
  if (seg[0] === "thumb") {
    const d = await getDoc(env, str(seg[1], 48));
    if (d.kind !== "file") throw new Fail(400, "Not a file.");
    const buf = await req.arrayBuffer();
    const b = new Uint8Array(buf);
    if (buf.byteLength > 600_000 || b[0] !== 0xff || b[1] !== 0xd8) throw new Fail(400, "Bad preview picture.");
    const data = JSON.parse(d.data) as Data;
    if (data.thumb) return json({ ok: true });
    await mkdirs(env, "previews");
    const rel = `previews/${d.id}.jpg`;
    await put(env, rel, buf, "image/jpeg");
    await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.thumb', ?) WHERE id = ?").bind(rel, d.id), bump(env)]);
    return json({ ok: true });
  }

  const b = await body(req);

  if (seg[0] === "upload" && seg[1] === "start") {
    const name = safeName(b.name);
    const size = Number(b.size);
    if (!Number.isInteger(size) || size <= 0) throw new Fail(400, "That file is empty.");
    if (size > PART * MAX_PARTS) throw new Fail(413, `Files can be up to 3 GB here. Put bigger ones in the "${DROP_DIR}" folder on the Synology.`);
    const showId = await link(env, b.show_id, "show");
    const dir = await folderFor(env, showId);
    await mkdirs(env, dir);
    const rel = await freePath(env, dir, name);
    const data: Data = { ...cleanData(b.data ?? {}), name: str(b.title, 150) || name, path: rel, size, mime: TYPES[extOf(name)] || "" };
    if (size > PART) {
      await mkdirs(env, `${rel}.parts`);
      data.parts = cut(rel, size);
    }
    const id = newId();
    await insert(env, email, { id, kind: "file", show_id: showId, episode_id: await link(env, b.episode_id, "episode"), data, deleted: 2 }).run();
    return json({ id, partSize: PART, parts: data.parts ? (data.parts as Part[]).length : 1 });
  }
  if (seg[0] === "upload" && seg[1] === "finish") {
    const d = await getDoc(env, str(b.id, 48), true);
    if (d.deleted !== 2 || d.created_by !== email) throw new Fail(409, "That upload is already finished.");
    const data = JSON.parse(d.data) as Data & { path: string; parts?: Part[]; size: number };
    for (const p of data.parts ?? [{ p: data.path, s: data.size }]) {
      const r = await head(env, p.p);
      const len = r.headers.get("content-length");
      if (!r.ok || (len !== null && Number(len) !== p.s)) throw new Fail(409, "Part of the file did not arrive. Try the upload again.");
    }
    await env.DB.batch([
      env.DB.prepare("UPDATE work_docs SET deleted = 0, updated_at = ? WHERE id = ?").bind(now(), d.id),
      log(env, email, d.id, `added ${titleOf(data)}`), bump(env),
    ]);
    return json({ ok: true, id: d.id });
  }
  if (seg[0] === "import") return importFile(env, email, b);
  if (seg[0] === "drop") return dropTake(env, email, b);
  if (seg[0] === "kit") {
    // The player runs in everyone's browser, so only Anthony can change it.
    if (!admin) throw new Fail(403, "Only Anthony can change the player.");
    const name = str(b.name, 40), text = String(b.text ?? "");
    if (!Object.hasOwn(KIT_FILES, name) || !text || text.length > 400_000) throw new Fail(400, "That is not part of the player.");
    await mkdirs(env, KIT_DIR);
    await put(env, `${KIT_DIR}/${name}`, new TextEncoder().encode(text).buffer as ArrayBuffer, "text/plain");
    return json({ ok: true });
  }
  if (seg[0] === "bulk") return bulk(env, email, b);
  if (seg[0] === "start") return json(await startRoute(env, me, seg[1] || "", b));

  if (seg[0] === "doc" && !seg[1]) {
    const kind = str(b.kind, 20);
    if (!KINDS.includes(kind) || kind === "file") throw new Fail(400, "Unknown kind.");
    const id = str(b.id, 48) || newId();
    if (!ID.test(id)) throw new Fail(400, "Bad id.");
    const data = cleanData(b.data);
    const r = await insert(env, email, {
      id, kind, data, deleted: 0,
      show_id: kind === "show" ? null : await link(env, b.show_id, "show"),
      episode_id: await link(env, b.episode_id, "episode"),
    }).run();
    if (!r.meta.changes) return json({ ok: true, id, existed: true });
    await env.DB.batch([...(kind === "shot" || kind === "line" || b.quiet ? [] : [log(env, email, id, `added the ${LABEL[kind]} "${titleOf(data)}"`)]), bump(env)]);
    return json({ ok: true, id });
  }

  if (seg[0] === "doc" && seg[1]) {
    const act = seg[2] || "save";
    const d = await getDoc(env, str(seg[1], 48), act === "restore");
    if (d.kind === "note") throw new Fail(404, "Not found."); // notes only change through /note
    if (act === "save") return save(env, email, d, b);
    if (act === "trash" || act === "restore") {
      if (d.deleted === 2) throw new Fail(404, "Not found.");
      if (d.kind === "show" && act === "trash" && !admin) throw new Fail(403, "Only Anthony can remove a whole show.");
      await env.DB.batch([
        env.DB.prepare("UPDATE work_docs SET deleted = ?, updated_by = ?, updated_at = ? WHERE id = ?").bind(act === "trash" ? 1 : 0, email, now(), d.id),
        ...(d.kind === "line" ? [] : [log(env, email, d.id, `${act === "trash" ? "moved to trash" : "brought back"}: ${titleOf(JSON.parse(d.data))}`)]), bump(env),
      ]);
      return json({ ok: true });
    }
    if (act === "run") return json(await approveRun(env, me, d, b));
    if (act === "part") return json(await markShots(env, me, d, b));
    if (act === "look") return json(await markLook(env, me, d, b));
    if (act === "charlook") return json(await charLook(env, me, d, b));
    if (act === "charvoice") return json(await charVoice(env, me, d, b));
    if (act === "cast") return json(await askCast(env, me, d, b));
    if (act === "previews") return json(await askPreviews(env, me, d, b));
    if (act === "recast") return json(await askRecast(env, me, d, b));
    if (act === "cut") return json(await keepPart(env, me, d, b));
    if (act === "rough") return json(await askRough(env, me, d, b));
    if (act === "music") return json(await askMusic(env, me, d, b));
    // A clip that was thrown out before these were kept, brought in from its Higgsfield link. It never goes on the shot by itself.
    if (act === "try") return json({ ok: true, text: await bringTry(env, me, { shot_id: d.id, url: b.url, good_until: b.good_until }) });
    if (act === "preview") return json(await markPreview(env, me, d, b));
    if (act === "claim") return json(await claim(env, me, d, b.on !== false));
    if (act === "vote") {
      const has = await env.DB.prepare("SELECT 1 FROM work_votes WHERE doc_id = ? AND email = ?").bind(d.id, email).first();
      await env.DB.batch([
        has ? env.DB.prepare("DELETE FROM work_votes WHERE doc_id = ? AND email = ?").bind(d.id, email)
          : env.DB.prepare("INSERT OR IGNORE INTO work_votes (doc_id, email) VALUES (?, ?)").bind(d.id, email),
        ...(has ? [] : [log(env, email, d.id, `likes "${titleOf(JSON.parse(d.data))}"`)]), bump(env),
      ]);
      return json({ ok: true, on: !has });
    }
    if (act === "pick") return json(await pickIdea(env, email, d, b));
    if (act === "verdict") {
      // Approve or ask for changes, one answer per person. A new version is a new file, so it starts fresh.
      if (d.kind !== "file") throw new Fail(400, "Only files can be approved.");
      const v = b.v === "yes" || b.v === "no" ? b.v : "";
      const why = str(b.why, 5000);
      if (v === "no" && !why) throw new Fail(400, "Say what should change.");
      const data = JSON.parse(d.data) as Data;
      const without = (l: unknown) => (Array.isArray(l) ? l : []).filter((x) => x !== email);
      const yes = [...without(data.yes), ...(v === "yes" ? [email] : [])];
      const no = [...without(data.no), ...(v === "no" ? [email] : [])];
      await env.DB.batch([
        env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.yes', json(?), '$.no', json(?)), updated_by = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(yes), JSON.stringify(no), email, now(), d.id),
        ...(why ? [env.DB.prepare("INSERT INTO work_comments (doc_id, email, body, timecode, created_at) VALUES (?, ?, ?, ?, ?)").bind(d.id, email, why, typeof b.timecode === "number" && b.timecode >= 0 ? b.timecode : null, now())] : []),
        ...(v ? [log(env, email, d.id, v === "yes" ? `approved "${titleOf(data)}"` : `asked for changes on "${titleOf(data)}": ${why}`)] : []), bump(env),
      ]);
      return json({ ok: true });
    }
    if (act === "keep") {
      // The losing side of an edit clash goes into the history, not in the bin.
      const field = str(b.field, 30);
      if (!KEEP.includes(field)) throw new Fail(400, "Nothing to keep.");
      await env.DB.prepare("INSERT INTO work_versions (doc_id, field, value, email, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(d.id, field, String(b.value ?? "").slice(0, 200_000), email, now()).run();
      return json({ ok: true });
    }
  }

  if (seg[0] === "note") {
    if (seg[1]) {
      const d = await getDoc(env, str(seg[1], 48));
      const data = JSON.parse(d.data) as Data;
      if (d.kind !== "note" || data.to !== email || seg[2] !== "seen") throw new Fail(404, "Not found.");
      if (!data.seen) await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.seen', ?), updated_at = ? WHERE id = ?").bind(now(), now(), d.id), bump(env)]);
      return json({ ok: true });
    }
    return sendNote(env, me, b);
  }

  if (seg[0] === "comment" && !seg[1]) {
    const text = str(b.body, 5000);
    if (!text) throw new Fail(400, "Write something first.");
    let where = "the group chat";
    let docId = "chat";
    if (b.doc_id !== "chat") {
      const d = await getDoc(env, str(b.doc_id, 48));
      if (d.kind === "note") throw new Fail(404, "Not found.");
      docId = d.id;
      where = `"${titleOf(JSON.parse(d.data))}"`;
    }
    const tc = typeof b.timecode === "number" && b.timecode >= 0 ? b.timecode : null;
    await env.DB.batch([
      env.DB.prepare("INSERT INTO work_comments (doc_id, email, body, timecode, created_at) VALUES (?, ?, ?, ?, ?)").bind(docId, email, text, tc, now()),
      log(env, email, docId, `in ${where}: ${text}`), bump(env),
    ]);
    return json({ ok: true });
  }
  if (seg[0] === "comment" && seg[1]) {
    const id = Number(seg[1]);
    const c = await env.DB.prepare("SELECT email FROM work_comments WHERE id = ?").bind(id).first<{ email: string }>();
    if (!c) throw new Fail(404, "That comment is gone.");
    if (seg[2] === "edit") {
      if (c.email !== email) throw new Fail(403, "You can only change your own comments.");
      const text = str(b.body, 5000);
      if (!text) throw new Fail(400, "Write something first.");
      await env.DB.batch([env.DB.prepare("UPDATE work_comments SET body = ?, edited_at = ? WHERE id = ?").bind(text, now(), id), bump(env)]);
    } else if (seg[2] === "done") await env.DB.batch([env.DB.prepare("UPDATE work_comments SET done = 1 - done WHERE id = ?").bind(id), bump(env)]);
    else if (seg[2] === "delete") {
      if (c.email !== email) throw new Fail(403, "You can only delete your own comments.");
      await env.DB.batch([env.DB.prepare("DELETE FROM work_comments WHERE id = ?").bind(id), bump(env)]);
    } else throw new Fail(404, "Not found.");
    return json({ ok: true });
  }

  if (seg[0] === "me" && seg[1] === "price") {
    // What a credit costs this person, in US dollars. Only used to show spend as money.
    const usd = Number(b.usd), ok = Number.isFinite(usd) && usd > 0 && usd < 10;
    await env.DB.batch([env.DB.prepare("UPDATE work_members SET credit_usd = ?1 WHERE email = ?2").bind(ok ? Math.round(usd * 100000) / 100000 : null, me.email), bump(env)]);
    return json({ ok: true });
  }
  if (seg[0] === "me" && seg[1] === "plan") {
    // Which Higgsfield plan this person is on, picked on the Spend page. Picking a plan drops a price typed by hand.
    const plan = str(b.plan, 24).toLowerCase().replace(/[^a-z0-9 _-]/g, "");
    await env.DB.batch([env.DB.prepare("UPDATE work_members SET hf_plan = ?1, hf_yearly = ?2, credit_usd = NULL WHERE email = ?3").bind(plan || null, b.yearly ? 1 : 0, me.email), bump(env)]);
    return json({ ok: true });
  }
  if (seg[0] === "me" && seg[1] === "view") {
    await env.DB.prepare("UPDATE work_members SET view = ? WHERE email = ?").bind(b.view === "simple" ? "simple" : "full", email).run();
    return json({ ok: true });
  }
  if (seg[0] === "me" && seg[1] === "focus") {
    const e = await getDoc(env, str(b.id, 48));
    if (e.kind !== "episode") throw new Fail(400, "Pick an episode.");
    await env.DB.batch([env.DB.prepare("UPDATE work_members SET focus = ? WHERE email = ?").bind(e.id, email), log(env, email, e.id, `is working on "${titleOf(JSON.parse(e.data))}"`), bump(env)]);
    return json({ ok: true });
  }
  if (seg[0] === "me") {
    const name = str(b.name, 40) || me.name;
    // Turning alerts on starts from now, so nobody gets a pile of old news.
    await env.DB.batch([
      env.DB.prepare("UPDATE work_members SET name = ?, alerts = ?, mailed_log = CASE WHEN alerts = 0 THEN (SELECT COALESCE(MAX(id), 0) FROM work_log) ELSE mailed_log END WHERE email = ?")
        .bind(name, b.alerts ? 1 : 0, email), bump(env),
    ]);
    return json({ ok: true });
  }
  if (seg[0] === "members") {
    if (!admin) throw new Fail(403, "Only Anthony can change who gets in.");
    const who = str(b.email, 200).toLowerCase();
    if (!EMAIL.test(who)) throw new Fail(400, "That email does not look right.");
    if (seg[1] === "remove") {
      if (who === email) throw new Fail(400, "You cannot remove yourself.");
      await env.DB.batch([env.DB.prepare("DELETE FROM work_members WHERE email = ?").bind(who), env.DB.prepare("DELETE FROM work_grants WHERE email = ?").bind(who), env.DB.prepare("DELETE FROM work_codes WHERE email = ?").bind(who), bump(env)]);
    } else {
      const name = str(b.name, 40) || who.split("@")[0];
      await env.DB.batch([
        env.DB.prepare("INSERT INTO work_members (email, name, created_at) VALUES (?, ?, ?) ON CONFLICT(email) DO UPDATE SET name = excluded.name").bind(who, name, now()),
        bump(env),
      ]);
    }
    return json({ ok: true });
  }
  throw new Fail(404, "Not found.");
}

export function insert(env: WorkEnv, email: string, d: { id: string; kind: string; show_id: string | null; episode_id: string | null; data: Data; deleted: number }) {
  return env.DB.prepare(
    "INSERT OR IGNORE INTO work_docs (id, kind, show_id, episode_id, data, deleted, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(d.id, d.kind, d.show_id, d.episode_id, JSON.stringify(d.data), d.deleted, email, now(), email, now());
}

/** "I'm making this": one person at a time, checked in the database so two people pressing at once cannot both get it. */
export async function claim(env: WorkEnv, me: Member, d: Doc, on: boolean): Promise<{ ok: true }> {
  if (d.kind !== "shot") throw new Fail(400, "Only shots can be taken.");
  const mine = "COALESCE(json_extract(data, '$.maker'), '') = ?";
  const r = on
    ? await env.DB.prepare(`UPDATE work_docs SET data = json_set(data, '$.maker', ?, '$.makerAt', ?, '$.status', 'Making it'), updated_by = ?, updated_at = ? WHERE id = ? AND (${mine} OR COALESCE(json_extract(data, '$.maker'), '') = '' OR COALESCE(json_extract(data, '$.makerAt'), 0) < ?)`).bind(me.email, now(), me.email, now(), d.id, me.email, now() - CLAIM_FOR).run()
    : await env.DB.prepare(`UPDATE work_docs SET data = json_set(json_remove(data, '$.maker', '$.makerAt'), '$.status', CASE WHEN json_extract(data, '$.status') = 'Making it' THEN 'To do' ELSE json_extract(data, '$.status') END), updated_at = ? WHERE id = ? AND ${mine}`).bind(now(), d.id, me.email).run();
  if (!r.meta.changes) {
    const who = await env.DB.prepare("SELECT m.name FROM work_docs d JOIN work_members m ON m.email = json_extract(d.data, '$.maker') WHERE d.id = ?").bind(d.id).first<{ name: string }>();
    if (on) throw new Fail(409, `${who?.name || "Someone"} is already making this one. Pick another shot, or ask them.`);
  }
  await bump(env).run();
  return { ok: true };
}

async function state(env: WorkEnv, url: URL, me: Member, admin: boolean): Promise<Response> {
  const at = str(url.searchParams.get("at"), 80);
  const known = Number(url.searchParams.get("rev") || 0);
  const [, revR, memR] = await env.DB.batch([
    env.DB.prepare("UPDATE work_members SET last_seen = ?, last_at = ? WHERE email = ?").bind(now(), at, me.email),
    env.DB.prepare("SELECT n FROM work_rev WHERE id = 1"),
    env.DB.prepare("SELECT email, name, alerts, last_seen, last_at, focus, credit_usd, hf_plan, hf_yearly, hf_left, hf_at FROM work_members ORDER BY created_at"),
  ]);
  const rev = (revR.results[0] as { n: number }).n;
  const base = { rev, now: now(), me: { email: me.email, name: me.name, alerts: !!me.alerts, admin, view: me.view || "" }, mail: !!(env.CLIENT_NOTIFY_FROM && env.RESEND_API_KEY), members: memR.results };
  if (rev === known) return json({ ...base, same: true });
  // A page that already has everything asks only for what changed since it looked. Every doc carries the number of the
  // change that last touched it (set by a trigger), so this reads a handful of rows where it used to read them all.
  const delta = known > 0 && known < rev && url.searchParams.get("d") === "1";
  const DELTA_MAX = 400;
  const [docs, comments, votes, logs, takes, jobs, start, turns, lost] = await env.DB.batch([
    // "left" turns are jobs nobody came back to: not worth showing.
    delta ? env.DB.prepare(`SELECT * FROM work_docs WHERE rev > ?1 ORDER BY created_at LIMIT ${DELTA_MAX + 1}`).bind(known) : env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 0 ORDER BY created_at"),
    env.DB.prepare("SELECT * FROM (SELECT * FROM work_comments ORDER BY id DESC LIMIT 3000) ORDER BY id"),
    env.DB.prepare("SELECT * FROM work_votes"),
    env.DB.prepare("SELECT * FROM work_log ORDER BY id DESC LIMIT 60"),
    env.DB.prepare("SELECT * FROM work_takes ORDER BY created_at DESC LIMIT 1000"),
    recentJobs(env),
    canStart(env, me.email),
    env.DB.prepare("SELECT * FROM work_turns WHERE status != 'left' ORDER BY created_at DESC LIMIT 600"),
    // Character pages in the trash, by name only: an episode that still uses one can offer to bring it back.
    env.DB.prepare("SELECT id, show_id, data, updated_by, updated_at FROM work_docs WHERE deleted = 1 AND kind = 'character' ORDER BY updated_at DESC LIMIT 80"),
  ]);
  const gone = (lost.results as Doc[]).map((d) => { const x = JSON.parse(d.data) as Data; return { id: d.id, show_id: d.show_id, title: titleOf(x), aka: str(x.aka, 300), by: d.updated_by, at: d.updated_at }; });
  const mine = (d: { kind: string; created_by: string; data: Data }) => d.kind !== "note" || d.created_by === me.email || d.data.to === me.email;
  const rest = { comments: comments.results, votes: votes.results, log: logs.results, takes: takes.results, jobs: jobs.results, start: !!start.results.length, turns: turns.results, gone };
  if (delta) {
    const raw = docs.results as Doc[];
    // Too much changed at once (a restore, a huge paste): the page loads everything, as before.
    if (raw.length > DELTA_MAX) return json({ ...base, again: true });
    const live = raw.filter((d) => d.deleted === 0).map(view), out = raw.filter((d) => d.deleted !== 0).map((d) => d.id);
    // Whether an approval still fits its plan depends on the episode and its shots together, so those episodes are worked out whole.
    const eps = [...new Set(raw.map((d) => (d.kind === "episode" ? d.id : d.kind === "shot" ? d.episode_id : null)).filter(Boolean) as string[])];
    if (eps.length > 12) return json({ ...base, again: true });
    for (const id of eps) {
      const set = (await env.DB.prepare("SELECT * FROM work_docs WHERE id = ?1 AND deleted = 0 UNION ALL SELECT * FROM work_docs WHERE episode_id = ?1 AND deleted = 0 AND kind = 'shot'").bind(id).all<Doc>()).results.map(view);
      markStale(set);
      const e = set.find((d) => d.id === id); if (!e) continue;
      const i = live.findIndex((d) => d.id === id); if (i >= 0) live[i] = e; else live.push(e);
    }
    return json({ ...base, delta: true, docs: live.filter(mine), out: [...out, ...live.filter((d) => !mine(d)).map((d) => d.id)], ...rest });
  }
  const all = (docs.results as Doc[]).map(view); markStale(all);
  return json({ ...base, docs: all.filter(mine), ...rest });
}

/** "Check this out": a note to one person, with the thing it is about. It waits at the top of their Workhouse until they open it. */
async function sendNote(env: WorkEnv, me: Member, b: Data): Promise<Response> {
  const text = str(b.text, 2000);
  if (!text) throw new Fail(400, "Write something first.");
  const who = str(b.to, 200).toLowerCase();
  const to = await env.DB.prepare("SELECT email, name FROM work_members WHERE email = ?").bind(who).first<{ email: string; name: string }>();
  if (!to || to.email === me.email) throw new Fail(400, "Pick who it is for.");
  const about = b.about ? await getDoc(env, str(b.about, 48)) : null;
  if (about?.kind === "note") throw new Fail(400, "Pick something else to attach.");
  const id = newId();
  await env.DB.batch([insert(env, me.email, { id, kind: "note", show_id: null, episode_id: null, deleted: 0, data: { to: to.email, text, about: about?.id ?? "", seen: 0 } }), bump(env)]);
  let mailed = false;
  if (b.mail === true && env.CLIENT_NOTIFY_FROM && env.RESEND_API_KEY) {
    const what = about ? titleOf(JSON.parse(about.data)) : "";
    const url = `${env.PORTAL_URL || ""}/workhouse/`;
    try {
      const res = await fetch(env.RESEND_API_URL || "https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({
          from: env.CLIENT_NOTIFY_FROM, to: [to.email], reply_to: me.email,
          subject: `${me.name} sent you ${what ? `"${what}"` : "a note"} in the Workhouse`.replace(/\s+/g, " ").slice(0, 120),
          html: `<div style="font:16px/1.5 sans-serif;max-width:560px"><p><b>${esc(me.name)}</b> says:</p><p style="font-size:19px;white-space:pre-wrap">${esc(text)}</p>${what ? `<p>About: <b>${esc(what)}</b></p>` : ""}<p><a href="${esc(url)}">Open the Workhouse</a>. It is waiting at the top of the page.</p></div>`,
          text: `${me.name} says:\n\n${text}\n\n${what ? `About: ${what}\n\n` : ""}Open the Workhouse: ${url}`,
        }),
      });
      mailed = res.ok;
      if (!res.ok) console.error("workhouse note", res.status);
    } catch (e) { console.error("workhouse note", e); }
  }
  return json({ ok: true, id, mailed });
}

/** "worked on" shows once an hour per person and episode, however many lines they write. */
async function workedOn(env: WorkEnv, email: string, ep: string): Promise<D1PreparedStatement[]> {
  const recent = await env.DB.prepare("SELECT id FROM work_log WHERE email = ? AND doc_id = ? AND text LIKE 'worked on%' AND created_at > ?").bind(email, ep, now() - 3600_000).first();
  if (recent) return [];
  const e = await env.DB.prepare("SELECT data FROM work_docs WHERE id = ?").bind(ep).first<{ data: string }>();
  return e ? [log(env, email, ep, `worked on "${titleOf(JSON.parse(e.data))}"`)] : [];
}

/**
 * Many script lines (or shot order numbers) at once: paste a script, move a scene, undo. Everything
 * lands together or not at all, in a handful of statements however long the script is.
 */
const SHOT_KEYS = ["ord", "aside", "scene", "say"];
export async function bulk(env: WorkEnv, email: string, b: Data): Promise<Response> {
  const ep = await getDoc(env, str(b.episode_id, 48));
  if (ep.kind !== "episode") throw new Fail(400, "That is not an episode.");
  const list = (v: unknown) => { const l = Array.isArray(v) ? v : []; if (l.length > 1500) throw new Fail(413, "That is too much at once."); return l; };
  const idOf = (v: unknown) => { const id = str(v, 48); if (!ID.test(id)) throw new Fail(400, "Bad id."); return id; };
  const add = list(b.add).map((x) => ({ id: idOf(x?.id), data: JSON.stringify(cleanData(x?.data)) }));
  const set = list(b.set).map((x) => ({ id: idOf(x?.id), set: cleanData(x?.set) }));
  const shot = set.map((x) => ({ id: x.id, set: Object.fromEntries(Object.entries(x.set).filter(([k]) => SHOT_KEYS.includes(k))) }));
  const trash = list(b.trash).map(idOf), back = list(b.back).map(idOf);
  const t = now(), stmts: D1PreparedStatement[] = [];
  if (add.length) stmts.push(env.DB.prepare(`INSERT OR IGNORE INTO work_docs (id, kind, show_id, episode_id, data, created_by, updated_by, created_at, updated_at, deleted)
    SELECT j.value ->> 'id', 'line', ?, ?, j.value ->> 'data', ?, ?, ?, ?, 0 FROM json_each(?) AS j`).bind(ep.show_id, ep.id, email, email, t, t, JSON.stringify(add)));
  for (const [kind, rows] of [["line", set], ["shot", shot]] as const) {
    if (rows.length) stmts.push(env.DB.prepare(`UPDATE work_docs SET data = json_patch(work_docs.data, j.value -> 'set'), updated_by = ?, updated_at = ?
      FROM json_each(?) AS j WHERE work_docs.id = j.value ->> 'id' AND work_docs.kind = ? AND work_docs.episode_id = ?`).bind(email, t, JSON.stringify(rows), kind, ep.id));
  }
  for (const [ids, gone] of [[trash, 1], [back, 0]] as const) {
    if (ids.length) stmts.push(env.DB.prepare("UPDATE work_docs SET deleted = ?, updated_by = ?, updated_at = ? WHERE id IN (SELECT value FROM json_each(?)) AND kind = 'line' AND episode_id = ?").bind(gone, email, t, JSON.stringify(ids), ep.id));
  }
  await env.DB.batch([...stmts, ...(b.quiet ? [] : await workedOn(env, email, ep.id)), bump(env)]);
  return json({ ok: true });
}

const PICKS = ["keep", "tweak", "toss"];
/** Keep, tweak or toss an episode idea, one answer per person. "again" clears everyone's so a reworked one gets a fresh vote. */
export async function pickIdea(env: WorkEnv, email: string, d: Doc, b: Data): Promise<{ ok: true }> {
  if (d.kind !== "idea") throw new Fail(400, "Only ideas can be picked.");
  const v = str(b.v, 10), why = str(b.why, 5000);
  if (v && v !== "again" && !PICKS.includes(v)) throw new Fail(400, "Pick keep, tweak or toss.");
  if (v === "tweak" && !why) throw new Fail(400, "Say what to change.");
  // Done inside one UPDATE, so two people picking at the same moment never wipe each other's answer.
  const others = (k: string) => `(SELECT json_group_array(value) FROM (SELECT value FROM json_each(COALESCE(json_extract(data, '$.${k}'), '[]')) WHERE value <> ?1${v === k ? " UNION ALL SELECT ?1" : ""}))`;
  const set = v === "again" ? "json_remove(data, '$.keep', '$.tweak', '$.toss')" : `json_set(data, ${PICKS.map((k) => `'$.${k}', json(${others(k)})`).join(", ")})`;
  const did: Record<string, string> = { keep: "wants to keep", tweak: "wants to tweak", toss: "tossed", again: "put back up for a vote:" };
  await env.DB.batch([
    env.DB.prepare(`UPDATE work_docs SET data = ${set}, updated_by = ?1, updated_at = ?2 WHERE id = ?3`).bind(email, now(), d.id),
    ...(why ? [env.DB.prepare("INSERT INTO work_comments (doc_id, email, body, timecode, created_at) VALUES (?, ?, ?, NULL, ?)").bind(d.id, email, why, now())] : []),
    ...(v ? [log(env, email, d.id, `${did[v]} "${titleOf(JSON.parse(d.data))}"${why ? `: ${why.slice(0, 200)}` : ""}`)] : []), bump(env),
  ]);
  return { ok: true };
}
/** "kept by A; tweak asked by B", for Claude to learn from. */
export const picksOf = (data: Data, who: (e: unknown) => string) => ([["keep", "kept by"], ["tweak", "tweak asked by"], ["toss", "tossed by"]] as const).map(([k, t]) => (Array.isArray(data[k]) && (data[k] as unknown[]).length ? `${t} ${(data[k] as unknown[]).map(who).join(" and ")}` : "")).filter(Boolean).join("; ");

export async function save(env: WorkEnv, email: string, d: Doc, b: Data): Promise<Response> {
  const cur = JSON.parse(d.data) as Data;
  const set = cleanData(b.set ?? {});
  // A locked look stays as it is: nobody, and no Claude, changes the picture or the words of the look until a person unlocks it.
  if (d.kind === "character" && cur.lockAt) for (const k of ["prompt", "cover", "sheet"]) if (k in set && JSON.stringify(set[k] ?? "") !== JSON.stringify(cur[k] ?? "")) throw new Fail(409, `${String(cur.name || cur.title || "This character")}'s look is locked. Unlock it on the character's page to change it.`, { locked: true });
  const base = (b.base && typeof b.base === "object" ? b.base : {}) as Data;
  // Field by field: two people can work on the same episode at once, and only a clash on
  // the very same field stops and asks.
  for (const k of Object.keys(set)) {
    if (k in base && JSON.stringify(cur[k] ?? "") !== JSON.stringify(base[k] ?? "") && JSON.stringify(cur[k] ?? "") !== JSON.stringify(set[k])) {
      throw new Fail(409, "Someone else changed this while you were typing.", { field: k, theirs: cur[k] ?? "", by: d.updated_by });
    }
  }
  const stmts: D1PreparedStatement[] = [];
  for (const k of KEEP) {
    if (!(k in set) || !cur[k] || set[k] === cur[k]) continue;
    // One saved version per person per 5 minutes, so autosave does not fill the history.
    const last = await env.DB.prepare("SELECT email, created_at FROM work_versions WHERE doc_id = ? AND field = ? ORDER BY id DESC LIMIT 1").bind(d.id, k).first<{ email: string; created_at: number }>();
    if (!last || now() - last.created_at > 300_000 || d.updated_by !== email) {
      stmts.push(env.DB.prepare("INSERT INTO work_versions (doc_id, field, value, email, created_at) VALUES (?, ?, ?, ?, ?)").bind(d.id, k, String(cur[k]), d.updated_by, now()));
    }
  }
  const show = "show_id" in b && d.kind !== "show" ? await link(env, b.show_id, "show") : d.show_id;
  const ep = "episode_id" in b && d.kind !== "episode" ? await link(env, b.episode_id, "episode") : d.episode_id;
  const next = { ...cur, ...set };
  if (JSON.stringify(next).length > 900_000) throw new Fail(413, "That is too long to save.");
  // The WHERE makes the check and the write one step, so two saves at once cannot erase each other.
  const r = await env.DB.prepare("UPDATE work_docs SET data = ?, show_id = ?, episode_id = ?, updated_by = ?, updated_at = ? WHERE id = ? AND data = ?")
    .bind(JSON.stringify(next), show, ep, email, now(), d.id, d.data).run();
  if (!r.meta.changes) return save(env, email, await getDoc(env, d.id), b);
  if ("stage" in set && set.stage !== cur.stage) stmts.push(log(env, email, d.id, `moved "${titleOf(next)}" to ${str(set.stage, 30)}`));
  else if (("script" in set && set.script !== cur.script) || ("pitch" in set && set.pitch !== cur.pitch) || (d.kind === "guide" && "text" in set && set.text !== cur.text)) {
    const recent = await env.DB.prepare("SELECT id FROM work_log WHERE email = ? AND doc_id = ? AND text LIKE 'worked on%' AND created_at > ?").bind(email, d.id, now() - 3600_000).first();
    if (!recent) stmts.push(log(env, email, d.id, `worked on "${titleOf(next)}"`));
  } else if (d.kind === "line" && d.episode_id && "text" in set && set.text !== cur.text) stmts.push(...(await workedOn(env, email, d.episode_id)));
  else if (d.kind === "task" && set.done === true && !cur.done) stmts.push(log(env, email, d.id, `finished "${titleOf(next)}"`));
  await env.DB.batch([...stmts, bump(env)]);
  return json({ ok: true });
}

async function folderFor(env: WorkEnv, showId: string | null): Promise<string> {
  if (!showId) return "Shared";
  const d = await getDoc(env, showId);
  return safeName(titleOf(JSON.parse(d.data)), "Shared").replace(/[.\s]+$/, "") || "Shared";
}

/** The pieces of a big file, next to where the whole one would be. */
const cut = (rel: string, size: number): Part[] => Array.from({ length: Math.ceil(size / PART) }, (_, i) => ({ p: `${rel}.parts/part-${String(i + 1).padStart(2, "0")}`, s: Math.min(PART, size - i * PART) }));

/** Copies a big file from its link to the Synology a piece at a time, two at once, because Cloudflare refuses anything over 100 MB in one go. */
async function bringPieces(env: WorkEnv, src: URL, parts: Part[], size: number) {
  let next = 0;
  const run = async () => {
    while (next < parts.length) {
      const i = next++, from = i * PART, to = from + parts[i].s - 1;
      const r = await fetch(src.toString(), { redirect: "manual", cache: "no-store", headers: { range: `bytes=${from}-${to}` } });
      if (r.status !== 206 || !r.body || r.headers.get("content-range") !== `bytes ${from}-${to}/${size}`) throw new Fail(502, `Higgsfield answered ${r.status} partway through that file. Try again.`);
      await put(env, parts[i].p, r.body, "application/octet-stream");
    }
  };
  await Promise.all([run(), run()]);
}

export async function importFile(env: WorkEnv, email: string, b: Data): Promise<Response> {
  const id = str(b.id, 48) || newId();
  if (!ID.test(id)) throw new Fail(400, "Bad id.");
  if (await env.DB.prepare("SELECT 1 FROM work_docs WHERE id = ?").bind(id).first()) return json({ ok: true, id, existed: true });
  let src: URL;
  try { src = new URL(str(b.url, 1000)); } catch { throw new Fail(400, "That is not a link."); }
  const dev = !env.TEAM_DOMAIN && env.DEV_EMAIL && src.protocol === "http:";
  if ((src.protocol !== "https:" && !dev) || (!dev && !IMPORT_HOSTS.includes(src.hostname.toLowerCase()))) {
    throw new Fail(400, "Only Higgsfield file links can be brought in this way. Download other files and upload them.");
  }
  const srcName = decodeURIComponent(src.pathname.split("/").pop() || "file");
  const ext = extOf(srcName);
  if (!TYPES[ext]) throw new Fail(400, "That link is not a picture, video or sound.");
  let name = safeName(b.name || srcName);
  if (extOf(name) !== ext) name += "." + ext;
  const dl = await fetch(src.toString(), { redirect: "manual" });
  if (!dl.ok || !dl.body) throw new Fail(502, `Higgsfield answered ${dl.status} for that link. It may have expired.`);
  const size = Number(dl.headers.get("content-length") || 0), big = size > PART;
  if (big) await dl.body.cancel();
  if (size > PART * MAX_IMPORT_PARTS) throw new Fail(413, `Links can bring in files up to 1 GB. Download this one and upload it on the Workhouse page, which takes up to 3 GB.`);
  const showId = await link(env, b.show_id, "show");
  const dir = await folderFor(env, showId);
  await mkdirs(env, dir);
  const rel = await freePath(env, dir, name);
  const data: Data = { ...cleanData(b.data ?? {}), name: name.replace(/\.[^.]+$/, ""), path: rel, size, mime: TYPES[ext] };
  if (big) {
    await mkdirs(env, `${rel}.parts`);
    data.parts = cut(rel, size);
    await bringPieces(env, src, data.parts as Part[], size);
  } else await put(env, rel, dl.body, TYPES[ext]);
  await insert(env, email, { id, kind: "file", show_id: showId, episode_id: await link(env, b.episode_id, "episode"), data, deleted: 0 }).run();
  await env.DB.batch([...(b.quiet ? [] : [log(env, email, id, `added ${titleOf(data)}`)]), bump(env)]);
  return json({ ok: true, id });
}

/** Files copied into the drop folder with Finder, for anything too big to upload. */
async function dropEntries(env: WorkEnv) {
  const r = await fetch(nasUrl(env, DROP_DIR, true), { headers: nasHeaders(env, { accept: "application/json" }) });
  if (r.status === 404) { await mkdirs(env, DROP_DIR); return []; }
  if (!r.ok) throw new Fail(502, `The Synology answered ${r.status}. Is it online?`);
  const list = (await r.json()) as { name: string; type: string; size?: number }[];
  const seen = await env.DB.prepare("SELECT json_extract(data, '$.path') AS p FROM work_docs WHERE deleted IN (0, 1, 2) AND kind = 'file' AND json_extract(data, '$.path') LIKE ?").bind(`${DROP_DIR}/%`).all<{ p: string }>();
  const have = new Set(seen.results.map((x) => x.p));
  return list.filter((e) => e.type === "file" && !/^[.@#]/.test(e.name) && e.name !== "Thumbs.db" && !have.has(`${DROP_DIR}/${e.name}`));
}
const dropList = async (env: WorkEnv) => json({ folder: `GenvydClients/${WORK_DIR}/${DROP_DIR}`, files: (await dropEntries(env)).map((e) => ({ name: e.name, size: e.size ?? 0 })) });
async function dropTake(env: WorkEnv, email: string, b: Data): Promise<Response> {
  const e = (await dropEntries(env)).find((x) => x.name === b.name);
  if (!e) throw new Fail(404, "That file is not in the drop folder any more.");
  const id = newId();
  const data: Data = { ...cleanData(b.data ?? {}), name: e.name.replace(/\.[^.]+$/, ""), path: `${DROP_DIR}/${e.name}`, size: e.size ?? 0, mime: TYPES[extOf(e.name)] || "" };
  await insert(env, email, { id, kind: "file", show_id: await link(env, b.show_id, "show"), episode_id: await link(env, b.episode_id, "episode"), data, deleted: 0 }).run();
  await env.DB.batch([log(env, email, id, `added ${titleOf(data)}`), bump(env)]);
  return json({ ok: true, id });
}

export async function media(req: Request, env: WorkEnv, url: URL, id: string): Promise<Response> {
  const d = await getDoc(env, str(id, 48), true);
  if (d.kind !== "file" || d.deleted === 2) throw new Fail(404, "Not found.");
  const f = JSON.parse(d.data) as { name: string; path: string; parts?: Part[]; size: number; mime: string; thumb?: string };
  const small = url.searchParams.has("thumb") && f.thumb;
  const h = new Headers({ "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'", "cache-control": "private, max-age=86400" });
  const type = small ? "image/jpeg" : f.mime;
  h.set("content-type", type || "application/octet-stream");
  if (!type || url.searchParams.has("download")) {
    const ext = extOf(f.path);
    const nm = extOf(f.name) === ext ? f.name : `${f.name}.${ext}`;
    h.set("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(nm)}`);
  }
  if (small || !f.parts) {
    const pass: Record<string, string> = {};
    for (const k of ["range", "if-none-match", "if-modified-since", "if-range"]) { const v = req.headers.get(k); if (v) pass[k] = v; }
    const at = nasUrl(env, small ? f.thumb! : f.path);
    const init = { method: req.method, headers: nasHeaders(env, pass) };
    let r = await fetch(at, init);
    if (r.status === 404) r = await fetch(at, { ...init, cache: "no-store" }); // maybe a remembered "not found"
    if (r.status === 404) throw new Fail(404, "That file is missing on the Synology.");
    for (const k of ["content-length", "content-range", "accept-ranges", "etag", "last-modified"]) { const v = r.headers.get(k); if (v) h.set(k, v); }
    if (r.status >= 400 && r.status !== 416) throw new Fail(502, `The Synology answered ${r.status}. Is it online?`);
    return new Response(r.body, { status: r.status, headers: h });
  }

  // A file sent in pieces: read just the pieces that cover the asked-for range, in order.
  const size = f.size;
  let from = 0;
  let to = size - 1;
  const m = (req.headers.get("range") || "").match(/^bytes=(\d*)-(\d*)$/);
  const ranged = !!m && (m[1] !== "" || m[2] !== "");
  if (ranged) {
    if (m![1] === "") from = Math.max(0, size - Number(m![2]));
    else { from = Number(m![1]); if (m![2] !== "") to = Math.min(to, Number(m![2])); }
    if (from > to || from >= size) return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
    h.set("content-range", `bytes ${from}-${to}/${size}`);
  }
  h.set("accept-ranges", "bytes");
  h.set("content-length", String(to - from + 1));
  if (req.method === "HEAD") return new Response(null, { status: ranged ? 206 : 200, headers: h });
  const { readable, writable } = new FixedLengthStream(to - from + 1);
  const pump = async () => {
    let at = 0;
    for (const p of f.parts!) {
      const a = Math.max(from, at);
      const z = Math.min(to, at + p.s - 1);
      if (a <= z) {
        const r = await fetch(nasUrl(env, p.p), { headers: nasHeaders(env, { range: `bytes=${a - at}-${z - at}` }) });
        if (r.status !== 206 || !r.body) throw new Error(`piece answered ${r.status}`);
        await r.body.pipeTo(writable, { preventClose: true });
      }
      at += p.s;
    }
    await writable.close();
  };
  pump().catch((e) => writable.abort(e).catch(() => {}));
  return new Response(readable, { status: ranged ? 206 : 200, headers: h });
}

async function exportAll(env: WorkEnv) {
  const r = await env.DB.batch(WORK_TABLES.map((t) => env.DB.prepare(`SELECT * FROM ${t}`)));
  return { app: "workhouse", version: 1, created_at: now(), tables: Object.fromEntries(WORK_TABLES.map((t, i) => [t, r[i].results])) };
}
/** Nightly copy of all the writing, notes and comments, next to the files on the Synology. */
export async function workBackup(env: WorkEnv): Promise<void> {
  const any = await env.DB.prepare("SELECT 1 FROM work_docs LIMIT 1").first();
  if (!any) return;
  await mkdirs(env, "backups");
  const day = new Date(now() - 7 * 3600_000).toISOString().slice(0, 10); // Phoenix date
  const rel = await freePath(env, "backups", `workhouse-${day}.json`);
  await put(env, rel, new TextEncoder().encode(JSON.stringify(await exportAll(env))).buffer as ArrayBuffer, "application/json");
}

// ---- Claude's side of the Synology ----------------------------------------
type Listed = { name: string; type: string; size?: number; mtime?: string };
export async function readText(env: WorkEnv, rel: string): Promise<string | null> {
  const r = await fetch(nasUrl(env, rel), { cache: "no-store", headers: nasHeaders(env) });
  return r.ok ? r.text() : null;
}
/** Bring in what Claude left in INBOX_DIR. "<name>.json": { id, file, size, thumb?, show_id?, episode_id?, data?, docs? }.
 *  The file has to be there at its full size first, so a copy that is still running waits for the next look. */
async function workInbox(env: WorkEnv): Promise<void> {
  const r = await fetch(nasUrl(env, INBOX_DIR, true), { cache: "no-store", headers: nasHeaders(env, { accept: "application/json" }) });
  if (!r.ok) return;
  const list = (await r.json()) as Listed[];
  const has = new Map(list.filter((e) => e.type === "file" && !/^[.@#]/.test(e.name)).map((e) => [e.name, e]));
  const fresh = [...has.values()].filter((e) => e.name.endsWith(".json") && (e.size ?? 0) < 1_000_000 && now() - Date.parse(e.mtime || "") < 2 * 86400_000).sort((a, b) => Date.parse(a.mtime!) - Date.parse(b.mtime!)).slice(-6);
  if (!fresh.length) return;
  const admin = (env.ADMIN_EMAILS || "").split(",")[0].trim().toLowerCase();
  if (!admin) return;
  for (const e of fresh) {
    try {
      const spec = JSON.parse((await readText(env, `${INBOX_DIR}/${e.name}`)) || "") as Data;
      for (const d of (Array.isArray(spec.docs) ? spec.docs : []).slice(0, 40) as Data[]) {
        const kind = str(d.kind, 20);
        if (!KINDS.includes(kind) || kind === "file" || !ID.test(str(d.id, 48))) continue;
        const data = cleanData(d.data);
        const put1 = await insert(env, admin, { id: str(d.id, 48), kind, data, deleted: 0, show_id: kind === "show" ? null : await link(env, d.show_id, "show"), episode_id: await link(env, d.episode_id, "episode") }).run();
        if (put1.meta.changes) await env.DB.batch([...(kind === "shot" || kind === "line" ? [] : [log(env, admin, str(d.id, 48), `had Claude add the ${LABEL[kind]} "${titleOf(data)}"`)]), bump(env)]);
      }
      if (!spec.file) continue;
      const id = str(spec.id, 48);
      const file = has.get(String(spec.file));
      if (!ID.test(id) || !file || file.size !== spec.size || !TYPES[extOf(file.name)]) continue;
      const pic = has.get(String(spec.thumb || ""));
      const data: Data = { ...cleanData(spec.data ?? {}), name: file.name.replace(/\.[^.]+$/, ""), path: `${INBOX_DIR}/${file.name}`, size: file.size, mime: TYPES[extOf(file.name)], ...(pic && extOf(pic.name) === "jpg" ? { thumb: `${INBOX_DIR}/${pic.name}` } : {}) };
      const did = await insert(env, admin, { id, kind: "file", show_id: await link(env, spec.show_id, "show"), episode_id: await link(env, spec.episode_id, "episode"), data, deleted: 0 }).run();
      if (did.meta.changes) await env.DB.batch([log(env, admin, id, `had Claude put up "${titleOf(data)}"`), bump(env)]);
    } catch (err) { console.error("workhouse inbox", e.name, err); }
  }
}
/** Everything people said or changed, in one file Claude can read. Notes between two people stay out of it. */
async function workFeed(env: WorkEnv, gap = 0): Promise<void> {
  const rev = (await env.DB.prepare("SELECT n FROM work_rev WHERE id = 1").first<{ n: number }>())?.n ?? 0;
  const old = await readText(env, `${FEED_DIR}/feedback.md`);
  if (old?.startsWith(`<!-- rev ${rev} -->`)) return;
  // While people work, the file is written again at most every `gap`. The 15 minute run always brings it up to date.
  const was = Number(/^<!-- rev \d+ --><!-- at (\d+) -->/.exec(old || "")?.[1] || 0);
  if (gap && now() - was < gap) return;
  // Only what the file prints: no trash, no old versions, no diary. It used to read every table whole.
  const got = await env.DB.batch([
    env.DB.prepare("SELECT * FROM work_members"), env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 0 ORDER BY created_at"),
    env.DB.prepare("SELECT * FROM (SELECT * FROM work_comments ORDER BY id DESC LIMIT 3000) ORDER BY id"), env.DB.prepare("SELECT * FROM work_votes"),
    env.DB.prepare("SELECT * FROM (SELECT * FROM work_log ORDER BY id DESC LIMIT 120) ORDER BY id"),
  ]);
  const all = { tables: { work_members: got[0].results, work_docs: got[1].results, work_comments: got[2].results, work_votes: got[3].results, work_log: got[4].results } };
  const t = all.tables as unknown as { work_members: Member[]; work_docs: Doc[]; work_comments: { id: number; doc_id: string; email: string; body: string; timecode: number | null; done: number; created_at: number }[]; work_votes: { doc_id: string; email: string }[]; work_log: { email: string; text: string; created_at: number }[] };
  const docs = t.work_docs.filter((d) => d.deleted === 0 && d.kind !== "note").map(view);
  const by = new Map(docs.map((d) => [d.id, d]));
  const who = (e: unknown) => t.work_members.find((m) => m.email === e)?.name || String(e).split("@")[0];
  const day = (n: number) => new Date(n - 7 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
  const one = (s: unknown) => String(s ?? "").replace(/\s*\n\s*/g, " / ").trim();
  const where = (id: string) => { const d = by.get(id); if (!d) return ""; const up = [d.episode_id, d.show_id].map((x) => x && by.get(x)).filter(Boolean).map((x) => titleOf((x as { data: Data }).data)); return `${titleOf(d.data)} (${LABEL[d.kind]}${up.length ? ", in " + up.join(", ") : ""}, id ${d.id})`; };
  const out = [`<!-- rev ${rev} --><!-- at ${now()} -->`, "# Workhouse feedback", `Written ${day(now())} Phoenix time. Words below were typed by the people in the Workhouse.`, ""];
  const files = docs.filter((d) => d.kind === "file");
  const names = (l: unknown) => (Array.isArray(l) ? l.map(who) : []).join(" and ");
  const judged = files.filter((f) => (f.data.no as unknown[])?.length || (f.data.yes as unknown[])?.length);
  out.push("## Approvals", ...(judged.length ? judged.map((f) => `- ${where(f.id)}: ${[names(f.data.yes) && `approved by ${names(f.data.yes)}`, names(f.data.no) && `CHANGES ASKED by ${names(f.data.no)}`].filter(Boolean).join("; ")}`) : ["- None yet"]), "");
  const said = (done: number) => t.work_comments.filter((c) => !!c.done === !!done && (c.doc_id === "chat" || by.has(c.doc_id)));
  const groups = new Map<string, typeof t.work_comments>();
  for (const c of said(0)) if (c.doc_id !== "chat") groups.set(c.doc_id, [...(groups.get(c.doc_id) || []), c]);
  out.push("## Open comments");
  if (!groups.size) out.push("- None");
  for (const [id, l] of [...groups].sort((a, b) => b[1][b[1].length - 1].created_at - a[1][a[1].length - 1].created_at)) out.push(`### ${where(id)}`, ...l.map((c) => `- ${who(c.email)}, ${day(c.created_at)}${c.timecode != null ? `, at ${Math.floor(c.timecode / 60)}:${String(Math.floor(c.timecode % 60)).padStart(2, "0")}` : ""}: ${one(c.body)}`));
  out.push("", "## Chat, last 40", ...said(0).filter((c) => c.doc_id === "chat").slice(-40).map((c) => `- ${who(c.email)}, ${day(c.created_at)}: ${one(c.body)}`), "");
  out.push("## Open to-dos", ...docs.filter((d) => d.kind === "task" && !d.data.done).map((d) => `- ${titleOf(d.data)}${d.data.who ? ` (${who(d.data.who)})` : ""}${d.data.due ? `, due ${d.data.due}` : ""}`), "");
  out.push("## Ideas", ...docs.filter((d) => d.kind === "idea").sort((a, b) => b.created_at - a.created_at).map((d) => `- ${who(d.created_by)}, ${day(d.created_at)}: ${titleOf(d.data)}${d.data.text && d.data.text !== d.data.title ? `. ${one(d.data.text)}` : ""}${picksOf(d.data, who) ? ` [${picksOf(d.data, who)}]` : ""}${t.work_votes.some((v) => v.doc_id === d.id) ? ` [liked by ${t.work_votes.filter((v) => v.doc_id === d.id).map((v) => who(v.email)).join(", ")}]` : ""}`), "");
  out.push("## Episodes", ...docs.filter((d) => d.kind === "episode").sort((a, b) => b.updated_at - a.updated_at).map((d) => `- ${where(d.id)}: ${d.data.stage || "Idea"}, started by ${who(d.created_by)}, last changed ${day(d.updated_at)}${d.data.pitch ? `. ${one(d.data.pitch).slice(0, 400)}` : ""}`), "");
  out.push("## What happened lately", ...t.work_log.slice(-120).reverse().map((l) => `- ${day(l.created_at)} ${who(l.email)} ${one(l.text)}`), "");
  await mkdirs(env, FEED_DIR);
  const enc = (x: string) => new TextEncoder().encode(x).buffer as ArrayBuffer;
  await put(env, `${FEED_DIR}/workhouse.json`, enc(JSON.stringify({ rev, docs, comments: t.work_comments.filter((c) => c.doc_id === "chat" || by.has(c.doc_id)), votes: t.work_votes })), "application/json");
  await put(env, `${FEED_DIR}/feedback.md`, enc(out.join("\n")), "text/markdown");
}
let ticked = 0;
/** Looks for new files from Claude and refreshes the feedback file: every 15 minutes, and at most once a minute while someone has the page open. */
export async function workTick(env: WorkEnv, gap = 0): Promise<void> {
  if (!env.MEDIA_ORIGIN || now() - ticked < gap) return;
  ticked = now();
  await workInbox(env).catch((e) => console.error("workhouse inbox", e));
  await workFeed(env, gap ? 10 * 60_000 : 0).catch((e) => console.error("workhouse feed", e));
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Every 15 minutes: tell people who asked for it what the others did. One email, never your own actions. */
export async function workDigest(env: WorkEnv): Promise<void> {
  if (!env.CLIENT_NOTIFY_FROM || !env.RESEND_API_KEY) return;
  const people = (await env.DB.prepare("SELECT email, name, mailed_log FROM work_members WHERE alerts = 1").all<{ email: string; name: string; mailed_log: number }>()).results;
  if (!people.length) return;
  const names = new Map((await env.DB.prepare("SELECT email, name FROM work_members").all<{ email: string; name: string }>()).results.map((m) => [m.email, m.name]));
  for (const p of people) {
    const rows = (await env.DB.prepare("SELECT id, email, text FROM work_log WHERE id > ? ORDER BY id LIMIT 60").bind(p.mailed_log).all<{ id: number; email: string; text: string }>()).results;
    if (!rows.length) continue;
    const news = rows.filter((r) => r.email !== p.email);
    if (news.length) {
      const link = `${env.PORTAL_URL || ""}/workhouse/`;
      const lines = news.map((r) => ({ who: names.get(r.email) || r.email, text: r.text }));
      const res = await fetch(env.RESEND_API_URL || "https://api.resend.com/emails", {
        method: "POST",
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({
          from: env.CLIENT_NOTIFY_FROM, to: [p.email],
          subject: `Workhouse: ${lines[0].who} ${lines[0].text}`.replace(/\s+/g, " ").slice(0, 90),
          html: `<div style="font:16px/1.5 sans-serif;max-width:560px"><p>New in the Workhouse:</p><ul>${lines.map((l) => `<li><b>${esc(l.who)}</b> ${esc(l.text)}</li>`).join("")}</ul><p><a href="${esc(link)}">Open the Workhouse</a></p><p style="color:#777;font-size:13px">Turn these off in the Workhouse under People.</p></div>`,
          text: lines.map((l) => `${l.who} ${l.text}`).join("\n") + `\n\n${link}`,
        }),
      });
      if (!res.ok) { console.error("workhouse digest", res.status); continue; }
    }
    await env.DB.prepare("UPDATE work_members SET mailed_log = ? WHERE email = ?").bind(rows[rows.length - 1].id, p.email).run();
  }
}
