/**
 * Start your own Claude from the Workhouse.
 *
 * Each person saves one task in their own Claude account and gives the Workhouse its start address and start code
 * (Claude's official way for another app to start a saved task). A button here writes down what to do in `work_jobs`
 * and starts that task. The task runs on the person's own plan, reads the request back through the connector
 * (`next_request`) and says how it is going (`report`). The start code can only start that one task: it cannot read
 * anything, and nothing typed here travels with it.
 */
import { type WorkEnv, type Data, type Member, Fail, bump, newId, now, str } from "./workhouse";

export type Job = { id: string; email: string; about: string; text: string; status: string; said: string; link: string; created_at: number; updated_at: number };
/** With no word for this long, a job counts as gone quiet and can be started again. */
export const QUIET = 30 * 60_000;
const ADDRESS = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]{6,80}\/fire$/;
const CODE = /^sk-ant-[\w-]{20,400}$/;
const local = (env: WorkEnv) => !env.TEAM_DOMAIN && !!env.DEV_EMAIL;

const b64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b as ArrayBuffer)));
const un64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
/** The key comes from a secret that is not in the database, so a copy of the database is not enough to read a start code. */
async function sealKey(env: WorkEnv, email: string): Promise<CryptoKey> {
  const root = env.MEDIA_CLIENT_SECRET || (local(env) ? "only for tests on this computer" : "");
  if (!root) throw new Fail(503, "This is not set up on the server yet.");
  const raw = await crypto.subtle.importKey("raw", new TextEncoder().encode(root), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("workhouse start codes"), info: new TextEncoder().encode(email) }, raw, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const mine = (env: WorkEnv, email: string) => env.DB.prepare("SELECT url, sealed FROM work_start WHERE email = ?").bind(email).first<{ url: string; sealed: string }>();
export const recentJobs = (env: WorkEnv) => env.DB.prepare("SELECT * FROM work_jobs WHERE created_at > ? ORDER BY created_at DESC LIMIT 40").bind(now() - 7 * 86400e3);
export const canStart = (env: WorkEnv, email: string) => env.DB.prepare("SELECT 1 AS yes FROM work_start WHERE email = ?").bind(email);
const openJob = (env: WorkEnv, email: string) => env.DB.prepare("SELECT * FROM work_jobs WHERE email = ? AND status IN ('waiting', 'working') AND updated_at > ? ORDER BY created_at LIMIT 1").bind(email, now() - QUIET).first<Job>();

/** POST start/save {url, code}, start/off, start/go {text, about}, start/stop {id}. Always for the person signed in. */
export async function startRoute(env: WorkEnv, me: Member, act: string, b: Data): Promise<Data> {
  if (act === "save") {
    const url = str(b.url, 300), code = str(b.code, 500);
    if (!ADDRESS.test(url) && !(local(env) && url.startsWith("http://127.0.0.1"))) throw new Fail(400, "That is not a start address. It begins with https://api.anthropic.com and ends with /fire.");
    if (!CODE.test(code)) throw new Fail(400, "That is not a start code. It begins with sk-ant-.");
    const iv = crypto.getRandomValues(new Uint8Array(12)), sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await sealKey(env, me.email), new TextEncoder().encode(code));
    await env.DB.batch([env.DB.prepare("INSERT INTO work_start (email, url, sealed, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (email) DO UPDATE SET url = ?2, sealed = ?3, created_at = ?4").bind(me.email, url, `${b64(iv)}.${b64(sealed)}`, now()), bump(env)]);
    return { ok: true };
  }
  if (act === "off") { await env.DB.batch([env.DB.prepare("DELETE FROM work_start WHERE email = ?").bind(me.email), bump(env)]); return { ok: true }; }
  if (act === "stop") {
    const j = await env.DB.prepare("SELECT * FROM work_jobs WHERE id = ? AND email = ?").bind(str(b.id, 48), me.email).first<Job>();
    if (!j) throw new Fail(404, "That request is not yours.");
    // Stopping has to stop the money too, whatever the running Claude does next.
    await env.DB.batch([env.DB.prepare("UPDATE work_jobs SET status = 'stopped', said = 'You stopped it.', updated_at = ? WHERE id = ? AND status IN ('waiting', 'working')").bind(now(), j.id),
      env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.run.on', json('false')) WHERE id = ? AND kind = 'episode' AND json_extract(data, '$.run.by') = ?").bind(j.about, me.email), bump(env)]);
    return { ok: true };
  }
  if (act !== "go") throw new Fail(404, "Not found.");
  const text = str(b.text, 4000), about = str(b.about, 48), key = await mine(env, me.email);
  if (!text) throw new Fail(400, "Say what Claude should do.");
  if (!key) throw new Fail(409, "Set up Start here first, in People and settings.");
  let code: string;
  try { const [iv, body] = key.sealed.split("."); code = new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: un64(iv) }, await sealKey(env, me.email), un64(body))); }
  catch { throw new Fail(409, "The start code cannot be read any more. Put it in again in People and settings."); }
  const id = newId(), t = now();
  // One at a time per person, checked inside the INSERT so a double press starts one.
  const r = await env.DB.prepare("INSERT INTO work_jobs (id, email, about, text, created_at, updated_at) SELECT ?1, ?2, ?3, ?4, ?5, ?5 WHERE NOT EXISTS (SELECT 1 FROM work_jobs WHERE email = ?2 AND status IN ('waiting', 'working') AND updated_at > ?6)").bind(id, me.email, about, text, t, t - QUIET).run();
  if (!r.meta.changes) throw new Fail(409, "Your Claude is still busy with the last thing. Wait for it, or press Stop.");
  let why = "", link = "";
  try {
    const x = await fetch(key.url, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000), headers: { authorization: `Bearer ${code}`, "anthropic-beta": "experimental-cc-routine-2026-04-01", "anthropic-version": "2023-06-01", "content-type": "application/json" }, body: JSON.stringify({ text: "Started from the Workhouse. Call next_request to see what to do." }) });
    const j = (await x.json().catch(() => ({}))) as { claude_code_session_url?: string };
    if (x.ok) { const u = String(j.claude_code_session_url || ""); link = u.startsWith("https://claude.ai/") ? u.slice(0, 300) : ""; }
    else why = x.status === 401 || x.status === 403 || x.status === 404 ? "Claude did not accept the start code. Make a new one and put it in again, in People and settings." : x.status === 429 ? "Your Claude plan is at its limit right now. Try again later." : `Claude could not start (${x.status}). Try again in a minute.`;
  } catch { why = "Claude could not be reached. Try again in a minute."; }
  await env.DB.batch([env.DB.prepare("UPDATE work_jobs SET status = CASE WHEN ?1 != '' THEN 'failed' ELSE status END, said = CASE WHEN ?1 != '' THEN ?1 WHEN said = '' THEN 'Starting up' ELSE said END, link = ?2, updated_at = ?3 WHERE id = ?4").bind(why, link, now(), id), bump(env)]);
  if (why) throw new Fail(502, why);
  return { ok: true, id };
}

/** For the connector: hands the person's own waiting request to their Claude, once. */
export async function nextRequest(env: WorkEnv, me: Member): Promise<string> {
  const j = await env.DB.prepare("SELECT * FROM work_jobs WHERE email = ? AND status = 'waiting' AND created_at > ? ORDER BY created_at LIMIT 1").bind(me.email, now() - QUIET).first<Job>();
  if (!j) return "Nothing is waiting. Stop here and do nothing else.";
  const r = await env.DB.prepare("UPDATE work_jobs SET status = 'working', said = 'Reading what to do', updated_at = ? WHERE id = ? AND status = 'waiting'").bind(now(), j.id).run();
  if (!r.meta.changes) return "Nothing is waiting. Stop here and do nothing else.";
  await bump(env).run();
  return `request_id ${j.id}\n${me.name} pressed a button in the Workhouse, signed in as themselves, and asked for this:\n${j.text}\n\nSay how it is going with report every time you start a new part. Nobody is in this chat to answer, so when you need the person, say it in report with done: true and stop.`;
}
export async function report(env: WorkEnv, me: Member, a: Data): Promise<string> {
  const text = str(a.text, 600), end = a.done === true ? (a.worked === false ? "failed" : "done") : "working";
  if (!text) throw new Fail(400, "Say how it is going, in one short sentence.");
  const r = await env.DB.prepare("UPDATE work_jobs SET said = ?, status = ?, updated_at = ? WHERE id = ? AND email = ? AND status = 'working'").bind(text, end, now(), str(a.request_id, 48), me.email).run();
  if (!r.meta.changes) return "This request was stopped or already closed. Stop now and make nothing else.";
  await bump(env).run();
  return end === "working" ? "They can see that." : "Closed. You are finished.";
}
/** The engine's own steps show up as progress without Claude having to say so. */
export async function touch(env: WorkEnv, me: Member, about: string, said: string): Promise<void> {
  const j = await openJob(env, me.email);
  if (j?.status === "working" && (!j.about || j.about === about)) await env.DB.batch([env.DB.prepare("UPDATE work_jobs SET said = ?, updated_at = ? WHERE id = ? AND status = 'working'").bind(said.slice(0, 300), now(), j.id), bump(env)]);
}
