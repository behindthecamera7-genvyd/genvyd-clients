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
export type Run = { on: boolean; cap: number; by: string; at: number; sig: string; only?: string[] };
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
/** The shots an approval covers: the picked ones for a test, else the whole plan. */
const covered = (r: Run | null, list: View[]): View[] => { const only = r && Array.isArray(r.only) ? r.only : []; return only.length ? list.filter((s) => only.includes(s.id)) : list; };
const isTest = (r: Run | null) => !!r && Array.isArray(r.only) && r.only.length > 0;

/**
 * Every step is its own job, done by a fresh agent with only its own brief, so the one who writes is not the one who draws,
 * and the one who makes a clip is never the one who judges it. The briefs say how to work, nothing about any show.
 */
const ROLES: Record<string, [string, string]> = {
  script: ["The script writer", "You write for children of 3 to 6 and the parent beside them. One lesson, short lines, about 2 words a second, real pauses where a child can answer, and nothing a child could copy and get hurt. You only write the script. Do not make shots, pictures or the wireframe."],
  board: ["The storyboard artist", "You turn the finished script into shots. Do not change the story or the lines. One action per shot, wide shots to show where we are and close-ups for faces and jokes. Every shot gets a full prompt someone else can use without asking you anything."],
  wire: ["The wireframe maker", "You make the rough cartoon so people can judge the story and the timing before any credits are spent. Follow the script and the storyboard exactly. If their lengths do not agree, fix nothing yourself: say so in what you report."],
  place: ["The set painter", "You make one empty picture of one place. Nobody in it, no letters. Every clip there will copy it, so the colors and the furniture have to be right."],
  clip: ["The clip maker", "You make one clip, once, from the prompt, the cast pictures and the picture of the place. You do not judge your own clip."],
  cut: ["The editor", "You join what is there, in storyboard order. You make no new clips and spend no credits."],
};
const hand = (k: string) => `AGENT FOR THIS JOB: ${ROLES[k][0]}. Give the whole job below to a fresh agent that has done no other step of this episode, and pass it this text. If you cannot start agents, do it yourself and keep to this role.\n${ROLES[k][1]}\n`;
const CHECKER = "the checker: a second fresh agent that has not seen the prompt and did not make this";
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
  if (Array.isArray(b.only) && (!pick.length || pick.length > TEST_MOST)) throw new Fail(400, `Pick 1 to ${TEST_MOST} shots for the test.`);
  const run: Run = { on: true, cap, by: me.email, at: now(), sig: planSig(e, list), ...(pick.length ? { only: pick } : {}) };
  // What they looked at has to be what is saved now.
  if (b.sig && b.sig !== run.sig) throw new Fail(409, "The plan just changed. Look it over again.");
  await env.DB.batch([env.DB.prepare("UPDATE work_docs SET data = json_set(data, '$.run', json(?), '$.stage', 'Clips'), updated_by = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(run), me.email, now(), d.id), log(env, me.email, d.id, pick.length ? `approved a test of ${pick.length} ${pick.length === 1 ? "shot" : "shots"} of "${titleOf(e.data)}", up to ${cap} credits` : `approved the plan of "${titleOf(e.data)}", up to ${cap} credits`), bump(env)]);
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
  return text;
}
async function stepText(env: WorkEnv, me: Member, id: string, picture: (f: View) => Promise<string>): Promise<string> {
  const docs = await load(env, id), e = docs.find((x) => x.id === id && x.kind === "episode");
  if (!e) throw new Fail(404, "There is no episode with that id. Use overview to find it.");
  const list = inPlan(docs, id), live = new Map(docs.map((d) => [d.id, d])), T = `"${titleOf(e.data)}" [id ${id}]`, takes = await takesOf(env, id), used = spent(takes), rate = rateOf(e);
  if (docs.some((d) => d.kind === "file" && d.data.type === "episode")) return `${T} has a finished cut. WAITING FOR A PERSON to watch it. Read their comments with get_episode, and fix what they ask for.`;
  if (!e.data.script && !docs.some((d) => d.kind === "line")) return `DO THIS NEXT for ${T}: write the script (step 1 of 6, no credits).\n${hand("script")}Read get_episode, good_to_know and get_character for everyone in it. Before saving, have ${CHECKER} read it the way a parent would: one lesson, facts right, calm, nothing unsafe, and short enough to say in the time. Fix what it finds. Then save_script. Then call next_step again.`;
  if (!list.length) return `DO THIS NEXT for ${T}: make the storyboard (step 2 of 6, no credits).\n${hand("board")}Read the script and look_guide. Split it into shots of 4 to 10 seconds, one action each, and give every shot what we see, the line, the seconds, a full prompt and its cast. Use save_shots. Then call next_step again.`;
  if (!e.data.wire) return `DO THIS NEXT for ${T}: make the wireframe (step 3 of 6, no credits).\n${hand("wire")}Read wireframe_guide, follow the script and the storyboard, and use save_wireframe. Then call next_step again.`;
  const stop = blocked(e, list, me), all = costOf(list, rate) + PLACE_COST * placesOf(list).filter((p) => !placePic(docs, id, p)).length;
  if (stop) return `WAITING FOR A PERSON (step 4 of 6) on ${T}. ${stop}\nDo not make anything that costs credits. Tell them it is ready to watch: ${list.length} shots, about ${all} credits with no retakes, place pictures included, at ${rate} a second (${makerName(e)})${used ? `, ${used} already used` : ""}. Check the real price first, since prices change.`;
  const run = runOf(e)!, tries = (s: View) => takes.filter((t) => t.shot_id === s.id && t.status === "bad" && t.created_at >= run.at), has = (s: View) => { const f = live.get(String(s.data.file || "")); return !!f && String(f.data.mime || "").startsWith("video/"); };
  const out = takes.filter((t) => t.status === "out" && t.email === me.email), plan = covered(run, list), open = plan.filter((s) => !has(s)), stuck = open.filter((s) => tries(s).length >= TRIES), go = open.filter((s) => tries(s).length < TRIES && !out.some((t) => t.shot_id === s.id));
  const money = `Used ${used} of ${run.cap} credits.`;
  if (out.length) return `FINISH THESE FIRST on ${T}: tries that were started and never closed. Look each one up in Higgsfield, then use finish_take. Do not make them again.\n${out.map((t) => `- take_id ${t.id}: ${t.what}, ${t.credits} credits`).join("\n")}\n${money}`;
  if (isTest(run) && !open.length) return `WAITING FOR A PERSON on ${T}. The test is done: ${plan.length} ${plan.length === 1 ? "clip is" : "clips are"} on ${plan.length === 1 ? "its shot" : "their shots"}. ${money}\nMake nothing more. Tell them to watch the test clips on the episode in the Workhouse. If they like the look, they approve the whole episode there with a new limit. If not, they say what to change.`;
  const bare = placesOf(plan).find((p) => !placePic(docs, id, p));
  if (bare && go.length) {
    const lost = takes.filter((t) => t.shot_id === placeKey(id, bare) && t.status === "bad" && t.created_at >= run.at);
    if (lost.length >= TRIES) return `WAITING FOR A PERSON on ${T}. The picture of ${bare} did not work after ${TRIES} tries: ${lost.map((t) => t.why).join(" / ")}. ${money} They can put one in themselves, or approve the plan again for fresh tries.`;
    return `DO THIS NEXT for ${T}: make one picture of ${bare}, empty, with nobody in it (step 5 of 6).\n${hand("place")} Every shot there uses it, so the place always looks the same.\nRead look_guide for the look. What happens there: ${list.filter((s) => placeOf(s) === bare).slice(0, 5).map((s) => s.data.what).join(" ")}\nUse the picture model and settings from look_guide, wide 16:9, about ${PLACE_COST} credits. ${money}\n${lost.length ? `Already tried ${lost.length} of ${TRIES} times. Fix this: ${lost.map((t) => t.why).join(" / ")}\n` : ""}1. Get the real price. 2. start_take with episode_id ${id}, place "${bare}" and that price. 3. Make it once. 4. Show it to ${CHECKER}. It looks for: no characters, no letters, right colors, matches the look guide. 5. finish_take with its answer. Then call next_step again.`;
  }
  if (go.length) {
    const s = go[0], names = (Array.isArray(s.data.cast) ? s.data.cast : []).map(String), cast = names.length ? (await env.DB.prepare("SELECT * FROM work_docs WHERE deleted = 0 AND kind = 'character' AND (show_id IS ? OR id IN (SELECT value FROM json_each(?)))").bind(e.show_id, JSON.stringify(names)).all<Doc>()).results.map(view) as View[] : [];
    const mine = cast.filter((c) => names.some((n) => n === c.id || n.toLowerCase() === titleOf(c.data).toLowerCase())), refs: string[] = [];
    for (const c of mine) refs.push(`- ${titleOf(c.data)}: ${c.data.prompt || "no look written yet"}${c.data.element ? `\n  Higgsfield character element: ${c.data.element} (only works in the account that made it; otherwise use the picture)` : ""}${c.data.cover ? `\n  Picture: ${await picture({ ...c, id: String(c.data.cover) })}` : ""}`);
    const secs = Math.max(SHORTEST, Number(s.data.secs) || SHORTEST), old = tries(s);
    const room = placePic(docs, id, placeOf(s));
    return `DO THIS NEXT for ${T}: make shot ${list.indexOf(s) + 1} of ${list.length} (step 5 of 6). ${go.length} left to make${isTest(run) ? " in this test" : ""}.\n${hand("clip")}shot_id ${s.id}\nWhat we see: ${s.data.what || ""}\n${s.data.line ? `Line: ${s.data.line}\n` : ""}Seconds: ${secs}\nPrompt: ${s.data.prompt || "write one from look_guide"}\n${room ? `The place, ${placeOf(s)}. Use this picture: ${await picture(room)}\n` : ""}${refs.length ? `Cast:\n${refs.join("\n")}\n` : ""}${old.length ? `Already tried ${old.length} of ${TRIES} times. Fix this in the prompt: ${old.map((t) => t.why).join(" / ")}\n` : ""}Make it with ${makerName(e)}, about ${Math.round(secs * rate * 100) / 100} credits. ${money}\n1. Get the real price from Higgsfield's cost estimate and check the balance. 2. start_take with that price. If it says no, stop. 3. Make it once. 4. Give the result to ${CHECKER}. Give it the first, middle and last frame, the cast pictures, the line, and the check list at the end of look_guide. It answers good, or bad with exactly what is wrong. 5. finish_take with its answer: good, bad with why, or failed if nothing was made. Then call next_step again.`;
  }
  if (stuck.length) return `WAITING FOR A PERSON on ${T}. ${stuck.length === 1 ? "This shot" : "These shots"} did not work after ${TRIES} tries, so stop and ask what to change:\n${stuck.map((s) => `- shot ${list.indexOf(s) + 1} [id ${s.id}]: ${tries(s).map((t) => t.why).join(" / ")}`).join("\n")}\n${money} If they change the shot, they approve the plan again and it gets fresh tries.`;
  return `DO THIS NEXT for ${T}: put the cut together (step 6 of 6). Every shot has its clip.\n${hand("cut")}Join the clips in storyboard order (Higgsfield's sandbox has ffmpeg). Keep any music well under the voices, add titles there and not in the clips, and check that the sound never drops out. Then use save_cut with the link.\n${list.map((s, i) => `${i + 1}. file ${s.data.file}: ${String(s.data.what || "").slice(0, 90)}`).join("\n")}\nGet links with list_files. ${money}`;
}

/** Writes down a paid try before it is made. The cap is checked inside the INSERT, so two Claudes at once cannot slip past it. */
const placeKey = (ep: string, name: string) => `place:${ep}:${name}`;
export async function startTake(env: WorkEnv, me: Member, a: Data): Promise<string> {
  const credits = a.credits;
  const cost = Number(credits);
  if (credits === null || credits === "" || !(cost >= 0) || cost > 5000) throw new Fail(400, "Give the real price in credits, from Higgsfield's cost estimate.");
  const place = str(a.place, 80), s = place ? null : (view(await getDoc(env, str(a.shot_id, 48))) as View);
  if (s && (s.kind !== "shot" || !s.episode_id)) throw new Fail(400, "That is not a shot of an episode.");
  const ep = s ? s.episode_id! : str(a.episode_id, 48), docs = await load(env, ep), e = docs.find((x) => x.id === ep && x.kind === "episode"), list = inPlan(docs, ep);
  if (!e || (s ? !list.some((x) => x.id === s.id) : !placesOf(list).includes(place))) throw new Fail(400, s ? "That shot is not in the plan." : "That place is not in the plan.");
  if (!s && placePic(docs, ep, place)) throw new Fail(409, "That place already has its picture. Call next_step.");
  const key = s ? s.id : placeKey(ep, place), n = s ? list.findIndex((x) => x.id === s.id) + 1 : 0, what = s ? `Shot ${n}` : `Picture of ${place}`;
  const stop = blocked(e, list, me);
  if (stop) throw new Fail(409, `${stop} Nothing was started.`);
  const run = runOf(e)!, takes = await takesOf(env, e.id), plan = covered(run, list);
  if (isTest(run) && (s ? !plan.some((x) => x.id === s.id) : !placesOf(plan).includes(place))) throw new Fail(409, "Only the test shots are approved so far. Call next_step. Nothing was started.");
  if (takes.filter((t) => t.shot_id === key && t.status === "bad" && t.created_at >= run.at).length >= TRIES) throw new Fail(409, `This ${s ? "shot" : "picture"} already had ${TRIES} tries. Ask the person what to change.`);
  if (takes.some((t) => t.shot_id === key && t.status === "out")) throw new Fail(409, "A try at this shot is already being made. Close it with finish_take first.");
  if (s) await claim(env, me, await getDoc(env, s.id), true);
  const id = newId();
  const r = await env.DB.prepare(`INSERT INTO work_takes (id, episode_id, shot_id, email, what, credits, created_at)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE (SELECT COALESCE(SUM(credits), 0) FROM work_takes WHERE episode_id = ?2) + ?6 <= (SELECT json_extract(data, '$.run.cap') FROM work_docs WHERE id = ?2 AND deleted = 0 AND json_extract(data, '$.run.on') = 1)
    AND NOT EXISTS (SELECT 1 FROM work_takes WHERE shot_id = ?3 AND status = 'out')`).bind(id, e.id, key, me.email, what, cost, now()).run();
  const used = spent(await takesOf(env, e.id));
  if (!r.meta.changes) { if (s) await claim(env, me, await getDoc(env, s.id), false); throw new Fail(409, `That would go over the limit: ${used} of ${run.cap} credits used, and this costs ${cost}. Stop and tell the person. Only they can raise it, in the Workhouse. Nothing was started.`); }
  await bump(env).run();
  await touch(env, me, e.id, s ? `Making shot ${n} of ${list.length}` : `Making a picture of ${place}`);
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
  const spot = t.shot_id.startsWith("place:") ? t.shot_id.slice(`place:${t.episode_id}:`.length) : "", s = spot ? null : (view(await getDoc(env, t.shot_id, true)) as View), show = s ? s.show_id : (await getDoc(env, t.episode_id, true)).show_id;
  if (how === "good") {
    // The file takes the id of the try, so closing it twice never saves it twice.
    await importFile(env, me.email, { id: t.id, url: a.url, name: str(a.title, 80) || t.what, show_id: show, episode_id: t.episode_id, quiet: true, data: { type: s ? "clip" : "concept", ...(s ? {} : { place: spot }), title: str(a.title, 200) || (s ? `${t.what}: ${str(s.data.what, 120)}` : t.what), prompt: str(a.prompt, 20_000) || (s ? str(s.data.prompt, 20_000) : ""), model: str(a.model, 200) } });
    if (s && !s.deleted) await save(env, me.email, await getDoc(env, s.id), { set: { file: t.id, status: "Got it" } });
  }
  const real = a.credits === undefined ? t.credits : Math.min(5000, Math.max(0, Number(a.credits) || 0));
  await env.DB.batch([env.DB.prepare("UPDATE work_takes SET status = ?, why = ?, credits = ?, done_at = ? WHERE id = ? AND status = 'out'").bind(how === "failed" ? "free" : how, why, how === "failed" ? 0 : real, now(), t.id), log(env, me.email, t.episode_id, `(with Claude) ${how === "good" ? "made" : how === "bad" ? "threw out a try at" : "had no luck with"} ${t.what.toLowerCase()}`), bump(env)]);
  return `${how === "good" ? (s ? "Saved, and it is on the shot." : "Saved. Every shot there will use it.") : how === "bad" ? "Noted, the next try will see why." : "Closed, no credits counted."} Used ${spent(await takesOf(env, t.episode_id))} credits so far. Call next_step.`;
}
