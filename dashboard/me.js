/* Me page: who you are, what you want, who you've been, and what your days say about it. */
(() => {
  const P = window.Pulse, C = window.PulseCommon;
  const { esc, fmt, post, fromIso } = P;
  const root = document.getElementById("page-me");
  const S = { profile: null, ev: null, edit: false, form: null, err: "", letterTouched: false, loadedAt: 0 };
  const LISTS = [["values", "Values", "Honesty\nCuriosity\nDiscipline"], ["strengths", "Strengths", "Learning fast\nExplaining things"],
                 ["growth", "Growing at", "Starting early\nSaying no to scrolling"], ["quotes", "Words I live by", "Discipline is choosing what you want most over what you want now."]];
  const ROWS = {
    dreams: { label: "Dreams", hint: "The big ones. Where do you want to be in 5–10 years?", fields: [["title", "Dream", "Work on AI research at a top lab"], ["horizon", "By when", "By 2032"], ["why", "Why it matters", "…"]] },
    goals: { label: "Goals right now", hint: "This semester or this year. Link routine blocks to them to see the time you put in.", fields: [["title", "Goal", "Land a research internship"], ["by", "Deadline", "", "date"], ["why", "Why", "…"]], done: true },
    past: { label: "Who I've been", hint: "Moments that made you: wins, turning points, hard times.", fields: [["when", "When", "2024"], ["title", "What happened", "Got into IIT"], ["note", "What it taught me", "…"]] },
    role_models: { label: "People I look up to", hint: "", fields: [["name", "Name", ""], ["why", "What I take from them", ""]] },
  };

  async function load(){
    try {
      const [p, ev] = await Promise.all([fetch("/api/profile").then(r => r.json()), fetch("/api/me").then(r => r.json())]);
      S.profile = p; S.ev = ev; S.loadedAt = Date.now();
      render();
    } catch {
      root.innerHTML = `<div class="offline"><b>Pulse isn't answering.</b> Start it by double-clicking <code>Start Pulse.bat</code>, then reopen this page.</div>`;
    }
  }

  const isEmpty = p => !p.identity && !p.name && !p.why && !p.dreams.length && !p.goals.length && !p.past.length && !p.values.length;

  function render(){
    if (S.edit) return renderEdit();
    const p = S.profile;
    root.innerHTML = `
      <div class="page-h">
        <div><div class="eyebrow">Me</div><h1>${p.name ? esc(p.name) : "Who you are"}</h1>
          <div class="sub">What you stand for, where you're going, and what your days actually say.</div></div>
        <div class="actions"><button class="${isEmpty(p) ? "primary" : "ghost"}" data-act="edit">${isEmpty(p) ? "Start writing" : "Edit"}</button></div>
      </div>
      ${isEmpty(p) ? `<section class="card prompt-empty"><h2>Who are you becoming?</h2>
        <p>Write down who you are, what you value, what you dream of and the moments that shaped you. On hard days this page
        reminds you why the routine matters, and the evidence below shows whether your days match the person you describe.</p>
        <button class="primary" data-act="edit">Start writing</button></section>` : hero(p)}
      <div class="me-grid">
        ${isEmpty(p) ? "" : `
        <section class="card"><div class="card-h"><h2>Dreams</h2></div>${p.dreams.length ? p.dreams.map(d => `<div class="dream">
          ${d.horizon ? `<div class="h">${esc(d.horizon)}</div>` : ""}<div class="t">${esc(d.title)}</div>${d.why ? `<div class="w">${esc(d.why)}</div>` : ""}</div>`).join("")
          : `<div class="empty-mini">No dreams written yet.</div>`}</section>
        <section class="card"><div class="card-h"><h2>Goals right now</h2></div>${goals(p)}</section>
        <section class="card wide"><div class="trio">${["values", "strengths", "growth"].map(k => `<div><h3>${LISTS.find(l => l[0] === k)[1]}</h3>
          ${p[k].length ? `<div class="chips">${p[k].map(v => `<span>${esc(v)}</span>`).join("")}</div>` : `<div class="empty-mini">Not written yet.</div>`}</div>`).join("")}</div></section>
        <section class="card"><div class="card-h"><h2>Who I've been</h2></div>${p.past.length ? `<div class="tl">${p.past.map(x => `<div class="e">
          ${x.when ? `<div class="when">${esc(x.when)}</div>` : ""}<div class="t">${esc(x.title)}</div>${x.note ? `<div class="n">${esc(x.note)}</div>` : ""}</div>`).join("")}</div>`
          : `<div class="empty-mini">Add the moments that shaped you.</div>`}</section>
        <section class="card"><div class="card-h"><h2>People I look up to</h2></div>
          ${p.role_models.length ? p.role_models.map(r => `<div class="dream"><div class="t">${esc(r.name)}</div>${r.why ? `<div class="w">${esc(r.why)}</div>` : ""}</div>`).join("") : `<div class="empty-mini">Not written yet.</div>`}
          <div class="sub-h" style="margin-top:16px">Words I live by</div>
          ${p.quotes.length ? p.quotes.map(q => `<p class="quote">${esc(q)}</p>`).join("") : `<div class="empty-mini">Not written yet.</div>`}</section>
        <section class="card wide"><div class="card-h"><h2>Letter to future me</h2></div>${letter(p.letter)}</section>`}
        <section class="card wide">${evidence()}</section>
      </div>`;
  }

  function hero(p){
    return `<section class="me-hero">
      ${p.identity ? `<div class="identity">${esc(p.identity)}</div>` : `<div class="identity muted">Write one line about who you are.</div>`}
      ${p.why ? `<div class="why">${esc(p.why)}</div>` : ""}</section>`;
  }

  function goals(p){
    if (!p.goals.length) return `<div class="empty-mini">No goals yet. Add one, then link routine blocks to it.</div>`;
    const ev = S.ev || { goal_secs: {}, routine_items: [] }, today = fromIso(ev.today || P.toIso(new Date()));
    return p.goals.map(g => {
      const left = g.by ? C.daysBetween(today, fromIso(g.by)) : null;
      const secs = ev.goal_secs[g.id] || 0, items = ev.routine_items.filter(i => i.goal === g.id);
      const meta = items.length
        ? `${fmt(secs)} on plan in the last 30 days · ${items.length} routine item${items.length === 1 ? "" : "s"}: ${items.map(i => esc(i.title)).join(", ")}`
        : "No routine blocks linked yet. Link one in Routine to track the time you put in.";
      return `<div class="goal${g.done ? " done" : ""}"><div><div class="t">${esc(g.title)}</div>${g.why ? `<div class="small muted">${esc(g.why)}</div>` : ""}</div>
        <div class="by"${left != null && left <= 14 && !g.done ? ' style="color:var(--up)"' : ""}>${g.done ? "Done" : left == null ? "" : C.daysLeftText(left)}</div>
        <div class="meta">${meta}</div></div>`;
    }).join("");
  }

  function letter(lt){
    if (lt.sealed) return `<div class="letter sealed"><span aria-hidden="true">✉</span><span>Sealed until ${C.shortDate(lt.open_on)}. Written ${lt.written ? C.shortDate(lt.written) : ""}.
      You'll be able to read it from that day.</span></div>`;
    if (lt.has_text) return `${lt.open_on ? `<div class="small muted" style="margin-bottom:8px">Opened on ${C.shortDate(lt.open_on)} · written ${lt.written ? C.shortDate(lt.written) : ""}</div>` : ""}
      <div class="letter">${esc(lt.text)}</div>`;
    return `<div class="empty-mini">Write a letter to the person you'll be in a year, and seal it until then.</div>`;
  }

  function evidence(){
    const ev = S.ev;
    if (!ev) return "";
    const c = ev.categories || {};
    const T = [
      ["Focused work", fmt(ev.focus), "Coding, study, AI, productivity"], ["Study", fmt(c.Study || 0), "Study apps and sites"],
      ["Coding", fmt(c.Coding || 0), "Editors, terminals, GitHub…"], ["Days planned", `${ev.planned_days}/30`, "Plan locked in"],
      ["Average plan score", ev.avg_score == null ? "–" : `${ev.avg_score}%`, "On planned days"],
      ["Best streak", `${ev.streaks.best_followed} day${ev.streaks.best_followed === 1 ? "" : "s"}`, "Plan followed in a row"],
      ["Reviews written", String(ev.reviews), "Evening reviews"],
      ["Since you started", fmt(ev.lifetime), ev.since ? `tracked since ${new Date(ev.since * 1000).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" })}` : ""],
    ];
    const kv = (rows, empty) => rows.length ? rows.map(r => `<div class="kv"><span>${esc(r.name)}</span><span>${fmt(r.secs)}</span></div>`).join("") : `<div class="empty-mini">${empty}</div>`;
    return `<div class="card-h"><h2>The evidence: your last 30 days</h2><span class="hint">From what Pulse recorded, not what you wrote</span></div>
      <div class="evi">${T.map(([k, v, s]) => `<div><div class="k">${k}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join("")}</div>
      <div class="trio" style="margin-top:18px">
        <div><h3>Projects you built</h3>${kv(ev.projects, "No editor projects yet.")}</div>
        <div><h3>Where you studied</h3>${kv(ev.study_sites, "No study sites yet.")}</div>
        <div><h3>Lessons you wrote</h3>${ev.lessons.length ? ev.lessons.map(l => `<div class="kv"><span title="${esc(l.text)}">${esc(l.text)}</span><span class="muted">${C.shortDate(l.date).replace(/^\w+, /, "")}</span></div>`).join("")
          : `<div class="empty-mini">Lessons from your evening reviews show up here.</div>`}</div>
      </div>`;
  }

  /* ---------- edit ---------- */
  function startEdit(){
    const p = S.profile;
    S.form = JSON.parse(JSON.stringify({ name: p.name, identity: p.identity, why: p.why, values: p.values, strengths: p.strengths,
      growth: p.growth, quotes: p.quotes, dreams: p.dreams, goals: p.goals, past: p.past, role_models: p.role_models }));
    S.form.letter = { text: p.letter.sealed ? "" : (p.letter.text || ""), open_on: p.letter.open_on || "" };
    S.letterTouched = false;
    S.edit = true; S.err = "";
    render();
  }

  function rowsEditor(key){
    const spec = ROWS[key], rows = S.form[key];
    const cols = spec.fields.length;
    return `<section class="card"><div class="card-h"><h2>${spec.label}</h2>${spec.hint ? `<span class="hint">${spec.hint}</span>` : ""}</div>
      <div class="rows-edit">${rows.map((r, i) => `<div class="r" style="--cols:${cols}">
        ${spec.fields.map(([f, label, ph, type]) => f === "why" || f === "note"
          ? `<textarea class="inp" data-row="${key}" data-i="${i}" data-f="${f}" placeholder="${esc(label)}" aria-label="${esc(label)}" rows="2">${esc(r[f] || "")}</textarea>`
          : `<input class="inp" ${type ? `type="${type}"` : ""} data-row="${key}" data-i="${i}" data-f="${f}" value="${esc(r[f] || "")}" placeholder="${esc(ph || label)}" aria-label="${esc(label)}">`).join("")}
        <span class="btn-row">${spec.done ? `<label class="inline small"><input type="checkbox" data-row="${key}" data-i="${i}" data-f="done"${r.done ? " checked" : ""}> Done</label>` : ""}
          <button class="icon-btn" data-act="rowdel" data-key="${key}" data-i="${i}" aria-label="Remove">×</button></span></div>`).join("")}</div>
      <button class="ghost" data-act="rowadd" data-key="${key}">+ Add</button></section>`;
  }

  function renderEdit(){
    const f = S.form, lt = S.profile.letter;
    root.innerHTML = `
      <div class="page-h"><div><div class="eyebrow">Me</div><h1>Write who you are</h1>
        <div class="sub">Only you see this. It stays on your laptop.</div></div>
        <div class="actions"><button class="primary" data-act="save">Save</button><button class="ghost" data-act="cancel">Cancel</button></div></div>
      <div class="me-edit">
        <section class="card"><div class="card-h"><h2>Basics</h2></div><div class="fgrid">
          <label>Your name<input class="inp" data-k="name" value="${esc(f.name)}" maxlength="60"></label>
          <label class="full">Who I am, in one or two lines<textarea class="inp" data-k="identity" placeholder="I'm a builder who learns in public and finishes what I start." maxlength="1200">${esc(f.identity)}</textarea></label>
          <label class="full">My why: what all of this is for<textarea class="inp" data-k="why" placeholder="So that my parents never have to worry again, and so I can work on problems that matter." maxlength="1200">${esc(f.why)}</textarea></label>
        </div></section>
        ${rowsEditor("dreams")}
        ${rowsEditor("goals")}
        <section class="card"><div class="card-h"><h2>Values, strengths and growth</h2><span class="hint">One per line</span></div><div class="fgrid">
          ${LISTS.map(([k, label, ph]) => `<label>${label}<textarea class="inp" data-list="${k}" placeholder="${esc(ph)}" rows="4">${esc(f[k].join("\n"))}</textarea></label>`).join("")}
        </div></section>
        ${rowsEditor("past")}
        ${rowsEditor("role_models")}
        <section class="card"><div class="card-h"><h2>Letter to future me</h2></div><div class="fgrid">
          ${lt.sealed ? `<div class="full small muted">A sealed letter opens on ${C.shortDate(lt.open_on)}. Writing a new one here replaces it; leave this empty to keep it.</div>` : ""}
          <label class="full">Letter<textarea class="inp" data-letter="text" rows="6" placeholder="Dear me, one year from now…">${esc(f.letter.text)}</textarea></label>
          <label>Keep it sealed until<input class="inp" type="date" data-letter="open_on" value="${f.letter.open_on}"></label>
        </div></section>
        <div class="lockbar"><button class="primary" data-act="save">Save</button><button class="ghost" data-act="cancel">Cancel</button>
          ${S.err ? `<span class="error-msg" role="alert">${esc(S.err)}</span>` : ""}</div>
      </div>`;
  }

  root.addEventListener("click", async e => {
    const a = e.target.closest("[data-act]");
    if (!a) return;
    const act = a.dataset.act;
    if (act === "edit") startEdit();
    else if (act === "cancel"){ S.edit = false; render(); }
    else if (act === "rowadd"){ S.form[a.dataset.key].push({}); renderEdit(); }
    else if (act === "rowdel"){ S.form[a.dataset.key].splice(+a.dataset.i, 1); renderEdit(); }
    else if (act === "save"){
      const body = { ...S.form };
      if (S.letterTouched || !S.profile.letter.sealed) body.letter = { text: S.form.letter.text, open_on: S.form.letter.open_on };
      else body.letter = { open_on: S.form.letter.open_on };
      const r = await post("/api/profile", body);
      if (!r || r.error){ S.err = (r && r.error) || "Couldn't save. Is Pulse running?"; renderEdit(); return; }
      S.profile = r; S.edit = false;
      load();
    }
  });
  root.addEventListener("input", e => {
    const t = e.target;
    if (!S.edit) return;
    if (t.dataset.k) S.form[t.dataset.k] = t.value;
    else if (t.dataset.list) S.form[t.dataset.list] = t.value.split("\n").map(x => x.trim()).filter(Boolean);
    else if (t.dataset.row && t.type !== "checkbox") S.form[t.dataset.row][+t.dataset.i][t.dataset.f] = t.value;
    else if (t.dataset.letter){ S.form.letter[t.dataset.letter] = t.value; if (t.dataset.letter === "text") S.letterTouched = true; }
  });
  root.addEventListener("change", e => {
    const t = e.target;
    if (S.edit && t.dataset.row && t.type === "checkbox") S.form[t.dataset.row][+t.dataset.i].done = t.checked;
  });

  window.PulsePages.me = { show(){ if (S.edit) return; if (!S.profile || Date.now() - S.loadedAt > 30000) load(); else render(); } };
})();
