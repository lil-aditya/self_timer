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
