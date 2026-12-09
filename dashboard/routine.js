/* Routine page: things that repeat, a month calendar, deadlines and coach settings. */
(() => {
  const P = window.Pulse, C = window.PulseCommon;
  const { esc, post, col, toIso, fromIso } = P;
  const root = document.getElementById("page-routine");
  const REPEATS = [
    ["daily", "Every day"], ["weekdays", "Weekdays (Mon–Fri)"], ["weekends", "Weekends (Sat–Sun)"],
    ["weekly", "Certain days of the week"], ["every_n_days", "Every few days (e.g. alternate days)"],
    ["every_n_weeks", "Every few weeks (e.g. every other Sunday)"], ["monthly_date", "Monthly, on a date"],
    ["monthly_weekday", "Monthly, on a weekday (e.g. first Sunday)"], ["once", "Just once"]];
  const S = { data: null, cal: null, month: null, form: null, err: "", confirmDel: null, dl: { title: "", date: "", kind: "Exam" },
              dlErr: "", setMsg: "", loadedAt: 0 };

  async function load(){
    try {
      const r = await fetch("/api/routine");
      S.data = await r.json();
      S.loadedAt = Date.now();
      if (!S.month) S.month = S.data.today.slice(0, 7);
      render();
      loadCal();
    } catch {
      root.innerHTML = `<div class="offline"><b>Pulse isn't answering.</b> Start it by double-clicking <code>Start Pulse.bat</code>, then reopen this page.</div>`;
    }
  }
  async function loadCal(){
    try {
      const r = await fetch(`/api/calendar?month=${S.month}`);
      S.cal = await r.json();
      const box = root.querySelector("#cal");
      if (box) box.innerHTML = calendar();
    } catch {}
  }

  /* ---------- page ---------- */
  function render(){
    const d = S.data;
    root.innerHTML = `
      <div class="page-h">
        <div><div class="eyebrow">Routine</div><h1>What repeats in your week</h1>
          <div class="sub">Everything here drops into each day's plan by itself. To change just one day, edit it on the Plan page.</div></div>
        <div class="actions"><button class="primary" data-act="new">+ Add to routine</button></div>
      </div>
      ${S.form ? formPanel() : ""}
      <section class="card">${list()}</section>
      <section class="card" style="margin-top:16px">
        <div class="cal-h"><button class="icon-btn" data-act="mprev" aria-label="Previous month">‹</button>
          <h3>${fromIso(S.month + "-01").toLocaleDateString([], { month: "long", year: "numeric" })}</h3>
          <button class="icon-btn" data-act="mnext" aria-label="Next month">›</button>
          <button class="ghost" data-act="mtoday">This month</button>
          <span class="hint" style="margin-left:auto">Past days show your plan score. Click a day to open it.</span></div>
        <div class="cal-wrap" id="cal">${S.cal && S.cal.month === S.month ? calendar() : `<div class="empty-mini">Loading the calendar…</div>`}</div>
      </section>
      <div class="two-col">
        <section class="card">${deadlinesCard()}</section>
        <section class="card">${settingsCard(d.settings)}</section>
      </div>`;
    if (S.form) updatePreview();
  }

  function list(){
    const d = S.data;
    const goalName = id => (d.goals.find(g => g.id === id) || {}).title;
    const ds = C.hmToMin(d.settings.day_starts_at);
    const key = it => it.start ? (C.hmToMin(it.start) - ds + 1440) % 1440 : 9999;
    const blocks = d.items.filter(i => i.start).sort((a, b) => key(a) - key(b));
    const habits = d.items.filter(i => !i.start).sort((a, b) => a.title.localeCompare(b.title));
    const row = it => {
      const next = C.nextDates(it, d.today, 1)[0];
      const bits = [`<span class="chipcat"><i style="background:${col(it.category)}"></i>${esc(it.category)}</span>`,
        `<span>${esc(C.describeRepeat(it.repeat))}</span>`,
        next ? `<span>Next: ${next === d.today ? "today" : C.shortDate(next)}</span>` : `<span>No more dates</span>`];
      if (it.goal && goalName(it.goal)) bits.push(`<span>Goal: ${esc(goalName(it.goal))}</span>`);
      if (it.match && it.match.length) bits.push(`<span>Counts: ${esc(it.match.join(", "))}</span>`);
      if (it.until) bits.push(`<span>Until ${C.shortDate(it.until)}</span>`);
      return `<div class="irow">
        <div class="when">${it.start ? `${C.hmLabel(it.start)} – ${C.hmLabel(it.end)}` : "Any time"}</div>
        <div class="what"><div class="t">${esc(it.title)}</div><div class="s">${bits.join("")}</div>${it.note ? `<div class="small muted">${esc(it.note)}</div>` : ""}</div>
        <div class="btn-row">${S.confirmDel === it.id
          ? `<span class="small">Delete for good?</span><button class="linkish danger" data-act="del-yes" data-id="${it.id}">Delete</button><button class="linkish" data-act="del-no">Keep</button>`
          : `<button class="linkish" data-act="edit" data-id="${it.id}">Edit</button><button class="linkish danger" data-act="del" data-id="${it.id}">Delete</button>`}</div>
      </div>`;
    };
    if (!d.items.length){
      return `<div class="card-h"><h2>Your routine</h2></div>
        <div class="empty-mini" style="max-width:70ch">Nothing repeats yet. Start with the things you do no matter what: daily DSA practice,
        your class timetable as Away blocks, or reading a research paper every Sunday 2–5 PM. Things with no fixed time, like
        "Drink 3 L water", become daily habits to tick off.</div>
        <div class="btn-row" style="margin-top:12px"><button class="ghost" data-act="example">Add "Research paper reading, Sundays 2–5 PM"</button></div>`;
    }
    return `<div class="card-h"><h2>Your routine</h2><span class="hint">${d.items.length} item${d.items.length === 1 ? "" : "s"}</span></div>
      ${blocks.length ? `<div class="group-h">Time blocks</div>${blocks.map(row).join("")}` : ""}
      ${habits.length ? `<div class="group-h">Habits (no fixed time)</div>${habits.map(row).join("")}` : ""}`;
  }

  /* ---------- add / edit form ---------- */
  function blankForm(){
    return { id: null, title: "", category: "Study", start: "09:00", end: "10:00", habit: false,
             repeat: { type: "daily", days: [], n: 2, day: 1, nth: 1, weekday: 6, date: S.data.today },
             from: S.data.today, until: "", goal: "", match: "", note: "" };
  }
  function formFrom(it){
    return { id: it.id, title: it.title, category: it.category, start: it.start || "09:00", end: it.end || "10:00", habit: !it.start,
             repeat: { type: "daily", days: [], n: 2, day: 1, nth: 1, weekday: 6, date: S.data.today, ...it.repeat },
             from: it.from || S.data.today, until: it.until || "", goal: it.goal || "", match: (it.match || []).join(", "), note: it.note || "" };
  }
  function formItem(){
    const f = S.form, r = f.repeat;
    const rep = { type: r.type };
    if (r.type === "weekly" || r.type === "every_n_weeks") rep.days = r.days;
    if (r.type === "every_n_days" || r.type === "every_n_weeks") rep.n = +r.n || 2;
    if (r.type === "monthly_date") rep.day = +r.day || 1;
    if (r.type === "monthly_weekday"){ rep.nth = +r.nth; rep.weekday = +r.weekday; }
    if (r.type === "once") rep.date = r.date;
    return { id: f.id, title: f.title.trim(), category: f.category, start: f.habit ? "" : f.start, end: f.habit ? "" : f.end,
             repeat: rep, from: f.from, until: f.until || null, goal: f.goal || null,
             match: f.match.split(",").map(x => x.trim().toLowerCase()).filter(Boolean), note: f.note };
  }

  function formPanel(){
    const f = S.form, r = f.repeat, d = S.data;
    const opt = (v, cur, label) => `<option value="${esc(String(v))}"${String(v) === String(cur) ? " selected" : ""}>${esc(label)}</option>`;
    const wds = `<div class="wds" role="group" aria-label="Days of the week">${C.WD.map((w, i) =>
      `<button type="button" data-wd="${i}" aria-pressed="${r.days.includes(i)}">${w}</button>`).join("")}</div>`;
    let extra = "";
    if (r.type === "weekly") extra = `<label class="full">On these days${wds}</label>`;
    if (r.type === "every_n_days") extra = `<label>Repeat every<span class="inline"><input class="inp" type="number" min="1" max="365" data-rf="n" value="${r.n}" style="width:80px"> days</span></label>`;
    if (r.type === "every_n_weeks") extra = `<label>Repeat every<span class="inline"><input class="inp" type="number" min="1" max="52" data-rf="n" value="${r.n}" style="width:80px"> weeks</span></label><label class="full">On these days${wds}</label>`;
    if (r.type === "monthly_date") extra = `<label>On day of the month<input class="inp" type="number" min="1" max="31" data-rf="day" value="${r.day}"></label>`;
    if (r.type === "monthly_weekday") extra = `<label>Which one<span class="inline">
        <select class="inp" data-rf="nth">${[[1, "First"], [2, "Second"], [3, "Third"], [4, "Fourth"], [-1, "Last"]].map(([v, l]) => opt(v, r.nth, l)).join("")}</select>
        <select class="inp" data-rf="weekday">${C.WD_LONG.map((w, i) => opt(i, r.weekday, w)).join("")}</select> of the month</span></label>`;
    if (r.type === "once") extra = `<label>On<input class="inp" type="date" data-rf="date" value="${r.date}"></label>`;
    return `<section class="form-panel" aria-label="${f.id ? "Edit routine item" : "Add to routine"}">
      <div class="card-h"><h2>${f.id ? "Edit routine item" : "Add to your routine"}</h2></div>
      <div class="fgrid">
        <label>Name<input class="inp" data-ff="title" value="${esc(f.title)}" placeholder="Research paper reading" maxlength="80"></label>
        <label>Kind<select class="inp" data-ff="category">${d.categories.map(c => opt(c, f.category, c)).join("")}</select></label>
        <label class="full"><span class="inline"><input type="checkbox" data-ff="habit"${f.habit ? " checked" : ""}> No fixed time: a daily habit to tick off</span></label>
        ${f.habit ? "" : `<label>Starts<input class="inp" type="time" data-ff="start" value="${f.start}"></label>
          <label>Ends<input class="inp" type="time" data-ff="end" value="${f.end}"></label>`}
        <label>Repeats<select class="inp" data-rf="type">${REPEATS.map(([v, l]) => opt(v, r.type, l)).join("")}</select></label>
        ${extra}
        <label>Starting from<input class="inp" type="date" data-ff="from" value="${f.from}"></label>
        <label>Until (optional)<input class="inp" type="date" data-ff="until" value="${f.until}"></label>
        <label>Works toward goal<select class="inp" data-ff="goal">${opt("", f.goal, d.goals.length ? "None" : "None (add goals on the Me page)")}${d.goals.map(g => opt(g.id, f.goal, g.title)).join("")}</select></label>
        ${f.habit ? "" : `<label>Also counts as on plan when you use<input class="inp" data-ff="match" value="${esc(f.match)}" placeholder="arxiv, scholar, acrobat"></label>`}
        <label class="full">Note (optional)<input class="inp" data-ff="note" value="${esc(f.note)}" placeholder="One paper from the reading list, take notes in Notion" maxlength="300"></label>
        <div class="full preview" id="preview"></div>
      </div>
      <div class="lockbar"><button class="primary" data-act="fsave">${f.id ? "Save changes" : "Add to routine"}</button>
        <button class="ghost" data-act="fcancel">Cancel</button>${S.err ? `<span class="error-msg" role="alert">${esc(S.err)}</span>` : ""}</div>
    </section>`;
  }

  function updatePreview(){
    const box = root.querySelector("#preview");
    if (!box) return;
    const it = formItem();
    const next = C.nextDates(it, it.from > S.data.today ? it.from : S.data.today, 5);
    const when = it.start ? `${C.hmLabel(it.start)} – ${C.hmLabel(it.end)}` : "any time";
    box.textContent = next.length
      ? `${C.describeRepeat(it.repeat)}, ${when}. Next: ${next.map(C.shortDate).join(" · ")}`
      : "This doesn't fall on any upcoming day. Check the days and dates.";
  }

  /* ---------- calendar ---------- */
  function calendar(){
    const cal = S.cal;
    if (!cal) return "";
    const first = fromIso(cal.days[0].date), pad = C.weekdayOf(first);
    const cells = [];
    for (let i = 0; i < pad; i++) cells.push(`<div class="cell pad" aria-hidden="true"></div>`);
    cal.days.forEach(day => {
      const n = fromIso(day.date).getDate(), past = day.date < cal.today, today = day.date === cal.today;
      let sc = "";
      if (day.score != null) sc = `<span class="sc ${day.score >= cal.target ? "good" : "bad"}">${day.score}%</span>`;
      else if (past) sc = `<span class="sc none">${day.planned ? "–" : "not planned"}</span>`;
      const ev = day.entries.slice(0, 3).map(x => `<div class="ev"><i style="background:${col(x.category)}"></i>${x.start ? C.hmLabel(x.start) + " " : ""}${esc(x.title)}</div>`).join("");
      const more = day.entries.length > 3 ? `<div class="more">+${day.entries.length - 3} more</div>` : "";
      const flags = day.deadlines.map(x => `<div class="flag" title="${esc(x.kind)}">⚑ ${esc(x.title)}</div>`).join("");
      cells.push(`<button class="cell${past ? " past" : ""}${today ? " today" : ""}" data-day="${day.date}" aria-label="${C.shortDate(day.date)}: ${day.entries.length} planned">
        <span class="dn"><span>${n}</span>${sc}</span>${flags}${ev}${more}</button>`);
    });
    return `<div class="cal">${C.WD.map(w => `<div class="dow">${w}</div>`).join("")}${cells.join("")}</div>`;
  }

  /* ---------- deadlines ---------- */
  function deadlinesCard(){
    const d = S.data, today = fromIso(d.today);
    const items = d.deadlines.map(x => ({ ...x, left: C.daysBetween(today, fromIso(x.date)) }));
    const open = items.filter(x => !x.done).sort((a, b) => a.left - b.left);
    const done = items.filter(x => x.done).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 4);
    const row = x => `<div class="dl"><label class="inline" style="min-width:0"><input type="checkbox" data-dldone="${x.id}"${x.done ? " checked" : ""} aria-label="Done">
        <span style="${x.done ? "text-decoration:line-through;color:var(--muted)" : ""}"><b>${esc(x.title)}</b> <span class="muted small">${esc(x.kind)} · ${C.shortDate(x.date)}</span></span></label>
        <span class="btn-row"><span class="when${!x.done && x.left <= 2 ? " soon" : ""}">${x.done ? "done" : C.daysLeftText(x.left)}</span>
        <button class="linkish danger" data-act="dldel" data-id="${x.id}" aria-label="Delete ${esc(x.title)}">×</button></span></div>`;
    return `<div class="card-h"><h2>Exams and deadlines</h2><span class="hint">Shown on your plan with a countdown</span></div>
      ${open.length ? open.map(row).join("") : `<div class="empty-mini">Nothing due. Add your next exam or assignment below.</div>`}
      ${done.length ? `<div class="group-h" style="margin-top:12px">Done</div>${done.map(row).join("")}` : ""}
      <div class="btn-row" style="margin-top:12px">
        <input class="inp" data-dl="title" value="${esc(S.dl.title)}" placeholder="OS mid-sem exam" style="flex:1 1 180px" aria-label="Deadline name" maxlength="100">
        <input class="inp" type="date" data-dl="date" value="${S.dl.date}" aria-label="Date">
        <select class="inp" data-dl="kind" aria-label="Type">${d.deadline_kinds.map(k => `<option${k === S.dl.kind ? " selected" : ""}>${k}</option>`).join("")}</select>
        <button class="ghost" data-act="dladd">Add</button></div>
      ${S.dlErr ? `<div class="error-msg" style="margin-top:6px">${esc(S.dlErr)}</div>` : ""}`;
  }

  /* ---------- settings ---------- */
  function settingsCard(s){
    const sw = (k, label, sub) => `<div class="setrow"><div>${label}<div class="s">${sub}</div></div>
      <label class="switch"><input type="checkbox" data-set="${k}"${s[k] ? " checked" : ""} aria-label="${esc(label)}"><span></span></label></div>`;
    const num = (k, label, sub, min, max, unit) => `<div class="setrow"><div>${label}<div class="s">${sub}</div></div>
      <span class="inline"><input class="inp" type="number" min="${min}" max="${max}" data-set="${k}" value="${s[k]}" style="width:76px" aria-label="${esc(label)}"> ${unit}</span></div>`;
    const tm = (k, label, sub) => `<div class="setrow"><div>${label}<div class="s">${sub}</div></div>
      <input class="inp" type="time" data-set="${k}" value="${s[k]}" aria-label="${esc(label)}"></div>`;
    return `<div class="card-h"><h2>Coach settings</h2></div>
      ${sw("enforce_plan", "Make me plan my day", "Opens the Plan page the first time you use the laptop each day and keeps reminding you until the plan is locked in.")}
      ${num("plan_reminder_minutes", "Remind me every", "How often the \"Plan your day\" card comes back.", 2, 60, "min")}
      ${num("max_snoozes", "Snoozes per day", "After these, the only button is \"Plan my day\".", 0, 10, "")}
      ${sw("checkins", "Check in during blocks", "Compares what you did with the plan. Never during meetings or tests.")}
      <div class="setrow"><div>Check in every<div class="s">Inside each planned block.</div></div>
        <select class="inp" data-set="checkin_minutes" aria-label="Check-in interval">${[10, 15, 20, 30, 45, 60].map(m => `<option value="${m}"${+s.checkin_minutes === m ? " selected" : ""}>${m} min</option>`).join("")}</select></div>
      ${tm("day_starts_at", "My day starts at", "Before this, a late night still counts as the day before.")}
      ${tm("review_after", "Evening review after", "Or after your last block, whichever is later.")}
      ${num("on_plan_target", "Followed the plan at", "Days at or above this count toward your streak.", 10, 100, "%")}
      <div class="lockbar"><button class="primary" data-act="setsave">Save settings</button>
        <button class="ghost" data-act="testnote">Send a test notification</button>
        ${S.setMsg ? `<span class="${S.setMsg.startsWith("Couldn't") ? "error-msg" : "ok-msg"}" role="status">${esc(S.setMsg)}</span>` : ""}</div>`;
  }

  /* ---------- events ---------- */
  root.addEventListener("click", async e => {
    const wd = e.target.closest("[data-wd]");
    if (wd && S.form){
      const i = +wd.dataset.wd, days = S.form.repeat.days;
      S.form.repeat.days = days.includes(i) ? days.filter(x => x !== i) : [...days, i].sort();
      wd.setAttribute("aria-pressed", S.form.repeat.days.includes(i));
      updatePreview();
      return;
    }
    const day = e.target.closest("[data-day]");
    if (day){ window.PulsePages.plan.open(day.dataset.day); return; }
    const a = e.target.closest("[data-act]");
    if (!a) return;
    const act = a.dataset.act;
    if (act === "new"){ S.form = blankForm(); S.err = ""; render(); root.querySelector("[data-ff=title]").focus(); }
    else if (act === "example"){
      S.form = { ...blankForm(), title: "Research paper reading", category: "Study", start: "14:00", end: "17:00",
                 repeat: { ...blankForm().repeat, type: "weekly", days: [6] }, match: "arxiv, scholar, acrobat, researchgate" };
      S.err = ""; render();
    }
    else if (act === "edit"){ S.form = formFrom(S.data.items.find(x => x.id === a.dataset.id)); S.err = ""; render(); root.scrollTo?.(0, 0); window.scrollTo({ top: 0, behavior: "smooth" }); }
    else if (act === "fcancel"){ S.form = null; S.err = ""; render(); }
    else if (act === "fsave"){
      const r = await post("/api/routine/item", formItem());
      if (!r || r.error){ S.err = (r && r.error) || "Couldn't save. Is Pulse running?"; render(); return; }
      S.form = null; S.err = "";
      await load();
      window.PulseApp && window.PulseApp.refresh();
    }
    else if (act === "del"){ S.confirmDel = a.dataset.id; render(); }
    else if (act === "del-no"){ S.confirmDel = null; render(); }
    else if (act === "del-yes"){ await post("/api/routine/item/delete", { id: a.dataset.id }); S.confirmDel = null; load(); }
    else if (act === "mprev" || act === "mnext"){
      const [y, m] = S.month.split("-").map(Number), d = new Date(y, m - 1 + (act === "mnext" ? 1 : -1), 1);
      S.month = toIso(d).slice(0, 7); S.cal = null; render(); loadCal();
    }
    else if (act === "mtoday"){ S.month = S.data.today.slice(0, 7); S.cal = null; render(); loadCal(); }
    else if (act === "dladd"){
      const r = await post("/api/routine/deadline", { title: S.dl.title, date: S.dl.date, kind: S.dl.kind });
      if (!r || r.error){ S.dlErr = (r && r.error) || "Couldn't save."; render(); return; }
      S.dl = { title: "", date: "", kind: S.dl.kind }; S.dlErr = "";
      load();
    }
    else if (act === "dldel"){ await post("/api/routine/deadline/delete", { id: a.dataset.id }); load(); }
    else if (act === "setsave"){
      const body = {};
      root.querySelectorAll("[data-set]").forEach(i => { body[i.dataset.set] = i.type === "checkbox" ? i.checked : i.value; });
      const r = await post("/api/routine/settings", body);
      S.setMsg = r && r.ok ? "Saved." : "Couldn't save the settings.";
      if (r && r.ok) S.data.settings = r.settings;
      render();
      setTimeout(() => { S.setMsg = ""; }, 4000);
    }
    else if (act === "testnote"){
      const r = await post("/api/test-notification", {});
      S.setMsg = r && r.ok ? "Sent. If nothing appeared, turn off Do Not Disturb in Windows settings." : "Couldn't show a notification. Restart Pulse.";
      render();
    }
  });

  root.addEventListener("input", e => {
    const t = e.target;
    if (t.dataset.ff && S.form && t.type !== "checkbox"){ S.form[t.dataset.ff] = t.value; updatePreview(); }
    else if (t.dataset.rf && S.form && t.tagName !== "SELECT"){ S.form.repeat[t.dataset.rf] = t.value; updatePreview(); }
    else if (t.dataset.dl){ S.dl[t.dataset.dl] = t.value; }
  });
  root.addEventListener("change", async e => {
    const t = e.target;
    if (t.dataset.ff === "habit"){ S.form.habit = t.checked; render(); }
    else if (t.dataset.ff && S.form && t.tagName === "SELECT"){ S.form[t.dataset.ff] = t.value; updatePreview(); }
    else if (t.dataset.rf && S.form && t.tagName === "SELECT"){
      S.form.repeat[t.dataset.rf] = t.value;
      if (t.dataset.rf === "type"){
        if ((t.value === "weekly" || t.value === "every_n_weeks") && !S.form.repeat.days.length){
          S.form.repeat.days = [C.weekdayOf(fromIso(S.form.from || S.data.today))];
        }
        render();
      } else updatePreview();
    }
    else if (t.dataset.dldone){
      const x = S.data.deadlines.find(d => d.id === t.dataset.dldone);
      await post("/api/routine/deadline", { ...x, done: t.checked });
      load();
    }
  });

  window.PulsePages.routine = {
    show(){ if (!S.data || (Date.now() - S.loadedAt > 30000 && !S.form)) load(); else render(); },
  };
})();
