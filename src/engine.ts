/**
 * The Workhouse engine: takes one episode from a picked concept to a finished cut, one step at a time.
 *
 * The person's own Claude does the work through the connector. This file only decides what comes next and guards
 * the money. Two rules hold no matter what Claude is told:
 *   1. Paid clips need a person's OK on the page (`approveRun`, a page route). No connector tool can give it.
 *   2. Every paid try is written down before it is made (`startTake`), in one statement that refuses to go over the cap.
 * An OK covers the plan as it was: change the shots and it has to be given again.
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
/** A fingerprint of what was approved: the shots. Prompts and files may change while clips are made.
 *  The rough cartoon (wireframe) is no longer a step, so it is left out. An OK given while it still was one carries the old fingerprint (`old`), which `samePlan()` still takes. */
export function planSig(e: { data: Data }, list: View[], old = false): string {
  const s = JSON.stringify([old ? e.data.wire || "" : "", list.map((x) => [x.id, x.data.what || "", x.data.line || "", Number(x.data.secs) || 0])]);
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909); b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (b >>> 0).toString(16).padStart(8, "0") + (a >>> 0).toString(16).padStart(8, "0");
}
const samePlan = (sig: string, e: { data: Data }, list: View[]) => sig === planSig(e, list) || (!!e.data.wire && sig === planSig(e, list, true));
/** For the page: which approved episodes changed since. */
export function markStale(docs: View[]): void {
  for (const e of docs) { const r = e.kind === "episode" ? runOf(e) : null; if (r) e.data.run = { ...r, stale: !samePlan(r.sig, e, inPlan(docs, e.id)) }; }
}
const load = async (env: WorkEnv, id: string) => (await env.DB.prepare("SELECT * FROM work_docs WHERE id = ?1 AND deleted = 0 AND kind != 'note' UNION ALL SELECT * FROM work_docs WHERE episode_id = ?1 AND deleted = 0 AND kind != 'note'").bind(id).all<Doc>()).results.map(view) as View[];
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
/** The voice audio already made for a shot, if it is still there. */
const voiceOf = (docs: View[], s: View) => docs.find((d) => d.kind === "file" && d.id === String(s.data.voice || "") && String(d.data.mime || "").startsWith("audio/"));
/** A person watched the clip and said the voice was wrong (`redoWhat` has "voice"): the voices made before that are not used again. */
const saidVoice = (s: View) => !!s.data.redoWhy && String(s.data.redoWhat || "").split(",").includes("voice");
const voiceFor = (docs: View[], s: View) => { const v = voiceOf(docs, s); return v && ((saidVoice(s) && v.created_at < (Number(s.data.redoAt) || 0)) || v.created_at < (Number(s.data.voiceFrom) || 0)) ? undefined : v; };
/** How many start pictures these shots still need: one each, or one for a whole setup. */
function framesLeft(docs: View[], ep: string, todo: View[]): number {
  const L = look(docs), keys = new Set<string>(); let n = 0;
  for (const s of todo) { if (L.pic(s)) continue; const k = setupOf(s); if (!k) n++; else if (!setupPic(docs, ep, k)) keys.add(k); }
  return n + keys.size;
}
/** What is still to pay for, with no retakes: start pictures, a clip for each shot, and one picture for each place. */
function estimate(docs: View[], ep: string, list: View[], rate: number, chars: View[] = []): number {
  const L = look(docs), todo = list.filter((s) => !L.has(s)), faces = chars.filter((c) => isNew(c) && needsPic(c) && todo.some((s) => inShot(c, s))).length;
  const voices = todo.filter((s) => !voiceFor(docs, s) && wantsVoice(s, chars)).length;
  return Math.round((costOf(todo, rate) + FRAME_COST * framesLeft(docs, ep, todo) + PLACE_COST * placesOf(todo).filter((p) => !placePic(docs, ep, p)).length + CHAR_COST * faces + VOICE_COST * voices) * 100) / 100;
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
  place: ["The set painter", "You make one picture of one place with nobody in it and no letters. Every clip there will copy it, so the colors and the furniture have to be right, and it needs a front, a middle and a back, never a bare flat stage."],
  frame: ["The picture maker", "You make one still picture: the first frame of one shot. The clip is made from exactly this picture, so how everyone looks is decided here, where a mistake is cheap to fix. Read the list of what already went wrong in look_guide before you write the prompt. Say what is there, not what is missing, and give every body a pose it can really do. You do not judge your own picture."],
  clip: ["The clip maker", "You make one clip, once, by bringing the start picture to life. The picture already decides how everyone looks, so you write only what moves, who says the line and how, and the sounds. You do not judge your own clip."],
  cut: ["The editor", "You join what is there, in storyboard order. You make no new clips and spend no credits."],
  voice: ["The voice actor", "You make the spoken lines of one shot as one audio, before its clip, so everyone always sounds the same. Every speaker's approved voice sample is attached as the reference. You never make a voice from a description alone, and you add no music and no background sound."],
  cast: ["The character designer", "You design someone new for the show so they look like they belong with the rest of the cast. Read look_guide and the pages of two or three of the cast first, and match their body shape, fur, eyes and hands. You write the look in words and, when asked, make one picture. A person approves the look before anyone animates it, and you do not judge your own picture."],
};
/** The name each one is saved under in a person's Claude, when they have saved the crew there. Saved agents have their own locked tools. */
export const SAVED: Record<string, string> = { script: "script-writer", board: "storyboard-artist", wire: "wireframe-maker", place: "set-painter", frame: "picture-maker", clip: "clip-maker", cut: "editor", check: "checker", cast: "character-designer", voice: "voice-actor" };
const hand = (k: string) => `AGENT FOR THIS JOB: ${ROLES[k][0]}. If you have a saved agent named ${SAVED[k]}, use it. If not, give the whole job below to a fresh agent that has done no other step of this episode. Either way pass it this text. If you cannot start agents, do it yourself and keep to this role.\n${ROLES[k][1]}\nThe Workhouse shows who did what, so say what is true. When this job saves its work or starts a try, pass done_by: crew_agent if the saved agent ${SAVED[k]} did it, fresh_agent if another separate agent did, or myself if you did it yourself. With finish_take, pass checked_by the same way for the one who judged it (the saved agent for that is named ${SAVED.check}).\n`;


// ---- New characters: someone a script adds gets a page, then one picture, and a person approves the look before they are animated ----
const CHAR_COST = 2;
const charKey = (id: string) => `char:${id}`;
const NOT_CAST = new Set(["all", "everyone", "everybody", "kids", "someone", "narrator", "both", "voice", "crowd"]);
const plainName = (n: unknown) => String(n ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim().replace(/^the /, "");
/** Other names a character goes by ("Also called" on their page), so a nickname in a script finds the page. */
export const akaOf = (c: { data: Data }) => String(c.data.aka ?? "").split(/[,;\n]/).map(plainName).filter(Boolean);
export const isChar = (c: { id: string; data: Data }, n: unknown) => String(n) === c.id || (!!plainName(n) && (plainName(n) === plainName(titleOf(c.data)) || akaOf(c).includes(plainName(n))));
/** A Higgsfield element only works in the account that made it, so every person has their own, made from the same pictures on the character's page. */
export const elOf = (c: { data: Data }, email: string): string => { const m = c.data.els as Record<string, unknown> | undefined, v = m && typeof m === "object" ? m[email] : undefined; return typeof v === "string" && v ? v : c.data.element && c.data.elementBy === email ? String(c.data.element) : ""; };
export const elNo = (c: { data: Data }, email: string) => { const m = c.data.elsNo as Record<string, unknown> | undefined; return !!(m && typeof m === "object" && m[email]); };
/** Who speaks in a shot: the names in front of its lines ("MILO: ...") or, when there are none, the only one in it. */
const speakers = (s: View, chars: View[]): View[] => {
  const line = String(s.data.line || ""); if (!line.trim()) return [];
  const names = [...line.matchAll(/^\s*([A-Za-z][A-Za-z .'-]{0,40}?)(?:\s*\([^)]*\))?\s*:/gm)].flatMap((m) => m[1].split(/\s*(?:,|&|\band\b)\s*/i)).filter(Boolean);
  const cast = chars.filter((c) => inShot(c, s));
  const out = names.length ? chars.filter((c) => names.some((n) => isChar(c, n))) : cast.length === 1 ? cast : [];
  return [...new Set(out)];
};
/** A voice is made first for a shot when someone who speaks in it has an approved voice sample. Those who never talk get their sounds in the edit. */
const hasVoice = (c: View) => !!str(c.data.voiceFile, 48) && !c.data.quiet;
const wantsVoice = (s: View, chars: View[]) => speakers(s, chars).some(hasVoice);
const VOICE_COST = 2;
/** How many jobs are handed out at once, each to its own agent. An episode can ask for fewer (`data.lanes`, 1 = one after the other). */
const LANES = 4;
const lanesOf = (e: View) => { const n = Math.round(Number(e.data.lanes)); return n >= 1 && n <= 6 ? n : LANES; };
const together = (T: string, jobs: string[], tail: string) => `DO THESE ${jobs.length} JOBS AT THE SAME TIME for ${T}. ${tail}\nStart a separate agent for each job, all in one message so they run side by side, and give each one only its own job text. Every job keeps its own steps in order. When all of them are finished, call next_step once. If you cannot run agents side by side, do them one after the other.\n\n${jobs.map((j, i) => `===== JOB ${i + 1} of ${jobs.length} =====\n${j.replace(/\s*Then call next_step again\.?\s*$/, "")}`).join("\n\n")}`;
/** A preview picture is free and comes before the OK: one for each framing, so people see the episode before they approve it. */
const previewKey = (s: View) => setupOf(s) || `shot:${s.id}`;
const previewOf = (docs: View[], s: View) => docs.find((d) => d.kind === "file" && d.data.previewFor === previewKey(s) && String(d.data.mime || "").startsWith("image/"));
const voiceKey = (id: string) => `voice:${id}`;
const inShot = (c: View, s: View) => (Array.isArray(s.data.cast) ? s.data.cast : []).some((n) => isChar(c, n));
/** Made by Claude for an episode, and no person has approved the look yet. People's own characters are never held back. */
const isNew = (c: View) => !!c.data.newIn && !c.data.lookAt;
const needsPic = (c: View) => !c.data.cover || (Number(c.data.lookAskAt) || 0) > (Number(c.data.lookPicAt) || 0);
const castOf = async (env: WorkEnv, show: string | null) => (show ? ((await env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 0 AND kind = 'character' AND show_id = ?").bind(show).all<Doc>()).results.map(view) as View[]) : []);
/** Names that talk in the script or stand in a shot and have no character page. One word of a known name counts as known (the last word of "The Little Bear" finds that page). */
function strangers(docs: View[], list: View[], chars: View[], e: View): string[] {
  const known = new Set(chars.flatMap((c) => [c.id, plainName(titleOf(c.data)), ...plainName(titleOf(c.data)).split(" "), ...akaOf(c)]));
  const skip = new Set([...NOT_CAST, ...(Array.isArray(e.data.notCast) ? e.data.notCast : []).map(plainName)]);
  const ids = new Set(chars.map((c) => c.id)), names = [...docs.filter((d) => d.kind === "line" && d.data.t === "say" && (!d.data.who || !ids.has(String(d.data.who)))).map((d) => d.data.by), ...list.flatMap((s) => (Array.isArray(s.data.cast) ? s.data.cast : []))];
  const out = new Map<string, string>();
  // "MILO AND THEO" is two people, not one new character.
  const parts = (n: unknown) => (!plainName(n) || known.has(String(n)) || known.has(plainName(n)) ? [] : String(n).split(/\s*(?:,|&|\/|\band\b)\s*/i).map((x) => x.trim()).filter(Boolean));
  for (const n of names) for (const x of parts(n)) { const p = plainName(x); if (p && !known.has(p) && !skip.has(p)) out.set(p, str(x, 60)); }
  return [...out.values()].slice(0, 12);
}
/** Saves a free preview picture for a shot (and for every shot that keeps its framing), or notes that none could be made. */
export async function savePreview(env: WorkEnv, me: Member, a: Data): Promise<string> {
  const s = view(await getDoc(env, str(a.shot_id, 48))) as View;
  if (s.kind !== "shot" || !s.episode_id) throw new Fail(400, "That is not a shot of an episode.");
  const docs = await load(env, s.episode_id), list = inPlan(docs, s.episode_id), key = previewKey(s), same = list.filter((x) => previewKey(x) === key), n = list.findIndex((x) => x.id === s.id) + 1, t = now();
  if (a.not_free === true || a.not_free === "true") {
    await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.previewsNo', ?1), updated_at = ?2 WHERE id = ?3").bind(me.email, t, s.episode_id), log(env, me.email, s.episode_id, "could not make preview pictures for free, so none were made"), bump(env)]);
    await endTurn(env, me, s.episode_id, "frame", { about: s.id, what: `Preview for shot ${n}`, status: "left", why: "Not free on this account", by: a.done_by });
    // The other previews that were handed out with it are not coming either.
    await env.DB.prepare("UPDATE work_turns SET status = 'left', done_at = ?1 WHERE episode_id = ?2 AND email = ?3 AND role = 'frame' AND status = 'on'").bind(t, s.episode_id, me.email).run().catch(() => null);
    return "Noted. Preview pictures are not free from here, so none are made for now. Tell the person: Higgsfield gives its free pictures in the Claude chat app, not to a background helper, and the preview button on the episode's storyboard in the Workhouse opens a Claude chat that can make them for free. Then call next_step again.";
  }
  if (a.failed === true || a.failed === "true") {
    await env.DB.batch([...same.map((x) => env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.previewSkip', 1) WHERE id = ?").bind(x.id)), bump(env)]);
    await endTurn(env, me, s.episode_id, "frame", { about: s.id, what: `Preview for shot ${n}`, status: "left", why: str(a.why, 400) || "Nothing came out", by: a.done_by });
    return "Noted. That shot goes on without a preview picture. Call next_step again.";
  }
  if (previewOf(docs, s)) return "That shot already has its preview picture. Call next_step again.";
  const id = newId();
  await importFile(env, me.email, { id, url: a.url, name: `Preview for shot ${n}`, show_id: s.show_id, episode_id: s.episode_id, quiet: true, data: { type: "shot", title: `Preview for shot ${n}: ${str(s.data.what, 80)}`, preview: true, previewFor: key, prompt: str(a.prompt, 20_000), model: str(a.model, 200) } });
  await env.DB.batch([...same.map((x) => env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.preview', ?1), updated_at = ?2 WHERE id = ?3").bind(id, t, x.id)), bump(env)]);
  await endTurn(env, me, s.episode_id, "frame", { about: s.id, what: `Preview for shot ${n}`, ref: id, by: a.done_by });
  return `Saved. ${same.length > 1 ? `It is the preview for shots ${same.map((x) => list.indexOf(x) + 1).join(", ")}.` : "It is the preview of that shot."} The people see it on the episode. Call next_step again.`;
}
/** A person's answer on a preview picture, from the page only. Yes makes it the start picture, so that picture is not paid for. No leaves words for the picture maker. */
export async function markPreview(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true }> {
  const s = view(d) as View, v = str(b.v, 6), why = str(b.why, 2000), t = now();
  if (s.kind !== "shot" || !s.episode_id) throw new Fail(400, "That is not a shot of an episode.");
  const docs = await load(env, s.episode_id), list = inPlan(docs, s.episode_id), f = previewOf(docs, s), L = look(docs);
  if (!f) throw new Fail(409, "There is no preview picture for that shot.");
  if (v === "no" && !why) throw new Fail(400, "Say what should change.");
  const key = previewKey(s), same = list.filter((x) => previewKey(x) === key), n = list.findIndex((x) => x.id === s.id) + 1, stmts: D1PreparedStatement[] = [];
  if (v === "yes") {
    // It becomes the start picture of every shot that keeps this framing and has no picture yet.
    if (setupOf(s)) stmts.push(env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.setup', ?1) WHERE id = ?2").bind(key, f.id));
    for (const x of same) stmts.push(env.DB.prepare(`UPDATE work_docs SET data = json_remove(json_set(data, '$.previewOk', ?1, '$.previewOkAt', ?2${L.pic(x) || L.has(x) ? "" : ", '$.file', ?4"}), '$.previewWhy', '$.previewAskBy'), updated_by = ?1, updated_at = ?2 WHERE id = ?3`).bind(...[me.email, t, x.id, ...(L.pic(x) || L.has(x) ? [] : [f.id])]));
    stmts.push(log(env, me.email, s.episode_id, `said the preview of shot ${n} looks right, so it is the start picture`));
  } else if (v === "no") {
    for (const x of same) stmts.push(env.DB.prepare(`UPDATE work_docs SET data = json_remove(json_set(data, '$.previewWhy', ?1, '$.previewAskBy', ?2), '$.previewOk', '$.previewOkAt'${x.data.file === f.id ? ", '$.file'" : ""}), updated_by = ?2, updated_at = ?3 WHERE id = ?4`).bind(why, me.email, t, x.id));
    stmts.push(env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.setup') WHERE id = ?").bind(f.id), log(env, me.email, s.episode_id, `asked for a change on the preview of shot ${n}: ${why.slice(0, 200)}`));
  } else {
    for (const x of same) stmts.push(env.DB.prepare(`UPDATE work_docs SET data = json_remove(data, '$.previewWhy', '$.previewAskBy', '$.previewOk', '$.previewOkAt'${x.data.file === f.id ? ", '$.file'" : ""}), updated_by = ?1, updated_at = ?2 WHERE id = ?3`).bind(me.email, t, x.id));
    stmts.push(env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.setup') WHERE id = ?").bind(f.id));
  }
  await env.DB.batch([...stmts, bump(env)]);
  return { ok: true };
}
/** A person asks, on the page only, for the character designer on an episode whose plan is already approved. */
export async function askCast(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true }> {
  if (d.kind !== "episode") throw new Fail(400, "That is not an episode.");
  const on = str(b.v, 6) === "go", t = now();
  await env.DB.batch([on ? env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.castAskBy', ?1, '$.castAskAt', ?2), updated_by = ?1, updated_at = ?2 WHERE id = ?3").bind(me.email, t, d.id) : env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.castAskBy', '$.castAskAt'), updated_by = ?1, updated_at = ?2 WHERE id = ?3").bind(me.email, t, d.id),
    log(env, me.email, d.id, on ? "asked Claude to make pages for the characters that have none" : "took back the ask for new character pages"), bump(env)]);
  return { ok: true };
}
/** A person takes a character out of one episode, on the page only. The character and every other episode stay as they are.
 *  Claude then writes this episode's script again, then its storyboard (`recast.step`). */
export async function askRecast(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true }> {
  if (d.kind !== "episode") throw new Fail(400, "That is not an episode.");
  const t = now();
  if (str(b.v, 6) !== "go") {
    await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.recast'), updated_by = ?1, updated_at = ?2 WHERE id = ?3").bind(me.email, t, d.id), log(env, me.email, d.id, "took back the ask to take a character out"), bump(env)]);
    return { ok: true };
  }
  const c = await getDoc(env, str(b.out, 48));
  if (c.kind !== "character") throw new Fail(400, "Pick a character.");
  const n = async (sql: string) => ((await env.DB.prepare(`SELECT COUNT(*) AS n FROM work_docs WHERE deleted = 0 AND episode_id = ?1 AND ${sql}`).bind(d.id).first<{ n: number }>())?.n || 0);
  if (await n("kind = 'file' AND json_extract(data, '$.type') = 'episode'")) throw new Fail(409, "This episode already has a finished video. Taking someone out now would mean making it all again, so start a new episode for that.");
  const lines = await n("kind = 'line'"), shots = await n("kind = 'shot'");
  if (!lines && !shots) throw new Fail(409, "There is no script or storyboard to take them out of yet.");
  const to = str(b.to, 48) && str(b.to, 48) !== c.id ? await getDoc(env, str(b.to, 48)) : null;
  if (to && to.kind !== "character") throw new Fail(400, "Pick a character to take their part.");
  const rc = { out: c.id, outName: titleOf(JSON.parse(c.data)), to: to ? to.id : "", toName: to ? titleOf(JSON.parse(to.data)) : str(b.toName, 60), how: str(b.how, 6) === "deep" ? "deep" : "light", note: str(b.note, 600), by: me.email, at: t, step: lines ? "script" : "board" };
  await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.recast', json(?1)), updated_by = ?2, updated_at = ?3 WHERE id = ?4").bind(JSON.stringify(rc), me.email, t, d.id), log(env, me.email, d.id, `asked to take ${rc.outName} out of the episode${rc.toName ? `, with ${rc.toName} in their part` : ""}`), bump(env)]);
  return { ok: true };
}
/** One step of taking a character out is saved: on to the next, or done. */
export async function recastStep(env: WorkEnv, me: Member, id: string, done: "script" | "board" | "wire"): Promise<void> {
  const d = await env.DB.prepare("SELECT data FROM work_docs WHERE id = ?").bind(id).first<{ data: string }>(), rc = d ? ((JSON.parse(d.data) as Data).recast as Data | undefined) : undefined;
  if (!rc || rc.step !== done) return;
  const next = done === "script" ? "board" : "";
  await env.DB.batch(next ? [env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.recast.step', ?1) WHERE id = ?2").bind(next, id), bump(env)]
    : [env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.recast') WHERE id = ?1").bind(id), log(env, me.email, id, `${str(rc.outName, 80)} is out of the episode: the script and the storyboard were made again`), bump(env)]);
}
/** A person asks, on the page only, for the free previews again with changes. `note` goes into every picture of the episode from now on;
 *  `only` (a shot id) redoes one framing with that shot's own note instead. The old pictures stay in the episode's files, they just stop being the preview. */
async function redoPreviews(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true; n: number }> {
  const note = str(b.note, 1000), one = str(b.only, 48), keep = b.keepOk === true, t = now();
  if (!one && !note) throw new Fail(400, "Say what should change.");
  const e = view(d) as View, shots = (await load(env, d.id)).filter((x) => x.kind === "shot" && x.episode_id === d.id) as View[];
  const target = one ? shots.find((x) => x.id === one) : undefined, tf = target ? str(target.data.preview, 48) : "";
  if (one && !tf) throw new Fail(409, "There is no preview picture for that shot.");
  if (one && !note && !str(target!.data.previewWhy, 2000)) throw new Fail(400, "Say what should change.");
  const hit = shots.filter((x) => str(x.data.preview, 48) && (one ? x.data.preview === tf : !(keep && x.data.previewOk))), files = [...new Set(hit.map((x) => str(x.data.preview, 48)))], stmts: D1PreparedStatement[] = [];
  for (const x of hit) {
    // What they said about this one picture rides along to its remake.
    const fix = one ? note || str(x.data.previewWhy, 2000) : str(x.data.previewWhy, 2000) || str(x.data.previewFix, 2000), gone = `'$.preview', '$.previewOk', '$.previewOkAt', '$.previewWhy', '$.previewAskBy', '$.previewSkip'${x.data.file === x.data.preview ? ", '$.file'" : ""}`;
    stmts.push(fix ? env.DB.prepare(`UPDATE work_docs SET data = json_remove(json_set(data, '$.previewFix', ?1), ${gone}), updated_by = ?2, updated_at = ?3 WHERE id = ?4`).bind(fix, me.email, t, x.id)
      : env.DB.prepare(`UPDATE work_docs SET data = json_remove(data, '$.previewFix', ${gone}), updated_by = ?1, updated_at = ?2 WHERE id = ?3`).bind(me.email, t, x.id));
  }
  // A preview that failed last time gets another try.
  if (!one) for (const x of shots.filter((y) => y.data.previewSkip && !hit.includes(y))) stmts.push(env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.previewSkip') WHERE id = ?").bind(x.id));
  for (const f of files) stmts.push(env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.previewWas', json_extract(data, '$.previewFor')), '$.previewFor', '$.setup') WHERE id = ? AND kind = 'file'").bind(f));
  const ask = runOf(e) ? ", '$.previewsAskBy', ?1, '$.previewsAskAt', ?2" : "";
  stmts.push(one ? env.DB.prepare(`UPDATE work_docs SET data = json_remove(json_set(data, '$.previewTouch', ?2${ask}), '$.previewsNo', '$.noPreviews'), updated_by = ?1, updated_at = ?2 WHERE id = ?3`).bind(me.email, t, d.id)
    : env.DB.prepare(`UPDATE work_docs SET data = json_remove(json_set(data, '$.previewNote', ?4, '$.previewNoteBy', ?1, '$.previewNoteAt', ?2${ask}), '$.previewsNo', '$.noPreviews'), updated_by = ?1, updated_at = ?2 WHERE id = ?3`).bind(me.email, t, d.id, note));
  stmts.push(log(env, me.email, d.id, one ? `asked for the preview of one shot again, with a change` : `asked for ${files.length} preview picture${files.length === 1 ? "" : "s"} again, with this change in every one: ${note.slice(0, 200)}`));
  for (let i = 0; i < stmts.length; i += 40) await env.DB.batch(stmts.slice(i, i + 40));
  await env.DB.batch([bump(env)]);
  return { ok: true, n: files.length };
}
/** A person asks, on the page only, for free preview pictures on an episode whose plan is already approved. */
export async function askPreviews(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true; n?: number }> {
  if (d.kind !== "episode") throw new Fail(400, "That is not an episode.");
  if (str(b.v, 6) === "redo") return redoPreviews(env, me, d, b);
  const v = str(b.v, 6), on = v === "go", t = now();
  // Free pictures depend on where Claude runs (Higgsfield gives them in the Claude chat app, not to a background helper), so a person asking again clears "not free" for one more try.
  if (v === "again") { await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.previewsNo', '$.noPreviews'), updated_by = ?1, updated_at = ?2 WHERE id = ?3").bind(me.email, t, d.id), bump(env)]); return { ok: true }; }
  await env.DB.batch([on ? env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.previewsAskBy', ?1, '$.previewsAskAt', ?2), '$.noPreviews', '$.previewsNo'), updated_by = ?1, updated_at = ?2 WHERE id = ?3").bind(me.email, t, d.id) : env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.previewsAskBy', '$.previewsAskAt'), updated_by = ?1, updated_at = ?2 WHERE id = ?3").bind(me.email, t, d.id),
    log(env, me.email, d.id, on ? "asked for free preview pictures of the shots that are not made yet" : "took back the ask for preview pictures"), bump(env)]);
  return { ok: true };
}
/** What a person's Claude read from their Higgsfield balance: the plan's name and the credits left. Only for the Spend page. */
export async function notePlan(env: WorkEnv, me: Member, plan: unknown, left: unknown): Promise<void> {
  const p = str(plan, 40).toLowerCase().replace(/[^a-z0-9 _-]/g, "").trim(), n = Number(left), has = left !== undefined && left !== null && left !== "" && Number.isFinite(n) && n >= 0 && n < 1e7;
  if (!p && !has) return;
  const was = await env.DB.prepare("SELECT hf_plan, hf_left FROM work_members WHERE email = ?").bind(me.email).first<{ hf_plan: string | null; hf_left: number | null }>();
  if (!was) return;
  const same = (!p || was.hf_plan === p) && (!has || (was.hf_left !== null && Math.abs(was.hf_left - n) < 0.5));
  await env.DB.batch([env.DB.prepare("UPDATE work_members SET hf_plan = COALESCE(?1, hf_plan), hf_left = COALESCE(?2, hf_left), hf_at = ?3 WHERE email = ?4").bind(p || null, has ? Math.round(n * 100) / 100 : null, now(), me.email), ...(same ? [] : [bump(env)])]);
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
/** Changing how one character looks, and locking a look that is right. From the page only.
 *  ask: words about what should change (Claude makes one new picture from the main picture and saves it with `saveNewLook`).
 *  use / again / keep: the person's answer on that new picture. lock / unlock: a locked look cannot be changed by anyone until a person unlocks it. */
export async function charLook(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true }> {
  const c = view(d) as View, v = str(b.v, 8), note = str(b.note, 2000), t = now(), name = titleOf(c.data);
  if (d.kind !== "character") throw new Fail(400, "That is not a character.");
  const up = (sql: string, ...binds: unknown[]) => env.DB.prepare(`UPDATE work_docs SET data = ${sql}, updated_by = ?1, updated_at = ?2 WHERE id = ?3`).bind(me.email, t, d.id, ...binds);
  if (v === "lock") {
    if (!c.data.cover) throw new Fail(409, "Give them a main picture first. The lock keeps that picture.");
    if (c.data.lookNew) throw new Fail(409, "There is a new look waiting. Pick one first, then lock it.");
    await env.DB.batch([up("json_remove(json_set(data, '$.lockBy', ?1, '$.lockAt', ?2, '$.lockPic', ?4), '$.fixAsk', '$.fixAskBy', '$.fixAskAt')", String(c.data.cover)), log(env, me.email, d.id, `locked the look of ${name}`), bump(env)]);
  } else if (v === "unlock") {
    await env.DB.batch([up("json_remove(data, '$.lockBy', '$.lockAt', '$.lockPic')"), log(env, me.email, d.id, `unlocked the look of ${name}`), bump(env)]);
  } else if (v === "ask") {
    if (c.data.lockAt) throw new Fail(409, `${name}'s look is locked. Unlock it first.`);
    if (!note) throw new Fail(400, "Say what should change.");
    await env.DB.batch([up("json_set(data, '$.fixAsk', ?4, '$.fixAskBy', ?1, '$.fixAskAt', ?2)", note), log(env, me.email, d.id, `asked for a change to how ${name} looks: ${note}`), bump(env)]);
  } else if (v === "") {
    await env.DB.batch([up("json_remove(data, '$.fixAsk', '$.fixAskBy', '$.fixAskAt')"), bump(env)]);
  } else if (v === "use") {
    const f = str(c.data.lookNew, 48); if (!f) throw new Fail(409, "There is no new look to pick.");
    if (c.data.lockAt) throw new Fail(409, `${name}'s look is locked. Unlock it first.`);
    const words = str(c.data.lookNewPrompt, 20_000), stmts = [];
    // The old wording of the look is kept, like any other change to it.
    if (words && c.data.prompt && words !== c.data.prompt) stmts.push(env.DB.prepare("INSERT INTO work_versions (doc_id, field, value, email, created_at) VALUES (?1, 'prompt', ?2, ?3, ?4)").bind(d.id, String(c.data.prompt), me.email, t));
    // Every saved Higgsfield character was made from the old picture, so each person's Claude saves a new one before their next shot.
    stmts.push(up(`json_remove(json_set(data, '$.cover', ?4, '$.lookWas', ?5${words ? ", '$.prompt', ?6" : ""}), '$.lookNew', '$.lookNewPrompt', '$.lookNewBy', '$.lookNewAt', '$.fixAsk', '$.fixAskBy', '$.fixAskAt', '$.els', '$.elsNo', '$.element', '$.elementBy', '$.sheet')`, f, String(c.data.cover || ""), ...(words ? [words] : [])), log(env, me.email, d.id, `picked the new look of ${name}`), bump(env));
    await env.DB.batch(stmts);
  } else if (v === "again") {
    if (!c.data.lookNew) throw new Fail(409, "There is no new look to answer.");
    if (!note) throw new Fail(400, "Say what should change.");
    await env.DB.batch([up("json_remove(json_set(data, '$.fixAsk', ?4, '$.fixAskBy', ?1, '$.fixAskAt', ?2), '$.lookNew', '$.lookNewPrompt', '$.lookNewBy', '$.lookNewAt')", note), log(env, me.email, d.id, `asked for another try at how ${name} looks: ${note}`), bump(env)]);
  } else if (v === "keep") {
    await env.DB.batch([up("json_remove(data, '$.lookNew', '$.lookNewPrompt', '$.lookNewBy', '$.lookNewAt', '$.fixAsk', '$.fixAskBy', '$.fixAskAt')"), log(env, me.email, d.id, `kept the look of ${name} as it was`), bump(env)]);
  } else if (v === "own") {
    // A picture a person made themselves becomes the main picture. Same as picking a new look: saved characters in Higgsfield and the four angles were made from the old one.
    if (c.data.lockAt) throw new Fail(409, `${name}'s look is locked. Unlock it first.`);
    const f = await getDoc(env, str(b.file, 48)).catch(() => null), fd = f ? (JSON.parse(f.data) as Data) : {};
    if (!f || f.kind !== "file" || f.deleted !== 0 || !String(fd.mime || "").startsWith("image/")) throw new Fail(400, "Pick a picture.");
    if (f.id === c.data.cover) return { ok: true };
    await env.DB.batch([
      env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.character', ?1, '$.type', 'character'), show_id = COALESCE(show_id, ?2) WHERE id = ?3 AND COALESCE(json_extract(data, '$.character'), '') = ''").bind(d.id, c.show_id, f.id),
      up("json_remove(json_set(data, '$.cover', ?4, '$.lookWas', ?5), '$.lookNew', '$.lookNewPrompt', '$.lookNewBy', '$.lookNewAt', '$.fixAsk', '$.fixAskBy', '$.fixAskAt', '$.els', '$.elsNo', '$.element', '$.elementBy', '$.sheet')", f.id, String(c.data.cover || "")),
      log(env, me.email, d.id, `gave ${name} a new main picture`), bump(env)]);
  } else if (v === "nopic") {
    // Take the main picture off. The picture itself stays where it is (the page can move it to the trash, where nothing is erased).
    if (c.data.lockAt) throw new Fail(409, `${name}'s look is locked. Unlock it first.`);
    if (!c.data.cover) return { ok: true };
    await env.DB.batch([up("json_remove(json_set(data, '$.lookWas', ?4), '$.cover', '$.els', '$.elsNo', '$.element', '$.elementBy', '$.sheet')", String(c.data.cover)), log(env, me.email, d.id, `took the main picture off ${name}`), bump(env)]);
  } else throw new Fail(400, "Say lock, unlock, ask, use, again, keep, own or nopic.");
  return { ok: true };
}
/** A new picture of a character that a person asked to change. It waits on the character's page next to the old one, and nothing uses it until a person picks it. */
export async function saveNewLook(env: WorkEnv, me: Member, c: View, a: Data): Promise<string> {
  const name = titleOf(c.data), t = now();
  if (c.data.lockAt) throw new Fail(409, `${name}'s look is locked, so it stays as it is. A person unlocks it on the character's page in the Workhouse. Nothing was saved.`);
  if (isNew(c) && !c.data.fixAsk && !c.data.lookNew) {
    // Someone new in an episode, drawn in a chat because a person asked for it on the episode (or asked for a change to the last picture).
    // The picture is the one a person looks at there, and nothing with them is animated until they say it looks good.
    const ep = await env.DB.prepare("SELECT json_extract(data, '$.castAskAt') AS at FROM work_docs WHERE id = ? AND deleted = 0 AND kind = 'episode'").bind(str(c.data.newIn, 48)).first<{ at: number | null }>();
    if (!needsPic(c)) throw new Fail(409, `${name} already has a picture, and a person has to look at it now, on the episode in the Workhouse. Nothing was saved.`);
    if (!ep?.at && !c.data.lookWhy) throw new Fail(409, `Nobody asked for a picture of ${name} yet. A person asks on the episode in the Workhouse, under Characters in this episode. Nothing was saved.`);
    const id = newId(), words = !c.data.prompt ? str(a.prompt, 20_000) : "";
    await importFile(env, me.email, { id, url: a.new_look, name: `Picture of ${name}`, show_id: c.show_id, quiet: true, data: { type: "character", character: c.id, title: `Picture of ${name}`, prompt: str(a.prompt, 20_000) || str(c.data.prompt, 20_000), model: str(a.model, 200) } });
    await env.DB.batch([env.DB.prepare(`UPDATE work_docs SET data = json_remove(json_set(data, '$.cover', ?1, '$.lookPicAt', ?2${words ? ", '$.prompt', ?4" : ""}), '$.lookWhy', '$.lookAskBy', '$.lookAskAt'), updated_at = ?2 WHERE id = ?3`).bind(id, t, c.id, ...(words ? [words] : [])), log(env, me.email, c.id, `made the picture of ${name} to check`), bump(env)]);
    return `Saved as the picture of ${name}. It waits on the episode in the Workhouse, under Characters in this episode, for a person to press Looks good or Needs changes. Nothing with ${name} is animated until then.`;
  }
  if (!c.data.fixAsk && !c.data.lookNew) throw new Fail(409, `Nobody asked for a change to how ${name} looks. A person asks on the character's page in the Workhouse ("Change the look"). Nothing was saved.`);
  const id = newId();
  if (!c.data.cover) {
    // The very first picture of a character a person just made: there is no old one to compare with, so it is the main picture at once. The person can still change it, swap it or lock it.
    await importFile(env, me.email, { id, url: a.new_look, name: `${name}, first picture`, show_id: c.show_id, quiet: true, data: { type: "character", character: c.id, title: `${name}, first picture`, prompt: str(a.prompt, 20_000), model: str(a.model, 200) } });
    const words = !c.data.prompt ? str(a.prompt, 20_000) : "";
    await env.DB.batch([env.DB.prepare(`UPDATE work_docs SET data = json_remove(json_set(data, '$.cover', ?1${words ? ", '$.prompt', ?4" : ""}), '$.fixAsk', '$.fixAskBy', '$.fixAskAt'), updated_at = ?2 WHERE id = ?3`).bind(id, t, c.id, ...(words ? [words] : [])), log(env, me.email, c.id, `made the first picture of ${name}`), bump(env)]);
    return `Saved as ${name}'s main picture. Tell the person it is on the character's page: there they can ask for a change, put in a picture of their own, add the four angles, and lock the look when it is right.`;
  }
  await importFile(env, me.email, { id, url: a.new_look, name: `${name}, new look`, show_id: c.show_id, quiet: true, data: { type: "character", character: c.id, title: `${name}, new look`, prompt: str(a.prompt, 20_000), model: str(a.model, 200), lookTry: true } });
  await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.lookNew', ?1, '$.lookNewPrompt', ?2, '$.lookNewBy', ?3, '$.lookNewAt', ?4), updated_at = ?4 WHERE id = ?5").bind(id, str(a.prompt, 20_000), me.email, t, c.id), log(env, me.email, c.id, `made a new look for ${name} to check`), bump(env)]);
  return `Saved. The new picture waits on ${name}'s page next to the old one. Nothing uses it until a person picks it there: Use the new one, Try again, or Keep the old one. Tell the person it is ready to look at.`;
}
/** The four angles of a character in one wide picture (front, three-quarter, side, back), made by Claude from the main picture. */
export async function saveSheet(env: WorkEnv, me: Member, c: View, a: Data): Promise<string> {
  const name = titleOf(c.data), t = now();
  if (c.data.lockAt) throw new Fail(409, `${name}'s look is locked, so its four angles stay as they are. A person unlocks it on the character's page in the Workhouse. Nothing was saved.`);
  if (!c.data.cover) throw new Fail(409, `${name} has no main picture yet. The four angles are made from it. Nothing was saved.`);
  const id = newId();
  await importFile(env, me.email, { id, url: a.sheet, name: `${name}, four angles`, show_id: c.show_id, quiet: true, data: { type: "character", character: c.id, title: `${name}, four angles: front, three-quarter, side and back`, prompt: str(a.prompt, 20_000), model: str(a.model, 200) } });
  await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.sheet', ?1), updated_at = ?2 WHERE id = ?3").bind(id, t, c.id), log(env, me.email, c.id, `made the four angles of ${name}`), bump(env)]);
  return `Saved as the four angles of ${name}. It shows on the character's page, and every picture job and saved Higgsfield character uses it with the main picture from now on. Tell the person to look at it there: they can replace it or take it off if a view is wrong.`;
}
/** A voice for a character, from their page. ask: how they should sound and a line to say (Claude makes the takes in a chat and saves each with
 *  `saveNewVoice`). use: the take a person picked by ear becomes the voice sample, which is the voice for everyone here. "": never mind. */
export async function charVoice(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true }> {
  const c = view(d) as View, v = str(b.v, 8), t = now(), name = titleOf(c.data);
  if (d.kind !== "character") throw new Fail(400, "That is not a character.");
  const up = (sql: string, ...binds: unknown[]) => env.DB.prepare(`UPDATE work_docs SET data = ${sql}, updated_by = ?1, updated_at = ?2 WHERE id = ?3`).bind(me.email, t, d.id, ...binds);
  if (v === "ask") {
    const note = str(b.note, 1000), line = str(b.line, 600), n = Math.max(1, Math.min(3, Math.round(Number(b.n)) || 1));
    if (!note) throw new Fail(400, "Say how they should sound.");
    if (!line) throw new Fail(400, "Give them a line to say.");
    await env.DB.batch([up("json_set(data, '$.voiceAsk', ?4, '$.voiceAskLine', ?5, '$.voiceAskN', ?6, '$.voiceAskBy', ?1, '$.voiceAskAt', ?2)", note, line, n), log(env, me.email, d.id, `asked for a voice for ${name}: ${note}`), bump(env)]);
  } else if (v === "") {
    await env.DB.batch([up("json_remove(data, '$.voiceAsk', '$.voiceAskLine', '$.voiceAskN', '$.voiceAskBy', '$.voiceAskAt')"), bump(env)]);
  } else if (v === "use") {
    const f = await getDoc(env, str(b.file, 48)).catch(() => null), fd = f ? (JSON.parse(f.data) as Data) : {};
    if (!f || f.kind !== "file" || f.deleted !== 0 || !String(fd.mime || "").startsWith("audio/")) throw new Fail(400, "Pick a recording.");
    const words = str(fd.voiceWords, 400);
    await env.DB.batch([up(`json_remove(json_set(data, '$.voiceFile', ?4, '$.voiceWas', ?5${words ? ", '$.voiceSay', ?6" : ""}), '$.voiceAsk', '$.voiceAskLine', '$.voiceAskN', '$.voiceAskBy', '$.voiceAskAt')`, f.id, String(c.data.voiceFile || ""), ...(words ? [words] : [])), log(env, me.email, d.id, `picked the voice of ${name}`), bump(env)]);
  } else throw new Fail(400, "Say ask, use or nothing.");
  return { ok: true };
}
/** The music of an episode, from the page only. Ask: Claude makes takes in a chat, with the price said first. Use: a person picks the one that goes under the cut. */
export async function askMusic(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true }> {
  if (d.kind !== "episode") throw new Fail(400, "Only an episode has music.");
  const e = view(d) as View, v = str(b.v, 8), t = now();
  const up = (sql: string, ...binds: unknown[]) => env.DB.prepare(`UPDATE work_docs SET data = ${sql}, updated_by = ?1, updated_at = ?2 WHERE id = ?3`).bind(me.email, t, d.id, ...binds);
  const clear = "'$.musicAsk', '$.musicAskSecs', '$.musicAskN', '$.musicAskBy', '$.musicAskAt'";
  if (v === "ask") {
    const note = str(b.note, 1000), secs = Math.max(15, Math.min(300, Math.round(Number(b.secs)) || 60)), n = Math.max(1, Math.min(3, Math.round(Number(b.n)) || 1));
    if (!note) throw new Fail(400, "Say how the music should sound.");
    await env.DB.batch([up("json_set(data, '$.musicAsk', ?4, '$.musicAskSecs', ?5, '$.musicAskN', ?6, '$.musicAskBy', ?1, '$.musicAskAt', ?2)", note, secs, n), log(env, me.email, d.id, `asked for music: ${note}`), bump(env)]);
  } else if (v === "") {
    await env.DB.batch([up(`json_remove(data, ${clear})`), bump(env)]);
  } else if (v === "use") {
    const f = await getDoc(env, str(b.file, 48)).catch(() => null), fd = f ? (JSON.parse(f.data) as Data) : {};
    if (!f || f.kind !== "file" || f.deleted !== 0 || !String(fd.mime || "").startsWith("audio/")) throw new Fail(400, "Pick a sound file.");
    await env.DB.batch([up(`json_remove(json_set(data, '$.musicFile', ?4, '$.musicWas', ?5, '$.musicAt', ?2), ${clear})`, f.id, String(e.data.musicFile || "")), log(env, me.email, d.id, `picked the music: ${titleOf(fd)}`), bump(env)]);
  } else if (v === "none") {
    await env.DB.batch([up(`json_remove(json_set(data, '$.musicWas', ?4, '$.musicAt', ?2), '$.musicFile')`, String(e.data.musicFile || "")), log(env, me.email, d.id, "took the music off"), bump(env)]);
  } else throw new Fail(400, "Say ask, use, none or nothing.");
  return { ok: true };
}
/** One take of music a person asked for. It waits on the episode until a person has listened and picked one. */
export async function saveMusic(env: WorkEnv, me: Member, e: View, a: Data): Promise<string> {
  if (!e.data.musicAsk) throw new Fail(409, `Nobody asked for music for this episode. A person asks on the episode in the Workhouse ("Have Claude make the music"). Nothing was saved.`);
  const id = newId(), title = str(a.title, 120) || `Music for ${titleOf(e.data)}`;
  await importFile(env, me.email, { id, url: a.url, name: title, show_id: e.show_id, episode_id: e.id, quiet: true, data: { type: "audio", title, prompt: str(a.prompt, 20_000), model: str(a.model, 200), musicTry: true } });
  const f = await getDoc(env, id);
  if (!String((JSON.parse(f.data) as Data).mime || "").startsWith("audio/")) throw new Fail(400, "Music has to be a sound file, like .mp3 or .wav. It was saved to the files, but not as music.");
  await env.DB.batch([log(env, me.email, e.id, "made music to listen to"), bump(env)]);
  return `Saved. It waits on the episode for a person to listen. Nothing uses it until they press "Use this music" there. When all the takes are saved, tell the person they are ready to listen to.`;
}
/** A person asks, on the page only, for the clips that are made so far to be joined into a rough cut. It costs nothing. */
export async function askRough(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true }> {
  if (d.kind !== "episode") throw new Fail(400, "Only an episode has a rough cut.");
  if (str(b.v, 8) === "polish") return askPolish(env, me, d, b);
  const on = str(b.v, 8) === "go", t = now();
  await env.DB.batch([
    env.DB.prepare(on ? "UPDATE work_docs SET data = json_set(data, '$.roughAskBy', ?1, '$.roughAskAt', ?2), updated_by = ?1, updated_at = ?2 WHERE id = ?3" : "UPDATE work_docs SET data = json_remove(data, '$.roughAskBy', '$.roughAskAt'), updated_by = ?1, updated_at = ?2 WHERE id = ?3").bind(me.email, t, d.id),
    log(env, me.email, d.id, on ? "asked for a rough cut of the clips made so far" : "took back the ask for a rough cut"), bump(env)]);
  return { ok: true };
}
type Cut = { shot: string; n: number; file: string; from: number; to: number; why: string };
const cutList = (v: unknown): Cut[] => (Array.isArray(v) ? (v as Cut[]).filter((c) => c && typeof c === "object") : []);
/**
 * A person wants to see what the finished video would look like with the clips that are made so far. It is free: the clips are gone over,
 * what went wrong is taken out, and they are joined the way the finished one will be. `back` are pieces taken out before that they want to keep.
 */
async function askPolish(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true }> {
  const t = now(), note = str(b.note, 1000), back = cutList(b.back).slice(0, 60).map((c) => ({ shot: str(c.shot, 48), file: str(c.file, 48), from: Math.max(0, Number(c.from) || 0), to: Math.max(0, Number(c.to) || 0) })).filter((c) => c.shot && c.to > c.from);
  await env.DB.batch([
    env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.polishAskBy', ?1, '$.polishAskAt', ?2, '$.polishNote', ?3, '$.polishBack', json(?4)), updated_by = ?1, updated_at = ?2 WHERE id = ?5").bind(me.email, t, note, JSON.stringify(back), d.id),
    log(env, me.email, d.id, "asked to see the clips made so far as a finished video"), bump(env)]);
  return { ok: true };
}
/** What the editor took out and what it could not fix, as it is kept with the cut. Shots are named by their number on the board. */
export async function cutNotes(env: WorkEnv, episode: string, a: Data): Promise<{ cuts: Cut[]; flags: Data[] }> {
  const list = inPlan(await load(env, episode), episode), at = (v: unknown) => Math.round(Math.max(0, Number(v) || 0) * 10) / 10;
  const rows = (v: unknown) => (Array.isArray(v) ? (v as Data[]) : []).slice(0, 80).filter((x) => x && typeof x === "object").map((x) => ({ x, s: list[Math.round(Number(x.shot)) - 1] })).filter((r) => r.s);
  return {
    cuts: rows(a.cuts).map(({ x, s }) => ({ shot: s.id, n: list.indexOf(s) + 1, file: str(s.data.file, 48), from: at(x.from), to: at(x.to), why: str(x.why, 300) })).filter((c) => c.to > c.from),
    flags: rows(a.flags).map(({ x, s }) => ({ shot: s.id, n: list.indexOf(s) + 1, file: str(s.data.file, 48), at: at(x.at), why: str(x.why, 300) })).filter((f) => f.why),
  };
}
/** One take of a voice a person asked for. It waits on the character's page until a person has listened and picked one: the approved sample is never replaced by Claude. */
export async function saveNewVoice(env: WorkEnv, me: Member, c: View, a: Data): Promise<string> {
  const name = titleOf(c.data);
  if (!c.data.voiceAsk) throw new Fail(409, `Nobody asked for a voice for ${name}. A person asks on the character's page in the Workhouse ("Have Claude make a voice"). Nothing was saved.`);
  const id = newId();
  await importFile(env, me.email, { id, url: a.new_voice, name: `${name}, voice to check`, show_id: c.show_id, quiet: true, data: { type: "audio", character: c.id, title: `${name}, voice to check`, prompt: str(a.prompt, 20_000), model: str(a.model, 200), voiceTry: true, voiceWords: str(a.voice_words, 400) } });
  const f = await getDoc(env, id);
  if (!String((JSON.parse(f.data) as Data).mime || "").startsWith("audio/")) throw new Fail(400, "A voice has to be a sound file, like .mp3 or .wav. It was saved to the files, but not as a voice.");
  await env.DB.batch([log(env, me.email, c.id, `made a voice for ${name} to listen to`), bump(env)]);
  return `Saved. It waits on ${name}'s page for a person to listen. Nothing uses it until they press "Use this voice" there. When all the takes are saved, tell the person they are ready to listen to.`;
}
/** What a job says about a character whose look a person locked. */
export const lockLine = (c: { data: Data }): string => (c.data.lockAt ? "\n  LOCKED LOOK: a person locked this look. Match the picture exactly: same shape, colors, face and size. Change nothing about how they look, whatever the shot asks for." : "");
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
    const t = now(), open = await env.DB.prepare("SELECT id, about FROM work_turns WHERE episode_id = ?1 AND email = ?2 AND role = ?3 AND status = 'on' ORDER BY (about = ?4) DESC, (about = '') DESC, created_at DESC LIMIT 1").bind(ep, me.email, role, about).first<{ id: string; about: string }>();
    const same = !!open && (!about || !open.about || open.about === about);
    await env.DB.batch([
      // Whatever else this person's Claude still had open on this episode was left behind.
      // Only a new handout does this: with several jobs going at once, one try starting must not close the others.
      ...(about ? [] : [env.DB.prepare("UPDATE work_turns SET status = 'left', done_at = ?1 WHERE episode_id = ?2 AND email = ?3 AND status = 'on' AND id != ?4").bind(t, ep, me.email, same ? open!.id : "")]),
      same
        ? env.DB.prepare("UPDATE work_turns SET at = ?1, about = CASE WHEN ?2 != '' THEN ?2 ELSE about END, what = CASE WHEN ?3 != '' THEN ?3 ELSE what END, own = COALESCE(?4, own) WHERE id = ?5").bind(t, about, what, apart(by), open!.id)
        : env.DB.prepare("INSERT INTO work_turns (id, episode_id, role, email, about, what, own, created_at, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)").bind(newId(), ep, role, me.email, about, what, apart(by), t),
      bump(env),
    ]);
  } catch { /* the diary is never worth failing a job for */ }
}
export async function endTurn(env: WorkEnv, me: Member, ep: string, role: string, o: { about?: string; what: string; ref?: string; status?: "done" | "bad" | "left"; why?: string; by?: unknown }): Promise<void> {
  try {
    const t = now(), about = o.about || "", open = await env.DB.prepare("SELECT id FROM work_turns WHERE episode_id = ?1 AND email = ?2 AND role = ?3 AND status = 'on' AND (?4 = '' OR about = '' OR about = ?4) ORDER BY (about = ?4) DESC, created_at DESC LIMIT 1").bind(ep, me.email, role, about).first<{ id: string }>();
    await env.DB.batch([open
      ? env.DB.prepare("UPDATE work_turns SET status = ?1, what = ?2, ref = ?3, why = ?4, own = COALESCE(?5, own), about = CASE WHEN ?6 != '' THEN ?6 ELSE about END, at = ?7, done_at = ?7 WHERE id = ?8").bind(o.status || "done", o.what, o.ref || "", o.why || "", apart(o.by), about, t, open.id)
      : env.DB.prepare("INSERT INTO work_turns (id, episode_id, role, email, about, what, ref, status, own, why, created_at, at, done_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11, ?11)").bind(newId(), ep, role, me.email, about, o.what, o.ref || "", o.status || "done", apart(o.by), o.why || "", t),
      bump(env)]);
  } catch { /* same */ }
}
/** Several jobs handed out at once: what was open is left behind, and each job gets its own line. */
async function handOut(env: WorkEnv, me: Member, ep: string, jobs: { role: string; about: string; what: string }[]): Promise<void> {
  try {
    const t = now();
    await env.DB.batch([env.DB.prepare("UPDATE work_turns SET status = 'left', done_at = ?1 WHERE episode_id = ?2 AND email = ?3 AND status = 'on'").bind(t, ep, me.email),
      ...jobs.map((j, i) => env.DB.prepare("INSERT INTO work_turns (id, episode_id, role, email, about, what, created_at, at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)").bind(newId(), ep, j.role, me.email, j.about, j.what, t + i)), bump(env)]);
    const names = [...new Set(jobs.map((j) => ROLES[j.role]?.[0] || "A helper"))];
    await touch(env, me, ep, `${jobs.length} helpers are on it at once: ${names.join(", ").toLowerCase()}`);
  } catch { /* the diary is never worth failing a job for */ }
}
/** How a story is built here, handed to the script writer with every script job. It is craft, not content: nothing in it belongs to any show.
 *  From the story spine (Kenn Adams), "so or but, never and then" (Parker and Stone), three tries and a refrain (picture books), and what studies of
 *  preschool TV found: children copy what they see most, learn from what is shown, and answer when they are asked. */
export const STORY = `HOW WE WRITE A STORY. Do these steps in this order.
1. READ FIRST. get_episode for the pitch and the length. good_to_know: the show's own story guide if it has one, and "How we write a story". get_character for everyone in it. If the show has a story guide, its beats and rules win, and these steps are how you fill them.
2. THE STORY CARD, before any line of script. Work out: who leads it (a child, never a grown-up). What they WANT today, something we can see. What they NEED to learn, as one short line a five year old can repeat: that is the lesson. How they get it wrong first. What happens if they fail, in a way a child feels, like a sad friend or a broken promise. One line that comes back three times (the refrain). Two things we see early that come back at the end.
3. THE STORY IN 8 LINES, starting with exactly these words: Once upon a time... / Every day... / But one day... / Because of that... / Because of that... / Because of that... / Until finally... / And ever since then...
Every "Because of that" starts with something the lead DID in the line before. Test each link: put "and then" between the two lines. If it still reads fine, the link is broken, so change what happens, not the wording. Between any two things that happen there is a "so" or a "but", never an "and then".
4. THE CHAIN.
- Three tries. Each is bigger and funnier than the last, each fails for a reason, and each failure leaves a clue. The fix at the end uses those clues.
- Luck may start the trouble. Luck never ends it. Nobody walks in with the answer, and nothing fixes itself.
- The lead fixes it themselves, by doing the hard or the kind thing. A grown-up or a friend may say one honest thing. They do not solve it.
- One story, no second plot. If a scene can be cut and the 8 lines still work, cut it.
5. FOR SMALL CHILDREN.
- Show the right thing longer than the wrong thing. Children copy what they see most, so the mistake is short and funny, and the trying and the fixing get the time.
- Show the lesson happen, then let one character say it once, in a child's words. No speeches. Nobody explains a feeling they can show.
- Fun first: the game or the adventure earns the quiet moment. The quiet moment comes once, near the end, and it is short.
- Ask the children watching a real question two to four times, where they can know the answer, and leave a pause after it.
- Short lines, one idea in a line, words a five year old knows. Funny for the whole family, with nothing that needs a grown-up joke to work.
6. THE SHAPE, for the length asked. The start (who, what they want, what goes wrong) is about a fifth. The three tries are about half. The lowest moment, the fix and the last laugh are the rest. Bring the refrain back at the end, a little changed, and finish on a laugh or a warm picture.
7. THEN THE SCRIPT, scene by scene. In every scene someone wants something, something is in the way, and the ending pushes into the next scene.`;
/** What the checker does with a script: it retells it, so a story that does not hold together cannot pass on good manners alone. */
const SCRIPT_CHECK = (c: string) => `Before saving, give the finished script, and nothing else (not your 8 lines, not the pitch), to ${c}. Ask it for six things: (a) the story retold in the 8 lines, from the script alone; (b) every place where one thing does not cause the next, an "and then"; (c) who fixes the problem, and how; (d) the lesson in one line, where it is shown and where it is said; (e) the spoken words counted against the length; (f) a parent's read: facts right, calm, nothing unsafe. It is bad if its 8 lines do not match yours, if any link is an "and then", if luck or somebody else fixes it, if the wrong behavior gets more time than the right one, or if it runs long. Fix what it finds and check again, twice at most.`;
/** How a shot is framed, so no picture is mostly bare grass and sky. Craft only: it names no show. */
export const FILL = "FILL THE PICTURE. In a talking shot the characters are big: from the knees or the tummy up, and they take up at least half the height of the picture. A wide shot that shows where we are is short, 4 to 6 seconds, the characters in it still stand at least a third of the picture tall, and the next shot goes closer. Never leave a third of the picture as bare ground or bare sky: put something of the place near us at the bottom or a side (flowers, a fence, a bush, the path), the characters in the middle, and the place behind them, so every picture has a front, a middle and a back. Keep it calm: a few big soft things, never clutter.";
const EMPTY = "It also says bad when the picture is empty: the characters stand less than a third of the picture tall (less than half in a shot where they talk), or about a third of the picture or more is bare ground or bare sky with nothing in it. Then it says how to frame it closer and what to put in front.";
const CHECKER = "the checker: a second fresh agent that has not seen the prompt and did not make this (the saved agent named checker, if you have it)";
/** How strict the checker is. A retry costs minutes and credits, so it is kept for what someone watching would notice. */
const BAR = "It says bad only for something a child or a parent would notice, or that breaks the story: someone who looks wrong (hands, eyes, colors, clothes), someone missing, doubled or extra, letters or logos, anything scary, or a picture the shot cannot start from. Small things in the background (where a bench stands, a patch of grass, a slightly different fence) are not a reason: it says good and lists them as notes, and you pass the notes to finish_take in why so the next one does better.";
/** How the clips are gone over before a cut that should look finished, and what may be taken out. The steps stay free: nothing is made. */
const REVIEW = `GO OVER IT FIRST. Before anything is joined, give the clips to ${CHECKER}, with the cast pictures and what each shot should show. It looks at pictures taken from every clip, at least 4 a second and every frame around anything odd, and answers for each clip with the seconds that are wrong and why. Nobody here can hear, so find silence and sudden loud spots with ffmpeg (silencedetect, volumedetect), and take the seconds where someone talks from that and from the shot's line.
What the editor TAKES OUT: seconds where someone jumps, melts, doubles, changes shape or color, or grows an extra hand; a start or an end where nothing has begun yet or everything is over; the same move or line played twice; a still wait of more than about 3 seconds that is not a pause for the child to answer.
What the editor LEAVES IN: every spoken line, whole, with about half a second of air around it. Calm pauses and the time a child needs to answer: this is a calm show, so do not make it fast. Small things in the background. Anything you are not sure about.
Never cut into a line. When something wrong happens while someone talks, leave it in and put it in flags, so a person can have that part made again. Leave out a whole shot only when nobody talks in it, it is broken from start to end, and the story is still clear without it. After a cut inside a shot, the two sides must not look like a jump: cut where the pose matches, or blend the two sides over about a quarter of a second.
`;
const TELL = "With save_cut, pass cuts: one entry for every piece you took out, with shot (its number in the list), from and to (the seconds in that clip file) and why in a few plain words. Pass flags: what is still wrong and could not be cut out, with shot, at (the second in the clip file) and why. Leave them out only when there is nothing to say. The person sees both lists under the video and can put any piece back, so never take something out without writing it down.";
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
  if (!samePlan(r.sig, e, list)) return "The shots changed after it was approved. It has to be approved again in the Workhouse.";
  return "";
}

/** The next job for one episode, or what it is waiting for. */
export async function nextStep(env: WorkEnv, me: Member, id: string, picture: (f: View) => Promise<string>): Promise<string> {
  const text = await stepText(env, me, id, picture), who = /AGENT FOR THIS JOB: ([^.\n]+)\./.exec(text);
  if (text.startsWith("DO THESE ")) return text; // several at once: handOut() wrote them down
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
  const behind = !!cutFile && list.length > 0 && list.every(L.has) && (list.some((s) => L.clip(s)!.created_at > cutFile.created_at) || Number(e.data.musicAt) > cutFile.created_at || Number(e.data.polishAskAt) > cutFile.created_at);
  // Which seconds of a clip the editor uses, when a person cut it.
  const cutMark = (s: View) => `${Number(s.data.cutAt) > 0 ? ` (USE ONLY THE FIRST ${Number(s.data.cutAt)} SECONDS of this clip, cut the rest off)` : ""}${Number(s.data.cutFrom) > 0 ? ` (USE ONLY FROM SECOND ${Number(s.data.cutFrom)} TO THE END of this clip${s.data.restOf ? "; it goes on from the shot before it: join them with a hard cut, no fade" : ", cut the start off"})` : ""}${s.data.tailOf ? " (goes on from the shot before it: join the two with a hard cut on the same frame, no fade)" : ""}`;
  const tune = e.data.musicFile ? docs.find((d) => d.kind === "file" && d.id === e.data.musicFile) : undefined;
  const musicLine = tune ? `Music: a person picked this for the episode, lay it under the whole story: ${await picture(tune)}\nLoop it or trim it to the length, fade it in over 1 second and out over 2 seconds at the end. The voices are always clearly louder: keep the music about 20 dB under them (ffmpeg volume around 0.1), and lower still under a quiet line. Make no other music.\n` : "";
  if (cutFile && !list.some((s) => s.data.redoWhy) && !behind) return `${T} has a finished cut. WAITING FOR A PERSON to watch it. Read their comments with get_episode, and fix what they ask for. When they ask for changes on a section in the Workhouse, next_step names the shots to make again.`;
  // Pieces an editor took out before that the person wants to keep, and what they said about the cut. Good for as long as the shot has the same clip.
  const kept = cutList(e.data.polishBack).map((c) => ({ c, i: list.findIndex((s) => s.id === c.shot && s.data.file === c.file) })).filter((x) => x.i >= 0), okAsIs = list.filter((s) => L.clip(s) && L.clip(s)!.data.overruled);
  const wishes = `${kept.length ? `The person wants these KEPT IN, whatever the checker says:\n${kept.map(({ c, i }) => `- shot ${i + 1}, seconds ${c.from} to ${c.to}`).join("\n")}\n` : ""}${okAsIs.length ? `A person looked at ${okAsIs.length === 1 ? "the clip of shot" : "the clips of shots"} ${okAsIs.map((s) => list.indexOf(s) + 1).join(", ")} and said ${okAsIs.length === 1 ? "it is" : "they are"} good as ${okAsIs.length === 1 ? "it is" : "they are"}: take nothing out of ${okAsIs.length === 1 ? "it" : "them"}.\n` : ""}${str(e.data.polishNote, 1000) ? `The person also said about the cut: ${str(e.data.polishNote, 1000)}\n` : ""}`;
  const mins = minsOf(e), long = mins ? `Length: the person asked for about ${mins} ${mins === 1 ? "minute" : "minutes"} of story (${mmss(mins * 60)}). The show's theme, if it has one, comes on top of that. ` : "";
  // A person took a character out of this episode: the script, then the storyboard are made again before anything else.
  const rc = e.data.recast as Data | undefined;
  if (rc && rc.step) {
    const who = str(rc.outName, 80), toN = str(rc.toName, 80), part = toN ? `${toN} takes their part${rc.to ? ` (read get_character for ${toN})` : `. ${toN} is new, so the story has to say who they are`}` : "Nobody takes their part: cut what they say and do, and give a line to someone who is already in the scene only where the story needs it";
    const depth = rc.how === "deep" ? "The story may be reworked around this, with the same lesson and about the same length." : "Change as little as possible: keep every scene, the lesson and the jokes, and keep each line that has nothing to do with them word for word.";
    const said = str(rc.note, 600) ? `\nThe person also said: ${str(rc.note, 600)}` : "";
    if (rc.step === "script" && docs.some((d) => d.kind === "line")) return `DO THIS NEXT for ${T}: write the script again without ${who} (no credits).\n${hand("script")}A person took ${who} out of this episode in the Workhouse. ${who} stays a character and stays in every other episode.\n${part}.\n${depth}${said}\n${long}Read the script with get_episode first. ${who} must not talk, be seen or be named anywhere in the new script, whatever the pitch says. Write the story in 8 lines again first, since taking someone out changes what causes what:\n${STORY}\n${SCRIPT_CHECK(CHECKER)} Have it check that ${who} is gone too. Then save_script with replace true, spine and lesson: the old lines go to the trash, so nothing is lost. Then call next_step again.`;
    if (rc.step === "board" && list.length) return `DO THIS NEXT for ${T}: redo the storyboard without ${who} (no credits).\n${hand("board")}A person took ${who} out of this episode${docs.some((d) => d.kind === "line") ? " and the script was written again" : ""}. ${part}.${said}\n${long}Read get_episode: the shots are still the old ones. Send the whole storyboard again with save_shots and replace true. A shot that still fits goes in exactly as it was, word for word (what we see, the line, the seconds), with its prompt, cast, place and setup: then it keeps its picture and its clip. Change or drop every shot with ${who}, and take ${who} out of every cast list and prompt. The old shots go to the trash, so nothing is lost. Then call next_step again.`;
    // The rough cartoon is no longer a step: an episode that was waiting for it is done with the change.
    if (rc.step === "wire") await recastStep(env, me, id, "wire");
  }
  // A rough cut of what is made so far is free and does not wait for the rest of the episode: a person asks for one, and one is joined by itself when a part or a test is in.
  const askedAt = Number(e.data.roughAskAt) || 0, madeSoFar = list.filter((s) => L.clip(s)), lastClip = Math.max(0, ...madeSoFar.map((s) => L.clip(s)!.created_at), Number(e.data.musicAt) || 0);
  const roughs = docs.filter((d) => d.kind === "file" && d.data.type === "rough"), roughJob = (why: string) => `DO THIS NEXT for ${T}: join the clips that are made so far into a rough cut (no credits). ${why}\n${hand("cut")}This is a rough cut to watch, not the finished episode: ${madeSoFar.length} of ${list.length} shots, no theme and no titles. Join these in this order with hard cuts (Higgsfield's sandbox has ffmpeg), all at the same size and frame rate, and check that the sound never drops out.\n${musicLine || "No music is picked for this episode yet, so it has none. Make none.\n"}${madeSoFar.map((s) => `${list.indexOf(s) + 1}. file ${s.data.file}${cutMark(s)}: ${String(s.data.what || "").slice(0, 90)}`).join("\n")}\nGet links with list_files. Then use save_cut with episode_id ${id}, the link, rough true and the title "Rough cut: ${madeSoFar.length} of ${list.length} shots". Spend no credits, and make nothing else. Then call next_step again.`;
  // The same clips as a finished video: gone over, cleaned up, and joined the way the real one will be.
  const polishAt = Number(e.data.polishAskAt) || 0;
  if (polishAt && !cutFile && madeSoFar.length >= 2 && !roughs.some((d) => d.data.polish && d.created_at > polishAt)) {
    const th = await themeOf(env, e.show_id), gaps = madeSoFar.some((s, i) => i > 0 && list.indexOf(s) !== list.indexOf(madeSoFar[i - 1]) + 1);
    return `DO THIS NEXT for ${T}: show what the finished video would look like with the clips that are made so far (no credits). A person asked for it on the episode.\n${hand("cut")}This is a preview of the finished look, not the finished episode: ${madeSoFar.length} of ${list.length} shots. Work in this order: the checker goes over every clip, the editor cuts and joins, then a checker looks at the joined video once, and the editor fixes what it finds, one time.\n${REVIEW}${wishes}THEN JOIN IT like the finished one. ${th ? `The show's theme goes first, once, exactly as it is: ${await picture(th)}\n` : "The show has no theme saved yet, so start on the story. Do not make one.\n"}All at the same size and frame rate, in this order (Higgsfield's sandbox has ffmpeg). Bring the voices of every clip to the same loudness, and put a tiny fade on the sound at every join so nothing clicks. Hard cuts inside a scene.${gaps ? " Some shots in between are not made yet: where the list skips a number, use a short soft blend of about half a second, so it does not feel like a mistake." : ""} End with a soft fade out of about a second.\n${musicLine || "No music is picked for this episode yet, so it has none. Make none.\n"}${madeSoFar.map((s) => `${list.indexOf(s) + 1}. file ${s.data.file}${cutMark(s)}: ${String(s.data.what || "").slice(0, 90)}${str(s.data.line, 400) ? ` Line: ${str(s.data.line, 400).replace(/\s*\n\s*/g, " / ")}` : ""}`).join("\n")}\nGet links with list_files. Then use save_cut with episode_id ${id}, the link, polish true and the title "Finished look: ${madeSoFar.length} of ${list.length} shots". ${TELL} Spend no credits, and make no new clips or pictures. Then call next_step again.`;
  }
  if (askedAt && !cutFile && madeSoFar.length >= 2 && !roughs.some((d) => d.created_at > askedAt)) return roughJob("A person asked for it on the episode.");
  // When a part or a test is in, the person gets one video of it to watch, unless they turned that off on the episode.
  const roughDue = !cutFile && e.data.noRough !== true && madeSoFar.length >= 2 && !roughs.some((d) => d.created_at > lastClip);
  if (!e.data.script && !docs.some((d) => d.kind === "line")) return `DO THIS NEXT for ${T}: write the script (step 1 of 5, no credits).\n${hand("script")}${long}${mins ? `That is about ${Math.round(mins * 50)} to ${Math.round(mins * 70)} spoken words, with pauses. ` : "No length was picked for this one. If the person is there, ask how long it should be and save it with save_episode. If nobody is, write what the story needs and say how long it runs. "}\n${STORY}\n${SCRIPT_CHECK(CHECKER)}\nThen save_script with spine (your 8 lines, one in each entry), lesson (the one line) and the scenes. It does not take a script without them. Then call next_step again.`;
  // Someone new in the script gets a page first, so the storyboard can use their look. Once a plan was approved, nothing new is slipped in.
  // After that only when a person asks for it on the episode (castAskAt), so nobody's approved plan grows by itself.
  const chars = await castOf(env, e.show_id), odd = !runOf(e) || e.data.castAskAt ? strangers(docs, list, chars, e) : [];
  if (odd.length) {
    // A name whose page is in the trash is not a new character: a person brings the page back or sets the name aside. Never a second page.
    const lost = e.show_id ? ((await env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 1 AND kind = 'character' AND show_id = ?").bind(e.show_id).all<Doc>()).results.map(view) as View[]) : [], hit = odd.filter((n) => lost.some((c) => isChar(c, n)));
    if (hit.length) return `WAITING FOR A PERSON on ${T}. ${hit.join(", ")} ${hit.length === 1 ? "has a character page" : "have character pages"} in the trash, and the script or the shots still use ${hit.length === 1 ? "that name" : "those names"}. Make no new page and no picture for ${hit.length === 1 ? "that name" : "those names"}. A person decides on the episode in the Workhouse, under Characters in this episode: bring the page back, or say it is not a character. Tell them that.`;
  }
  if (odd.length) return `DO THIS NEXT for ${T}: give the new characters a page (no credits).\n${hand("cast")}These names are in the script or the shots and have no character page: ${odd.join(", ")}.\nFor each one we will see on screen, use save_character with episode_id ${id}: the name exactly as it is written here, who they are, how they sound, and their look as a prompt, in the words the cast pages use (read look_guide and get_character for two or three of the cast). ${runOf(e) ? `No pictures in this job. This plan is already approved and a person asked for these pages on the episode, so their pictures come next, inside the limit that is already approved, and a person approves each look before anyone animates them. Clips that are already made stay as they are.` : "No pictures yet: a picture is made after the person approves the plan, and a person approves each look before anyone animates them."}\nIf a name is not someone new we will see (a narrator, a crowd, or another name for someone who already has a page), make no page and pass the name to save_episode in skip_names.\nEvery name above has to end up with a page or in skip_names, or this job comes back. Then call next_step again.`;
  if (!list.length) return `DO THIS NEXT for ${T}: make the storyboard (step 2 of 5, no credits).\n${hand("board")}${long}${mins ? `The seconds of all the shots should add up to that, give or take a tenth. ` : ""}Read the script and look_guide. ${str(e.data.spine, 20) ? "The story in 8 lines is at the top of get_episode: every shot serves one of those lines, and a shot that serves none is left out. " : ""}Split it into shots of 4 to 30 seconds: talking scenes as steady shots that hold one framing for up to 30 seconds, quick shots of 4 to 6 seconds for songs and pretend-play. ${FILL} Long steady shots are for talking and are framed close or medium, never wide. When someone walks or runs a long way, do not hold one wide shot for it: use two or three shorter shots of 4 to 8 seconds, each closer than the last (they set off, they are on the way, they stop and react). Write the framing into every prompt in plain words: how big they are in the picture, what is near us, what is behind. Never describe a place as empty or open. Give every shot what we see, the line or lines, the seconds, a full prompt, its cast, its place, and its setup: a short name for the framing, in the same words for every shot that keeps that framing in that place (such as "two of them at the box"), so those shots can share one start picture. Use save_shots. Then call next_step again.`;
  const lanes = lanesOf(e), everyNote = str(e.data.previewNote, 1000) ? `For every picture of this episode the person asked for this, so do it: ${str(e.data.previewNote, 1000)}\n` : "";
  const early = !runOf(e), wantPrev = early || !!e.data.previewsAskAt;
  if (wantPrev && !e.data.noPreviews && e.data.previewsNo !== me.email) {
    const seen = new Set<string>(), want = list.filter((s) => { const k = previewKey(s); if (seen.has(k)) return false; seen.add(k); return !L.clip(s) && !L.pic(s) && !setupPic(docs, id, setupOf(s)) && !previewOf(docs, s) && !s.data.previewSkip; }), now_ = want.slice(0, Math.max(lanes, lanes > 1 ? 6 : 1));
    if (now_.length) {
      const jobs: string[] = [];
      for (const s of now_) {
        const cast = chars.filter((c) => inShot(c, s)), refs: string[] = [];
        for (const c of cast) refs.push(`- ${titleOf(c.data)}: ${c.data.prompt || "no look written yet"}${c.data.cover ? `\n  Picture, bring it in as a reference: ${await picture({ ...c, id: String(c.data.cover) })}` : ""}`);
        const same = list.filter((x) => previewKey(x) === previewKey(s)).map((x) => list.indexOf(x) + 1);
        jobs.push(`DO THIS NEXT for ${T}: make a preview picture for shot ${list.indexOf(s) + 1} of ${list.length} (free${early ? ", before the OK" : ""}).\n${hand("frame")}shot_id ${s.id}\nWhat we see: ${s.data.what || ""}\n${s.data.line ? `Line: ${s.data.line}\n` : ""}The shot's prompt: ${s.data.prompt || "none yet, write one"}\n${everyNote}${str(s.data.previewFix, 1500) ? `The person saw the last preview of this shot and asked for this change, so fix it: ${str(s.data.previewFix, 1500)}\n` : ""}Place: ${placeOf(s)}${same.length > 1 ? `\nShots ${same.join(", ")} keep this framing, so this one picture is the preview for all of them.` : ""}\n${refs.length ? `Who is in it:\n${refs.join("\n")}\n` : ""}This is only so the people can see the shot ${early ? "before they approve the plan" : "before its real picture is paid for. The plan is approved, a person asked for these on the episode, and they cost nothing, so the limit is not touched"}: the very first moment of the shot, wide 16:9, everyone in it whole and in place. ${FILL} This wins over the shot's own words: if the shot asks for a very wide framing with small characters and it is not a 4 to 6 second opening shot, frame it closer and say so in what you give back. Read look_guide for the look, and use the free picture model it names under "Preview pictures". That model cannot use saved characters, so bring each character's picture in and attach it as a reference.\nIt has to cost this person 0 credits. Get the price first, with the account's free allowance if it has one. If it is not free, make nothing and say so: the helper then uses save_preview with this shot_id and not_free true, and tells the person that Higgsfield gives its free pictures in the Claude chat app and not to a background helper, and that the preview button on the episode's storyboard in the Workhouse opens a Claude chat for it.\nMake it once. No checker and no second try. Give back the link, the full prompt and the model. The helper saves it with save_preview: shot_id ${s.id}, the link, the prompt and the model. If nothing came out, save_preview with failed true. Then call next_step again.`);
      }
      if (jobs.length === 1) return jobs[0];
      await handOut(env, me, id, now_.map((s) => ({ role: "frame", about: s.id, what: `Preview for shot ${list.indexOf(s) + 1}` })));
      return together(T, jobs, `Preview pictures, free${early ? ", before the OK" : ""}. ${want.length} to make in all.`);
    }
  }
  const stop = blocked(e, list, me), all = estimate(docs, id, list, rate, chars);
  const redo = list.filter((s) => s.data.redoWhy);
  if (stop && redo.length) return `WAITING FOR A PERSON on ${T}. They asked for changes on ${redo.length === 1 ? "this shot" : "these shots"}:\n${redo.map((s) => `- shot ${list.indexOf(s) + 1} [id ${s.id}]: ${str(s.data.redoWhy, 600)}`).join("\n")}\nMaking ${redo.length === 1 ? "it" : "them"} again costs about ${estimate(docs, id, redo, rate, chars)} credits, and that needs their OK on the episode in the Workhouse. Make nothing until they give it.`;
  const runs = list.reduce((n, s) => n + Math.max(SHORTEST, Number(s.data.secs) || SHORTEST), 0), off = mins && Math.abs(runs - mins * 60) > mins * 6 ? ` The storyboard runs ${mmss(runs)} and they asked for about ${mmss(mins * 60)}, more than a tenth apart: tell them that too.` : "";
  if (stop) return `WAITING FOR A PERSON (step 3 of 5) on ${T}. ${stop}${off}\nDo not make anything that costs credits. Tell them the storyboard is ready to play on the episode: ${list.length} shots${docs.some((d) => d.kind === "file" && d.data.previewFor) ? ", with preview pictures on the episode to look at first" : ""}, about ${all} credits with no retakes, start pictures and place pictures included, at ${rate} a second (${makerName(e)})${used ? `, ${used} already used` : ""}. They can start with a short test or with the first part. Check the real price first, since prices change.`;
  const run = runOf(e)!, money = `Used ${used} of ${run.cap} credits.`, since = (s: View) => Math.max(run.at, Number(s.data.redoAt) || 0, Number(s.data.retryAt) || 0), bad = (key: string, s: View) => takes.filter((t) => t.shot_id === key && t.status === "bad" && t.created_at >= since(s));
  const tries = (s: View) => bad(s.id, s), ftries = (s: View) => bad(frameKey(s.id), s), vtries = (s: View) => bad(voiceKey(s.id), s), has = L.has;
  const out = takes.filter((t) => t.status === "out" && t.email === me.email), plan = covered(run, list), open = plan.filter((s) => !has(s));
  // New characters in this plan whose look no person has approved yet: nothing with them is made.
  const fresh = chars.filter((c) => isNew(c) && plan.some((s) => inShot(c, s)));
  // A person asked for previews on this approved plan: a shot whose preview nobody answered yet is not paid for.
  const waitsLook = (s: View) => !!e.data.previewsAskAt && !L.pic(s) && !!previewOf(docs, s) && !s.data.previewOk && !s.data.previewWhy, looks = open.filter(waitsLook);
  // A clip that was thrown out is kept for a person to look at: they may say it is fine, keep its good part, or ask for the whole shot again. Until then nothing more is spent on that shot.
  const tossed = (s: View) => e.data.autoRetry !== true && docs.some((f) => f.kind === "file" && !!f.data.rejected && f.data.tryOf === s.id && f.created_at > (Number(s.data.retryAt) || 0)), held = open.filter(tossed);
  const stuck = open.filter((s) => !tossed(s) && (tries(s).length >= TRIES || (!L.pic(s) && ftries(s).length >= TRIES) || (!voiceFor(docs, s) && vtries(s).length >= TRIES))), go = open.filter((s) => !stuck.includes(s) && !tossed(s) && !out.some((t) => t.shot_id === s.id || t.shot_id === frameKey(s.id) || t.shot_id === voiceKey(s.id)) && !fresh.some((c) => inShot(c, s)) && !waitsLook(s));
  const bit = isTest(run) ? " in this test" : isPart(run) ? " in this part" : "";
  const ask = list.filter((s) => s.data.redoWhy && !plan.includes(s)), asked = () => `WAITING FOR A PERSON on ${T}. They asked for changes on ${ask.length === 1 ? "this shot" : "these shots"}:\n${ask.map((s) => `- shot ${list.indexOf(s) + 1} [id ${s.id}]: ${str(s.data.redoWhy, 600)}`).join("\n")}\nMaking ${ask.length === 1 ? "it" : "them"} again costs about ${estimate(docs, id, ask, rate, chars)} credits, and that needs its own OK on the episode in the Workhouse. Make nothing until they give it. ${money}`;
  if (out.length) return `FINISH THESE FIRST on ${T}: tries that were started and never closed. Look each one up in Higgsfield, then use finish_take. Do not make them again.\n${out.map((t) => `- take_id ${t.id}: ${t.what}, ${t.credits} credits`).join("\n")}\n${money}`;
  const draw = open.length ? fresh.find(needsPic) : undefined;
  if (draw) {
    const from = Math.max(run.at, Number(draw.data.lookAskAt) || 0), lost = takes.filter((t) => t.shot_id === charKey(draw.id) && t.status === "bad" && t.created_at >= from), like: string[] = [];
    if (lost.length >= TRIES) return `WAITING FOR A PERSON on ${T}. The picture of ${titleOf(draw.data)} did not work after ${TRIES} tries: ${lost.map((t) => t.why).join(" / ")}. ${money} They can put a picture on the character themselves, or approve the plan again for fresh tries.`;
    for (const c of chars.filter((x) => !x.data.newIn && x.data.cover).slice(0, 3)) like.push(`- ${titleOf(c.data)}: ${await picture({ ...c, id: String(c.data.cover) })}`);
    return `DO THIS NEXT for ${T}: make the picture of a new character, ${titleOf(draw.data)} (step 4 of 5). Nothing with them is animated until a person approves this look.\n${hand("cast")}character_id ${draw.id}\nTheir look: ${draw.data.prompt || "not written yet, so write it first from the script and save it on their page"}\n${draw.data.lookWhy ? `A person saw the last picture and asked for this change: ${str(draw.data.lookWhy, 1000)}\n` : ""}${lost.length ? `Already tried ${lost.length} of ${TRIES} times. Fix this: ${lost.map((t) => t.why).join(" / ")}\n` : ""}${like.length ? `They have to look like they belong with these. Attach them for the style, not to copy:\n${like.join("\n")}\n` : ""}One character alone, whole body, standing, facing us, on a plain soft background, no words. Use the picture model and the settings for character pictures from look_guide, about ${CHAR_COST} credits. ${money}\n1. Get the real price. 2. start_take with character_id ${draw.id} and that price. If it says no, stop. 3. Make it once. 4. Have ${CHECKER} compare it with the look in words and with the cast pictures: the same body shape, fur and eyes as the others, mitten paws, nothing scary. ${BAR} 5. finish_take with good or bad. Then call next_step again.`;
  }
  // Everyone in the shots still to make gets saved in this person's own Higgsfield first, from the pictures on their page. A new character waits for its look to be approved.
  const tag: View[] = [], rows: string[] = [];
  for (const c of open.length ? chars.filter((x) => (!x.data.newIn || x.data.lookAt) && !elOf(x, me.email) && !elNo(x, me.email) && open.some((s) => inShot(x, s))) : []) {
    if (tag.length >= 8) break;
    const pics = ((await env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 0 AND kind = 'file' AND (id = ?2 OR json_extract(data, '$.character') = ?1) AND json_extract(data, '$.mime') LIKE 'image/%' ORDER BY (id = ?2) DESC, (id = ?3) DESC, created_at LIMIT 4").bind(c.id, String(c.data.cover || ""), String(c.data.sheet || "")).all<Doc>()).results.map(view) as View[]);
    if (!pics.length) continue;
    const links: string[] = []; for (const f of pics) links.push(await picture(f));
    tag.push(c); rows.push(`- ${titleOf(c.data)}, character_id ${c.id}\n  Look: ${str(c.data.prompt, 1500) || "see the pictures"}\n  Pictures, the first is the main one${pics.some((f) => f.id === c.data.sheet) ? ", the second is the four angles (front, three-quarter, side, back)" : ""}: ${links.join(" , ")}`);
  }
  if (tag.length) {
    return `DO THIS NEXT for ${T}: save ${tag.length === 1 ? "this character as a Higgsfield character element" : "these characters as Higgsfield character elements"} in this person's own Higgsfield, so every picture and clip uses the same character (no credits): ${tag.map((c) => titleOf(c.data)).join(", ")}.\n${hand("cast")}An element only works in the account that made it, so each person's Higgsfield gets its own, made from the same pictures on the character's page in the Workhouse. That is how two people get the same character.\nFor each one below:\n1. Look in this person's Higgsfield for an element with that name that is already there. If one is, and it shows the same character as the pictures, use it and make no new one.\n2. If not, bring the pictures into Higgsfield from their links and create an element from them: category character, the character's name as its name, and the look as its description.\n3. Use save_character with that character_id and element set to the element's id.\n${rows.join("\n")}\nMaking an element makes no picture and should cost nothing. If Higgsfield asks for credits for one, or this person's Higgsfield has no elements, do not pay: use save_character with that character_id and element set to none, and the picture is used as the reference.\nThen call next_step again.`;
  }
  if (!go.length && !stuck.length && open.some((s) => fresh.some((c) => inShot(c, s)))) return `WAITING FOR A PERSON on ${T}. ${fresh.length === 1 ? "A new character has its picture" : "The new characters have their pictures"}: ${fresh.map((c) => titleOf(c.data)).join(", ")}. A person has to approve ${fresh.length === 1 ? "the look" : "each look"} on the episode in the Workhouse before any shot with them is made. ${money}\nMake nothing with them until then. Tell the person the ${fresh.length === 1 ? "picture is" : "pictures are"} ready to look at.`;
  if (!go.length && !stuck.length && held.length) return `WAITING FOR A PERSON on ${T}. ${held.length === 1 ? `The clip of shot ${list.indexOf(held[0]) + 1} was` : `The clips of shots ${held.map((x) => list.indexOf(x) + 1).join(", ")} were`} made and thrown out by the checker, and kept so a person can look. Nothing more is spent on ${held.length === 1 ? "that shot" : "those shots"} until they do.\n${held.map((x) => `- shot ${list.indexOf(x) + 1} (${Math.max(SHORTEST, Number(x.data.secs) || SHORTEST)} seconds): ${tries(x).map((t) => t.why).slice(-1)[0] || "see the clip"}`).join("\n")}\nTell the person exactly this: on the episode in the Workhouse, under "Tries that were not kept", they watch the clip and pick one of three. Use it as it is, if it is fine (free). Keep the good part, and only the ending is made again (the seconds that are left). Or make the whole shot again. Then they press the button again. Do not ask them to raise the limit for a whole new try before they have looked. ${money}`;
  if (!go.length && !stuck.length && looks.length) return `WAITING FOR A PERSON on ${T}. ${looks.length === 1 ? `Shot ${list.indexOf(looks[0]) + 1} has` : `Shots ${looks.map((x) => list.indexOf(x) + 1).join(", ")} have`} a free preview picture that nobody answered yet. They asked to see these first, so nothing for those shots is paid for until they say Looks right or Needs changes. Tell the person exactly this: the episode page in the Workhouse now shows those previews at the top, under "Answer these first", with both buttons, and "They all look right" answers them in one tap. Then they press the button again. ${money}`;
  if (!open.length && ask.length) return asked();
  if ((isPart(run) || isTest(run)) && !open.length && roughDue && list.some((s) => !has(s))) return roughJob(`This ${isTest(run) ? "test" : "part"} is made, and the person watches it as one video first.`);
  if (isPart(run) && !open.length && list.some((s) => !has(s))) return `WAITING FOR A PERSON on ${T}. This part is made: ${plan.length} ${plan.length === 1 ? "clip is" : "clips are"} on ${plan.length === 1 ? "its shot" : "their shots"}. ${money}\nMake nothing more. Tell them to watch it on the episode in the Workhouse${roughs.length ? ", where the rough cut of what is made so far is above the clips" : ""}. They approve each section there or say what to change, and then they approve the next part with a limit.`;
  if (isTest(run) && !open.length) return `WAITING FOR A PERSON on ${T}. The test is done: ${plan.length} ${plan.length === 1 ? "clip is" : "clips are"} on ${plan.length === 1 ? "its shot" : "their shots"}. ${money}\nMake nothing more. Tell them to watch the test clips on the episode in the Workhouse. If they like the look, they approve the whole episode there with a new limit. If not, they say what to change.`;
  const bares = placesOf(plan).filter((p) => !placePic(docs, id, p));
  const placeJob = (bare: string): string => {
    const lost = takes.filter((t) => t.shot_id === placeKey(id, bare) && t.status === "bad" && t.created_at >= run.at);
    if (lost.length >= TRIES) return `WAITING FOR A PERSON on ${T}. The picture of ${bare} did not work after ${TRIES} tries: ${lost.map((t) => t.why).join(" / ")}. ${money} They can put one in themselves, or approve the plan again for fresh tries.`;
    return `DO THIS NEXT for ${T}: make one picture of ${bare}, with nobody in it (step 4 of 5).\n${hand("place")} Every shot there uses it, so the place always looks the same. Nobody is in it, but it is not a bare stage: give it a front (flowers, a fence, a bush or the path near us, at the bottom or at one side), a clear middle where the characters will stand, and a back (trees, houses, hills). No big flat patch of plain grass and no half a picture of plain sky.\nRead look_guide for the look. What happens there: ${list.filter((s) => placeOf(s) === bare).slice(0, 5).map((s) => s.data.what).join(" ")}\nUse the picture model and settings from look_guide, wide 16:9, about ${PLACE_COST} credits. ${money}\n${lost.length ? `Already tried ${lost.length} of ${TRIES} times. Fix this: ${lost.map((t) => t.why).join(" / ")}\n` : ""}1. Get the real price. 2. start_take with episode_id ${id}, place "${bare}" and that price. 3. Make it once. 4. Show it to ${CHECKER}. It looks for: no characters, no letters, right colors, matches the look guide, and a front, a middle and a back, not a bare flat stage. The place only has to be right as a place. Where things stand in it is settled in each shot, so that is never a reason to throw it out. ${BAR} 5. finish_take with its answer. Then call next_step again.`;
  };
  if (bares.length && go.length) {
    const texts = bares.slice(0, lanes).map(placeJob), wait = texts.find((x) => x.startsWith("WAITING"));
    if (wait) return wait;
    if (texts.length === 1) return texts[0];
    await handOut(env, me, id, bares.slice(0, lanes).map((p) => ({ role: "place", about: p, what: `Picture of ${p}` })));
    return together(T, texts, `The places first (step 4 of 5). ${money}`);
  }
  type Job = { text: string; role: string; about: string; what: string };
  const jobsFor = async (s: View): Promise<Job[]> => {
    const names = (Array.isArray(s.data.cast) ? s.data.cast : []).map(String), cast = names.length ? (await env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 0 AND kind = 'character' AND (show_id IS ? OR id IN (SELECT value FROM json_each(?)))").bind(e.show_id, JSON.stringify(names)).all<Doc>()).results.map(view) as View[] : [];
    const mine = cast.filter((c) => names.some((n) => isChar(c, n))), refs: string[] = [];
    for (const c of mine) refs.push(`- ${titleOf(c.data)}: ${c.data.prompt || "no look written yet"}${elOf(c, me.email) ? `\n  Higgsfield character element: ${elOf(c, me.email)} (saved in this person's own Higgsfield, so reference it)` : ""}${c.data.cover ? `\n  Picture: ${await picture({ ...c, id: String(c.data.cover) })}` : ""}${c.data.sheet && (await env.DB.prepare("SELECT 1 FROM work_docs WHERE id = ? AND deleted = 0").bind(String(c.data.sheet)).first()) ? `\n  Four angles (front, three-quarter, side, back), for any view that is not from the front: ${await picture({ ...c, id: String(c.data.sheet) })}` : ""}${lockLine(c)}`);
    const shared = L.pic(s) ? undefined : setupPic(docs, id, setupOf(s));
    if (shared) { await save(env, me.email, await getDoc(env, s.id), { set: { file: shared.id } }); await bump(env).run(); }
    const secs = Math.max(SHORTEST, Number(s.data.secs) || SHORTEST), frame = L.pic(s) || shared, old = frame ? tries(s) : ftries(s), n = list.indexOf(s) + 1;
    const room = placePic(docs, id, placeOf(s));
    // What the checker threw out on other shots of this episode, so the same mistake is not paid for twice.
    const learned = takes.filter((t) => (t.status === "bad" || t.status === "good") && t.why && t.shot_id !== s.id && t.shot_id !== frameKey(s.id)).slice(-4).map((t) => `- ${t.what}${t.status === "good" ? " (kept, with a note)" : ""}: ${t.why.slice(0, 320)}`);
    for (const f of docs.filter((x) => x.kind === "file" && !!x.data.overruled).slice(-3)) { const t = takes.find((y) => y.id === f.id); if (t?.why) learned.push(`- ${t.what}: the checker threw this clip out, and a person watched it and said it is fine. Do not throw a clip out for this: ${t.why.slice(0, 260)}`); }
    const asked = s.data.redoWhy && !s.data.tailOf && !s.data.startOf ? `A person watched the last clip of this shot and asked for this change: ${str(s.data.redoWhy, 1000)}\n` : "";
    const notes = `${asked}${old.length ? `Already tried ${old.length} of ${TRIES} times. Fix this: ${old.map((t) => t.why).join(" / ")}\n` : ""}${learned.length ? `Learned on this episode, do not repeat it:\n${learned.join("\n")}\n` : ""}`;
    const endAt = s.data.endPic ? docs.find((x) => x.kind === "file" && x.id === s.data.endPic) : undefined;
    // A part of a longer clip: the maker gets the kept clip and the seconds, so the new part can carry the movement over the join.
    const partOf = s.data.tailOf ? list.find((x) => x.id === s.data.tailOf) : undefined, goesOn = list.find((x) => x.data.restOf === (partOf ? partOf.id : s.id)), keptClip = partOf ? L.clip(partOf) : s.data.startOf && goesOn ? L.clip(goesOn) : undefined;
    const pA = partOf ? Number(partOf.data.cutAt) || 0 : 0, pB = goesOn ? Number(goesOn.data.cutFrom) || 0 : 0;
    const join = !keptClip ? "" : pB > pA
      ? `How to make it join: the kept clip is ${await picture(keptClip)}\nIf the clip model can edit a video (Muse Video 2.0: mode video_edit, with one video in video_references), cut seconds ${pA} to ${pB} out of the kept clip in the Higgsfield sandbox (ffmpeg, no credits) and have only that cut edited, asking for what is written above. What comes back has to be ${Math.round((pB - pA) * 10) / 10} seconds and start and end like the cut: check its length and trim it in the sandbox if it is longer. If the model cannot edit a video, make it from the start picture and end it on the end picture.\n`
      : pA >= SHORTEST ? `How to make it join: the kept clip is ${await picture(keptClip)}\nIf the clip model can extend a video (Muse Video 2.0: mode video_extend, the video to extend first in video_references), cut the kept clip to its first ${pA} seconds in the Higgsfield sandbox (ffmpeg, no credits), pass that cut as the video to extend and ask for only this ending: it gives back only the new part, and the movement carries over the join. If the model cannot extend a video, start from the start picture.\n` : "";
    const head = `shot_id ${s.id}\nWhat we see: ${s.data.what || ""}\n${s.data.line ? `Line: ${s.data.line}\n` : ""}${s.data.tailOf ? `This shot is ${endAt ? "ONE PART FROM THE MIDDLE" : "the END"} of shot ${list.findIndex((x) => x.id === s.data.tailOf) + 1}: a person kept the good ${endAt ? "parts" : "first part"} of that clip, and only this ${endAt ? "part" : "ending"} is made again. It follows that clip with no cut, so it starts on exactly the start picture (the frame that clip is cut at) and nobody jumps back, turns around or changes place.\n` : ""}${s.data.startOf && endAt ? `This shot is only the START of a longer clip: a person kept the rest of that clip, which follows this one with no cut. It starts on exactly the start picture.\n` : ""}${endAt ? `It also has to END on exactly this picture, because the kept clip goes on from that frame: ${await picture(endAt)}\nGive it to the clip model as the last frame when the model takes one. If it does not, write the last second so everyone arrives in exactly that pose and place.\n` : ""}${join}`;
    const talk = speakers(s, chars), sampled = talk.filter(hasVoice), unsampled = talk.filter((c) => !hasVoice(c) && !c.data.quiet), hush = mine.filter((c) => c.data.quiet), voice = voiceFor(docs, s), vold = vtries(s);
    const said = (c: View, i: number) => str(c.data.voiceSay, 400) || `The same voice as @Audio ${i + 1}, exactly the same voice, acting in a family cartoon. No music, no background sound.`;
    let voiceJob = "";
    if (sampled.length && !voice) {
      const who: string[] = []; for (const [i, c] of sampled.entries()) who.push(`- @Audio ${i + 1} is ${titleOf(c.data)}. Their approved sample: ${await picture({ ...c, id: str(c.data.voiceFile, 48) })}\n  Start their part with these words: ${said(c, i)}${c.data.voice ? `\n  How they sound, for the acting notes only: ${str(c.data.voice, 300)}` : ""}`);
      voiceJob = `DO THIS NEXT for ${T}: make the voices for shot ${n} of ${list.length} (step 4 of 5). ${go.length} left to make${bit}.\n${hand("voice")}shot_id ${s.id}\nWhat we see: ${s.data.what || ""}\nLine: ${s.data.line}\nSeconds: ${secs}. The audio has to fit inside that.\nWho speaks, with an approved voice sample, in this order:\n${who.join("\n")}\n${unsampled.length ? `No sample yet, so leave them out of the audio and leave a silent gap where they speak: ${unsampled.map((c) => titleOf(c.data)).join(", ")}.\n` : ""}${hush.length ? `${hush.map((c) => titleOf(c.data)).join(", ")} never ${hush.length === 1 ? "talks" : "talk"}. Leave them out: their sounds are added in the edit.\n` : ""}Anyone else in the line who is not listed above is left out the same way.\nUse the speech model and the settings under "Voices" in look_guide, and the Good to know page about the show's voices if there is one (Seed Audio 1.5 unless they say otherwise). Bring each sample into Higgsfield from its link and attach it as an audio reference, one for each speaker, in the order above. Always attach the sample: the same words without it give a different voice. Write the lines in the order of the shot, each with a short acting note in front and with its pauses. One audio for the whole shot. No music, no background sound.\n${saidVoice(s) ? `A person heard the last clip of this shot and said the voice was wrong. Make new voices and fix this: ${str(s.data.redoWhy, 1000)}\n` : ""}${vold.length ? `Already tried ${vold.length} of ${TRIES} times. Fix this: ${vold.map((t) => t.why).join(" / ")}\n` : ""}About ${VOICE_COST} credits. ${money}\n1. Get the real price. 2. start_take with shot_id ${s.id}, voice true and that price. If it says no, stop. 3. Make it once. 4. Nobody in the crew can hear, so there is no checker for this one. Only check that the audio is there and is not longer than ${secs} seconds: if it is longer, finish_take with bad and say so. The person listens when they watch the section. 5. finish_take with good and the link to the audio, or failed if nothing was made. Then call next_step again.`;
    }
    const pre = previewOf(docs, s), seenNote = (pre ? `The people saw this free preview picture of the shot before they approved the plan: ${await picture(pre)}\n${s.data.previewWhy ? `They asked for this change, so fix it: ${str(s.data.previewWhy, 1500)}\n` : "Nobody answered on it. Keep what works in it.\n"}` : "") + everyNote + (!pre && str(s.data.previewFix, 1500) ? `On the last free preview of this shot the person asked for this change: ${str(s.data.previewFix, 1500)}\n` : "");
    const frameJob = frame ? "" : `DO THIS NEXT for ${T}: make the start picture for shot ${n} of ${list.length} (step 4 of 5). ${go.length} left to make${bit}.\n${hand("frame")}${head}${seenNote}The shot's prompt: ${s.data.prompt || "write one from look_guide"}\nUse it for one still picture, the very first frame: leave out the spoken line, the sounds and the camera moves.\n${FILL} This wins over the shot's own words: if the shot asks for a very wide framing with small characters and it runs longer than 6 seconds, frame it closer and say so in what you give back.\n${room ? `The place, ${placeOf(s)}. Use this picture: ${await picture(room)}\n` : ""}${refs.length ? `Cast:\n${refs.join("\n")}\n` : ""}${setupOf(s) ? `Other shots keep this framing (${str(s.data.setup, 80)}), and they will all start from this picture, so make it a calm, neutral moment of that framing.\n` : ""}${notes}Use the picture model and settings from look_guide, ${e.data.shape === "tall" ? "tall 9:16" : "wide 16:9"}, about ${FRAME_COST} credits. Attach the style pictures look_guide names, the picture of the place and each character: when the picture model takes saved characters (elements), use each one's element, since it holds the look best, and otherwise attach their picture. ${money}\n1. Get the real price. 2. start_take with shot_id ${s.id}, frame true and that price. If it says no, stop. 3. Make it once. 4. Show it to ${CHECKER}, with the cast pictures and the check list at the end of look_guide. It counts hands, eyes and ears against the cast pictures, and checks the clothes, the colors, the place, that nothing has letters and that each character is there exactly once. It answers good, or bad with exactly what is wrong. ${BAR} ${EMPTY} 5. finish_take with its answer and the link to the picture. Then call next_step again.`;
    const clipJob = !frame || voiceJob ? "" : `DO THIS NEXT for ${T}: make shot ${n} of ${list.length} (step 4 of 5). ${go.length} left to make${bit}.\n${hand("clip")}${head}Seconds: ${secs}\nThe start picture, already checked: ${await picture(frame)}\nGive it to the clip model as a reference picture and write that the clip starts on exactly that picture. Do not describe how anyone looks again.${mine.some((c) => elOf(c, me.email)) ? ` Also add these saved characters (Higgsfield elements) as references when the clip model takes them, so everyone stays the same while they move: ${mine.filter((c) => elOf(c, me.email)).map((c) => `${titleOf(c.data)} ${elOf(c, me.email)}`).join(", ")}.` : ""}${voice ? ` The voices of this shot are already made from the approved samples: ${await picture(voice)}\nGive that audio to the clip model as its audio reference, and write that the spoken words are exactly that audio, with the same timing, and that mouths move only with it. Do not ask for those voices in words and do not describe how they sound.${unsampled.length ? ` Not in the audio, so the clip model speaks them: ${unsampled.map((c) => `${titleOf(c.data)}${c.data.voice ? ` (${str(c.data.voice, 200)})` : ""}`).join("; ")}.` : ""} Write what moves (one action) and two or three sounds, the way "Writing a clip prompt" in look_guide shows.` : ` Write what moves (one action), who says the line and in what voice, and two or three sounds, the way "Writing a clip prompt" in look_guide shows.${mine.some((c) => c.data.voice && !c.data.quiet) ? ` Their voices, in these same words every time so they sound the same in every clip: ${mine.filter((c) => c.data.voice && !c.data.quiet).map((c) => `${titleOf(c.data)}: ${str(c.data.voice, 200)}`).join("; ")}.` : ""}`}${hush.length ? ` ${hush.map((c) => titleOf(c.data)).join(", ")} never ${hush.length === 1 ? "talks" : "talk"}: no sound from them in this clip, even where the shot's prompt has one. Their sounds are added in the edit, always the same.` : ""}\nThe shot's prompt, for the action, the voice and the sounds: ${s.data.prompt || "write one from look_guide"}\n${refs.length ? `Cast, for the checker:\n${refs.join("\n")}\n` : ""}${notes}Make it with ${makerName(e)}, about ${Math.round(secs * rate * 100) / 100} credits. ${money}\n1. Get the real price from Higgsfield's cost estimate and check the balance. 2. start_take with shot_id ${s.id} and that price. If it says no, stop. 3. Make it once. 4. Give the result to ${CHECKER}. Give it the first, middle and last frame, the start picture, the line, and the check list at the end of look_guide. It checks that everyone still looks like the start picture all the way through (hands, eyes, clothes), and that the action and the line are right. ${BAR} It answers good, or bad with exactly what is wrong and, when the clip starts right and goes wrong later, the second up to which it is right. 5. finish_take with its answer: good, bad with why, or failed if nothing was made. When it is bad, pass url all the same, and good_until with that second: the clip is paid for, and the person can keep its good part and have only the ending made again. Then call next_step again.`;
    const J = (text: string, role: string, what: string): Job => ({ text, role, about: s.id, what });
    // The voices do not need the picture, so with several lanes they are made side by side with it.
    if (frameJob) return [J(frameJob, "frame", `Start picture for shot ${n}`), ...(voiceJob ? [J(voiceJob, "voice", `Voices for shot ${n}`)] : [])];
    if (voiceJob) return [J(voiceJob, "voice", `Voices for shot ${n}`)];
    return [J(clipJob, "clip", `Shot ${n}`)];
  };
  if (go.length) {
    const pick: Job[] = [], seen = new Set<string>();
    for (const s of go) {
      // Shots that share a framing share one start picture: only the first of them is made now.
      const k = L.pic(s) ? "" : setupOf(s); if (k && seen.has(k)) continue; if (k) seen.add(k);
      for (const j of await jobsFor(s)) if (pick.length < lanes) pick.push(j);
      if (pick.length >= lanes) break;
    }
    if (pick.length === 1) return pick[0].text;
    await handOut(env, me, id, pick);
    return together(T, pick.map((j) => j.text), `Step 4 of 5, ${go.length} left to make. ${money}`);
  }
  if (stuck.length) return `WAITING FOR A PERSON on ${T}. ${stuck.length === 1 ? "This shot" : "These shots"} did not work after ${TRIES} tries, so stop and ask what to change:\n${stuck.map((s) => `- shot ${list.indexOf(s) + 1} [id ${s.id}]: ${[...ftries(s), ...vtries(s), ...tries(s)].map((t) => t.why).join(" / ")}`).join("\n")}\n${money} If they change the shot, they approve the plan again and it gets fresh tries.`;
  const theme = await themeOf(env, e.show_id), sounds: string[] = [];
  for (const c of chars.filter((x) => x.data.quiet && str(x.data.voiceFile, 48))) { const at = list.map((s, i) => (speakers(s, chars).includes(c) ? i + 1 : 0)).filter(Boolean); if (at.length) sounds.push(`- ${titleOf(c.data)}: ${await picture({ ...c, id: str(c.data.voiceFile, 48) })} , in ${at.length === 1 ? "shot" : "shots"} ${at.join(", ")}`); }
  return `DO THIS NEXT for ${T}: put the cut together (step 5 of 5). Every shot has its clip.\n${hand("cut")}${sounds.length ? `These characters never talk in the clips. Lay their sounds in here, cut from their approved sample and never made new, at the moment the shot's line has them:\n${sounds.join("\n")}\n` : ""}${cutFile ? "There is an older cut. Save this one as a new version: the same title with v2, v3 and so on.\n" : ""}${theme ? `The show's theme goes first, once, exactly as it is: ${await picture(theme)}\n` : "The show has no theme saved yet, so start on the story. Do not make one.\n"}Work in this order: the checker goes over every clip, the editor cuts and joins, then a checker looks at the joined video once, and the editor fixes what it finds, one time.\n${REVIEW}${wishes}THEN JOIN the clips in storyboard order (Higgsfield's sandbox has ffmpeg). Add titles there and not in the clips, bring the voices of every clip to the same loudness, and check that the sound never drops out. ${musicLine || "No music is picked for this episode: join it without music and make none. A person can ask for music on the episode, and the cut is then made again with it.\n"}Then use save_cut with the link. ${TELL}\n${list.map((s, i) => `${i + 1}. file ${s.data.file}${cutMark(s)}: ${String(s.data.what || "").slice(0, 90)}${str(s.data.line, 400) ? ` Line: ${str(s.data.line, 400).replace(/\s*\n\s*/g, " / ")}` : ""}`).join("\n")}\nGet links with list_files. ${money}`;
}

/** Writes down a paid try before it is made. The cap is checked inside the INSERT, so two Claudes at once cannot slip past it. */
const placeKey = (ep: string, name: string) => `place:${ep}:${name}`;
export async function startTake(env: WorkEnv, me: Member, a: Data): Promise<string> {
  const credits = a.credits;
  const cost = Number(credits);
  if (credits === null || credits === "" || !(cost >= 0) || cost > 5000) throw new Fail(400, "Give the real price in credits, from Higgsfield's cost estimate.");
  if (a.character_id) return startCharTake(env, me, a, cost);
  const place = str(a.place, 80), s = place ? null : (view(await getDoc(env, str(a.shot_id, 48))) as View), voice = !!s && (a.voice === true || a.voice === "true"), frame = !!s && !voice && (a.frame === true || a.frame === "true");
  if (s && (s.kind !== "shot" || !s.episode_id)) throw new Fail(400, "That is not a shot of an episode.");
  const ep = s ? s.episode_id! : str(a.episode_id, 48), docs = await load(env, ep), e = docs.find((x) => x.id === ep && x.kind === "episode"), list = inPlan(docs, ep);
  if (!e || (s ? !list.some((x) => x.id === s.id) : !placesOf(list).includes(place))) throw new Fail(400, s ? "That shot is not in the plan." : "That place is not in the plan.");
  if (!s && placePic(docs, ep, place)) throw new Fail(409, "That place already has its picture. Call next_step.");
  const L = look(docs), now_ = s ? list.find((x) => x.id === s.id)! : null;
  if (now_ && frame && (L.pic(now_) || L.has(now_))) throw new Fail(409, `That shot already has its ${L.pic(now_) ? "start picture" : "clip"}. Call next_step.`);
  if (now_ && voice && (voiceFor(docs, now_) || L.has(now_))) throw new Fail(409, `That shot already has its ${L.has(now_) ? "clip" : "voices"}. Call next_step.`);
  if (now_ && voice && !wantsVoice(now_, await castOf(env, e.show_id))) throw new Fail(409, "Nobody who speaks in that shot has a voice sample, so there is nothing to make. Call next_step. Nothing was started.");
  if (now_ && !frame && !voice && !L.pic(now_)) throw new Fail(409, L.has(now_) ? "That shot already has its clip. Call next_step." : "That shot has no start picture yet. Make that first: call next_step. Nothing was started.");
  const key = s ? (voice ? voiceKey(s.id) : frame ? frameKey(s.id) : s.id) : placeKey(ep, place), n = s ? list.findIndex((x) => x.id === s.id) + 1 : 0, what = s ? (voice ? `Voices for shot ${n}` : frame ? `Start picture for shot ${n}` : `Shot ${n}`) : `Picture of ${place}`;
  const stop = blocked(e, list, me);
  if (stop) throw new Fail(409, `${stop} Nothing was started.`);
  const run = runOf(e)!, takes = await takesOf(env, e.id), plan = covered(run, list);
  if (now_ && now_.data.redoWhy && !plan.includes(now_)) throw new Fail(409, "That change is not approved yet. Only the person can approve it, on the episode in the Workhouse. Nothing was started.");
  if (some(run) && (s ? !plan.some((x) => x.id === s.id) : !placesOf(plan).includes(place))) throw new Fail(409, `Only ${isPart(run) ? "this part is" : "the test shots are"} approved so far. Call next_step. Nothing was started.`);
  if (now_ && !frame && !voice && e.data.autoRetry !== true && docs.some((f) => f.kind === "file" && !!f.data.rejected && f.data.tryOf === now_.id && f.created_at > (Number(now_.data.retryAt) || 0))) throw new Fail(409, "The last clip of this shot was thrown out and is kept for the person to look at. They say on the episode in the Workhouse whether to use it, keep its good part, or make the shot again. Nothing was started.");
  const from = Math.max(run.at, Number(now_?.data.redoAt) || 0, Number(now_?.data.retryAt) || 0);
  if (takes.filter((t) => t.shot_id === key && t.status === "bad" && t.created_at >= from).length >= TRIES) throw new Fail(409, `This ${voice ? "voice" : s && !frame ? "shot" : "picture"} already had ${TRIES} tries. Ask the person what to change.`);
  if (takes.some((t) => t.shot_id === key && t.status === "out")) throw new Fail(409, "A try at this shot is already being made. Close it with finish_take first.");
  if (s) await claim(env, me, await getDoc(env, s.id), true);
  const id = newId();
  const r = await env.DB.prepare(`INSERT INTO work_takes (id, episode_id, shot_id, email, what, credits, created_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE (SELECT COALESCE(SUM(credits), 0) FROM work_takes WHERE episode_id = ?2) + ?6 <= (SELECT json_extract(data, '$.run.cap') FROM work_docs WHERE id = ?2 AND deleted = 0 AND json_extract(data, '$.run.on') = 1)
    AND NOT EXISTS (SELECT 1 FROM work_takes WHERE shot_id = ?3 AND status = 'out')`).bind(id, e.id, key, me.email, what, cost, now()).run();
  const used = spent(await takesOf(env, e.id));
  if (!r.meta.changes) { if (s) await claim(env, me, await getDoc(env, s.id), false); throw new Fail(409, `That would go over the limit: ${used} of ${run.cap} credits used, and this costs ${cost}. Stop and tell the person. Only they can raise it, in the Workhouse. Nothing was started.`); }
  await bump(env).run();
  await touch(env, me, e.id, s ? `Making ${voice ? "the voices for " : frame ? "the start picture for " : ""}shot ${n} of ${list.length}` : `Making a picture of ${place}`);
  await takeTurn(env, me, e.id, s ? (voice ? "voice" : frame ? "frame" : "clip") : "place", s ? s.id : place, what, a.done_by);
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
  const spot = t.shot_id.startsWith("place:") ? t.shot_id.slice(`place:${t.episode_id}:`.length) : "", frame = t.shot_id.startsWith("frame:"), voice = t.shot_id.startsWith("voice:"), s = spot ? null : (view(await getDoc(env, frame || voice ? t.shot_id.slice(6) : t.shot_id, true)) as View), show = s ? s.show_id : (await getDoc(env, t.episode_id, true)).show_id;
  if (how === "good") {
    // The file takes the id of the try, so closing it twice never saves it twice.
    await importFile(env, me.email, { id: t.id, url: a.url, name: str(a.title, 80) || t.what, show_id: show, episode_id: t.episode_id, quiet: true, data: { type: s ? (voice ? "audio" : frame ? "shot" : "clip") : "concept", ...(voice && s ? { voiceFor: s.id } : {}), ...(s ? {} : { place: spot }), ...(s && frame && setupOf(s) ? { setup: setupOf(s) } : {}), title: str(a.title, 200) || (s ? `${t.what}: ${str(s.data.what, 120)}` : t.what), prompt: str(a.prompt, 20_000) || (s && !voice ? str(s.data.prompt, 20_000) : ""), model: str(a.model, 200) } });
    if (s && !s.deleted) await save(env, me.email, await getDoc(env, s.id), { set: voice ? { voice: t.id } : frame ? { file: t.id } : { file: t.id, status: "Got it" } });
    // A new clip is a new thing to look at: the change that was asked is done, and the old approval does not carry over.
    if (s && !frame && !voice) await env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.redoWhy', '$.redoBy', '$.redoAt', '$.redoWhat', '$.okFile', '$.okBy', '$.okAt') WHERE id = ?").bind(s.id).run();
  }
  // A clip that was thrown out is paid for all the same. It is kept, off the shot, so a person can keep its good part and have only the rest made again.
  if (how === "bad" && s && !s.deleted && !frame && !voice && str(a.url, 1000)) {
    try { await saveTry(env, me, s, { id: t.id, url: a.url, what: t.what, good_until: a.good_until, prompt: a.prompt, model: a.model }); } catch { /* the try is closed either way */ }
  }
  const real = a.credits === undefined ? t.credits : Math.min(5000, Math.max(0, Number(a.credits) || 0));
  await env.DB.batch([env.DB.prepare("UPDATE work_takes SET status = ?, why = ?, credits = ?, done_at = ? WHERE id = ? AND status = 'out'").bind(how === "failed" ? "free" : how, why, how === "failed" ? 0 : real, now(), t.id), log(env, me.email, t.episode_id, `(with Claude) ${how === "good" ? "made" : how === "bad" ? "threw out a try at" : "had no luck with"} ${t.what.toLowerCase()}`), bump(env)]);
  // The diary: the maker's try ends, and the one who judged it gets a line of their own.
  const about = spot || (frame || voice ? t.shot_id.slice(6) : t.shot_id);
  await endTurn(env, me, t.episode_id, spot ? "place" : voice ? "voice" : frame ? "frame" : "clip", { about, what: t.what, ref: how === "good" ? t.id : "", status: how === "good" ? "done" : how === "bad" ? "bad" : "left", why, by: voice ? a.done_by : undefined });
  if (how !== "failed" && !voice) await endTurn(env, me, t.episode_id, "check", { about, what: t.what, ref: how === "good" ? t.id : "", status: how === "good" ? "done" : "bad", why, by: a.checked_by });
  return `${how === "good" ? (s ? (voice ? "Saved. The clip of this shot will follow these voices." : frame ? "Saved. It is the start picture of the shot now." : "Saved, and it is on the shot.") : "Saved. Every shot there will use it.") : how === "bad" ? "Noted, the next try will see why." : "Closed, no credits counted."} Used ${spent(await takesOf(env, t.episode_id))} credits so far. Call next_step.`;
}

/** Keeps a clip that was not good enough as a file of the episode, off its shot (`rejected`, `tryOf`). `goodUntil` is how many seconds of it are right, when the checker said. */
const what0 = (b: Data) => str(b.what, 2000);
async function saveTry(env: WorkEnv, me: Member, s: View, a: Data): Promise<string> {
  const id = str(a.id, 48) || newId(), until = Number(a.good_until);
  await importFile(env, me.email, { id, url: a.url, name: `Try not kept: ${str(a.what, 80) || "a shot"}`, show_id: s.show_id, episode_id: s.episode_id, quiet: true,
    data: { type: "clip", title: `Try not kept: ${str(a.what, 80) || str(s.data.what, 80)}`, prompt: str(a.prompt, 20_000), model: str(a.model, 200) } });
  // Server only, so they are written here and never by a save from the page.
  await env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.rejected', json('true'), '$.tryOf', ?1, '$.goodUntil', ?2) WHERE id = ?3").bind(s.id, until > 0 && until < 600 ? Math.round(until * 10) / 10 : 0, id).run();
  return id;
}
/** The connector's save_try: brings back a clip that was thrown out before these were kept, from its Higgsfield link. */
export async function bringTry(env: WorkEnv, me: Member, a: Data): Promise<string> {
  const s = view(await getDoc(env, str(a.shot_id, 48))) as View;
  if (s.kind !== "shot") throw new Fail(400, "That is not a shot.");
  const docs = await load(env, s.episode_id || ""), n = inPlan(docs, s.episode_id || "").findIndex((x) => x.id === s.id) + 1;
  const id = await saveTry(env, me, s, { url: a.url, what: `Shot ${n || ""}`.trim(), good_until: a.good_until, prompt: a.prompt, model: a.model });
  await env.DB.batch([log(env, me.email, s.episode_id || s.id, `(with Claude) brought back a try at shot ${n} that was not kept`), bump(env)]);
  return `Saved as a try that was not kept [id ${id}]. It is not on the shot. On the episode in the Workhouse, under "Tries that were not kept", a person plays it, stops right before it goes wrong and presses Keep the good part: then only the ending is made again, for the seconds that are left.`;
}

/** Keep the good part of a clip and make only the rest again. The shot keeps the first `until` seconds of that clip (`cutAt`), and a new shot right after it is the ending:
 *  it starts on the last good frame, which the page took from the clip, so nothing is paid for but the seconds that are left. Only a person does this, on the page. */
export async function keepPart(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true; tail: string }> {
  const s = view(d) as View; if (s.kind !== "shot" || s.deleted) throw new Fail(400, "That is not a shot.");
  const docs = await load(env, s.episode_id || ""), e = docs.find((x) => x.id === s.episode_id && x.kind === "episode"); if (!e) throw new Fail(404, "That episode is gone.");
  const list = inPlan(docs, e.id), at = list.findIndex((x) => x.id === s.id); if (at < 0) throw new Fail(400, "That shot is set aside.");
  const v = str(b.v, 10), n0 = at + 1, t0 = now();
  // The person looked and wants the whole shot made again: the next try may start, with fresh tries.
  if (v === "again") {
    await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.retryAt', ?1), updated_at = ?1 WHERE id = ?2").bind(t0, s.id), log(env, me.email, e.id, `looked at the clip of shot ${n0} that was thrown out and asked for the whole shot again`), bump(env)]);
    return { ok: true, tail: "" };
  }
  // Put a cut clip back together, as long as the new part is not made yet. The pieces go to the trash, nothing is erased.
  if (v === "undo") {
    const root = list.find((x) => x.id === (s.data.tailOf || s.data.restOf)) || s, tail = list.find((x) => x.data.tailOf === root.id), rest = list.find((x) => x.data.restOf === root.id), L = look(docs), start = !!root.data.startOf;
    if (!(Number(root.data.wholeSecs) > 0) || (!tail && !rest && !(Number(root.data.cutAt) > 0) && !(Number(root.data.cutFrom) > 0))) throw new Fail(400, "This shot is not cut.");
    if ((tail && L.clip(tail)) || (start && L.clip(root))) throw new Fail(409, "The new part is already made, so the cut stays. Ask for a change on that clip instead.");
    const said = typeof root.data.lineWas === "string" ? root.data.lineWas : [root, tail, rest].map((x) => String(x?.data.line || "").trim()).filter(Boolean).join("\n"), r = runOf(e), fresh = !!r && samePlan(r.sig, e, list), gone = [tail, rest].filter((x): x is View => !!x).map((x) => x.id);
    await env.DB.batch([
      start && rest
        ? env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.file', ?1, '$.secs', ?2, '$.line', ?3, '$.status', 'Got it', '$.what', ?4, '$.prompt', ?5), '$.endPic', '$.startOf', '$.wholeSecs', '$.lineWas', '$.voiceFrom', '$.redoWhy', '$.redoBy', '$.redoAt', '$.redoWhat'), updated_at = ?6 WHERE id = ?7").bind(String(rest.data.file), Number(root.data.wholeSecs), said, String(rest.data.what || "").replace(/ \(the clip goes on\)$/, ""), String(rest.data.prompt || ""), t0, root.id)
        : env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.secs', ?1, '$.line', ?2), '$.cutAt', '$.cutFrom', '$.wholeSecs', '$.lineWas'), updated_at = ?3 WHERE id = ?4").bind(Number(root.data.wholeSecs), said, t0, root.id),
      ...gone.map((g) => env.DB.prepare("UPDATE work_docs SET deleted = 1, updated_by = ?1, updated_at = ?2 WHERE id = ?3").bind(me.email, t0, g)),
      log(env, me.email, e.id, `put the clip of shot ${list.indexOf(root) + 1} back together`), bump(env)]);
    if (r && fresh) {
      const now2 = await load(env, e.id), sig = planSig(now2.find((x) => x.id === e.id)!, inPlan(now2, e.id)), only = Array.isArray(r.only) ? r.only.filter((x) => !gone.includes(x)) : null;
      await env.DB.prepare(`UPDATE work_docs SET data = json_set(data, '$.run.sig', ?1${only ? ", '$.run.only', json(?3)" : ""}) WHERE id = ?2`).bind(sig, e.id, ...(only ? [JSON.stringify(only)] : [])).run();
    }
    return { ok: true, tail: "" };
  }
  const f = docs.find((x) => x.id === str(b.file, 48) && x.kind === "file"), pic = docs.find((x) => x.id === str(b.frame, 48) && x.kind === "file");
  if (!f || !String(f.data.mime || "").startsWith("video/") || (f.data.tryOf !== s.id && f.id !== s.data.file)) throw new Fail(400, "Pick a clip of this shot.");
  // The person looked and says the clip is fine as it is: it goes on the shot, for nothing. The checker's next jobs are told.
  if (v === "whole") {
    if (f.data.tryOf !== s.id) throw new Fail(400, "Pick a clip of this shot.");
    await env.DB.batch([
      env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.file', ?1, '$.status', 'Got it'), '$.cutAt', '$.redoWhy', '$.redoBy', '$.redoAt', '$.redoWhat', '$.okFile', '$.okBy', '$.okAt'), updated_at = ?2 WHERE id = ?3").bind(f.id, t0, s.id),
      env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.title', ?1, '$.keptFor', ?2, '$.overruled', json('true'), '$.overruledBy', ?3, '$.overruledAt', ?4), '$.rejected'), updated_at = ?4 WHERE id = ?5").bind(`Shot ${n0}: ${str(s.data.what, 100)}`, s.id, me.email, t0, f.id),
      log(env, me.email, e.id, `watched the clip of shot ${n0} that the checker threw out, said it is fine and used it`), bump(env)]);
    return { ok: true, tail: "" };
  }
  // Keep a part of the clip and make nothing new: the rest is simply not used. Free, and it can be undone.
  if (v === "trim") {
    if (Number(s.data.cutFrom) > 0 || Number(s.data.cutAt) > 0 || s.data.tailOf || s.data.startOf) throw new Fail(400, "This shot is already a piece cut from a longer clip. Undo the cut first.");
    const whole = Math.max(SHORTEST, Number(s.data.secs) || SHORTEST), a = Math.round(Number(b.until) * 10) / 10 || 0, z = Math.round(Number(b.to) * 10) / 10 || 0, end = !(z > 0 && z < whole - 0.5), start = a < 2, from = start ? 0 : a;
    if (start && end) throw new Fail(400, "That would cut the whole shot away.");
    if (end && a > whole - 0.3) throw new Fail(400, "There is nothing after that to cut off. Play it and stop where the good part ends.");
    if (!end && z - from < 0.5) throw new Fail(400, "Mark the part to cut out first.");
    const left = Math.round((from + (end ? 0 : whole - z)) * 10) / 10; if (left < 2) throw new Fail(400, "Keep at least 2 seconds of the shot.");
    const all = String(s.data.line || ""), lines = all.split("\n").filter((x) => x.trim()), keep = start ? 0 : Math.min(lines.length, Math.max(0, Math.round(Number(b.lines) || 0))), inMid = end ? lines.length - keep : Math.min(lines.length - keep, Math.max(0, Math.round(Number(b.mid) || 0)));
    const next = list[at + 1], ord = Number(s.data.ord) || 0, gap = next ? (Number(next.data.ord) || ord + 2) - ord : 2, restId = newId(), two = !start && !end, r = runOf(e), fresh = !!r && samePlan(r.sig, e, list);
    const same = { ...(Array.isArray(s.data.cast) ? { cast: s.data.cast } : {}), ...(s.data.place ? { place: s.data.place } : {}), ...(s.data.scene ? { scene: s.data.scene } : {}) };
    const later: Data = { what: `${str(s.data.what, 1500)} (the clip goes on)`, line: lines.slice(keep + inMid).join("\n"), secs: Math.max(1, Math.round((whole - z) * 10) / 10), ord: ord + gap / 2, file: f.id, cutFrom: z, restOf: s.id, status: "Got it", prompt: str(s.data.prompt, 18_000), ...same };
    const clean = "'$.redoWhy', '$.redoBy', '$.redoAt', '$.redoWhat', '$.okFile', '$.okBy', '$.okAt'";
    await env.DB.batch([
      start
        ? env.DB.prepare(`UPDATE work_docs SET data = json_remove(json_set(data, '$.file', ?1, '$.cutFrom', ?2, '$.secs', ?3, '$.line', ?4, '$.lineWas', ?5, '$.wholeSecs', ?6, '$.status', 'Got it'), ${clean}), updated_at = ?7 WHERE id = ?8`).bind(f.id, z, left, lines.slice(inMid).join("\n"), all, whole, t0, s.id)
        : env.DB.prepare(`UPDATE work_docs SET data = json_remove(json_set(data, '$.file', ?1, '$.cutAt', ?2, '$.secs', ?2, '$.line', ?3, '$.lineWas', ?4, '$.wholeSecs', ?5, '$.status', 'Got it'), ${clean}), updated_at = ?6 WHERE id = ?7`).bind(f.id, a, lines.slice(0, keep).join("\n"), all, whole, t0, s.id),
      ...(two ? [env.DB.prepare("INSERT INTO work_docs (id, kind, show_id, episode_id, data, deleted, created_by, created_at, updated_by, updated_at) VALUES (?, 'shot', ?, ?, ?, 0, ?, ?, ?, ?)").bind(restId, s.show_id, s.episode_id, JSON.stringify(later), me.email, t0, me.email, t0)] : []),
      env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.title', ?1, '$.keptFor', ?2), '$.rejected'), updated_at = ?3 WHERE id = ?4").bind(`Shot ${n0}: ${str(s.data.what, 100)}`, s.id, t0, f.id),
      log(env, me.email, e.id, end ? `kept the first ${a} seconds of shot ${n0} and cut the rest off` : start ? `cut the first ${z} seconds off shot ${n0}` : `cut seconds ${a} to ${z} out of shot ${n0}`), bump(env)]);
    if (r && fresh) {
      const now2 = await load(env, e.id), sig = planSig(now2.find((x) => x.id === e.id)!, inPlan(now2, e.id)), only = two && Array.isArray(r.only) && r.only.includes(s.id) ? [...r.only, restId] : null;
      await env.DB.prepare(`UPDATE work_docs SET data = json_set(data, '$.run.sig', ?1${only ? ", '$.run.only', json(?3)" : ""}) WHERE id = ?2`).bind(sig, e.id, ...(only ? [JSON.stringify(only)] : [])).run();
    }
    return { ok: true, tail: two ? restId : "" };
  }
  if (!pic || !String(pic.data.mime || "").startsWith("image/")) throw new Fail(400, "The last good frame did not come along. Try again.");
  const whole = Math.max(SHORTEST, Number(s.data.secs) || SHORTEST), until = Math.round(Number(b.until) * 10) / 10;
  const first = until < 2 && Number(b.to) > 0;
  if (!first && !(until >= 2)) throw new Fail(400, "Keep at least 2 seconds.");
  if (until > whole + 5) throw new Fail(400, "That is past the end of the shot.");
  if (Number(s.data.cutFrom) > 0 || Number(s.data.cutAt) > 0) throw new Fail(400, "This shot is already a piece cut from a longer clip. Ask for a change on it the usual way, or undo the cut first.");
  // A part picked on the clip the shot already has is a change a person asked for: it waits for its own OK with a price. The ending of a clip that was thrown out finishes a shot that was approved, so it goes on inside that OK.
  const own = f.id === s.data.file, ask: Data = own ? { redoWhy: what0(b), redoBy: me.email, redoAt: now() } : {};
  // A spot in the middle: the clip goes on after it, so the new part has to end on the frame where the old clip picks up again.
  const to = Math.round(Number(b.to) * 10) / 10, mid = to > 0 && to < whole - 0.5, endPic = mid ? docs.find((x) => x.id === str(b.endFrame, 48) && x.kind === "file") : undefined;
  if (first && !mid) throw new Fail(400, "That is the whole shot. Ask for a change on the clip, or pick a smaller spot.");
  const from = first ? 0 : until;
  if (mid && to - from < SHORTEST) throw new Fail(400, `Make the part at least ${SHORTEST} seconds long, the shortest clip there is, or let it run to the end of the shot.`);
  if (mid && (!endPic || !String(endPic.data.mime || "").startsWith("image/"))) throw new Fail(400, "The frame at the end of the spot did not come along. Try again.");
  const rest = Math.min(30, Math.max(SHORTEST, Math.round(Number(b.secs) || (mid ? to : whole) - from)));
  const what = str(b.what, 2000); if (!what) throw new Fail(400, mid ? "Say what happens in the spot." : "Say what happens in the ending.");
  const lines = String(s.data.line || "").split("\n").filter((x) => x.trim()), keep = first ? 0 : Math.min(lines.length, Math.max(0, Math.round(Number(b.lines) || 0))), inMid = mid ? Math.min(lines.length - keep, Math.max(0, Math.round(Number(b.mid) || 0))) : lines.length - keep;
  const next = list[at + 1], ord = Number(s.data.ord) || 0, gap = next ? (Number(next.data.ord) || ord + 3) - ord : 3, tailOrd = ord + gap / 3, id = newId(), restId = newId(), t = now(), n = at + 1;
  const r = runOf(e), fresh = !!r && samePlan(r.sig, e, list);
  const same = { ...(Array.isArray(s.data.cast) ? { cast: s.data.cast } : {}), ...(s.data.place ? { place: s.data.place } : {}), ...(s.data.scene ? { scene: s.data.scene } : {}) };
  const partWords = first ? "THIS IS ONLY THE START OF THAT SHOT. The old clip goes on right after it with no cut: it starts on exactly the start picture and ends on exactly the end picture, and nobody jumps, turns back or changes place." : "THIS IS ONLY ONE PART FROM THE MIDDLE OF THAT SHOT. It goes on from the shot before it with no cut and the old clip goes on after it: it starts on exactly the start picture and ends on exactly the end picture, and nobody jumps, turns back or changes place.";
  const tail: Data = { what, line: lines.slice(keep, keep + inMid).join("\n"), secs: rest, ord: tailOrd, file: pic.id, tailOf: s.id, status: "", ...ask, ...(mid ? { endPic: endPic!.id } : {}),
    prompt: `${str(s.data.prompt, 18_000)}\n\n${mid ? partWords : "THIS IS ONLY THE END OF THAT SHOT. It goes on from the shot before it with no cut: it starts on exactly the start picture, which is that shot's last frame, and nobody jumps, turns back or changes place."} ${what}`, ...same };
  // What comes after a spot in the middle stays as it is: the same clip, from the end of the spot on.
  const after: Data | null = mid ? { what: `${str(s.data.what, 1500)} (the clip goes on)`, line: lines.slice(keep + inMid).join("\n"), secs: Math.max(1, Math.round((whole - to) * 10) / 10), ord: ord + (2 * gap) / 3, file: f.id, cutFrom: to, restOf: s.id, status: "Got it", prompt: str(s.data.prompt, 18_000), ...same } : null;
  const put = (i: string, d2: Data) => env.DB.prepare("INSERT INTO work_docs (id, kind, show_id, episode_id, data, deleted, created_by, created_at, updated_by, updated_at) VALUES (?, 'shot', ?, ?, ?, 0, ?, ?, ?, ?)").bind(i, s.show_id, s.episode_id, JSON.stringify(d2), me.email, t, me.email, t);
  await env.DB.batch([
    ...(first ? [] : [put(id, tail)]), ...(after ? [put(restId, after), env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.type', 'shot', '$.title', ?1), updated_at = ?2 WHERE id = ?3").bind(`End of the spot in shot ${n}`, t, endPic!.id)] : []),
    first
      ? env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.file', ?1, '$.secs', ?2, '$.line', ?3, '$.status', '', '$.wholeSecs', ?4, '$.what', ?5, '$.prompt', ?6, '$.endPic', ?7, '$.startOf', ?8, '$.retryAt', ?9, '$.voiceFrom', ?9, '$.redoWhy', ?11, '$.redoBy', ?12, '$.redoAt', ?9), '$.cutAt', '$.redoWhat', '$.okFile', '$.okBy', '$.okAt'), updated_at = ?9 WHERE id = ?10").bind(pic.id, rest, String(tail.line), whole, what, String(tail.prompt), endPic!.id, restId, t, s.id, what, me.email)
      : env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.file', ?1, '$.cutAt', ?2, '$.secs', ?2, '$.line', ?3, '$.status', 'Got it', '$.wholeSecs', ?4), '$.redoWhy', '$.redoBy', '$.redoAt', '$.redoWhat', '$.okFile', '$.okBy', '$.okAt'), updated_at = ?5 WHERE id = ?6").bind(f.id, until, lines.slice(0, keep).join("\n"), whole, t, s.id),
    env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.title', ?1, '$.keptFor', ?2), '$.rejected'), updated_at = ?3 WHERE id = ?4").bind(`Shot ${n}: ${str(s.data.what, 100)}`, first ? restId : s.id, t, f.id),
    env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.type', 'shot', '$.title', ?1), updated_at = ?2 WHERE id = ?3").bind(mid ? `Start of the spot in shot ${n}` : `Start of the ending of shot ${n}`, t, pic.id),
    log(env, me.email, e.id, mid ? `kept shot ${n} and asked for only seconds ${from} to ${to} of it again` : `kept the first ${until} seconds of shot ${n} and asked for only its ending again`), bump(env)]);
  // The plan changed because a person split a shot, not because the story changed: an OK that still held goes on holding, and covers the ending too.
  if (r && fresh) {
    const now2 = await load(env, e.id), ep = now2.find((x) => x.id === e.id)!, sig = planSig(ep, inPlan(now2, e.id)), only = Array.isArray(r.only) && r.only.includes(s.id) ? [...r.only.filter((x) => x !== id && x !== restId), ...(first ? [] : [id]), ...(after ? [restId] : [])] : null;
    await env.DB.prepare(`UPDATE work_docs SET data = json_set(data, '$.run.sig', ?1${only ? ", '$.run.only', json(?3)" : ""}) WHERE id = ?2`).bind(sig, e.id, ...(only ? [JSON.stringify(only)] : [])).run();
  }
  return { ok: true, tail: first ? s.id : id };
}

/** A person's answer on a section, from the page only: these shots look good, or they need a change. A change is only written down here: making it again needs its own OK with a price. */
export async function markShots(env: WorkEnv, me: Member, d: Doc, b: Data): Promise<{ ok: true; n: number }> {
  if (d.kind !== "episode") throw new Fail(400, "Only episodes have sections.");
  const docs = await load(env, d.id), e = docs.find((x) => x.id === d.id)!, list = inPlan(docs, d.id), L = look(docs);
  const ids = Array.isArray(b.shots) ? [...new Set(b.shots.map((x) => String(x)))] : [], picks = list.filter((s) => ids.includes(s.id));
  if (!picks.length) throw new Fail(400, "Pick the shots.");
  const v = b.v === "yes" || b.v === "no" ? b.v : "", why = str(b.why, 2000), name = str(b.name, 120) || "a section", clips = picks.filter((s) => L.clip(s));
  // What it is about, when the person said: the voice is then made again, not used a second time.
  const what = (Array.isArray(b.what) ? b.what.map((x) => String(x)) : []).filter((x) => ["voice", "look", "move"].includes(x)).join(",");
  if (v === "no" && !why) throw new Fail(400, "Say what should change.");
  if (v && !clips.length) throw new Fail(400, "There are no clips there to answer yet.");
  const at = now(), stmts: D1PreparedStatement[] = [];
  for (const s of v ? clips : picks) {
    if (v === "yes") stmts.push(env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.okFile', ?, '$.okBy', ?, '$.okAt', ?), '$.redoWhy', '$.redoBy', '$.redoAt', '$.redoWhat') WHERE id = ?").bind(String(s.data.file), me.email, at, s.id));
    else if (v === "no") stmts.push(env.DB.prepare("UPDATE work_docs SET data = json_remove(json_set(data, '$.redoWhy', ?, '$.redoBy', ?, '$.redoAt', ?, '$.redoWhat', ?), '$.okFile', '$.okBy', '$.okAt') WHERE id = ?").bind(why, me.email, at, what, s.id));
    else stmts.push(env.DB.prepare("UPDATE work_docs SET data = json_remove(data, '$.redoWhy', '$.redoBy', '$.redoAt', '$.redoWhat', '$.okFile', '$.okBy', '$.okAt') WHERE id = ?").bind(s.id));
  }
  if (v === "no") stmts.push(env.DB.prepare("INSERT INTO work_comments (doc_id, email, body, timecode, created_at) VALUES (?, ?, ?, NULL, ?)").bind(d.id, me.email, `${name.charAt(0).toUpperCase()}${name.slice(1)}: ${why}`, at));
  if (v) stmts.push(log(env, me.email, d.id, v === "yes" ? `approved ${name} of "${titleOf(e.data)}"` : `asked for changes on ${name} of "${titleOf(e.data)}": ${why.slice(0, 300)}`));
  await env.DB.batch([...stmts, bump(env)]);
  return { ok: true, n: (v ? clips : picks).length };
}
