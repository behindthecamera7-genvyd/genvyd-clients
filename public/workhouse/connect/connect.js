// The page where someone lets their Claude (or Grok) into the Workhouse. Text only, never HTML from the link.
(async () => {
  const t = document.getElementById("t"), b = document.getElementById("b"), q = Object.fromEntries(new URLSearchParams(location.search));
  const el = (tag, text, props = {}) => Object.assign(document.createElement(tag), { textContent: text, ...props });
  const stop = (m) => { t.textContent = "That did not work"; b.replaceChildren(el("p", m), Object.assign(el("a", "Go to the Workhouse"), { href: "/workhouse/", className: "btn" })); };
  const call = async (path, body) => { const r = await fetch("/api/work/connect/" + path, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}), d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "Something went wrong. Go back to the app you came from and try again."); return d; };
  try {
    const a = await call("ask" + location.search), who = a.app === "Grok" ? "Grok" : "Claude";
    t.textContent = `Let ${a.app} into the Workhouse?`;
    const say = async (allow, e) => { b.querySelectorAll("button").forEach((x) => { x.disabled = true; }); e.target.textContent = "One moment..."; try { location.href = (await call("allow", { ...q, allow })).to; } catch (x) { stop(x.message); } };
    const list = document.createElement("ul"); list.append(...["Read the shows, scripts, characters, prompts, files and comments", "Add episodes, scripts, wireframes, shots, ideas, prompts and comments in your name", "It cannot delete anything for good, and it cannot see your private notes or any Genvyd client"].map((x) => el("li", x)));
    const row = Object.assign(document.createElement("div"), { className: "row" }); row.append(el("button", "Allow", { className: "btn hot", onclick: (e) => say(true, e) }), el("button", "No thanks", { className: "btn", onclick: (e) => say(false, e) }));
    b.className = "stack"; b.replaceChildren(el("p", `You are signed in as ${a.name} (${a.email}). This connects your own ${who} account, and you will go back to ${a.host} when you are done.`), list, row, el("p", `Only press Allow if you just pressed Connect in ${who}. You can turn it off any time in the Workhouse under People and settings.`, { className: "sm muted" }));
  } catch (e) { stop(e.message); }
})();
