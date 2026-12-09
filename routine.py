"""Daily routine for Pulse.

- Recurring routine items: every day, weekdays, certain weekdays, every N days/weeks, monthly, once.
- A compulsory daily plan built from the routine, which you lock in each day.
- Plan vs actual: how much of each planned block you really spent on it (from tracked activity).
- The Coach: makes you plan your day, announces blocks, checks in every N minutes, asks for an
  evening review.
- Deadlines, habits, top-3 priorities, and the "Me" profile.

Everything is stored as JSON in data/: routine.json, profile.json and plans/YYYY-MM-DD.json.
"""
import calendar
import json
import logging
import os
import re
import sqlite3
import threading
import time
import uuid
import webbrowser
from datetime import date, datetime, timedelta

import report
from categorize import CATEGORIES, DATA, DISTRACTING, PRODUCTIVE, PROJECT_FIRST, VSCODE_LIKE

log = logging.getLogger("pulse.routine")
ROUTINE_PATH = os.path.join(DATA, "routine.json")
PROFILE_PATH = os.path.join(DATA, "profile.json")
PLANS_DIR = os.path.join(DATA, "plans")

# What a block can be. "Focus" = any of Coding/Study/AI/Productivity. "Away" = off the laptop
# (class, gym, meals, sleep): shown on the plan but not scored.
BLOCK_CATEGORIES = ["Focus", "Study", "Coding", "AI", "Productivity", "Communication", "Entertainment", "Social", "Away"]
REPEAT_TYPES = ["daily", "weekdays", "weekends", "weekly", "every_n_days", "every_n_weeks",
                "monthly_date", "monthly_weekday", "once"]
DEADLINE_KINDS = ["Exam", "Assignment", "Project", "Application", "Other"]
DEFAULT_SETTINGS = {
    "enforce_plan": True,          # keep asking until today's plan is locked in
    "plan_reminder_minutes": 5,    # how often the "Plan your day" card comes back
    "max_snoozes": 2,              # snoozes allowed per day
    "checkins": True,
    "checkin_minutes": 20,         # check-in interval inside a planned block
    "day_starts_at": "04:00",      # a late night still belongs to the day before
    "review_after": "21:30",       # evening review reminder
    "on_plan_target": 70,          # % of planned time that counts as "followed the plan"
}
DEFAULT_PROFILE = {"name": "", "identity": "", "why": "", "values": [], "strengths": [], "growth": [],
                   "dreams": [], "goals": [], "past": [], "role_models": [], "quotes": [],
                   "letter": {"text": "", "open_on": "", "written": ""}, "updated": None}

_lock = threading.RLock()
_HM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


# ---- storage -----------------------------------------------------------------------
def _read(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return default


def _write(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, ensure_ascii=False)
    os.replace(tmp, path)


def _id():
    return uuid.uuid4().hex[:8]


def _s(v, n=200):
    return str(v or "").strip()[:n]


def load_routine():
    with _lock:
        r = _read(ROUTINE_PATH, {})
        r["settings"] = {**DEFAULT_SETTINGS, **(r.get("settings") or {})}
        r.setdefault("items", [])
        r.setdefault("deadlines", [])
        return r


def save_routine(r):
    with _lock:
        _write(ROUTINE_PATH, r)


def load_profile():
    with _lock:
        p = {**DEFAULT_PROFILE, **_read(PROFILE_PATH, {})}
        p["letter"] = {**DEFAULT_PROFILE["letter"], **(p.get("letter") or {})}
        return p


# ---- time helpers ---------------------------------------------------------------------
def hm(s):
    h, m = s.split(":")
    return int(h) * 60 + int(m)


def _ts(d, minutes):
    return time.mktime(datetime(d.year, d.month, d.day, minutes // 60, minutes % 60).timetuple())


def plan_date_for(ts, settings):
    """The plan day a moment belongs to: before day_starts_at it still counts as yesterday."""
    return (datetime.fromtimestamp(ts) - timedelta(minutes=hm(settings["day_starts_at"]))).date()


def at(d, hhmm, settings):
    m, ds = hm(hhmm), hm(settings["day_starts_at"])
    return _ts(d + timedelta(days=1) if m < ds else d, m)


def block_span(d, block, settings):
    s, e = at(d, block["start"], settings), at(d, block["end"], settings)
    return s, (e if e > s else e + 86400)


def day_span(d, settings):
    s = at(d, settings["day_starts_at"], settings)
    return s, s + 86400


def clock(ts):
    return time.strftime("%I:%M %p", time.localtime(ts)).lstrip("0")


fmt = report._fmt


# ---- recurrence ---------------------------------------------------------------------------
def _date(s):
    try:
        return date.fromisoformat(s) if s else None
    except ValueError:
        return None


def occurs(item, d):
    rep = item.get("repeat") or {"type": "daily"}
    f, u = _date(item.get("from")), _date(item.get("until"))
    if (f and d < f) or (u and d > u) or d.isoformat() in (item.get("skip") or []):
        return False
    t = rep.get("type", "daily")
    if t == "daily":
        return True
    if t == "weekdays":
        return d.weekday() < 5
    if t == "weekends":
        return d.weekday() >= 5
    if t == "weekly":
        return d.weekday() in rep.get("days", [])
    if t == "every_n_days":
        return (d - (f or d)).days % max(1, int(rep.get("n", 2))) == 0
    if t == "every_n_weeks":
        if d.weekday() not in rep.get("days", []):
            return False
        a = f or d
        weeks = ((d - timedelta(days=d.weekday())) - (a - timedelta(days=a.weekday()))).days // 7
        return weeks % max(1, int(rep.get("n", 2))) == 0
    if t == "monthly_date":
        last = calendar.monthrange(d.year, d.month)[1]
        return d.day == min(int(rep.get("day", 1)), last)
    if t == "monthly_weekday":
        if d.weekday() != int(rep.get("weekday", 6)):
            return False
        nth = int(rep.get("nth", 1))
        return (d + timedelta(days=7)).month != d.month if nth == -1 else (d.day - 1) // 7 + 1 == nth
    if t == "once":
        return d.isoformat() == rep.get("date")
    return False


def clean_item(raw, existing=None):
    """Validates a routine item coming from the dashboard."""
    it = dict(existing or {})
    it["id"] = (existing or {}).get("id") or _id()
    it["title"] = _s(raw.get("title"), 80)
    if not it["title"]:
        raise ValueError("Give it a name, for example \"Research paper reading\".")
    it["category"] = raw.get("category") if raw.get("category") in BLOCK_CATEGORIES else "Focus"
    start, end = _s(raw.get("start"), 5), _s(raw.get("end"), 5)
    if start or end:
        if not (_HM.match(start) and _HM.match(end)) or start == end:
            raise ValueError("Times must look like 14:00 and the end must differ from the start.")
        it["start"], it["end"] = start, end
    else:
        it.pop("start", None)
        it.pop("end", None)          # no time: a habit you tick off
    rep = raw.get("repeat") or {}
    t = rep.get("type") if rep.get("type") in REPEAT_TYPES else "daily"
    clean = {"type": t}
    if t in ("weekly", "every_n_weeks"):
        days = sorted({int(x) for x in rep.get("days", []) if str(x).isdigit() and 0 <= int(x) <= 6})
        if not days:
            raise ValueError("Pick at least one weekday.")
        clean["days"] = days
    if t in ("every_n_days", "every_n_weeks"):
        clean["n"] = max(1, min(365, int(rep.get("n") or 2)))
    if t == "monthly_date":
        clean["day"] = max(1, min(31, int(rep.get("day") or 1)))
    if t == "monthly_weekday":
        clean["weekday"] = max(0, min(6, int(rep.get("weekday") if rep.get("weekday") is not None else 6)))
        nth = int(rep.get("nth") or 1)
        clean["nth"] = nth if nth in (1, 2, 3, 4, -1) else 1
    if t == "once":
        if not _date(rep.get("date")):
            raise ValueError("Pick the date.")
        clean["date"] = rep["date"]
    it["repeat"] = clean
    it["from"] = raw.get("from") if _date(raw.get("from")) else it.get("from") or date.today().isoformat()
    it["until"] = raw.get("until") if _date(raw.get("until")) else None
    it["goal"] = _s(raw.get("goal"), 20) or None
    it["match"] = [m for m in (_s(x, 40).lower() for x in (raw.get("match") or [])) if m][:12]
    it["note"] = _s(raw.get("note"), 300)
    it["skip"] = [x for x in (existing or {}).get("skip", []) if _date(x)]
    return it


# ---- daily plans --------------------------------------------------------------------------
def plan_path(d):
    return os.path.join(PLANS_DIR, d.isoformat() + ".json")


def _new_plan(d):
    return {"date": d.isoformat(), "created": time.time(), "confirmed": None, "changes": 0, "last_change": None,
            "blocks": [], "habits": [], "priorities": [{"text": "", "done": False} for _ in range(3)],
            "skipped_items": [], "checkins": [], "credits": {}, "notified": [], "review": None, "final": None}


def _sort_blocks(plan, settings):
    ds = hm(settings["day_starts_at"])
    plan["blocks"].sort(key=lambda b: (hm(b["start"]) - ds) % 1440)


def _sync(plan, d, routine):
    """Pulls routine items that fall on this day into a plan that isn't locked in yet."""
    if plan.get("confirmed"):
        return
    have = {b.get("item") for b in plan["blocks"]} | {h.get("item") for h in plan["habits"]}
    for it in routine["items"]:
        if it["id"] in have or it["id"] in plan["skipped_items"] or not occurs(it, d):
            continue
        if it.get("start"):
            plan["blocks"].append({"id": "r-" + it["id"], "title": it["title"], "category": it["category"],
                                   "start": it["start"], "end": it["end"], "item": it["id"],
                                   "goal": it.get("goal"), "match": it.get("match", [])})
        else:
            plan["habits"].append({"id": "h-" + it["id"], "title": it["title"], "item": it["id"], "done": False})
    _sort_blocks(plan, routine["settings"])


def read_plan(d):
    with _lock:
        return _read(plan_path(d), None)


def get_plan(d, routine=None):
    """The saved plan, or a draft built from the routine (not saved)."""
    routine = routine or load_routine()
    with _lock:
        p = _read(plan_path(d), None) or _new_plan(d)
        _sync(p, d, routine)
        return p


def update_plan(d, fn, routine=None):
    """Read-modify-write a plan under the lock. fn(plan) changes it in place."""
    routine = routine or load_routine()
    with _lock:
        p = _read(plan_path(d), None) or _new_plan(d)
        _sync(p, d, routine)
        fn(p)
        _write(plan_path(d), p)
        return p


def _clean_block(b):
    title = _s(b.get("title"), 80)
    start, end = _s(b.get("start"), 5), _s(b.get("end"), 5)
    if not title:
        raise ValueError("Every block needs a name.")
    if not (_HM.match(start) and _HM.match(end)) or start == end:
        raise ValueError(f"\"{title}\": times must look like 09:30 and the end must differ from the start.")
    return {"id": _s(b.get("id"), 20) or "b-" + _id(), "title": title,
            "category": b.get("category") if b.get("category") in BLOCK_CATEGORIES else "Focus",
            "start": start, "end": end, "item": _s(b.get("item"), 20) or None,
            "goal": _s(b.get("goal"), 20) or None,
            "match": [m for m in (_s(x, 40).lower() for x in (b.get("match") or [])) if m][:12]}


def save_plan(d, body, routine):
    blocks = [_clean_block(b) for b in (body.get("blocks") or [])][:40]
    pri = [{"text": _s(p.get("text"), 140), "done": bool(p.get("done"))} for p in (body.get("priorities") or [])][:3]
    while len(pri) < 3:
        pri.append({"text": "", "done": False})
    habits_done = {h.get("id"): bool(h.get("done")) for h in (body.get("habits") or [])}
    skipped = [_s(x, 20) for x in (body.get("skipped_items") or [])][:100]
    confirm = bool(body.get("confirm"))
    if confirm and not blocks and not any(p["text"] for p in pri):
        raise ValueError("Add at least one block or one priority before locking in your day.")

    def apply(p):
        was = p.get("confirmed")
        old = [(b["start"], b["end"], b["title"], b["category"]) for b in p["blocks"]]
        p["blocks"], p["priorities"], p["skipped_items"] = blocks, pri, skipped
        p["habits"] = [h for h in p["habits"] if h.get("item") not in skipped]
        for h in p["habits"]:
            if h["id"] in habits_done:
                h["done"] = habits_done[h["id"]]
        _sort_blocks(p, routine["settings"])
        new = [(b["start"], b["end"], b["title"], b["category"]) for b in p["blocks"]]
        if was and old != new:
            p["changes"] = p.get("changes", 0) + 1
            p["last_change"] = time.time()
        if confirm and not was:
            p["confirmed"] = time.time()
        p["final"] = None
    return update_plan(d, apply, routine)


# ---- plan vs actual -------------------------------------------------------------------------
def matches(block, e):
    cat = block["category"]
    if cat == "Focus" and e["cat"] in PRODUCTIVE:
        return True
    if cat == e["cat"]:
        return True
    kws = block.get("match") or []
    if kws:
        hay = " ".join(str(x or "") for x in (e["exe"], e["app"], e.get("site"), e.get("site_name"),
                                                e.get("detail"), e.get("page"))).lower()
        return any(k in hay for k in kws)
    return False


def window_stats(events, block, t0, t1):
    on = off = other = 0.0
    tops = {}
    for e in events:
        a, b = max(e["t0"], t0), min(e["t1"], t1)
        if b <= a:
            continue
        d = b - a
        if matches(block, e):
            on += d
            continue
        if e["cat"] in DISTRACTING:
            off += d
        else:
            other += d
        label = e["detail"] if e["browser"] else e["app"]
        tops[label] = tops.get(label, 0) + d
    tracked = on + off + other
    top = [{"name": k, "secs": round(v)} for k, v in sorted(tops.items(), key=lambda kv: -kv[1])[:3]]
    return {"on": on, "off": off, "other": other, "idle": max(0.0, (t1 - t0) - tracked), "top": top}


def plan_stats(conn, rules, plan, settings, now):
    d = date.fromisoformat(plan["date"])
    ds, de = day_span(d, settings)
    events = report.load_events(conn, ds, min(de, now), rules) if now > ds else []
    out, num, den, wins = [], 0.0, 0.0, []
    for b in plan["blocks"]:
        s, e = block_span(d, b, settings)
        wins.append((s, e))
        upto = min(e, now)
        st = window_stats(events, b, s, upto) if upto > s else {"on": 0, "off": 0, "other": 0, "idle": 0, "top": []}
        credit = float(plan.get("credits", {}).get(b["id"], 0))
        elapsed = max(0.0, upto - s)
        on = min(elapsed, st["on"] + credit)
        scored = b["category"] != "Away"
        if scored and elapsed > 0:
            num += on
            den += elapsed
        out.append({"id": b["id"], "start_ts": s, "end_ts": e, "planned": round(e - s), "elapsed": round(elapsed),
                    "state": "upcoming" if now < s else "active" if now < e else "done",
                    "on": round(on), "credit": round(credit), "off": round(st["off"]), "other": round(st["other"]),
                    "idle": round(st["idle"]), "top": st["top"], "scored": scored,
                    "pct": round(on / elapsed * 100) if scored and elapsed >= 60 else None})
    # time on the laptop outside every block
    merged = []
    for s, e in sorted(wins):
        if merged and s <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], e)
        else:
            merged.append([s, e])
    tracked = sum(e["d"] for e in events)
    inside = sum(max(0.0, min(e["t1"], b) - max(e["t0"], a)) for e in events for a, b in merged)
    return {"blocks": out, "score": round(num / den * 100) if den >= 60 else None,
            "tracked": round(tracked), "unplanned": round(tracked - inside),
            "timeline": report.timeline(events), "day_start": ds, "day_end": de}


def final_of(conn, rules, d, settings, now, plan=None):
    """Score of a finished day, cached in its plan file. Returns None if the day wasn't planned."""
    plan = plan or read_plan(d)
    if not plan or not plan.get("confirmed"):
        return None
    if plan.get("final"):
        return plan["final"]
    _, de = day_span(d, settings)
    st = plan_stats(conn, rules, plan, settings, min(now, de))
    final = {"score": st["score"], "blocks": {b["id"]: b["on"] for b in st["blocks"]}}
    if now >= de:
        update_plan(d, lambda p: p.__setitem__("final", final))
    return final


def history(conn, rules, settings, today, now, days=60):
    out = []
    for i in range(days, 0, -1):
        d = today - timedelta(days=i)
        p = read_plan(d)
        f = final_of(conn, rules, d, settings, now, p) if p else None
        out.append({"date": d.isoformat(), "planned": bool(p and p.get("confirmed")),
                    "score": f["score"] if f else None, "reviewed": bool(p and p.get("review"))})
    return out


def streaks(hist, settings, today_confirmed):
    target = settings["on_plan_target"]
    planned = followed = 0
    for h in reversed(hist):
        if not h["planned"]:
            break
        planned += 1
    for h in reversed(hist):
        if not (h["planned"] and h["score"] is not None and h["score"] >= target):
            break
        followed += 1
    best = run = 0
    for h in hist:
        run = run + 1 if (h["planned"] and h["score"] is not None and h["score"] >= target) else 0
        best = max(best, run)
    return {"planned": planned + (1 if today_confirmed else 0), "followed": followed, "best_followed": best}


def upcoming_deadlines(routine, today, days=60):
    out = []
    for dl in routine["deadlines"]:
        d = _date(dl.get("date"))
        if d and not dl.get("done") and 0 <= (d - today).days <= days:
            out.append({**dl, "days_left": (d - today).days})
    for dl in routine["deadlines"]:          # overdue and not done
        d = _date(dl.get("date"))
        if d and not dl.get("done") and d < today:
            out.append({**dl, "days_left": (d - today).days})
    return sorted(out, key=lambda x: x["days_left"])


# ---- the Coach: enforces the plan, checks in, asks for a review ------------------------------
class Coach(threading.Thread):
    TICK = 10

    def __init__(self, db_path, rules, tracker, tray, url):
        super().__init__(name="coach", daemon=True)
        self.db_path, self.rules, self.tracker, self.tray, self.url = db_path, rules, tracker, tray, url
        self.stop_event = threading.Event()
        self._answers, self._alock = [], threading.Lock()
        self.day, self.ds = None, {}
        self.pending_checkin = None
        self.status = {}
        if tray:
            tray.card_handlers["plan"] = lambda bid: self._answer("plan", bid)
            tray.card_handlers["checkin"] = lambda bid: self._answer("checkin", bid)

    def stop(self):
        self.stop_event.set()

    def _answer(self, kind, bid):
        with self._alock:
            self._answers.append((kind, bid))

    def _open(self, frag):
        threading.Thread(target=webbrowser.open, args=(self.url + frag,), daemon=True).start()

    def run(self):
        conn = sqlite3.connect(self.db_path, timeout=10)
        while not self.stop_event.is_set():
            try:
                self.tick(conn, time.time())
            except Exception:
                log.exception("coach tick failed")
            self.stop_event.wait(self.TICK)
        conn.close()

    def _current(self):
        st = self.tracker.state()
        info, exempt = None, False
        if st.get("exe"):
            info = self.rules.enrich(st["exe"], st["app"], st["title"], st["host"], st["browser"])
            exempt = self.rules.is_exempt(st["exe"], st["host"], st.get("url"), st["title"], info["cat"])
        return st.get("status"), exempt

    def tick(self, conn, now):
        routine = load_routine()
        st = routine["settings"]
        pdate = plan_date_for(now, st)
        if self.day != pdate:
            self.day = pdate
            self.ds = {"opened": False, "next_plan_card": 0.0, "snoozes": 0, "review_nudges": 0, "next_review": 0.0}
            self.pending_checkin = None
        status, exempt = self._current()
        paused = self.tracker.paused
        active = status in ("tracking", "asking") and not paused
        self._handle_answers(pdate, routine, now)
        plan = read_plan(pdate)
        confirmed = bool(plan and plan.get("confirmed"))
        tray = self.tray
        showing = tray.card_showing() if tray else None

        # 1. no plan yet: make the user plan the day
        if not confirmed and st["enforce_plan"]:
            if active and not exempt:
                if not self.ds["opened"]:
                    self.ds["opened"] = True
                    self.ds["next_plan_card"] = now + 60
                    self._open("#plan")
                elif now >= self.ds["next_plan_card"] and showing not in ("plan", "idle") and tray:
                    self._plan_card(pdate, routine)
                    self.ds["next_plan_card"] = now + 60 * st["plan_reminder_minutes"]
            elif showing == "plan":
                tray.hide_card("plan")
        elif showing == "plan":
            tray.hide_card("plan")

        self.status = {"date": pdate.isoformat(), "confirmed": confirmed, "current": None}
        if not confirmed:
            return

        # 2. a locked-in plan: announce blocks, check in, wrap up
        notified = set(plan.get("notified", []))
        new_keys, new_checkins, current = [], [], None
        for b in plan["blocks"]:
            s, e = block_span(pdate, b, st)
            scored = b["category"] != "Away"
            if s <= now < e:
                current = (b, s, e)
            if s <= now < min(e, s + 300) and f"start:{b['id']}" not in notified and active:
                new_keys.append(f"start:{b['id']}")
                extra = f" Pulse checks in every {st['checkin_minutes']} min." if scored and st["checkins"] else ""
                if tray:
                    tray.notify(f"Now: {b['title']}", f"{clock(s)} – {clock(e)} · {b['category']}.{extra}", self.url + "#plan")
            if e <= now < e + 900 and f"end:{b['id']}" not in notified:
                new_keys.append(f"end:{b['id']}")
                if scored and tray and status != "locked":
                    ev = report.load_events(conn, s, e, self.rules)
                    w = window_stats(ev, b, s, e)
                    on = min(e - s, w["on"] + float(plan.get("credits", {}).get(b["id"], 0)))
                    nxt = next((x for x in plan["blocks"] if block_span(pdate, x, st)[0] >= e), None)
                    tail = f" Next: {nxt['title']} at {clock(block_span(pdate, nxt, st)[0])}." if nxt else ""
                    tray.notify(f"Done: {b['title']}",
                                f"{fmt(on)} of {fmt(e - s)} on plan ({round(on / (e - s) * 100)}%).{tail}", self.url + "#plan")

        if current:
            b, s, e = current
            self.status["current"] = {"title": b["title"], "category": b["category"], "end": e, "start": s}
        if (current and current[0]["category"] != "Away" and st["checkins"] and not paused
                and status not in ("locked", None) and showing != "idle"):
            b, s, e = current
            n = st["checkin_minutes"] * 60
            k = int((now - s) // n)
            key = f"ci:{b['id']}:{k}"
            if k >= 1 and key not in notified:
                new_keys.append(key)
                t0 = max(s, now - n)
                w = window_stats(report.load_events(conn, t0, now, self.rules), b, t0, now)
                rec = {"t": now, "block": b["id"], "title": b["title"], "on": round(w["on"]), "off": round(w["off"]),
                       "other": round(w["other"]), "idle": round(w["idle"]), "top": w["top"], "answer": None}
                span, mins, left = now - t0, round((now - t0) / 60), fmt(e - now)
                tracked = w["on"] + w["off"] + w["other"]
                if exempt:
                    rec["verdict"] = "meeting"
                elif tracked < 0.25 * span:
                    rec["verdict"] = "away"
                    self.pending_checkin = rec
                    tray and tray.show_card(
                        "checkin", f"Check-in · {b['title']}",
                        f"Pulse saw almost no laptop activity in the last {mins} min. Were you on plan away "
                        f"from the laptop, like reading or solving on paper?",
                        [("yes", "Yes, I was on plan"), ("no", "No")], foot=f"{left} left in this block.")
                elif w["on"] >= 0.6 * span or w["on"] >= 0.75 * tracked:
                    rec["verdict"] = "on"
                    tray and tray.notify(f"On plan · {b['title']}",
                                         f"{fmt(w['on'])} of the last {mins} min on plan. {left} left in this block.")
                else:
                    rec["verdict"] = "off"
                    self.pending_checkin = rec
                    what = ", ".join(f"{fmt(x['secs'])} {x['name']}" for x in w["top"]) or "other things"
                    tray and tray.show_card(
                        "checkin", f"Off plan · {b['title']}",
                        (f"Last {mins} min: {fmt(w['on'])} on plan, then {what}." if w["on"] >= 60
                         else f"Last {mins} min: nothing on plan. You were on {what}."),
                        [("back", "Back to plan"), ("change", "Change my plan")], foot=f"{left} left in this block.")
                new_checkins.append(rec)

        if new_keys or new_checkins:
            def apply(p):
                p.setdefault("notified", []).extend(k for k in new_keys if k not in p["notified"])
                p.setdefault("checkins", []).extend(new_checkins)
            update_plan(pdate, apply, routine)
            plan = read_plan(pdate)

        # 3. evening review
        if not plan.get("review") and active and tray:
            ends = [block_span(pdate, b, st)[1] for b in plan["blocks"]]
            due = max([at(pdate, st["review_after"], st)] + [x + 600 for x in ends])
            if now >= due and self.ds["review_nudges"] < 3 and now >= self.ds["next_review"]:
                self.ds["review_nudges"] += 1
                self.ds["next_review"] = now + 45 * 60
                tray.notify("Review your day", "Two minutes: what went well, what didn't, one lesson, "
                                               "and tomorrow's focus.", self.url + "#review")

    def _plan_card(self, pdate, routine):
        st = routine["settings"]
        draft = get_plan(pdate, routine)
        n = len(draft["blocks"])
        body = ("Pulse needs today's routine before your day gets going. "
                + (f"{n} block{'s' if n != 1 else ''} from your routine {'are' if n != 1 else 'is'} ready to review. "
                   if n else "")
                + "It takes two minutes.")
        soon = [d for d in upcoming_deadlines(routine, pdate, 3) if d["days_left"] >= 0]
        if soon:
            d = soon[0]
            when = "today" if d["days_left"] == 0 else "tomorrow" if d["days_left"] == 1 else f"in {d['days_left']} days"
            body += f" Due {when}: {d['title']}."
        left = st["max_snoozes"] - self.ds["snoozes"]
        buttons = [("plan", "Plan my day")] + ([("snooze", "In 10 min")] if left > 0 else [])
        foot = (f"{left} snooze{'s' if left != 1 else ''} left today." if left > 0
                else "No snoozes left. Lock in your plan to make this go away.")
        self.tray.show_card("plan", "Plan your day first", body, buttons, foot=foot)

    def _handle_answers(self, pdate, routine, now):
        with self._alock:
            answers, self._answers = self._answers, []
        for kind, bid in answers:
            if kind == "plan":
                if bid == "snooze":
                    self.ds["snoozes"] += 1
                else:
                    self._open("#plan")
                self.ds["next_plan_card"] = now + 600
            elif kind == "checkin" and self.pending_checkin:
                rec, self.pending_checkin = self.pending_checkin, None

                def apply(p, rec=rec, bid=bid):
                    for c in p.get("checkins", []):
                        if c["t"] == rec["t"] and c["block"] == rec["block"]:
                            c["answer"] = bid
                    if bid == "yes":
                        p.setdefault("credits", {})
                        p["credits"][rec["block"]] = p["credits"].get(rec["block"], 0) + rec["idle"]
                update_plan(pdate, apply, routine)
                if bid == "change":
                    self._open("#plan")


# ---- dashboard API ------------------------------------------------------------------------------
def _plan_payload(conn, rules, d, routine, now):
    st = routine["settings"]
    today = plan_date_for(now, st)
    plan = get_plan(d, routine)
    profile = load_profile()
    items = {it["id"]: {"title": it["title"], "repeat": it["repeat"], "from": it.get("from")} for it in routine["items"]}
    out = {"plan": plan, "date": d.isoformat(), "today": today.isoformat(), "settings": st, "items": items,
           "categories": BLOCK_CATEGORIES, "goals": [{"id": g["id"], "title": g["title"]} for g in profile["goals"]],
           "deadlines": upcoming_deadlines(routine, today, 21), "saved": os.path.exists(plan_path(d))}
    if d <= today and plan.get("confirmed"):
        out["stats"] = plan_stats(conn, rules, plan, st, now)
    elif d <= today:
        ds, de = day_span(d, st)
        ev = report.load_events(conn, ds, min(de, now), rules) if now > ds else []
        out["stats"] = {"blocks": [], "score": None, "tracked": round(sum(e["d"] for e in ev)),
                        "unplanned": round(sum(e["d"] for e in ev)), "timeline": report.timeline(ev),
                        "day_start": ds, "day_end": de}
    if d == today:
        hist = history(conn, rules, st, today, now, 60)
        out["streaks"] = streaks(hist, st, bool(plan.get("confirmed")))
    return out


def _month(conn, rules, routine, y, m, now):
    st = routine["settings"]
    today = plan_date_for(now, st)
    days = []
    for day in range(1, calendar.monthrange(y, m)[1] + 1):
        d = date(y, m, day)
        p = read_plan(d)
        if p and p.get("confirmed"):
            entries = [{"title": b["title"], "category": b["category"], "start": b["start"], "end": b["end"]} for b in p["blocks"]]
        else:
            entries = [{"title": it["title"], "category": it["category"], "start": it.get("start"), "end": it.get("end")}
                       for it in routine["items"] if occurs(it, d)]
            entries.sort(key=lambda x: (x["start"] is None, (hm(x["start"]) - hm(st["day_starts_at"])) % 1440 if x["start"] else 0))
        score = None
        if p and p.get("confirmed") and d <= today:
            f = final_of(conn, rules, d, st, now, p) if d < today else None
            score = f["score"] if f else plan_stats(conn, rules, p, st, now)["score"]
        dls = [x for x in routine["deadlines"] if x.get("date") == d.isoformat()]
        days.append({"date": d.isoformat(), "entries": entries, "planned": bool(p and p.get("confirmed")),
                     "score": score, "reviewed": bool(p and p.get("review")), "deadlines": dls})
    return {"month": f"{y:04d}-{m:02d}", "today": today.isoformat(), "days": days,
            "target": st["on_plan_target"]}


def _me(conn, rules, routine, now):
    st = routine["settings"]
    today = plan_date_for(now, st)
    start = report.midnight(today - timedelta(days=29))
    events = report.load_events(conn, start, now, rules)
    s = report.summarize(events, rules)
    projects = {}
    for a in s["apps"]:
        if a["exe"] in VSCODE_LIKE or a["exe"] in PROJECT_FIRST:
            for x in a["details"]:
                projects[x["name"]] = projects.get(x["name"], 0) + x["secs"]
    study_sites = [x for x in s["sites"] if x["cat"] == "Study"][:5]
    hist = history(conn, rules, st, today, now, 30)
    scores = [h["score"] for h in hist if h["score"] is not None]
    # time put into each goal through the routine blocks linked to it
    goal_secs = {}
    for i in range(30):
        d = today - timedelta(days=i)
        p = read_plan(d)
        if not p or not p.get("confirmed"):
            continue
        f = p.get("final") or (final_of(conn, rules, d, st, now, p) if d < today else
                               {"blocks": {b["id"]: b["on"] for b in plan_stats(conn, rules, p, st, now)["blocks"]}})
        for b in p["blocks"]:
            if b.get("goal"):
                goal_secs[b["goal"]] = goal_secs.get(b["goal"], 0) + (f or {}).get("blocks", {}).get(b["id"], 0)
    lessons = []
    for i in range(30):
        p = read_plan(today - timedelta(days=i))
        if p and p.get("review") and p["review"].get("lesson"):
            lessons.append({"date": p["date"], "text": p["review"]["lesson"]})
    row = conn.execute("SELECT MIN(t0), SUM(t1 - t0) FROM events").fetchone()
    return {
        "days": 30, "today": today.isoformat(), "total": s["total"], "focus": s["focus"], "categories": s["categories"],
        "projects": [{"name": k, "secs": v} for k, v in sorted(projects.items(), key=lambda kv: -kv[1])[:5]],
        "study_sites": [{"name": x["name"], "secs": x["secs"]} for x in study_sites],
        "planned_days": sum(1 for h in hist if h["planned"]), "avg_score": round(sum(scores) / len(scores)) if scores else None,
        "reviews": sum(1 for h in hist if h["reviewed"]), "streaks": streaks(hist, st, False),
        "goal_secs": goal_secs, "lessons": lessons[:6],
        "since": row[0], "lifetime": round(row[1] or 0),
        "routine_items": [{"title": it["title"], "goal": it.get("goal"), "repeat": it["repeat"]} for it in routine["items"]],
    }


def _clean_profile(body, old):
    p = dict(old)
    for k in ("name", "identity", "why"):
        if k in body:
            p[k] = _s(body[k], 60 if k == "name" else 1200)
    for k in ("values", "strengths", "growth", "quotes"):
        if k in body:
            p[k] = [x for x in (_s(v, 300) for v in body[k] or []) if x][:30]
    specs = {"dreams": ("title", "horizon", "why"), "goals": ("title", "by", "why", "done"),
             "past": ("when", "title", "note"), "role_models": ("name", "why")}
    for k, fields in specs.items():
        if k in body:
            rows = []
            for r in (body[k] or [])[:40]:
                row = {"id": _s(r.get("id"), 20) or _id()}
                for f in fields:
                    row[f] = bool(r.get(f)) if f == "done" else _s(r.get(f), 600)
                if row.get("title") or row.get("name"):
                    rows.append(row)
            p[k] = rows
    if isinstance(body.get("letter"), dict):
        lt = body["letter"]
        if lt.get("text") is not None:          # a new letter replaces the sealed one
            p["letter"] = {"text": _s(lt.get("text"), 8000), "open_on": lt.get("open_on") if _date(lt.get("open_on")) else "",
                           "written": date.today().isoformat()}
        elif "open_on" in lt and _date(lt.get("open_on")):
            p["letter"]["open_on"] = lt["open_on"]
    p["updated"] = time.time()
    return p


def _profile_payload(p, today):
    out = dict(p)
    lt = dict(p.get("letter") or {})
    sealed = bool(lt.get("text")) and bool(lt.get("open_on")) and lt["open_on"] > today.isoformat()
    out["letter"] = {"open_on": lt.get("open_on", ""), "written": lt.get("written", ""), "sealed": sealed,
                     "has_text": bool(lt.get("text")), "text": "" if sealed else lt.get("text", "")}
    return out


def api_get(path, q, db_path, rules):
    if not path.startswith(("/api/plan", "/api/routine", "/api/calendar", "/api/profile", "/api/me")):
        return None
    now = time.time()
    routine = load_routine()
    today = plan_date_for(now, routine["settings"])
    conn = sqlite3.connect(db_path, timeout=10)
    try:
        if path == "/api/plan":
            d = _date((q.get("date") or [""])[0]) or today
            return 200, _plan_payload(conn, rules, d, routine, now)
        if path == "/api/routine":
            return 200, {"settings": routine["settings"], "items": routine["items"], "deadlines": routine["deadlines"],
                         "categories": BLOCK_CATEGORIES, "deadline_kinds": DEADLINE_KINDS, "today": today.isoformat(),
                         "goals": [{"id": g["id"], "title": g["title"]} for g in load_profile()["goals"]]}
        if path == "/api/calendar":
            m = re.match(r"^(\d{4})-(\d{2})$", (q.get("month") or [""])[0])
            y, mo = (int(m.group(1)), int(m.group(2))) if m and 1 <= int(m.group(2)) <= 12 else (today.year, today.month)
            return 200, _month(conn, rules, routine, y, mo, now)
        if path == "/api/profile":
            return 200, _profile_payload(load_profile(), today)
        if path == "/api/me":
            return 200, _me(conn, rules, routine, now)
    finally:
        conn.close()
    return 404, {"error": "not found"}


def api_post(path, body, db_path, rules):
    if not path.startswith(("/api/plan", "/api/routine", "/api/profile")):
        return None
    now = time.time()
    routine = load_routine()
    today = plan_date_for(now, routine["settings"])

    def plan_reply(d):
        conn = sqlite3.connect(db_path, timeout=10)
        try:
            return 200, _plan_payload(conn, rules, d, routine, now)
        finally:
            conn.close()

    if path == "/api/plan":
        d = _date(body.get("date")) or today
        if d < today:
            raise ValueError("Past days can't be re-planned. You can still tick habits and write the review.")
        save_plan(d, body, routine)
        return plan_reply(d)
    if path == "/api/plan/check":
        d = _date(body.get("date")) or today
        kind, done = body.get("kind"), bool(body.get("done"))

        def apply(p):
            if kind == "habit":
                for h in p["habits"]:
                    if h["id"] == body.get("id"):
                        h["done"] = done
            elif kind == "priority":
                i = int(body.get("index", -1))
                if 0 <= i < len(p["priorities"]):
                    p["priorities"][i]["done"] = done
        update_plan(d, apply, routine)
        return plan_reply(d)
    if path == "/api/plan/review":
        d = _date(body.get("date")) or today
        r = body.get("review") or {}
        review = {k: _s(r.get(k), 1500) for k in ("wins", "misses", "lesson", "tomorrow")}
        for k in ("rating", "energy"):
            v = int(r.get(k) or 0)
            review[k] = v if 1 <= v <= 5 else None
        review["done_at"] = time.time()
        update_plan(d, lambda p: p.__setitem__("review", review), routine)
        return plan_reply(d)
    if path == "/api/routine/item":
        with _lock:
            r = load_routine()
            old = next((x for x in r["items"] if x["id"] == body.get("id")), None)
            it = clean_item(body, old)
            r["items"] = [x for x in r["items"] if x["id"] != it["id"]] + [it]
            save_routine(r)
        return 200, {"ok": True, "item": it}
    if path == "/api/routine/item/delete":
        with _lock:
            r = load_routine()
            r["items"] = [x for x in r["items"] if x["id"] != body.get("id")]
            save_routine(r)
        return 200, {"ok": True}
    if path == "/api/routine/settings":
        s = dict(routine["settings"])
        b = body or {}
        for k in ("enforce_plan", "checkins"):
            if k in b:
                s[k] = bool(b[k])
        for k, lo, hi in (("plan_reminder_minutes", 2, 60), ("max_snoozes", 0, 10), ("checkin_minutes", 10, 120),
                          ("on_plan_target", 10, 100)):
            if k in b:
                s[k] = max(lo, min(hi, int(b[k])))
        for k in ("day_starts_at", "review_after"):
            if k in b and _HM.match(str(b[k])):
                s[k] = b[k]
        with _lock:
            r = load_routine()
            r["settings"] = s
            save_routine(r)
        return 200, {"ok": True, "settings": s}
    if path == "/api/routine/deadline":
        title, d = _s(body.get("title"), 100), _date(body.get("date"))
        if not title or not d:
            raise ValueError("A deadline needs a name and a date.")
        with _lock:
            r = load_routine()
            dl = {"id": _s(body.get("id"), 20) or _id(), "title": title, "date": d.isoformat(),
                  "kind": body.get("kind") if body.get("kind") in DEADLINE_KINDS else "Other", "done": bool(body.get("done"))}
            r["deadlines"] = [x for x in r["deadlines"] if x["id"] != dl["id"]] + [dl]
            save_routine(r)
        return 200, {"ok": True, "deadline": dl}
    if path == "/api/routine/deadline/delete":
        with _lock:
            r = load_routine()
            r["deadlines"] = [x for x in r["deadlines"] if x["id"] != body.get("id")]
            save_routine(r)
        return 200, {"ok": True}
    if path == "/api/profile":
        with _lock:
            p = _clean_profile(body or {}, load_profile())
            _write(PROFILE_PATH, p)
        return 200, _profile_payload(p, today)
    return 404, {"error": "not found"}
