/**
 * The Workhouse (/workhouse): a private story room for Anthony and the people he makes
 * shows with. Same login and same Synology as the client portal, but its own member list,
 * its own tables (work_*) and its own folder. Members here get no access to any client,
 * and clients get no access here.
 *
 * Files: everything goes in WORK_DIR on the Synology. `put()` is the only write, and it can
 * only add new files and folders under WORK_DIR. Nothing is ever overwritten or erased:
 * "trash" only hides a file from the page.
 */

type WorkEnv = {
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
type Doc = {
  id: string; kind: string; show_id: string | null; episode_id: string | null; data: string; deleted: number;
  created_by: string; created_at: number; updated_by: string; updated_at: number;
};
type Member = { email: string; name: string; alerts: number; last_seen: number | null; last_at: string | null };
type Data = Record<string, unknown>;
type Part = { p: string; s: number };

export const WORK_DIR = "_Workhouse";
const WORK_TABLES = ["work_members", "work_docs", "work_versions", "work_comments", "work_votes", "work_log", "work_rev"];
const DROP_DIR = "Drop big files here";
/** Cloudflare refuses request bodies over 100 MB, so the page sends bigger files in pieces. */
const PART = 80 * 1024 * 1024;
const MAX_PARTS = 40;
const KINDS = ["show", "episode", "line", "shot", "idea", "character", "prompt", "file", "task"];
const LABEL: Record<string, string> = { show: "show", episode: "episode", line: "script line", shot: "shot", idea: "idea", character: "character", prompt: "prompt", file: "file", task: "to-do" };
/** Fields whose old wording is kept, so nobody's writing is ever lost. */
const KEEP = ["script", "pitch", "prompt", "text", "about"];
/** Set by the server only. */
const LOCKED = ["path", "parts", "size", "mime", "thumb"];
const IMPORT_HOSTS = ["d8j0ntlcm91z4.cloudfront.net", "d2ol7oe51mr4n9.cloudfront.net"];
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ID = /^[a-z0-9][a-z0-9-]{5,47}$/;

/** Only these ever open in the browser. Everything else (SVG, HTML...) is download only. */
const TYPES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif",
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime", webm: "video/webm",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac",
};

class Fail extends Error {
  constructor(public status: number, message: string, public extra: Data = {}) { super(message); }
}
const json = (d: unknown, status = 200) =>
  new Response(JSON.stringify(d), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const now = () => Date.now();
const str = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);
const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);
const extOf = (n: string) => (n.includes(".") ? n.split(".").pop()!.toLowerCase() : "");

function safeName(raw: unknown, fallback = "file"): string {
  const n = String(raw ?? "").replace(/[\/\\:*?"<>|\u0000-\u001f]+/g, "-").replace(/\s+/g, " ").trim().replace(/^[.@#_\s-]+/, "");
  if (n.length <= 110) return n || fallback;
  const dot = n.lastIndexOf(".");
  const ext = dot > 0 && n.length - dot <= 8 ? n.slice(dot) : "";
  return n.slice(0, 110 - ext.length).trim() + ext;
}

const nasHeaders = (env: WorkEnv, extra: Record<string, string> = {}) => {
  const h = { ...extra };
  if (env.MEDIA_CLIENT_ID && env.MEDIA_CLIENT_SECRET) {
    h["CF-Access-Client-Id"] = env.MEDIA_CLIENT_ID;
    h["CF-Access-Client-Secret"] = env.MEDIA_CLIENT_SECRET;
  }
  return h;
};
/** `rel` is always built or stored by the server, and always inside WORK_DIR. */
function nasUrl(env: WorkEnv, rel: string, dir = false): string {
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
const bump = (env: WorkEnv) => env.DB.prepare("UPDATE work_rev SET n = n + 1 WHERE id = 1");
const log = (env: WorkEnv, email: string, docId: string | null, text: string) =>
  env.DB.prepare("INSERT INTO work_log (email, doc_id, text, created_at) VALUES (?, ?, ?, ?)").bind(email, docId, text.slice(0, 300), now());
const view = (d: Doc) => ({ ...d, data: JSON.parse(d.data) as Data });
async function getDoc(env: WorkEnv, id: string, any = false): Promise<Doc> {
  const d = await env.DB.prepare("SELECT * FROM work_docs WHERE id = ?").bind(id).first<Doc>();
  if (!d || (!any && d.deleted)) throw new Fail(404, "That was moved to the trash or does not exist.");
  return d;
}
const titleOf = (d: Data) => str(d.title || d.name || d.text || d.what || "untitled", 80);

function cleanData(raw: unknown): Data {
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
async function link(env: WorkEnv, v: unknown, kind: string): Promise<string | null> {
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
    const r = await env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 1 ORDER BY updated_at DESC LIMIT 100").all<Doc>();
    return json({ docs: r.results.map(view) });
  }
  if (seg[0] === "versions" && GET) {
    const r = await env.DB.prepare("SELECT id, field, value, email, created_at FROM work_versions WHERE doc_id = ? AND field = ? ORDER BY id DESC LIMIT 40")
      .bind(str(seg[1], 48), str(url.searchParams.get("field"), 30)).all();
    return json({ versions: r.results });
  }
  if (seg[0] === "drop" && GET) return dropList(env);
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
      data.parts = Array.from({ length: Math.ceil(size / PART) }, (_, i) => ({ p: `${rel}.parts/part-${String(i + 1).padStart(2, "0")}`, s: Math.min(PART, size - i * PART) }));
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
  if (seg[0] === "bulk") return bulk(env, email, b);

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
    if (act === "vote") {
      const has = await env.DB.prepare("SELECT 1 FROM work_votes WHERE doc_id = ? AND email = ?").bind(d.id, email).first();
      await env.DB.batch([
        has ? env.DB.prepare("DELETE FROM work_votes WHERE doc_id = ? AND email = ?").bind(d.id, email)
          : env.DB.prepare("INSERT OR IGNORE INTO work_votes (doc_id, email) VALUES (?, ?)").bind(d.id, email),
        ...(has ? [] : [log(env, email, d.id, `likes "${titleOf(JSON.parse(d.data))}"`)]), bump(env),
      ]);
      return json({ ok: true, on: !has });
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
      await env.DB.batch([env.DB.prepare("DELETE FROM work_members WHERE email = ?").bind(who), bump(env)]);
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

function insert(env: WorkEnv, email: string, d: { id: string; kind: string; show_id: string | null; episode_id: string | null; data: Data; deleted: number }) {
  return env.DB.prepare(
    "INSERT OR IGNORE INTO work_docs (id, kind, show_id, episode_id, data, deleted, created_by, created_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(d.id, d.kind, d.show_id, d.episode_id, JSON.stringify(d.data), d.deleted, email, now(), email, now());
}

async function state(env: WorkEnv, url: URL, me: Member, admin: boolean): Promise<Response> {
  const at = str(url.searchParams.get("at"), 80);
  const known = Number(url.searchParams.get("rev") || 0);
  const [, revR, memR] = await env.DB.batch([
    env.DB.prepare("UPDATE work_members SET last_seen = ?, last_at = ? WHERE email = ?").bind(now(), at, me.email),
    env.DB.prepare("SELECT n FROM work_rev WHERE id = 1"),
    env.DB.prepare("SELECT email, name, alerts, last_seen, last_at FROM work_members ORDER BY created_at"),
  ]);
  const rev = (revR.results[0] as { n: number }).n;
  const base = { rev, now: now(), me: { email: me.email, name: me.name, alerts: !!me.alerts, admin }, mail: !!(env.CLIENT_NOTIFY_FROM && env.RESEND_API_KEY), members: memR.results };
  if (rev === known) return json({ ...base, same: true });
  const [docs, comments, votes, logs] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 0 ORDER BY created_at"),
    env.DB.prepare("SELECT * FROM (SELECT * FROM work_comments ORDER BY id DESC LIMIT 3000) ORDER BY id"),
    env.DB.prepare("SELECT * FROM work_votes"),
    env.DB.prepare("SELECT * FROM work_log ORDER BY id DESC LIMIT 60"),
  ]);
  return json({ ...base, docs: (docs.results as Doc[]).map(view).filter((d) => d.kind !== "note" || d.created_by === me.email || d.data.to === me.email), comments: comments.results, votes: votes.results, log: logs.results });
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
async function bulk(env: WorkEnv, email: string, b: Data): Promise<Response> {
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

async function save(env: WorkEnv, email: string, d: Doc, b: Data): Promise<Response> {
  const cur = JSON.parse(d.data) as Data;
  const set = cleanData(b.set ?? {});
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
  else if (("script" in set && set.script !== cur.script) || ("pitch" in set && set.pitch !== cur.pitch)) {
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

async function importFile(env: WorkEnv, email: string, b: Data): Promise<Response> {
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
  const showId = await link(env, b.show_id, "show");
  const dir = await folderFor(env, showId);
  await mkdirs(env, dir);
  const rel = await freePath(env, dir, name);
  await put(env, rel, dl.body, TYPES[ext]);
  const data: Data = { ...cleanData(b.data ?? {}), name: name.replace(/\.[^.]+$/, ""), path: rel, size: Number(dl.headers.get("content-length") || 0), mime: TYPES[ext] };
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
  const seen = await env.DB.prepare("SELECT json_extract(data, '$.path') AS p FROM work_docs WHERE kind = 'file' AND json_extract(data, '$.path') LIKE ?").bind(`${DROP_DIR}/%`).all<{ p: string }>();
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

async function media(req: Request, env: WorkEnv, url: URL, id: string): Promise<Response> {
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
