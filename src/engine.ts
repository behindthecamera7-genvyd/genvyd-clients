/**
 * The Workhouse engine: takes one episode from a picked concept to a finished cut, one step at a time.
 *
 * The person's own Claude does the work through the connector. This file only decides what comes next and guards
 * the money. Two rules hold no matter what Claude is told:
 *   1. Paid clips need a person's OK on the page (`approveRun`, a page route). No connector tool can give it.
 *   2. Every paid try is written down before it is made (`startTake`), in one statement that refuses to go over the cap.
 * An OK covers the plan as it was: change the wireframe or the shots and it has to be given again.
 */
import { type WorkEnv, type Doc, type Data, type Member, Fail, bump, claim, getDoc, importFile, log, newId, now, save, str, titleOf, view } from "./workhouse";
import { touch } from "./start";

export type Take = { id: string; episode_id: string; shot_id: string; email: string; what: string; credits: number; status: string; why: string; created_at: number; done_at: number | null };
export type Run = { on: boolean; cap: number; by: string; at: number; sig: string; only?: string[]; kind?: "part" };
type View = Omit<Doc, "data"> & { data: Data };
/** Tries at one shot before a person has to look at it. */
export const TRIES = 3;
/** A test covers a few shots, so the look can be judged before the whole episode is paid for. */
const TEST_MOST = 6;
/** Video models charge for at least this many seconds. */
const SHORTEST = 4;

export const runOf = (e: { data: Data }): Run | null => { const r = e.data.run as Run | undefined; return r && typeof r === "object" && typeof r.cap === "number" ? r : null; };
const inPlan = (docs: View[], id: string) => docs.filter((d) => d.kind === "shot" && d.episode_id === id && !d.data.aside).sort((a, b) => (Number(a.data.ord) || 0) - (Number(b.data.ord) || 0) || a.created_at - b.created_at);
/** A fingerprint of what was approved: the wireframe and the shots. Prompts and files may change while clips are made. */
export function planSig(e: { data: Data }, list: View[]): string {
  const s = JSON.stringify([e.data.wire || "", list.map((x) => [x.id, x.data.what || "", x.data.line || "", Number(x.data.secs) || 0])]);
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, "0") + (a >>> 0).toString(16).padStart(8, "0");
}
/** For the page: which approved episodes changed since. */
export function markStale(docs: View[]): void {
  for (const e of docs) { const r = e.kind === "episode" ? runOf(e) : null; if (r) e.data.run = { ...r, stale: r.sig !== planSig(e, inPlan(docs, e.id)) }; }
}
const load = async (env: WorkEnv, id: string) => (await env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 0 AND (id = ?1 OR episode_id = ?1) AND kind != 'note'").bind(id).all<Doc>()).results.map(view) as View[];
const takesOf = async (env: WorkEnv, id: string) => (await env.DB.prepare("SELECT * FROM work_takes WHERE episode_id = ? ORDER BY created_at").bind(id).all<Take>()).results;
const spent = (t: Take[]) => Math.round(t.reduce((n, x) => n + x.credits, 0) * 100) / 100;
export const costOf = (list: View[], rate: number) => Math.round(list.reduce((n, s) => n + Math.max(SHORTEST, Number(s.data.secs) || SHORTEST), 0) * rate * 100) / 100;
const rateOf = (e: View) => (Number(e.data.rate) > 0 ? Number(e.data.rate) : 1);
/** Every place in the plan gets one picture first, so the room looks the same in every shot. */
const PLACE_COST = 2;
const placeOf = (s: View) => str(s.data.place, 80) || "the main place";
export const placesOf = (list: View[]) => [...new Set(list.map(placeOf))];
const placePic = (docs: View[], ep: string, name: string) => docs.filter((d) => d.kind === "file" && d.episode_id === ep && d.data.place === name && String(d.data.mime || "").startsWith("image/")).pop();
/** The shots an approval covers: the picked ones for a test or a part, else the whole plan. A change a person asked for is only covered by an OK given after they asked, so a remake always has its own yes. */
const covered = (r: Run | null, list: View[]): View[] => { const only = r && Array.isArray(r.only) ? r.only : []; return list.filter((s) => (!only.length || only.includes(s.id)) && (!s.data.redoWhy || (!!r && r.at >= (Number(s.data.redoAt) || 0)))); };
const some = (r: Run | null) => !!r && Array.isArray(r.only) && r.only.length > 0;
const isPart = (r: Run | null) => some(r) && r!.kind === "part";
const isTest = (r: Run | null) => some(r) && r!.kind !== "part";
/** Every shot gets a still first: the start picture. It is cheap to fix, and the clip is made from exactly that picture. */
const FRAME_COST = 2;
const frameKey = (id: string) => `frame:${id}`;
/** What is on each shot: its clip, its start picture, whether it is done, and whether a person approved the clip that is there now. */
function look(docs: View[]) {
  const live = new Map(docs.map((d) => [d.id, d])), kind = (s: View, k: string) => { const f = live.get(String(s.data.file || "")); return f && String(f.data.mime || "").startsWith(k) ? f : undefined; };
  const clip = (s: View) => kind(s, "video/"), pic = (s: View) => kind(s, "image/"), has = (s: View) => !!clip(s) && !s.data.redoWhy;
  return { clip, pic, has, okd: (s: View) => has(s) && s.data.okFile === s.data.file };
}
/** Shots that keep the same framing in the same place share one start picture: their setup. A change a person asked for gets a picture of its own. */
const setupOf = (s: View) => (str(s.data.setup, 80) && !s.data.redoWhy ? `${placeOf(s)} | ${str(s.data.setup, 80)}` : "");
const setupPic = (docs: View[], ep: string, key: string) => (key ? docs.filter((d) => d.kind === "file" && d.episode_id === ep && d.data.setup === key && String(d.data.mime || "").startsWith("image/")).pop() : undefined);
/** How many start pictures these shots still need: one each, or one for a whole setup. */
function framesLeft(docs: View[], ep: string, todo: View[]): number {
  const L = look(docs), keys = new Set<string>(); let n = 0;
  for (const s of todo) { if (L.pic(s)) continue; const k = setupOf(s); if (!k) n++; else if (!setupPic(docs, ep, k)) keys.add(k); }
  return n + keys.size;
}
/** What is still to pay for, with no retakes: start pictures, a clip for each shot, and one picture for each place. */
function estimate(docs: View[], ep: string, list: View[], rate: number, chars: View[] = []): number {
  const L = look(docs), todo = list.filter((s) => !L.has(s)), faces = chars.filter((c) => isNew(c) && needsPic(c) && todo.some((s) => inShot(c, s))).length;
  return Math.round((costOf(todo, rate) + FRAME_COST * framesLeft(docs, ep, todo) + PLACE_COST * placesOf(todo).filter((p) => !placePic(docs, ep, p)).length + CHAR_COST * faces) * 100) / 100;
}
/** The length the person asked for, in minutes of story. The theme is on top of it. */
const minsOf = (e: { data: Data }) => { const m = Number(e.data.mins); return m >= 0.5 && m <= 60 ? m : 0; };
const mmss = (secs: number) => `${Math.floor(secs / 60)}:${String(Math.round(secs % 60)).padStart(2, "0")}`;
/** The show's theme, if it has one: a file saved as an intro, or the finished video of an intro episode. The editor puts it first, so it is made once. */
async function themeOf(env: WorkEnv, show: string | null): Promise<View | undefined> {
  if (!show) return undefined;
  const r = await env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 0 AND kind = 'file' AND show_id = ?1 AND json_extract(data, '$.mime') LIKE 'video/%' AND (json_extract(data, '$.type') = 'intro' OR (json_extract(data, '$.type') = 'episode' AND episode_id IN (SELECT id FROM work_docs WHERE deleted = 0 AND kind = 'episode' AND show_id = ?1 AND json_extract(data, '$.type') = 'intro'))) ORDER BY created_at DESC LIMIT 1").bind(show).first<Doc>();
  return r ? (view(r) as View) : undefined;
}

/**
 * Every step is its own job, done by a fresh agent with only its own brief, so the one who writes is not the one who draws,
 * and the one who makes a clip is never the one who judges it. The briefs say how to work, nothing about any show.
 */
const ROLES: Record<string, [string, string]> = {
  script: ["The script writer", "You write for children of 3 to 6 and the parent beside them. One lesson, short lines, real pauses where a child can answer, and nothing a child could copy and get hurt. Leave room to breathe: a calm episode has few words. You only write the script. Do not make shots, pictures or the wireframe."],
  board: ["The storyboard artist", "You turn the finished script into shots. Do not change the story or the lines. When characters talk, hold one steady framing and let the shot run long, with several lines in it. Keep quick shots for songs and pretend-play. Wide shots show where we are, close-ups are for faces and jokes. Every shot gets a full prompt someone else can use without asking you anything. Before you write the prompts, read the list of what already went wrong in look_guide, and write every shot so none of it can happen: poses these bodies can really do, and hands doing only what their hands can do."],
  wire: ["The wireframe maker", "You make the rough cartoon so people can judge the story and the timing before any credits are spent. Follow the script and the storyboard exactly. If their lengths do not agree, fix nothing yourself: say so in what you report. Use only the sounds, poses, faces, places and things that wireframe_guide lists, spelled the same way: one word the player does not know stops the whole cartoon, and you cannot watch it play."],
  place: ["The set painter", "You make one empty picture of one place. Nobody in it, no letters. Every clip there will copy it, so the colors and the furniture have to be right."],
  frame: ["The picture maker", "You make one still picture: the first frame of one shot. The clip is made from exactly this picture, so how everyone looks is decided here, where a mistake is cheap to fix. Read the list of what already went wrong in look_guide before you write the prompt. Say what is there, not what is missing, and give every body a pose it can really do. You do not judge your own picture."],
  clip: ["The clip maker", "You make one clip, once, by bringing the start picture to life. The picture already decides how everyone looks, so you write only what moves, who says the line and how, and the sounds. You do not judge your own clip."],
  cut: ["The editor", "You join what is there, in storyboard order. You make no new clips and spend no credits."],
  cast: ["The character designer", "You design someone new for the show so they look like they belong with the rest of the cast. Read look_guide and the pages of two or three of the cast first, and match their body shape, fur, eyes and hands. You write the look in words and, when asked, make one picture. A person approves the look before anyone animates it, and you do not judge your own picture."],
};
/** The name each one is saved under in a person's Claude, when they have saved the crew there. Saved agents have their own locked tools. */
export const SAVED: Record<string, string> = { script: "script-writer", board: "storyboard-artist", wire: "wireframe-maker", place: "set-painter", frame: "picture-maker", clip: "clip-maker", cut: "editor", check: "checker", cast: "character-designer" };
const hand = (k: string) => `AGENT FOR THIS JOB: ${ROLES[k][0]}. If you have a saved agent named ${SAVED[k]}, use it. If not, give the whole job below to a fresh agent that has done no other step of this episode. Either way pass it this text. If you cannot start agents, do it yourself and keep to this role.\n${ROLES[k][1]}\nThe Workhouse shows who did what, so say what is true. When this job saves its work or starts a try, pass done_by: crew_agent if the saved agent ${SAVED[k]} did it, fresh_agent if another separate agent did, or myself if you did it yourself. With finish_take, pass checked_by the same way for the one who judged it (the saved agent for that is named ${SAVED.check}).\n`;


// ---- New characters: someone a script adds gets a page, then one picture, and a person approves the look before they are animated ----
const CHAR_COST = 2;
const charKey = (id: string) => `char:${id}`;
const NOT_CAST = new Set(["all", "everyone", "everybody", "kids", "someone", "narrator", "both", "voice", "crowd"]);
const plainName = (n: unknown) => String(n ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim().replace(/^the /, "");
const isChar = (c: View, n: unknown) => String(n) === c.id || (!!plainName(n) && plainName(n) === plainName(titleOf(c.data)));
const inShot = (c: View, s: View) => (Array.isArray(s.data.cast) ? s.data.cast : []).some((n) => isChar(c, n));
/** Made by Claude for an episode, and no person has approved the look yet. People's own characters are never held back. */
const isNew = (c: View) => !!c.data.newIn && !c.data.lookAt;
const needsPic = (c: View) => !c.data.cover || (Number(c.data.lookAskAt) || 0) > (Number(c.data.lookPicAt) || 0);
const castOf = async (env: WorkEnv, show: string | null) => (show ? ((await env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 0 AND kind = 'character' AND show_id = ?").bind(show).all<Doc>()).results.map(view) as View[]) : []);
/** Names that talk in the script or stand in a shot and have no character page. One word of a known name counts as known ("Pig" is The Little Pig). */
function strangers(docs: View[], list: View[], chars: View[], e: View): string[] {
  const known = new Set(chars.flatMap((c) => [c.id, plainName(titleOf(c.data)), ...plainName(titleOf(c.data)).split(" ")]));
  const skip = new Set([...NOT_CAST, ...(Array.isArray(e.data.notCast) ? e.data.notCast : []).map(plainName)]);
  const names = [...docs.filter((d) => d.kind === "line" && d.data.t === "say" && !d.data.who).map((d) => d.data.by), ...list.flatMap((s) => (Array.isArray(s.data.cast) ? s.data.cast : []))];
  const out = new Map<string, string>();
  // "MILO AND THEO" is two people, not one new character.
  const parts = (n: unknown) => (!plainName(n) || known.has(String(n)) || known.has(plainName(n)) ? [] : String(n).split(/\s*(?:,|&|\/|\band\b)\s*/i).map((x) => x.trim()).filter(Boolean));
  for (const n of names) for (const x of parts(n)) { const p = plainName(x); if (p && !known.has(p) && !skip.has(p)) out.set(p, str(x, 60)); }
  return [...out.values()].slice(0, 12);
}
/** A person asks, on the page only, for the character designer on an episode whose plan is already approved. */
export async function askCast(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true }> {
  if (d.kind !== "episode") throw new Fail(400, "That is not an episode.");
  const on = str(b.v, 6) === "go", t = now();
  await env.DB.batch([on ? env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.castAskBy', ?1, '$.castAskAt', ?2), updated_by = ?1, updated_at = ?2 WHERE id = ?3").bind(me.email, t, d.id) : env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.castAskBy', '$.castAskAt'), updated_by = ?1, updated_at = ?2 WHERE id = ?3").bind(me.email, t, d.id),
    log(env, me.email, d.id, on ? "asked Claude to make pages for the characters that have none" : "took back the ask for new character pages"), bump(env)]);
  return { ok: true };
}
/** A person's answer on a new character's look, from the page only. */
export async function markLook(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true }> {
  const c = view(d) as View, v = str(b.v, 6), why = str(b.why, 1000), t = now();
  if (d.kind !== "character" || !c.data.newIn) throw new Fail(400, "Only a new character waits for someone to approve its look.");
  if (v === "yes") {
    if (!c.data.cover) throw new Fail(400, "There is no picture to approve yet.");
    await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.lookBy', ?1, '$.lookAt', ?2), '$.lookWhy', '$.lookAskBy', '$.lookAskAt'), updated_by = ?1, updated_at = ?2 WHERE id = ?3").bind(me.email, t, d.id), log(env, me.email, d.id, `approved the look of ${titleOf(c.data)}`), bump(env)]);
  } else if (v === "no") {
    if (!why) throw new Fail(400, "Say what should change.");
    await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.lookWhy', ?1, '$.lookAskBy', ?2, '$.lookAskAt', ?3), '$.lookBy', '$.lookAt'), updated_by = ?2, updated_at = ?3 WHERE id = ?4").bind(why, me.email, t, d.id), log(env, me.email, d.id, `asked for a change to the look of ${titleOf(c.data)}: ${why}`), bump(env)]);
  } else throw new Fail(400, "Say yes or no.");
  return { ok: true };
}
async function startCharTake(env: WorkEnv, me: Member, a: Data, cost: number): Promise<string> {
  const c = view(await getDoc(env, str(a.character_id, 48))) as View, ep = str(a.episode_id, 48) || str(c.data.newIn, 48);
  if (c.kind !== "character" || !isNew(c)) throw new Fail(409, "That character needs no new picture. Call next_step.");
  if (!needsPic(c)) throw new Fail(409, "That character already has its picture, and a person has to look at it now. Call next_step.");
  const docs = await load(env, ep), e = docs.find((x) => x.id === ep && x.kind === "episode"), list = inPlan(docs, ep);
  if (!e) throw new Fail(400, "Say which episode it is for, with episode_id.");
  const stop = blocked(e, list, me);
  if (stop) throw new Fail(409, `${stop} Nothing was started.`);
  const run = runOf(e)!, takes = await takesOf(env, e.id), key = charKey(c.id), what = `Picture of ${titleOf(c.data)}`;
  if (!covered(run, list).some((s) => inShot(c, s))) throw new Fail(409, "That character is not in what is approved so far. Call next_step. Nothing was started.");
  const from = Math.max(run.at, Number(c.data.lookAskAt) || 0);
  if (takes.filter((t) => t.shot_id === key && t.status === "bad" && t.created_at >= from).length >= TRIES) throw new Fail(409, `This picture already had ${TRIES} tries. Ask the person what to change.`);
  if (takes.some((t) => t.shot_id === key && t.status === "out")) throw new Fail(409, "A try at this picture is already being made. Close it with finish_take first.");
  const id = newId();
  const r = await env.DB.prepare(`INSERT INTO work_takes (id, episode_id, shot_id, email, what, credits, created_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE (SELECT COALESCE(SUM(credits), 0) FROM work_takes WHERE episode_id = ?2) + ?6 <= (SELECT json_extract(data, '$.run.cap') FROM work_docs WHERE id = ?2 AND deleted = 0 AND json_extract(data, '$.run.on') = 1)
    AND NOT EXISTS (SELECT 1 FROM work_takes WHERE shot_id = ?3 AND status = 'out')`).bind(id, e.id, key, me.email, what, cost, now()).run();
  const used = spent(await takesOf(env, e.id));
  if (!r.meta.changes) throw new Fail(409, `That would go over the limit: ${used} of ${run.cap} credits used, and this costs ${cost}. Stop and tell the person. Only they can raise it, in the Workhouse. Nothing was started.`);
  await bump(env).run();
  await touch(env, me, e.id, `Making the picture of ${titleOf(c.data)}`);
  await takeTurn(env, me, e.id, "cast", c.id, what, a.done_by);
  return `Go ahead. take_id ${id}. ${cost} credits set aside, ${used} of ${run.cap} used. Make it once, check it, then finish_take.`;
}
async function finishCharTake(env: WorkEnv, me: Member, t: Take, a: Data, how: string, why: string): Promise<string> {
  const cid = t.shot_id.slice(5), c = view(await getDoc(env, cid, true)) as View, at = now();
  if (how === "good") {
    await importFile(env, me.email, { id: t.id, url: a.url, name: str(a.title, 80) || t.what, show_id: c.show_id, episode_id: t.episode_id, quiet: true, data: { type: "character", character: cid, title: str(a.title, 200) || t.what, prompt: str(a.prompt, 20_000) || str(c.data.prompt, 20_000), model: str(a.model, 200) } });
    // The new picture is the one a person looks at: the change they asked for is done, and it waits for their yes.
    await env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.cover', ?1, '$.lookPicAt', ?2), '$.lookWhy', '$.lookAskBy', '$.lookAskAt'), updated_by = ?3, updated_at = ?2 WHERE id = ?4").bind(t.id, at, me.email, cid).run();
  }
  const real = a.credits === undefined ? t.credits : Math.min(5000, Math.max(0, Number(a.credits) || 0));
  await env.DB.batch([env.DB.prepare("UPDATE work_takes SET status = ?, why = ?, credits = ?, done_at = ? WHERE id = ? AND status = 'out'").bind(how === "failed" ? "free" : how, why, how === "failed" ? 0 : real, at, t.id), log(env, me.email, t.episode_id, `(with Claude) ${how === "good" ? "made" : how === "bad" ? "threw out a try at" : "could not make"} ${t.what.toLowerCase()}`), bump(env)]);
  await endTurn(env, me, t.episode_id, "cast", { about: cid, what: t.what, ref: how === "good" ? t.id : "", status: how === "good" ? "done" : how === "bad" ? "bad" : "left", why });
  if (how !== "failed") await endTurn(env, me, t.episode_id, "check", { about: cid, what: t.what, ref: how === "good" ? t.id : "", status: how === "good" ? "done" : "bad", why, by: a.checked_by });
  return `${how === "good" ? "Saved. It is on the character's page, and a person has to approve the look before anyone animates them." : how === "bad" ? "Noted, the next try will see why." : "Closed, no credits counted."} Used ${spent(await takesOf(env, t.episode_id))} credits so far. Call next_step.`;
}

/**
 * The crew's diary: one row each time an agent takes a job, so the page can show who is working and what each one made.
 * It is only for looking at. Nothing reads it to decide anything, and a miss here never stops the work.
 */
const ROLE_KEY: Record<string, string> = Object.fromEntries(Object.entries(ROLES).map(([k, v]) => [v[0], k]));
/** Who really did it: 2 the saved agent with its own locked tools, 1 another separate agent, 0 the helper itself, null when nobody said. */
const apart = (v: unknown) => (v === "crew_agent" ? 2 : v === "fresh_agent" ? 1 : v === "myself" ? 0 : null);
export async function takeTurn(env: WorkEnv, me: Member, ep: string, role: string, about = "", what = "", by?: unknown): Promise<void> {
  try {
    const t = now(), open = await env.DB.prepare("SELECT id, about FROM work_turns WHERE episode_id = ?1 AND email = ?2 AND role = ?3 AND status = 'on' ORDER BY created_at DESC LIMIT 1").bind(ep, me.email, role).first<{ id: string; about: string }>();
    const same = !!open && (!about || !open.about || open.about === about);
    await env.DB.batch([
      // Whatever else this person's Claude still had open on this episode was left behind.
      env.DB.prepare("UPDATE work_turns SET status = 'left', done_at = ?1 WHERE episode_id = ?2 AND email = ?3 AND status = 'on' AND id != ?4").bind(t, ep, me.email, same ? open!.id : ""),
      same
        ? env.DB.prepare("UPDATE work_turns SET at = ?1, about = CASE WHEN ?2 != '' THEN ?2 ELSE about END, what = CASE WHEN ?3 != '' THEN ?3 ELSE what END, own = COALESCE(?4, own) WHERE id = ?5").bind(t, about, what, apart(by), open!.id)
        : env.DB.prepare("INSERT INTO work_turns (id, episode_id, role, email, about, what, own, created_at, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)").bind(newId(), ep, role, me.email, about, what, apart(by), t),
      bump(env),
    ]);
  } catch { /* the diary is never worth failing a job for */ }
}
export async function endTurn(env: WorkEnv, me: Member, ep: string, role: string, o: { about?: string; what: string; ref?: string; status?: "done" | "bad" | "left"; why?: string; by?: unknown }): Promise<void> {
  try {
    const t = now(), about = o.about || "", open = await env.DB.prepare("SELECT id FROM work_turns WHERE episode_id = ?1 AND email = ?2 AND role = ?3 AND status = 'on' AND (?4 = '' OR about = '' OR about = ?4) ORDER BY created_at DESC LIMIT 1").bind(ep, me.email, role, about).first<{ id: string }>();
    await env.DB.batch([open
      ? env.DB.prepare("UPDATE work_turns SET status = ?1, what = ?2, ref = ?3, why = ?4, own = COALESCE(?5, own), about = CASE WHEN ?6 != '' THEN ?6 ELSE about END, at = ?7, done_at = ?7 WHERE id = ?8").bind(o.status || "done", o.what, o.ref || "", o.why || "", apart(o.by), about, t, open.id)
      : env.DB.prepare("INSERT INTO work_turns (id, episode_id, role, email, about, what, ref, status, own, why, created_at, at, done_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?11)").bind(newId(), ep, role, me.email, about, o.what, o.ref || "", o.status || "done", apart(o.by), o.why || "", t),
      bump(env)]);
  } catch { /* same */ }
}
const CHECKER = "the checker: a second fresh agent that has not seen the prompt and did not make this (the saved agent named checker, if you have it)";
/** How strict the checker is. A retry costs minutes and credits, so it is kept for what someone watching would notice. */
const BAR = "It says bad only for something a child or a parent would notice, or that breaks the story: someone who looks wrong (hands, eyes, colors, clothes), someone missing, doubled or extra, letters or logos, anything scary, or a picture the shot cannot start from. Small things in the background (where a bench stands, a patch of grass, a slightly different fence) are not a reason: it says good and lists them as notes, and you pass the notes to finish_take in why so the next one does better.";
const makerName = (e: View) => str(e.data.clips, 80) || "Muse Video 2.0 on Higgsfield";

/** The person's OK, from the page only: starts the paid part with a cap, or stops it. */
export async function approveRun(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true }> {
  if (d.kind !== "episode") throw new Fail(400, "Only episodes can be made.");
  const docs = await load(env, d.id), e = docs.find((x) => x.id === d.id)!, list = inPlan(docs, d.id), old = runOf(e);
  if (b.v === "stop") {
    if (!old) return { ok: true };
    await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.run.on', json('false')), updated_by = ?, updated_at = ? WHERE id = ?").bind(me.email, now(), d.id), log(env, me.email, d.id, `stopped the clips of "${titleOf(e.data)}"`), bump(env)]);
    return { ok: true };
  }
  if (b.v !== "go") throw new Fail(400, "Say go or stop.");
  if (!e.data.wire) throw new Fail(400, "There is no wireframe to approve yet.");
  if (!list.length) throw new Fail(400, "There are no shots yet.");
  const cap = Math.floor(Number(b.cap));
  if (!(cap > 0) || cap > 20_000) throw new Fail(400, "Put in the most credits it may use.");
  const used = spent(await takesOf(env, d.id));
  if (cap <= used) throw new Fail(400, `This episode has already used ${used} credits. The limit has to be higher than that.`);
  const pick = Array.isArray(b.only) ? [...new Set(b.only.map((x) => String(x)))].filter((x) => list.some((s) => s.id === x)) : [];
  const part = b.kind === "part";
  if (Array.isArray(b.only) && !part && (!pick.length || pick.length > TEST_MOST)) throw new Fail(400, `Pick 1 to ${TEST_MOST} shots for the test.`);
  if (part && !pick.length) throw new Fail(400, "Pick the shots of this part.");
  const run: Run = { on: true, cap, by: me.email, at: now(), sig: planSig(e, list), ...(pick.length ? { only: pick } : {}), ...(part ? { kind: "part" as const } : {}) };
  // What they looked at has to be what is saved now.
  if (b.sig && b.sig !== run.sig) throw new Fail(409, "The plan just changed. Look it over again.");
  await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.run', json(?), '$.stage', 'Clips'), updated_by = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(run), me.email, now(), d.id), log(env, me.email, d.id, pick.length ? `approved ${part ? "a part" : "a test"} of ${pick.length} ${pick.length === 1 ? "shot" : "shots"} of "${titleOf(e.data)}", up to ${cap} credits` : `approved the plan of "${titleOf(e.data)}", up to ${cap} credits`), bump(env)]);
  return { ok: true };
}

/** What is stopping the paid part right now, in words Claude can pass on. Empty when it may go on. */
function blocked(e: View, list: View[], me: Member): string {
  const r = runOf(e);
  if (!r || !r.on) return `${r ? "The clips were stopped" : "The plan is not approved yet"}. Only a person can approve it: on the episode in the Workhouse, with the orange button there and a spending limit.`;
  if (r.by !== me.email) return "Someone else approved this one, for their own credits. This person has to approve it themselves in the Workhouse, with their own limit.";
  if (r.sig !== planSig(e, list)) return "The wireframe or the shots changed after it was approved. It has to be approved again in the Workhouse.";
  return "";
}

/** The next job for one episode, or what it is waiting for. */
export async function nextStep(env: WorkEnv, me: Member, id: string, picture: (f: View) => Promise<string>): Promise<string> {
  const text = await stepText(env, me, id, picture), who = /AGENT FOR THIS JOB: ([^.\n]+)\./.exec(text);
  // Whoever pressed Start sees which agent has it.
  if (who) await touch(env, me, id, `${who[1]} is on it`);
  if (who && ROLE_KEY[who[1]]) await takeTurn(env, me, id, ROLE_KEY[who[1]]);
  return text;
}
async function stepText(env: WorkEnv, me: Member, id: string, picture: (f: View) => Promise<string>): Promise<string> {
  const docs = await load(env, id), e = docs.find((x) => x.id === id && x.kind === "episode");
  if (!e) throw new Fail(404, "There is no episode with that id. Use overview to find it.");
  const list = inPlan(docs, id), live = new Map(docs.map((d) => [d.id, d])), T = `"${titleOf(e.data)}" [id ${id}]`, takes = await takesOf(env, id), used = spent(takes), rate = rateOf(e);
  const L = look(docs), cutFile = docs.filter((d) => d.kind === "file" && d.data.type === "episode").sort((a, b) => a.created_at - b.created_at).pop();
  // A cut stands until a person asks for a change on a section, or clips newer than it are all in.
  const behind = !!cutFile && list.length > 0 && list.every(L.has) && list.some((s) => L.clip(s)!.created_at > cutFile.created_at);
  if (cutFile && !list.some((s) => s.data.redoWhy) && !behind) return `${T} has a finished cut. WAITING FOR A PERSON to watch it. Read their comments with get_episode, and fix what they ask for. When they ask for changes on a section in the Workhouse, next_step names the shots to make again.`;
  const mins = minsOf(e), long = mins ? `Length: the person asked for about ${mins} ${mins === 1 ? "minute" : "minutes"} of story (${mmss(mins * 60)}). The show's theme, if it has one, comes on top of that. ` : "";
  if (!e.data.script && !docs.some((d) => d.kind === "line")) return `DO THIS NEXT for ${T}: write the script (step 1 of 6, no credits).\n${hand("script")}${long}${mins ? `That is about ${Math.round(mins * 50)} to ${Math.round(mins * 70)} spoken words, with pauses. ` : "No length was picked for this one. If the person is there, ask how long it should be and save it with save_episode. If nobody is, write what the story needs and say how long it runs. "}Read get_episode, good_to_know and get_character for everyone in it. Before saving, have ${CHECKER} read it the way a parent would: one lesson, facts right, calm, nothing unsafe, and short enough to say in the time. Fix what it finds. Then save_script. Then call next_step again.`;
  // Someone new in the script gets a page first, so the storyboard can use their look. Once a plan was approved, nothing new is slipped in.
  // After that only when a person asks for it on the episode (castAskAt), so nobody's approved plan grows by itself.
  const chars = await castOf(env, e.show_id), odd = !runOf(e) || e.data.castAskAt ? strangers(docs, list, chars, e) : [];
  if (odd.length) return `DO THIS NEXT for ${T}: give the new characters a page (no credits).\n${hand("cast")}These names are in the script or the shots and have no character page: ${odd.join(", ")}.\nFor each one we will see on screen, use save_character with episode_id ${id}: the name exactly as it is written here, who they are, how they sound, and their look as a prompt, in the words the cast pages use (read look_guide and get_character for two or three of the cast). ${runOf(e) ? `No pictures in this job. This plan is already approved and a person asked for these pages on the episode, so their pictures come next, inside the limit that is already approved, and a person approves each look before anyone animates them. Clips that are already made stay as they are.` : "No pictures yet: a picture is made after the person approves the plan, and a person approves each look before anyone animates them."}\nIf a name is not someone new we will see (a narrator, a crowd, or another name for someone who already has a page), make no page and pass the name to save_episode in skip_names.\nEvery name above has to end up with a page or in skip_names, or this job comes back. Then call next_step again.`;
  if (!list.length) return `DO THIS NEXT for ${T}: make the storyboard (step 2 of 6, no credits).\n${hand("board")}${long}${mins ? `The seconds of all the shots should add up to that, give or take a tenth. ` : ""}Read the script and look_guide. Split it into shots of 4 to 30 seconds: talking scenes as steady shots that hold one framing for up to 30 seconds, quick shots of 4 to 6 seconds for songs and pretend-play. Give every shot what we see, the line or lines, the seconds, a full prompt, its cast, its place, and its setup: a short name for the framing, in the same words for every shot that keeps that framing in that place (such as "two of them at the box"), so those shots can share one start picture. Use save_shots. Then call next_step again.`;
  if (!e.data.wire) return `DO THIS NEXT for ${T}: make the wireframe (step 3 of 6, no credits).\n${hand("wire")}Read wireframe_guide, follow the script and the storyboard, and use save_wireframe. The storyboard runs ${mmss(list.reduce((n, s) => n + Math.max(SHORTEST, Number(s.data.secs) || SHORTEST), 0))}${mins ? `, and the person asked for about ${mmss(mins * 60)}. If those are more than a tenth apart, say so in what you report` : ""}. Then call next_step again.`;
  const stop = blocked(e, list, me), all = estimate(docs, id, list, rate, chars);
  const redo = list.filter((s) => s.data.redoWhy);
  if (stop && redo.length) return `WAITING FOR A PERSON on ${T}. They asked for changes on ${redo.length === 1 ? "this shot" : "these shots"}:\n${redo.map((s) => `- shot ${list.indexOf(s) + 1} [id ${s.id}]: ${str(s.data.redoWhy, 600)}`).join("\n")}\nMaking ${redo.length === 1 ? "it" : "them"} again costs about ${estimate(docs, id, redo, rate)} credits, and that needs their OK on the episode in the Workhouse. Make nothing until they give it.`;
  if (stop) return `WAITING FOR A PERSON (step 4 of 6) on ${T}. ${stop}\nDo not make anything that costs credits. Tell them it is ready to watch: ${list.length} shots, about ${all} credits with no retakes, start pictures and place pictures included, at ${rate} a second (${makerName(e)})${used ? `, ${used} already used` : ""}. They can start with a short test or with the first part. Check the real price first, since prices change.`;
  const run = runOf(e)!, money = `Used ${used} of ${run.cap} credits.`, since = (s: View) => Math.max(run.at, Number(s.data.redoAt) || 0), bad = (key: string, s: View) => takes.filter((t) => t.shot_id === key && t.status === "bad" && t.created_at >= since(s));
  const tries = (s: View) => bad(s.id, s), ftries = (s: View) => bad(frameKey(s.id), s), has = L.has;
  const out = takes.filter((t) => t.status === "out" && t.email === me.email), plan = covered(run, list), open = plan.filter((s) => !has(s));
  // New characters in this plan whose look no person has approved yet: nothing with them is made.
  const fresh = chars.filter((c) => isNew(c) && plan.some((s) => inShot(c, s)));
  const stuck = open.filter((s) => tries(s).length >= TRIES || (!L.pic(s) && ftries(s).length >= TRIES)), go = open.filter((s) => !stuck.includes(s) && !out.some((t) => t.shot_id === s.id || t.shot_id === frameKey(s.id)) && !fresh.some((c) => inShot(c, s)));
  const bit = isTest(run) ? " in this test" : isPart(run) ? " in this part" : "";
  const ask = list.filter((s) => s.data.redoWhy && !plan.includes(s)), asked = () => `WAITING FOR A PERSON on ${T}. They asked for changes on ${ask.length === 1 ? "this shot" : "these shots"}:\n${ask.map((s) => `- shot ${list.indexOf(s) + 1} [id ${s.id}]: ${str(s.data.redoWhy, 600)}`).join("\n")}\nMaking ${ask.length === 1 ? "it" : "them"} again costs about ${estimate(docs, id, ask, rate)} credits, and that needs its own OK on the episode in the Workhouse. Make nothing until they give it. ${money}`;
  if (out.length) return `FINISH THESE FIRST on ${T}: tries that were started and never closed. Look each one up in Higgsfield, then use finish_take. Do not make them again.\n${out.map((t) => `- take_id ${t.id}: ${t.what}, ${t.credits} credits`).join("\n")}\n${money}`;
  const draw = open.length ? fresh.find(needsPic) : undefined;
  if (draw) {
    const from = Math.max(run.at, Number(draw.data.lookAskAt) || 0), lost = takes.filter((t) => t.shot_id === charKey(draw.id) && t.status === "bad" && t.created_at >= from), like: string[] = [];
    if (lost.length >= TRIES) return `WAITING FOR A PERSON on ${T}. The picture of ${titleOf(draw.data)} did not work after ${TRIES} tries: ${lost.map((t) => t.why).join(" / ")}. ${money} They can put a picture on the character themselves, or approve the plan again for fresh tries.`;
    for (const c of chars.filter((x) => !x.data.newIn && x.data.cover).slice(0, 3)) like.push(`- ${titleOf(c.data)}: ${await picture({ ...c, id: String(c.data.cover) })}`);
    return `DO THIS NEXT for ${T}: make the picture of a new character, ${titleOf(draw.data)} (step 5 of 6). Nothing with them is animated until a person approves this look.\n${hand("cast")}character_id ${draw.id}\nTheir look: ${draw.data.prompt || "not written yet, so write it first from the script and save it on their page"}\n${draw.data.lookWhy ? `A person saw the last picture and asked for this change: ${str(draw.data.lookWhy, 1000)}\n` : ""}${lost.length ? `Already tried ${lost.length} of ${TRIES} times. Fix this: ${lost.map((t) => t.why).join(" / ")}\n` : ""}${like.length ? `They have to look like they belong with these. Attach them for the style, not to copy:\n${like.join("\n")}\n` : ""}One character alone, whole body, standing, facing us, on a plain soft background, no words. Use the picture model and the settings for character pictures from look_guide, about ${CHAR_COST} credits. ${money}\n1. Get the real price. 2. start_take with character_id ${draw.id} and that price. If it says no, stop. 3. Make it once. 4. Have ${CHECKER} compare it with the look in words and with the cast pictures: the same body shape, fur and eyes as the others, mitten paws, nothing scary. ${BAR} 5. finish_take with good or bad. Then call next_step again.`;
  }
  const tag = open.length ? chars.find((c) => c.data.newIn && c.data.lookAt && !c.data.element && !c.data.elementNo && c.data.cover && plan.some((s) => inShot(c, s))) : undefined;
  if (tag) return `DO THIS NEXT for ${T}: save ${titleOf(tag.data)} as a Higgsfield character element, so every picture and clip uses the same character (no credits).\n${hand("cast")}character_id ${tag.id}\nA person approved this look: ${await picture({ ...tag, id: String(tag.data.cover) })}\nBring that picture into Higgsfield from its link, then create an element from it: category character, the name ${titleOf(tag.data)}, and their look as the description: ${str(tag.data.prompt, 1500)}\nThen use save_character with character_id ${tag.id} and element set to the new element's id.\nMaking an element makes no picture and should cost nothing. If Higgsfield asks for credits, or this person's Higgsfield has no elements, do not pay: use save_character with character_id ${tag.id} and element set to none, and the picture is used as the reference.\nThen call next_step again.`;
  if (!go.length && !stuck.length && open.some((s) => fresh.some((c) => inShot(c, s)))) return `WAITING FOR A PERSON on ${T}. ${fresh.length === 1 ? "A new character has its picture" : "The new characters have their pictures"}: ${fresh.map((c) => titleOf(c.data)).join(", ")}. A person has to approve ${fresh.length === 1 ? "the look" : "each look"} on the episode in the Workhouse before any shot with them is made. ${money}\nMake nothing with them until then. Tell the person the ${fresh.length === 1 ? "picture is" : "pictures are"} ready to look at.`;
  if (!open.length && ask.length) return asked();
  if (isPart(run) && !open.length && list.some((s) => !has(s))) return `WAITING FOR A PERSON on ${T}. This part is made: ${plan.length} ${plan.length === 1 ? "clip is" : "clips are"} on ${plan.length === 1 ? "its shot" : "their shots"}. ${money}\nMake nothing more. Tell them to watch it on the episode in the Workhouse. They approve each section there or say what to change, and then they approve the next part with a limit.`;
  if (isTest(run) && !open.length) return `WAITING FOR A PERSON on ${T}. The test is done: ${plan.length} ${plan.length === 1 ? "clip is" : "clips are"} on ${plan.length === 1 ? "its shot" : "their shots"}. ${money}\nMake nothing more. Tell them to watch the test clips on the episode in the Workhouse. If they like the look, they approve the whole episode there with a new limit. If not, they say what to change.`;
  const bare = placesOf(plan).find((p) => !placePic(docs, id, p));
  if (bare && go.length) {
    const lost = takes.filter((t) => t.shot_id === placeKey(id, bare) && t.status === "bad" && t.created_at >= run.at);
    if (lost.length >= TRIES) return `WAITING FOR A PERSON on ${T}. The picture of ${bare} did not work after ${TRIES} tries: ${lost.map((t) => t.why).join(" / ")}. ${money} They can put one in themselves, or approve the plan again for fresh tries.`;
    return `DO THIS NEXT for ${T}: make one picture of ${bare}, empty, with nobody in it (step 5 of 6).\n${hand("place")} Every shot there uses it, so the place always looks the same.\nRead look_guide for the look. What happens there: ${list.filter((s) => placeOf(s) === bare).slice(0, 5).map((s) => s.data.what).join(" ")}\nUse the picture model and settings from look_guide, wide 16:9, about ${PLACE_COST} credits. ${money}\n${lost.length ? `Already tried ${lost.length} of ${TRIES} times. Fix this: ${lost.map((t) => t.why).join(" / ")}\n` : ""}1. Get the real price. 2. start_take with episode_id ${id}, place "${bare}" and that price. 3. Make it once. 4. Show it to ${CHECKER}. It looks for: no characters, no letters, right colors, matches the look guide. The place only has to be right as a place. Where things stand in it is settled in each shot, so that is never a reason to throw it out. ${BAR} 5. finish_take with its answer. Then call next_step again.`;
  }
  if (go.length) {
    const s = go[0], names = (Array.isArray(s.data.cast) ? s.data.cast : []).map(String), cast = names.length ? (await env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 0 AND kind = 'character' AND (show_id IS ? OR id IN (SELECT value FROM json_each(?)))").bind(e.show_id, JSON.stringify(names)).all<Doc>()).results.map(view) as View[] : [];
    const mine = cast.filter((c) => names.some((n) => n === c.id || n.toLowerCase() === titleOf(c.data).toLowerCase())), refs: string[] = [];
    for (const c of mine) refs.push(`- ${titleOf(c.data)}: ${c.data.prompt || "no look written yet"}${c.data.element ? `\n  Higgsfield character element: ${c.data.element} (${c.data.elementBy === me.email ? "saved in this person's own Higgsfield, so reference it" : "only works in the account that made it; otherwise use the picture"})` : ""}${c.data.cover ? `\n  Picture: ${await picture({ ...c, id: String(c.data.cover) })}` : ""}`);
    const shared = L.pic(s) ? undefined : setupPic(docs, id, setupOf(s));
    if (shared) { await save(env, me.email, await getDoc(env, s.id), { set: { file: shared.id } }); await bump(env).run(); }
    const secs = Math.max(SHORTEST, Number(s.data.secs) || SHORTEST), frame = L.pic(s) || shared, old = frame ? tries(s) : ftries(s), n = list.indexOf(s) + 1;
    const room = placePic(docs, id, placeOf(s));
    // What the checker threw out on other shots of this episode, so the same mistake is not paid for twice.
    const learned = takes.filter((t) => (t.status === "bad" || t.status === "good") && t.why && t.shot_id !== s.id && t.shot_id !== frameKey(s.id)).slice(-4).map((t) => `- ${t.what}${t.status === "good" ? " (kept, with a note)" : ""}: ${t.why.slice(0, 320)}`);
    const asked = s.data.redoWhy ? `A person watched the last clip of this shot and asked for this change: ${str(s.data.redoWhy, 1000)}\n` : "";
    const notes = `${asked}${old.length ? `Already tried ${old.length} of ${TRIES} times. Fix this: ${old.map((t) => t.why).join(" / ")}\n` : ""}${learned.length ? `Learned on this episode, do not repeat it:\n${learned.join("\n")}\n` : ""}`;
    const head = `shot_id ${s.id}\nWhat we see: ${s.data.what || ""}\n${s.data.line ? `Line: ${s.data.line}\n` : ""}`;
    if (!frame) return `DO THIS NEXT for ${T}: make the start picture for shot ${n} of ${list.length} (step 5 of 6). ${go.length} left to make${bit}.\n${hand("frame")}${head}The shot's prompt: ${s.data.prompt || "write one from look_guide"}\nUse it for one still picture, the very first frame: leave out the spoken line, the sounds and the camera moves.\n${room ? `The place, ${placeOf(s)}. Use this picture: ${await picture(room)}\n` : ""}${refs.length ? `Cast:\n${refs.join("\n")}\n` : ""}${setupOf(s) ? `Other shots keep this framing (${str(s.data.setup, 80)}), and they will all start from this picture, so make it a calm, neutral moment of that framing.\n` : ""}${notes}Use the picture model and settings from look_guide, ${e.data.shape === "tall" ? "tall 9:16" : "wide 16:9"}, about ${FRAME_COST} credits. Attach the style pictures look_guide names, the picture of the place and each character: when the picture model takes saved characters (elements), use each one's element, since it holds the look best, and otherwise attach their picture. ${money}\n1. Get the real price. 2. start_take with shot_id ${s.id}, frame true and that price. If it says no, stop. 3. Make it once. 4. Show it to ${CHECKER}, with the cast pictures and the check list at the end of look_guide. It counts hands, eyes and ears against the cast pictures, and checks the clothes, the colors, the place, that nothing has letters and that each character is there exactly once. It answers good, or bad with exactly what is wrong. ${BAR} 5. finish_take with its answer and the link to the picture. Then call next_step again.`;
    return `DO THIS NEXT for ${T}: make shot ${n} of ${list.length} (step 5 of 6). ${go.length} left to make${bit}.\n${hand("clip")}${head}Seconds: ${secs}\nThe start picture, already checked: ${await picture(frame)}\nGive it to the clip model as a reference picture and write that the clip starts on exactly that picture. Do not describe how anyone looks again.${mine.some((c) => c.data.element) ? ` Also add these saved characters (Higgsfield elements) as references when the clip model takes them, so everyone stays the same while they move: ${mine.filter((c) => c.data.element).map((c) => `${titleOf(c.data)} ${c.data.element}`).join(", ")}.` : ""} Write what moves (one action), who says the line and in what voice, and two or three sounds, the way "Writing a clip prompt" in look_guide shows.${mine.some((c) => c.data.voice) ? ` Their voices, in these same words every time so they sound the same in every clip: ${mine.filter((c) => c.data.voice).map((c) => `${titleOf(c.data)}: ${str(c.data.voice, 200)}`).join("; ")}.` : ""}\nThe shot's prompt, for the action, the voice and the sounds: ${s.data.prompt || "write one from look_guide"}\n${refs.length ? `Cast, for the checker:\n${refs.join("\n")}\n` : ""}${notes}Make it with ${makerName(e)}, about ${Math.round(secs * rate * 100) / 100} credits. ${money}\n1. Get the real price from Higgsfield's cost estimate and check the balance. 2. start_take with shot_id ${s.id} and that price. If it says no, stop. 3. Make it once. 4. Give the result to ${CHECKER}. Give it the first, middle and last frame, the start picture, the line, and the check list at the end of look_guide. It checks that everyone still looks like the start picture all the way through (hands, eyes, clothes), and that the action and the line are right. ${BAR} It answers good, or bad with exactly what is wrong. 5. finish_take with its answer: good, bad with why, or failed if nothing was made. Then call next_step again.`;
  }
  if (stuck.length) return `WAITING FOR A PERSON on ${T}. ${stuck.length === 1 ? "This shot" : "These shots"} did not work after ${TRIES} tries, so stop and ask what to change:\n${stuck.map((s) => `- shot ${list.indexOf(s) + 1} [id ${s.id}]: ${[...ftries(s), ...tries(s)].map((t) => t.why).join(" / ")}`).join("\n")}\n${money} If they change the shot, they approve the plan again and it gets fresh tries.`;
  const theme = await themeOf(env, e.show_id);
  return `DO THIS NEXT for ${T}: put the cut together (step 6 of 6). Every shot has its clip.\n${hand("cut")}${cutFile ? "There is an older cut. Save this one as a new version: the same title with v2, v3 and so on.\n" : ""}${theme ? `The show's theme goes first, once, exactly as it is: ${await picture(theme)}\n` : "The show has no theme saved yet, so start on the story. Do not make one.\n"}Join the clips in storyboard order (Higgsfield's sandbox has ffmpeg). Keep any music well under the voices, add titles there and not in the clips, and check that the sound never drops out. Then use save_cut with the link.\n${list.map((s, i) => `${i + 1}. file ${s.data.file}: ${String(s.data.what || "").slice(0, 90)}`).join("\n")}\nGet links with list_files. ${money}`;
}

/** Writes down a paid try before it is made. The cap is checked inside the INSERT, so two Claudes at once cannot slip past it. */
const placeKey = (ep: string, name: string) => `place:${ep}:${name}`;
export async function startTake(env: WorkEnv, me: Member, a: Data): Promise<string> {
  const credits = a.credits;
  const cost = Number(credits);
  if (credits === null || credits === "" || !(cost >= 0) || cost > 5000) throw new Fail(400, "Give the real price in credits, from Higgsfield's cost estimate.");
  if (a.character_id) return startCharTake(env, me, a, cost);
  const place = str(a.place, 80), s = place ? null : (view(await getDoc(env, str(a.shot_id, 48))) as View), frame = !!s && (a.frame === true || a.frame === "true");
  if (s && (s.kind !== "shot" || !s.episode_id)) throw new Fail(400, "That is not a shot of an episode.");
  const ep = s ? s.episode_id! : str(a.episode_id, 48), docs = await load(env, ep), e = docs.find((x) => x.id === ep && x.kind === "episode"), list = inPlan(docs, ep);
  if (!e || (s ? !list.some((x) => x.id === s.id) : !placesOf(list).includes(place))) throw new Fail(400, s ? "That shot is not in the plan." : "That place is not in the plan.");
  if (!s && placePic(docs, ep, place)) throw new Fail(409, "That place already has its picture. Call next_step.");
  const L = look(docs), now_ = s ? list.find((x) => x.id === s.id)! : null;
  if (now_ && frame && (L.pic(now_) || L.has(now_))) throw new Fail(409, `That shot already has its ${L.pic(now_) ? "start picture" : "clip"}. Call next_step.`);
  if (now_ && !frame && !L.pic(now_)) throw new Fail(409, L.has(now_) ? "That shot already has its clip. Call next_step." : "That shot has no start picture yet. Make that first: call next_step. Nothing was started.");
  const key = s ? (frame ? frameKey(s.id) : s.id) : placeKey(ep, place), n = s ? list.findIndex((x) => x.id === s.id) + 1 : 0, what = s ? (frame ? `Start picture for shot ${n}` : `Shot ${n}`) : `Picture of ${place}`;
  const stop = blocked(e, list, me);
  if (stop) throw new Fail(409, `${stop} Nothing was started.`);
  const run = runOf(e)!, takes = await takesOf(env, e.id), plan = covered(run, list);
  if (now_ && now_.data.redoWhy && !plan.includes(now_)) throw new Fail(409, "That change is not approved yet. Only the person can approve it, on the episode in the Workhouse. Nothing was started.");
  if (some(run) && (s ? !plan.some((x) => x.id === s.id) : !placesOf(plan).includes(place))) throw new Fail(409, `Only ${isPart(run) ? "this part is" : "the test shots are"} approved so far. Call next_step. Nothing was started.`);
  const from = Math.max(run.at, Number(now_?.data.redoAt) || 0);
  if (takes.filter((t) => t.shot_id === key && t.status === "bad" && t.created_at >= from).length >= TRIES) throw new Fail(409, `This ${s && !frame ? "shot" : "picture"} already had ${TRIES} tries. Ask the person what to change.`);
  if (takes.some((t) => t.shot_id === key && t.status === "out")) throw new Fail(409, "A try at this shot is already being made. Close it with finish_take first.");
  if (s) await claim(env, me, await getDoc(env, s.id), true);
  const id = newId();
  const r = await env.DB.prepare(`INSERT INTO work_takes (id, episode_id, shot_id, email, what, credits, created_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE (SELECT COALESCE(SUM(credits), 0) FROM work_takes WHERE episode_id = ?2) + ?6 <= (SELECT json_extract(data, '$.run.cap') FROM work_docs WHERE id = ?2 AND deleted = 0 AND json_extract(data, '$.run.on') = 1)
    AND NOT EXISTS (SELECT 1 FROM work_takes WHERE shot_id = ?3 AND status = 'out')`).bind(id, e.id, key, me.email, what, cost, now()).run();
  const used = spent(await takesOf(env, e.id));
  if (!r.meta.changes) { if (s) await claim(env, me, await getDoc(env, s.id), false); throw new Fail(409, `That would go over the limit: ${used} of ${run.cap} credits used, and this costs ${cost}. Stop and tell the person. Only they can raise it, in the Workhouse. Nothing was started.`); }
  await bump(env).run();
  await touch(env, me, e.id, s ? `Making ${frame ? "the start picture for " : ""}shot ${n} of ${list.length}` : `Making a picture of ${place}`);
  await takeTurn(env, me, e.id, s ? (frame ? "frame" : "clip") : "place", s ? s.id : place, what, a.done_by);
  return `Go ahead. take_id ${id}. ${cost} credits set aside, ${used} of ${run.cap} used. Make it once, check it, then finish_take.`;
}

/** Closes a try: good puts the clip on its shot, bad keeps why, failed gives the credits back because nothing was charged. */
export async function finishTake(env: WorkEnv, me: Member, a: Data): Promise<string> {
  const t = await env.DB.prepare("SELECT * FROM work_takes WHERE id = ?").bind(str(a.take_id, 48)).first<Take>();
  if (!t) throw new Fail(404, "There is no try with that take_id.");
  if (t.email !== me.email) throw new Fail(403, "That try is someone else's.");
  if (t.status !== "out") return `That one was already closed (${t.status}).`;
  const how = str(a.result, 10), why = str(a.why, 1000);
  if (!["good", "bad", "failed"].includes(how)) throw new Fail(400, "Say good, bad or failed.");
  if (how === "bad" && !why) throw new Fail(400, "Say what is wrong with it, so the next try can fix it.");
  if (t.shot_id.startsWith("char:")) return finishCharTake(env, me, t, a, how, why);
  const spot = t.shot_id.startsWith("place:") ? t.shot_id.slice(`place:${t.episode_id}:`.length) : "", frame = t.shot_id.startsWith("frame:"), s = spot ? null : (view(await getDoc(env, frame ? t.shot_id.slice(6) : t.shot_id, true)) as View), show = s ? s.show_id : (await getDoc(env, t.episode_id, true)).show_id;
  if (how === "good") {
    // The file takes the id of the try, so closing it twice never saves it twice.
    await importFile(env, me.email, { id: t.id, url: a.url, name: str(a.title, 80) || t.what, show_id: show, episode_id: t.episode_id, quiet: true, data: { type: s ? (frame ? "shot" : "clip") : "concept", ...(s ? {} : { place: spot }), ...(s && frame && setupOf(s) ? { setup: setupOf(s) } : {}), title: str(a.title, 200) || (s ? `${t.what}: ${str(s.data.what, 120)}` : t.what), prompt: str(a.prompt, 20_000) || (s ? str(s.data.prompt, 20_000) : ""), model: str(a.model, 200) } });
    if (s && !s.deleted) await save(env, me.email, await getDoc(env, s.id), { set: frame ? { file: t.id } : { file: t.id, status: "Got it" } });
    // A new clip is a new thing to look at: the change that was asked is done, and the old approval does not carry over.
    if (s && !frame) await env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.redoWhy', '$.redoBy', '$.redoAt', '$.okFile', '$.okBy', '$.okAt') WHERE id = ?").bind(s.id).run();
  }
  const real = a.credits === undefined ? t.credits : Math.min(5000, Math.max(0, Number(a.credits) || 0));
  await env.DB.batch([env.DB.prepare("UPDATE work_takes SET status = ?, why = ?, credits = ?, done_at = ? WHERE id = ? AND status = 'out'").bind(how === "failed" ? "free" : how, why, how === "failed" ? 0 : real, now(), t.id), log(env, me.email, t.episode_id, `(with Claude) ${how === "good" ? "made" : how === "bad" ? "threw out a try at" : "had no luck with"} ${t.what.toLowerCase()}`), bump(env)]);
  // The diary: the maker's try ends, and the one who judged it gets a line of their own.
  const about = spot || (frame ? t.shot_id.slice(6) : t.shot_id);
  await endTurn(env, me, t.episode_id, spot ? "place" : frame ? "frame" : "clip", { about, what: t.what, ref: how === "good" ? t.id : "", status: how === "good" ? "done" : how === "bad" ? "bad" : "left", why });
  if (how !== "failed") await endTurn(env, me, t.episode_id, "check", { about, what: t.what, ref: how === "good" ? t.id : "", status: how === "good" ? "done" : "bad", why, by: a.checked_by });
  return `${how === "good" ? (s ? (frame ? "Saved. It is the start picture of the shot now." : "Saved, and it is on the shot.") : "Saved. Every shot there will use it.") : how === "bad" ? "Noted, the next try will see why." : "Closed, no credits counted."} Used ${spent(await takesOf(env, t.episode_id))} credits so far. Call next_step.`;
}

/** A person's answer on a section, from the page only: these shots look good, or they need a change. A change is only written down here: making it again needs its own OK with a price. */
export async function markShots(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true; n: number }> {
  if (d.kind !== "episode") throw new Fail(400, "Only episodes have sections.");
  const docs = await load(env, d.id), e = docs.find((x) => x.id === d.id)!, list = inPlan(docs, d.id), L = look(docs);
  const ids = Array.isArray(b.shots) ? [...new Set(b.shots.map((x) => String(x)))] : [], picks = list.filter((s) => ids.includes(s.id));
  if (!picks.length) throw new Fail(400, "Pick the shots.");
  const v = b.v === "yes" || b.v === "no" ? b.v : "", why = str(b.why, 2000), name = str(b.name, 120) || "a section", clips = picks.filter((s) => L.clip(s));
  if (v === "no" && !why) throw new Fail(400, "Say what should change.");
  if (v && !clips.length) throw new Fail(400, "There are no clips there to answer yet.");
  const at = now(), stmts: D1PreparedStatement[] = [];
  for (const s of v ? clips : picks) {
    if (v === "yes") stmts.push(env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.okFile', ?, '$.okBy', ?, '$.okAt', ?), '$.redoWhy', '$.redoBy', '$.redoAt') WHERE id = ?").bind(String(s.data.file), me.email, at, s.id));
    else if (v === "no") stmts.push(env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.redoWhy', ?, '$.redoBy', ?, '$.redoAt', ?), '$.okFile', '$.okBy', '$.okAt') WHERE id = ?").bind(why, me.email, at, s.id));
    else stmts.push(env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.redoWhy', '$.redoBy', '$.redoAt', '$.okFile', '$.okBy', '$.okAt') WHERE id = ?").bind(s.id));
  }
  if (v === "no") stmts.push(env.DB.prepare("INSERT INTO work_comments (doc_id, email, body, timecode, created_at) VALUES (?, ?, ?, NULL, ?)").bind(d.id, me.email, `${name.charAt(0).toUpperCase()}${name.slice(1)}: ${why}`, at));
  if (v) stmts.push(log(env, me.email, d.id, v === "yes" ? `approved ${name} of "${titleOf(e.data)}"` : `asked for changes on ${name} of "${titleOf(e.data)}": ${why.slice(0, 300)}`));
  await env.DB.batch([...stmts, bump(env)]);
  return { ok: true, n: (v ? clips : picks).length };
}
