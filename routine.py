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
