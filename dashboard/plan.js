/* Plan page: lock in today's routine, then see plan vs actual, check-ins and the evening review. */
(() => {
  const P = window.Pulse, C = window.PulseCommon;
  const { esc, fmt, post, col, clock, fromIso, addDays, hover, el } = P;
  const root = document.getElementById("page-plan");
  const QUICK = [["Study", "Study", 90], ["Coding", "Coding", 90], ["Revision", "Study", 60], ["Research reading", "Study", 120],
    ["Class", "Away", 60], ["Break", "Away", 15], ["Meal", "Away", 30], ["Gym", "Away", 60], ["Project work", "Coding", 120]];
  const RATE = ["Rough", "Meh", "Okay", "Good", "Great"];
  const S = { data: null, edit: false, draft: null, dirty: false, more: new Set(), reviewEdit: false, rev: null,
              msg: "", err: "", loadedAt: 0, scrollReview: false };
  const clone = o => JSON.parse(JSON.stringify(o));
  const now = () => Date.now() / 1000;

  async function load(date){
    try {
      const r = await fetch("/api/plan" + (date ? `?date=${date}` : ""));
      const d = await r.json();
      if (d.error) throw new Error(d.error);
      S.data = d;
      S.loadedAt = Date.now();
      S.edit = !d.plan.confirmed && d.date >= d.today;
      S.draft = S.edit ? clone(d.plan) : null;
      S.dirty = false;
      S.reviewEdit = false;
      render();
    } catch {
      root.innerHTML = `<div class="offline"><b>Pulse isn't answering.</b> Start it by double-clicking <code>Start Pulse.bat</code>, then reopen this page.</div>`;
    }
  }

  /* ---------- page ---------- */
  function render(){
    const d = S.data, p = S.edit ? S.draft : d.plan;
    const isToday = d.date === d.today, past = d.date < d.today, future = d.date > d.today;
    const day = fromIso(d.date).toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
    const title = S.edit
      ? (p.confirmed ? "Edit your plan" : isToday ? "Plan your day" : `Plan ${fromIso(d.date).toLocaleDateString([], { weekday: "long" })}`)
      : isToday ? "Today's plan" : past ? (p.confirmed ? "How the day went" : "This day wasn't planned") : "Planned ahead";
    const pills = [];
    if (d.plan.confirmed) pills.push(`<span class="pill good"><b>✓</b>Locked in at ${clock(d.plan.confirmed)}</span>`);
    else if (isToday) pills.push(`<span class="pill bad"><b>!</b>Not locked in yet</span>`);
    else if (past) pills.push(`<span class="pill neutral"><b>–</b>Not planned</span>`);
    else pills.push(`<span class="pill neutral"><b>…</b>${d.saved ? "Draft saved" : "Draft"}</span>`);
    if (d.plan.changes) pills.push(`<span class="pill warn"><b>↻</b>Changed ${d.plan.changes}×</span>`);
    const sub = S.edit && !p.confirmed
      ? `Your routine filled in what repeats today. Adjust it, add the rest, pick your top 3, then lock it in.`
      : "";

    root.innerHTML = `
      <div class="page-h">
        <div>
          <div class="eyebrow">${isToday ? "Today · " : ""}${day}</div>
          <h1>${title}</h1>
          <div class="sub">${pills.join("")}<span>${sub}</span></div>
        </div>
        <div class="actions">
          <button class="icon-btn" data-act="prev" aria-label="Previous day">‹</button>
          <button class="ghost" data-act="today"${isToday ? " disabled" : ""}>Today</button>
          <button class="icon-btn" data-act="next" aria-label="Next day">›</button>
        </div>
      </div>
      ${!S.edit && d.plan.confirmed && d.stats ? numbers(d) : ""}
      ${d.stats && (d.plan.confirmed || d.stats.tracked) && !future ? `
        <section class="card" style="margin-top:16px">
          <div class="card-h"><h2>Plan vs what you actually did</h2><span class="hint">Hover a block or a stretch of activity for detail.</span></div>
          <div class="chart lanes" id="laneChart"></div>
          <div class="legend" id="laneLegend"></div>
        </section>` : ""}
      <div class="two-col">
        <section class="card">${S.edit ? editor(p) : blocksView(d)}</section>
        <div class="side-stack">
          ${priorities(p)}
          ${habits(p)}
          ${deadlines(d)}
          ${!S.edit && d.plan.confirmed && !future ? checkins(d.plan) : ""}
        </div>
      </div>
      ${!S.edit && d.plan.confirmed && !future ? (reviewOpen(d) ? review(d.plan) : reviewLater(d)) : ""}`;
    if (root.querySelector("#laneChart")) drawLanes();
    if (S.edit) markOverlaps();
    if (S.scrollReview){
      S.scrollReview = false;
      const r = root.querySelector("#review");
      if (r) r.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function numbers(d){
    const st = d.stats, target = d.settings.on_plan_target;
    let on = 0, off = 0, elapsed = 0;
    st.blocks.forEach(b => { if (b.scored){ on += b.on; off += b.off; elapsed += b.elapsed; } });
    const sc = st.score, cls = sc == null ? "" : sc >= target ? "good" : "bad";
    const k = d.streaks;
    const T = [
      ["Plan score", sc == null ? "–" : `${sc}%`, sc == null ? "Starts with your first block" : `${sc >= target ? "At or above" : "Below"} your ${target}% target`, "score " + cls],
      ["On plan", fmt(on), elapsed ? `of ${fmt(elapsed)} planned so far` : "Nothing started yet"],
      ["Off plan", fmt(off), "Entertainment and social during blocks"],
      ["Unplanned", fmt(st.unplanned), "On the laptop outside your blocks"],
      ["Planning streak", k ? `${k.planned} day${k.planned === 1 ? "" : "s"}` : "–", "Days in a row you locked in a plan"],
      ["Followed streak", k ? `${k.followed} day${k.followed === 1 ? "" : "s"}` : "–", k ? `Best: ${k.best_followed} · at ${target}% or more` : ""],
    ];
    return `<section class="nums">${T.map(([kk, v, s, c]) =>
      `<div class="num ${c || ""}"><div class="k">${kk}</div><div class="v">${v}</div><div class="s">${s}</div></div>`).join("")}</section>`;
  }

  /* ---------- plan vs actual chart ---------- */
  function drawLanes(){
    const box = root.querySelector("#laneChart"), d = S.data, st = d.stats;
    const byId = Object.fromEntries(d.plan.blocks.map(b => [b.id, b]));
    const blocks = st.blocks.map(b => ({ ...b, ...byId[b.id] }));
    let lo = Infinity, hi = -Infinity;
    blocks.forEach(b => { lo = Math.min(lo, b.start_ts); hi = Math.max(hi, b.end_ts); });
    st.timeline.forEach(s => { lo = Math.min(lo, s.t0); hi = Math.max(hi, s.t1); });
    const t = now();
    if (d.date === d.today && t > st.day_start) hi = Math.max(hi, Math.min(t, st.day_end));
    if (!isFinite(lo)){ lo = st.day_start + 4 * 3600; hi = lo + 14 * 3600; }
    const fl = new Date((lo - 1800) * 1000); fl.setMinutes(0, 0, 0);
    const ce = new Date((hi + 1800) * 1000); if (ce.getMinutes() || ce.getSeconds()) { ce.setMinutes(0, 0, 0); ce.setHours(ce.getHours() + 1); }
    lo = Math.max(st.day_start, fl / 1000); hi = Math.min(st.day_end, ce / 1000);
    const W = box.clientWidth || 800, L = 58, R = 8, laneH = 30, gap = 10, H = laneH * 2 + gap + 28, pw = W - L - R;
    const x = v => L + (v - lo) / (hi - lo) * pw;
    box.innerHTML = "";
    const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": "Your plan compared with your actual activity" }, box);
    const lanes = [["Plan", 0], ["Actual", laneH + gap]];
    lanes.forEach(([name, y]) => {
      el("rect", { x: L, y, width: pw, height: laneH, rx: 5, fill: "var(--track)" }, svg);
      el("text", { x: 0, y: y + laneH / 2 + 4, class: "lane-l" }, svg).textContent = name;
    });
    // hour grid
    const span = (hi - lo) / 3600, step = span > 14 ? 3 : span > 8 ? 2 : 1;
    for (let v = lo; v <= hi + 1; v += 3600){
      const h = new Date(v * 1000).getHours();
      if (Math.round((v - lo) / 3600) % step) continue;
      el("line", { x1: x(v), x2: x(v), y1: 0, y2: laneH * 2 + gap, stroke: "var(--surface)", "stroke-width": 1.5 }, svg);
      el("text", { x: x(v), y: H - 8, "text-anchor": "middle" }, svg).textContent = `${h % 12 || 12}${h < 12 ? "a" : "p"}`;
    }
    const g1 = el("g", {}, svg), g2 = el("g", {}, svg);
    blocks.forEach(b => {
      const bx = x(Math.max(lo, b.start_ts)), bw = Math.max(2, x(Math.min(hi, b.end_ts)) - bx);
      const r = el("rect", { x: bx, y: 1, width: bw, height: laneH - 2, rx: 4, fill: col(b.category), opacity: b.state === "upcoming" ? 0.45 : 1 }, g1);
      if (bw > 54){
        const chars = Math.floor((bw - 10) / 6.4);
        const lbl = el("text", { x: bx + 6, y: laneH / 2 + 4, class: "blk-l", style: b.category === "Away" ? "fill:var(--ink)" : "" }, g1);
        lbl.textContent = b.title.length > chars ? b.title.slice(0, Math.max(1, chars - 1)) + "…" : b.title;
        lbl.style.pointerEvents = "none";
      }
      hover(r, () => `<div class="h">${esc(b.title)}</div><div class="m">${clock(b.start_ts)} – ${clock(b.end_ts)} · ${esc(b.category)}</div>
        ${b.scored && b.elapsed ? `<div class="m">${fmt(b.on)} on plan of ${fmt(b.elapsed)}${b.pct != null ? ` (${b.pct}%)` : ""}</div>` : ""}
        ${b.off ? `<div class="m">${fmt(b.off)} entertainment or social</div>` : ""}`);
    });
    st.timeline.forEach(s => {
      if (s.t1 < lo || s.t0 > hi) return;
      const sx = x(Math.max(lo, s.t0)), sw = Math.max(1.5, x(Math.min(hi, s.t1)) - sx);
      el("rect", { x: sx, y: laneH + gap, width: sw, height: laneH, fill: col(s.cat) }, g2);
      const hw = Math.max(sw, 8);
      const hit = el("rect", { x: sx - (hw - sw) / 2, y: laneH + gap, width: hw, height: laneH, fill: "transparent" }, g2);
      hover(hit, () => `<div class="h">${clock(s.t0)} – ${clock(s.t1)} · ${fmt(s.t1 - s.t0)}</div><div class="m">${esc(s.cat)}</div>
        ${s.top.map(a => `<div class="m">${esc(a.name)} · ${fmt(a.secs)}</div>`).join("")}`);
    });
    if (d.date === d.today && t >= lo && t <= hi){
      el("line", { x1: x(t), x2: x(t), y1: -2, y2: laneH * 2 + gap + 2, stroke: "var(--ink)", "stroke-width": 1.5 }, svg);
    }
    const used = [...new Set([...blocks.map(b => b.category), ...st.timeline.map(s => s.cat)])];
    root.querySelector("#laneLegend").innerHTML = used.map(c => `<span><i class="sw" style="background:${col(c)}"></i>${esc(c)}</span>`).join("");
  }

  /* ---------- blocks: live view ---------- */
  function repeatTag(b){
    const it = b.item && S.data.items[b.item];
    return it ? `<span class="rtag">↻ ${esc(C.describeRepeat(it.repeat))}</span>` : "";
  }

  function blocksView(d){
    const p = d.plan, st = d.stats, byId = Object.fromEntries(((st && st.blocks) || []).map(b => [b.id, b]));
    const editable = d.date >= d.today;
    const head = `<div class="card-h"><h2>Blocks</h2><span class="hint">Bar: on plan · <span style="color:var(--up)">distraction</span> · other</span></div>`;
    const foot = editable ? `<div class="lockbar"><button class="ghost" data-act="edit">Edit plan</button>
      <span class="small muted">${p.confirmed ? "Changing a locked-in plan is counted." : ""}</span></div>` : "";
    if (!p.blocks.length) return head + `<div class="empty-mini">No time blocks in this plan.</div>` + foot;
    const t = now();
    const rows = p.blocks.map(b => {
      const s = byId[b.id];
      const planned = s ? s.planned : C.durMin(b.start, b.end) * 60;
      const scored = b.category !== "Away";
      let status = "", pct = "–";
      if (s){
        if (s.state === "upcoming") status = d.date === d.today ? `Starts in ${fmt(s.start_ts - t)}` : "Upcoming";
        else if (s.state === "active") status = `In progress · ${fmt(s.end_ts - t)} left`;
        else status = scored ? `${fmt(s.on)} of ${fmt(planned)} on plan` : "Done";
        if (scored && s.pct != null) pct = `${s.pct}%`;
      }
      const cis = (p.checkins || []).filter(c => c.block === b.id);
      const dots = cis.length ? `<span class="dots" title="Check-ins">${cis.map(c =>
        `<i class="${c.verdict === "on" || c.answer === "yes" ? "on" : c.verdict === "off" ? "off" : "away"}"></i>`).join("")}</span>` : "";
      const bar = s && s.elapsed ? `<div class="bbar">
          <i style="width:${s.on / planned * 100}%;background:${col(b.category)}"></i>
          <i class="off" style="width:${s.off / planned * 100}%"></i>
          <i class="oth" style="width:${s.other / planned * 100}%"></i></div>` : `<div class="bbar"></div>`;
      const extra = [];
      if (!scored) extra.push(s && s.off + s.other > 300 ? `Away block · ${fmt(s.off + s.other)} on the laptop anyway` : "Away from the laptop, not scored");
      else if (s && s.top.length) extra.push("Also: " + s.top.map(x => `${esc(x.name)} ${fmt(x.secs)}`).join(", "));
      if (s && s.credit) extra.push(`incl. ${fmt(s.credit)} off the laptop`);
      return `<div class="brow state-${s ? s.state : "upcoming"}">
        <div class="btime">${C.hmLabel(b.start)}<br><span class="muted">${C.hmLabel(b.end)}</span></div>
        <div>
          <div class="btitle"><span>${esc(b.title)}</span><span class="chipcat"><i style="background:${col(b.category)}"></i>${esc(b.category)}</span>${repeatTag(b)}</div>
          ${bar}
          <div class="bmeta"><span>${status}</span>${dots}${extra.map(x => `<span>${x}</span>`).join("")}</div>
        </div>
        <div class="bpct">${pct}</div>
      </div>`;
    }).join("");
    return head + rows + foot;
  }

  /* ---------- blocks: editor ---------- */
  function editor(p){
    const d = S.data;
    const goals = g => `<option value="">None</option>` + d.goals.map(x => `<option value="${esc(x.id)}"${x.id === g ? " selected" : ""}>${esc(x.title)}</option>`).join("");
    const rows = p.blocks.map((b, i) => {
      const it = b.item && d.items[b.item];
      return `<div class="erow" data-i="${i}">
        <input type="time" class="inp t" data-f="start" value="${b.start}" aria-label="Start time">
        <span class="muted">–</span>
        <input type="time" class="inp t" data-f="end" value="${b.end}" aria-label="End time">
        <input class="inp ttl" data-f="title" value="${esc(b.title)}" placeholder="What will you do?" aria-label="Block name" maxlength="80">
        <select class="inp cat" data-f="category" aria-label="Kind of block">${d.categories.map(c => `<option${c === b.category ? " selected" : ""}>${c}</option>`).join("")}</select>
        <button class="icon-btn" data-act="more" data-i="${i}" title="Matching and goal" aria-expanded="${S.more.has(b.id)}">⋯</button>
        <button class="icon-btn" data-act="del" data-i="${i}" aria-label="Remove ${esc(b.title || "block")}">×</button>
        ${it ? `<span class="rtag">↻ From your routine (${esc(C.describeRepeat(it.repeat))}). Removing it skips it today only.</span>` : ""}
        ${S.more.has(b.id) ? `<div class="more">
          <label>Also counts as on plan when you use these (comma separated)
            <input class="inp" data-f="match" value="${esc((b.match || []).join(", "))}" placeholder="e.g. arxiv, acrobat, leetcode"></label>
          <label>Works toward goal<select class="inp" data-f="goal">${goals(b.goal)}</select></label></div>` : ""}
      </div>`;
    }).join("");
    const isToday = d.date === d.today;
    return `<div class="card-h"><h2>Blocks</h2><span class="hint">Times use your day, which starts at ${C.hmLabel(d.settings.day_starts_at)}.</span></div>
      ${rows || `<div class="empty-mini">Nothing planned yet. Add your first block below, or set up repeating blocks in Routine.</div>`}
      <div class="quick" aria-label="Add a block">${QUICK.map(([n, c, m], i) => `<button data-act="quick" data-q="${i}">+ ${n}</button>`).join("")}
        <button data-act="quick" data-q="-1">+ Custom block</button></div>
      <p class="small muted" style="margin:12px 0 0;max-width:72ch">How blocks are checked: a <b>Study</b> block counts time in study apps and sites, <b>Coding</b> counts
        coding, <b>Focus</b> counts any coding, study, AI or productivity work. <b>Away</b> blocks (class, gym, meals) aren't scored.
        Use ⋯ to add apps or sites that should also count.</p>
      <div class="lockbar">
        ${p.confirmed
          ? `<button class="primary" data-act="savechg">Save changes</button><button class="ghost" data-act="cancel">Cancel</button>
             <span class="small muted">This plan was locked in at ${clock(p.confirmed)}${p.changes ? ` and changed ${p.changes}×` : ""}. Saving counts as a change.</span>`
          : `<button class="primary" data-act="lock">${isToday ? "Lock in my day" : `Lock in ${fromIso(d.date).toLocaleDateString([], { weekday: "long" })}`}</button>
             <button class="ghost" data-act="save">Save draft</button>`}
        ${S.err ? `<span class="error-msg" role="alert">${esc(S.err)}</span>` : S.msg ? `<span class="ok-msg" role="status">${esc(S.msg)}</span>` : ""}
      </div>`;
  }

  function markOverlaps(){
    const bl = S.draft.blocks, ds = C.hmToMin(S.data.settings.day_starts_at);
    const span = b => { const s = (C.hmToMin(b.start) - ds + 1440) % 1440; return [s, s + C.durMin(b.start, b.end)]; };
    root.querySelectorAll(".erow").forEach(row => {
      const i = +row.dataset.i, [a, z] = span(bl[i]);
      const hit = bl.some((o, j) => j !== i && (() => { const [b, y] = span(o); return a < y && b < z; })());
      row.classList.toggle("overlap", hit);
      let w = row.querySelector(".warn-txt");
      if (hit && !w){ w = document.createElement("span"); w.className = "warn-txt"; w.textContent = "Overlaps another block."; row.appendChild(w); }
      if (!hit && w) w.remove();
    });
  }

  function addBlock(q){
    const d = S.data, bl = S.draft.blocks, ds = C.hmToMin(d.settings.day_starts_at);
    const [name, cat, mins] = q >= 0 ? QUICK[q] : ["", "Focus", 60];
    let start;
    if (bl.length){
      const last = bl.reduce((m, b) => { const e = (C.hmToMin(b.start) - ds + 1440) % 1440 + C.durMin(b.start, b.end); return Math.max(m, e); }, 0);
      start = (last + ds) % 1440;
    } else if (d.date === d.today){
      const n = new Date(); start = Math.ceil((n.getHours() * 60 + n.getMinutes() + 5) / 15) * 15;
    } else start = 9 * 60;
    bl.push({ id: "b-" + Math.random().toString(36).slice(2, 10), title: name, category: cat,
              start: C.minToHm(start), end: C.minToHm(start + mins), item: null, goal: null, match: [] });
    S.dirty = true;
    render();
    const rows = root.querySelectorAll(".erow .ttl");
    const inp = rows[rows.length - 1];
    if (inp){ inp.focus(); if (!name) inp.select(); }
  }

  async function savePlan(confirm){
    const p = S.draft;
    for (const b of p.blocks){ b.title = (b.title || "").trim(); }
    const r = await post("/api/plan", { date: S.data.date, blocks: p.blocks, priorities: p.priorities,
      habits: p.habits.map(h => ({ id: h.id, done: h.done })), skipped_items: p.skipped_items, confirm });
    if (!r || r.error){ S.err = (r && r.error) || "Couldn't save. Is Pulse running?"; S.msg = ""; render(); return; }
    S.err = "";
    S.data = r;
    S.dirty = false;
    if (confirm){
      S.edit = false; S.draft = null;
      S.msg = "";
    } else {
      S.draft = clone(r.plan); S.msg = "Draft saved.";
    }
    render();
    window.PulseApp && window.PulseApp.refresh();
  }

  /* ---------- side cards ---------- */
  function priorities(p){
    const nums = ["1", "2", "3"];
    if (S.edit){
      return `<section class="card"><div class="card-h"><h2>Top 3 for today</h2><span class="hint">If nothing else, these get done.</span></div>
        ${p.priorities.map((x, i) => `<div class="prio-inp"><b>${nums[i]}</b>
          <input class="inp" data-pi="${i}" value="${esc(x.text)}" placeholder="${["The most important thing", "Second", "Third"][i]}" maxlength="140" aria-label="Priority ${i + 1}"></div>`).join("")}
      </section>`;
    }
    const list = p.priorities.map((x, i) => ({ ...x, i })).filter(x => x.text);
    return `<section class="card"><div class="card-h"><h2>Top 3 for today</h2><span class="hint">${list.filter(x => x.done).length}/${list.length} done</span></div>
      ${list.length ? list.map(x => `<label class="check${x.done ? " done" : ""}"><input type="checkbox" data-prio="${x.i}"${x.done ? " checked" : ""}><span>${esc(x.text)}</span></label>`).join("")
        : `<div class="empty-mini">No priorities set for this day.</div>`}
    </section>`;
  }

  function habits(p){
    const hs = p.habits || [];
    return `<section class="card"><div class="card-h"><h2>Daily habits</h2><span class="hint">${hs.length ? `${hs.filter(h => h.done).length}/${hs.length} done` : ""}</span></div>
      ${hs.length ? hs.map(h => `<label class="check${h.done ? " done" : ""}"><input type="checkbox" data-habit="${esc(h.id)}"${h.done ? " checked" : ""}><span>${esc(h.title)}</span></label>`).join("")
        : `<div class="empty-mini">No habits yet. In <a href="#routine">Routine</a>, add something with no fixed time, like "Drink 3 L water" or "Read 10 pages".</div>`}
    </section>`;
  }

  function deadlines(d){
    const list = d.deadlines || [];
    return `<section class="card"><div class="card-h"><h2>Coming up</h2><a class="hint" href="#routine">Manage deadlines</a></div>
      ${list.length ? list.slice(0, 6).map(x => `<div class="dl"><div><b>${esc(x.title)}</b> <span class="muted small">${esc(x.kind)}</span></div>
        <span class="when${x.days_left <= 2 ? " soon" : ""}">${C.daysLeftText(x.days_left)}</span></div>`).join("")
        : `<div class="empty-mini">No exams or assignments in the next 3 weeks. Add them in <a href="#routine">Routine</a> to see countdowns here.</div>`}
    </section>`;
  }

  function checkins(p){
    const ans = { back: "You said: back to plan", change: "You changed the plan", yes: "You were on plan off the laptop", no: "You said you weren't on plan" };
    const pill = { on: ["good", "✓", "On plan"], off: ["bad", "!", "Off plan"], away: ["warn", "?", "No laptop activity"], meeting: ["neutral", "–", "In a meeting or test"] };
    const list = [...(p.checkins || [])].reverse();
    return `<section class="card"><div class="card-h"><h2>Check-ins</h2><span class="hint">Every ${S.data.settings.checkin_minutes} min inside a block</span></div>
      ${list.length ? list.slice(0, 12).map(c => {
        const [cls, ic, lbl] = pill[c.verdict] || pill.on;
        const detail = c.verdict === "meeting" ? "" : `${fmt(c.on)} on plan${c.top && c.top.length ? " · " + c.top.map(x => `${esc(x.name)} ${fmt(x.secs)}`).join(", ") : ""}`;
        return `<div class="ci"><span class="tm">${clock(c.t)}</span><div><div><span class="pill ${cls}"><b>${ic}</b>${lbl}</span> ${esc(c.title || "")}</div>
          <div class="small muted">${detail}${c.answer ? ` · ${ans[c.answer] || ""}` : (c.verdict === "off" || c.verdict === "away") ? " · No answer" : ""}</div></div></div>`;
      }).join("") : `<div class="empty-mini">Pulse checks in every ${S.data.settings.checkin_minutes} minutes during each block. The first one shows up here.</div>`}
    </section>`;
  }

  /* ---------- evening review ---------- */
  function atTs(dateIso, hm){
    const ds = C.hmToMin(S.data.settings.day_starts_at), m = C.hmToMin(hm), d = fromIso(dateIso);
    if (m < ds) d.setDate(d.getDate() + 1);
    d.setHours(Math.floor(m / 60), m % 60, 0, 0);
    return d / 1000;
  }
  function reviewDue(d){
    const ends = ((d.stats && d.stats.blocks) || []).map(b => b.end_ts + 600);
    return Math.max(atTs(d.date, d.settings.review_after), ...ends);
  }
  // Past days always show the review; today it opens at review time (or when you choose to write it).
  const reviewOpen = d => d.date < d.today || d.plan.review || S.forceReview || now() >= reviewDue(d);
  function reviewLater(d){
    return `<section class="card" id="review" style="margin-top:16px"><div class="card-h"><h2>Evening review</h2></div>
      <div class="empty-mini">Opens at ${clock(reviewDue(d))}, after your day's blocks. Pulse will remind you.
        <button class="linkish" data-act="rev-now">Write it now</button></div></section>`;
  }
  function review(p){
    const r = p.review, d = S.data;
    const tomorrow = addDays(d.date, 1);
    if (r && !S.reviewEdit){
      const show = (k, label) => r[k] ? `<div><div class="k">${label}</div><p>${esc(r[k])}</p></div>` : "";
      return `<section class="card" id="review" style="margin-top:16px">
        <div class="card-h"><h2>Evening review</h2><span class="hint">Written at ${clock(r.done_at)}</span></div>
        <div class="btn-row" style="margin-bottom:12px">
          ${r.rating ? `<span class="pill neutral">Day: ${RATE[r.rating - 1]} (${r.rating}/5)</span>` : ""}
          ${r.energy ? `<span class="pill neutral">Energy: ${r.energy}/5</span>` : ""}</div>
        <div class="rev-show">${show("wins", "What went well")}${show("misses", "What didn't")}${show("lesson", "Lesson")}${show("tomorrow", "Tomorrow's focus")}</div>
        <div class="lockbar"><button class="ghost" data-act="rev-edit">Edit review</button>
          ${d.date === d.today ? `<button class="primary" data-act="goto" data-date="${tomorrow}">Plan tomorrow →</button>` : ""}</div>
      </section>`;
    }
    const v = S.rev || (S.rev = { rating: r?.rating || 0, energy: r?.energy || 0, wins: r?.wins || "", misses: r?.misses || "", lesson: r?.lesson || "", tomorrow: r?.tomorrow || "" });
    const rates = (k, labels) => `<div class="rates" role="group">${[1, 2, 3, 4, 5].map(n =>
      `<button type="button" data-rate="${k}" data-n="${n}" aria-pressed="${v[k] === n}">${labels ? labels[n - 1] : n}</button>`).join("")}</div>`;
    const ta = (k, label, ph) => `<label>${label}<textarea class="inp" data-rev="${k}" placeholder="${ph}" maxlength="1500">${esc(v[k])}</textarea></label>`;
    return `<section class="card" id="review" style="margin-top:16px">
      <div class="card-h"><h2>Evening review</h2><span class="hint">Two minutes. Be honest; only you read this.</span></div>
      <div class="review-grid">
        <div class="field-l">How was the day?${rates("rating", RATE)}</div>
        <div class="field-l">Energy${rates("energy")}</div>
        ${ta("wins", "What went well", "Finished the DSA set before lunch…")}
        ${ta("misses", "What didn't", "Lost an hour to YouTube after lunch…")}
        ${ta("lesson", "One lesson", "Phone in the other room during study blocks.")}
        ${ta("tomorrow", "Tomorrow's focus", "Two research papers and the OS assignment.")}
      </div>
      <div class="lockbar"><button class="primary" data-act="rev-save">Save review</button>
        ${S.reviewEdit ? `<button class="ghost" data-act="rev-cancel">Cancel</button>` : ""}
        ${S.err ? `<span class="error-msg">${esc(S.err)}</span>` : ""}</div>
    </section>`;
  }

  /* ---------- events ---------- */
  function go(date){
    if (S.dirty){ S.err = "You have unsaved changes. Save them or press Cancel first."; render(); return; }
    S.err = S.msg = "";
    S.rev = null;
    S.forceReview = false;
    load(date);
  }

  root.addEventListener("click", async e => {
    const a = e.target.closest("[data-act]");
    const rate = e.target.closest("[data-rate]");
    if (rate){
      S.rev[rate.dataset.rate] = +rate.dataset.n;
      rate.parentElement.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", b === rate));
      return;
    }
    if (!a) return;
    const act = a.dataset.act, d = S.data;
    if (act === "prev") go(addDays(d.date, -1));
    else if (act === "next") go(addDays(d.date, 1));
    else if (act === "today") go(d.today);
    else if (act === "goto") go(a.dataset.date);
    else if (act === "edit"){ S.edit = true; S.draft = clone(d.plan); S.msg = S.err = ""; render(); }
    else if (act === "cancel"){ S.edit = !d.plan.confirmed; S.draft = S.edit ? clone(d.plan) : null; S.dirty = false; S.err = ""; render(); }
    else if (act === "lock" || act === "savechg") savePlan(true);
    else if (act === "save") savePlan(false);
    else if (act === "quick") addBlock(+a.dataset.q);
    else if (act === "del"){
      const i = +a.dataset.i, b = S.draft.blocks[i];
      if (b.item && !S.draft.skipped_items.includes(b.item)) S.draft.skipped_items.push(b.item);
      S.draft.blocks.splice(i, 1);
      S.dirty = true;
      render();
    } else if (act === "more"){
      const b = S.draft.blocks[+a.dataset.i];
      S.more.has(b.id) ? S.more.delete(b.id) : S.more.add(b.id);
      render();
    } else if (act === "rev-edit"){ S.reviewEdit = true; S.rev = null; render(); }
    else if (act === "rev-now"){ S.forceReview = true; render(); }
    else if (act === "rev-cancel"){ S.reviewEdit = false; S.rev = null; render(); }
    else if (act === "rev-save"){
      const r = await post("/api/plan/review", { date: d.date, review: S.rev });
      if (!r || r.error){ S.err = (r && r.error) || "Couldn't save the review."; render(); return; }
      S.err = ""; S.data = r; S.reviewEdit = false; S.rev = null; render();
    }
  });

  root.addEventListener("input", e => {
    const t = e.target;
    if (t.dataset.f && S.edit){
      const b = S.draft.blocks[+t.closest(".erow").dataset.i];
      if (t.dataset.f === "match") b.match = t.value.split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
      else b[t.dataset.f] = t.dataset.f === "goal" ? (t.value || null) : t.value;
      S.dirty = true;
      if (t.dataset.f === "start" || t.dataset.f === "end") markOverlaps();
    } else if (t.dataset.pi !== undefined && S.edit){
      S.draft.priorities[+t.dataset.pi].text = t.value;
      S.dirty = true;
    } else if (t.dataset.rev){
      S.rev[t.dataset.rev] = t.value;
    }
  });

  root.addEventListener("change", async e => {
    const t = e.target, d = S.data;
    if (t.dataset.f === "category" || t.dataset.f === "goal"){
      const b = S.draft.blocks[+t.closest(".erow").dataset.i];
      b[t.dataset.f] = t.value || null;
      S.dirty = true;
      return;
    }
    if (t.dataset.habit !== undefined || t.dataset.prio !== undefined){
      const body = t.dataset.habit !== undefined
        ? { date: d.date, kind: "habit", id: t.dataset.habit, done: t.checked }
        : { date: d.date, kind: "priority", index: +t.dataset.prio, done: t.checked };
      t.closest(".check").classList.toggle("done", t.checked);
      if (S.edit && body.kind === "habit"){
        const h = S.draft.habits.find(x => x.id === body.id); if (h) h.done = t.checked;
      }
      const r = await post("/api/plan/check", body);
      if (r && !r.error && !S.edit){ S.data = r; render(); }
    }
  });

  addEventListener("resize", () => { if (!root.hidden && root.querySelector("#laneChart")) drawLanes(); });
  setInterval(() => {
    const busy = S.edit || S.dirty || S.reviewEdit || (root.contains(document.activeElement) && document.activeElement.matches("textarea,input"));
    if (!root.hidden && !document.hidden && S.data && S.data.date === S.data.today && !busy) load(S.data.date);
  }, 60000);

  window.PulsePages.plan = {
    show(hash){
      if (hash === "review") S.scrollReview = true;
      const want = S.want;
      S.want = null;
      if (want && !S.dirty) return load(want);
      if (S.data && (S.dirty || S.edit && S.data.plan.confirmed)) render();     // keep unsaved edits
      else if (!S.data || Date.now() - S.loadedAt > 30000) load(S.data ? S.data.date : null);
      else render();
    },
    open(date){
      if (location.hash === "#plan") go(date);
      else { S.want = date; location.hash = "#plan"; }
    },
  };
})();
