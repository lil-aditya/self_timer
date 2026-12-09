/* Helpers shared by the Plan, Routine and Me pages. */
(() => {
  const { toIso, fromIso } = window.Pulse;
  const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const WD_LONG = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const NTH = { 1: "first", 2: "second", 3: "third", 4: "fourth", "-1": "last" };

  const ord = n => n + (n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" }[n % 10] || "th"));
  const addDate = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const daysBetween = (a, b) =>
    Math.round((Date.UTC(b.getFullYear(), b.getMonth(), b.getDate()) - Date.UTC(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
  const weekdayOf = d => (d.getDay() + 6) % 7;            // Monday = 0, like Python
  const shortDate = iso => {
    const d = fromIso(iso), opts = { weekday: "short", day: "numeric", month: "short" };
    if (d.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
    return d.toLocaleDateString([], opts);
  };

  function hmLabel(s){
    if (!s) return "";
    const [h, m] = s.split(":").map(Number);
    const hh = h % 12 || 12, ap = h < 12 ? "AM" : "PM";
    return m ? `${hh}:${String(m).padStart(2, "0")} ${ap}` : `${hh} ${ap}`;
  }
  const hmToMin = s => { const [h, m] = s.split(":").map(Number); return h * 60 + m; };
  const minToHm = m => { m = ((m % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
  const durMin = (start, end) => ((hmToMin(end) - hmToMin(start)) + 1440) % 1440 || 1440;

  function listDays(days){
    const ds = [...(days || [])].sort();
    if (ds.length === 1) return WD_LONG[ds[0]];
    if (ds.join() === "0,1,2,3,4") return "weekday";
    return ds.map(d => WD[d]).join(", ");
  }

  function describeRepeat(rep){
    rep = rep || { type: "daily" };
    switch (rep.type){
      case "daily": return "Every day";
      case "weekdays": return "Weekdays";
      case "weekends": return "Weekends";
      case "weekly": return (rep.days || []).length === 7 ? "Every day" : `Every ${listDays(rep.days)}`;
      case "every_n_days": return rep.n === 2 ? "Every other day" : rep.n === 1 ? "Every day" : `Every ${rep.n} days`;
      case "every_n_weeks": return rep.n === 2 ? `Every other ${listDays(rep.days)}` : `Every ${rep.n} weeks on ${listDays(rep.days)}`;
      case "monthly_date": return `Monthly on the ${ord(rep.day || 1)}`;
      case "monthly_weekday": return `The ${NTH[rep.nth] || "first"} ${WD_LONG[rep.weekday ?? 6]} of each month`;
      case "once": return rep.date ? `Once, on ${shortDate(rep.date)}` : "Once";
    }
    return "";
  }

  // Same rules as routine.occurs() in Python, for previews in the form and the calendar.
  function occurs(item, d){
    const rep = item.repeat || { type: "daily" }, iso = toIso(d), wd = weekdayOf(d);
    if (item.from && iso < item.from) return false;
    if (item.until && iso > item.until) return false;
    if ((item.skip || []).includes(iso)) return false;
    const f = item.from ? fromIso(item.from) : d;
    switch (rep.type){
      case "daily": return true;
      case "weekdays": return wd < 5;
      case "weekends": return wd >= 5;
      case "weekly": return (rep.days || []).includes(wd);
      case "every_n_days": return daysBetween(f, d) % Math.max(1, rep.n || 2) === 0;
      case "every_n_weeks": {
        if (!(rep.days || []).includes(wd)) return false;
        const mon = x => addDate(x, -weekdayOf(x));
        return Math.floor(daysBetween(mon(f), mon(d)) / 7) % Math.max(1, rep.n || 2) === 0;
      }
      case "monthly_date": {
        const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
        return d.getDate() === Math.min(rep.day || 1, last);
      }
      case "monthly_weekday": {
        if (wd !== (rep.weekday ?? 6)) return false;
        const nth = Number(rep.nth || 1);
        return nth === -1 ? addDate(d, 7).getMonth() !== d.getMonth() : Math.floor((d.getDate() - 1) / 7) + 1 === nth;
      }
      case "once": return iso === rep.date;
    }
    return false;
  }

  function nextDates(item, fromIsoDate, count = 4, horizon = 400){
    const out = [];
    let d = fromIso(fromIsoDate);
    for (let i = 0; i < horizon && out.length < count; i++, d = addDate(d, 1)) if (occurs(item, d)) out.push(toIso(d));
    return out;
  }

  function daysLeftText(n){
    if (n < 0) return `${-n} day${n === -1 ? "" : "s"} overdue`;
    if (n === 0) return "today";
    if (n === 1) return "tomorrow";
    return `in ${n} days`;
  }

  window.PulsePages = window.PulsePages || {};
  window.PulseCommon = { WD, WD_LONG, NTH, ord, addDate, daysBetween, weekdayOf, shortDate, hmLabel, hmToMin, minToHm,
    durMin, describeRepeat, occurs, nextDates, daysLeftText };
})();
