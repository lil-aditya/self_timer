/* Page router (#activity, #week, #plan, #review, #routine, #me) and the plan banners. */
(() => {
  const P = window.Pulse, C = window.PulseCommon;
  const PAGES = ["activity", "plan", "routine", "me"];
  const $ = id => document.getElementById(id);

  function route(){
    const h = location.hash.slice(1);
    const page = h === "week" ? "activity" : h === "review" ? "plan" : PAGES.includes(h) ? h : "activity";
    PAGES.forEach(p => { $("page-" + p).hidden = p !== page; });
    document.querySelectorAll(".act-only").forEach(n => { n.hidden = page !== "activity"; });
    document.querySelectorAll(".tabs a").forEach(a => a.setAttribute("aria-current", a.dataset.page === page ? "page" : "false"));
    P.tip.hidden = true;
    if (page === "activity"){ if (h === "week") P.setActivityView("week"); }
    else if (window.PulsePages[page]) window.PulsePages[page].show(h);
    document.title = { activity: "Pulse", plan: "Plan · Pulse", routine: "Routine · Pulse", me: "Me · Pulse" }[page];
  }

  async function refresh(){
    try {
      const s = await (await fetch("/api/now")).json();
      const plan = s.plan;
      const unplanned = !!(plan && plan.date && !plan.confirmed);
      $("planBanner").hidden = !unplanned;
      $("planDot").hidden = !unplanned;
      const cur = plan && plan.current, bb = $("blockBanner");
      if (cur){
        const left = Math.max(0, cur.end - s.now);
        bb.innerHTML = `<span class="chipcat"><i style="background:${P.col(cur.category)}"></i></span><b>${P.esc(cur.title)}</b>
          <span class="muted">${P.clock(cur.start)} – ${P.clock(cur.end)} · ${P.fmt(left)} left</span><span class="go">See your plan →</span>`;
        bb.hidden = false;
      } else bb.hidden = true;
    } catch {}
  }

  addEventListener("hashchange", route);
  route();
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 15000);
  window.PulseApp = { refresh, route };
})();
