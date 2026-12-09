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
