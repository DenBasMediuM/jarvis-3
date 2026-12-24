"""Текст сводки менеджеров для Telegram (без сети и базы — только разбор данных).

Данные:
- day_data — день по менеджерам из облака (GET /admin/monitor/day): смены, события Gincore, звонки Binotel,
  сообщения в рабочих чатах, действия на витрине, пропущенные звонки с перезвоном;
- daily — дневные итоги за прошлые дни (GET /admin/monitor/daily): Gincore по авторам, Binotel по линиям;
- shifts — смены за прошлые дни (расписание);
- local — данные Jarvis по логинам витрины: звонки «Сбора отзывов», рейтинги Google, решения по дебиторке.

Норма — медиана за прошлые дни (окно NORM_DAYS). Отклонение больше NORM_THRESHOLD → стрелка и «(обычно N)».
"""

from __future__ import annotations

from datetime import date, datetime, timedelta
from statistics import median
from typing import Any
from zoneinfo import ZoneInfo

from modules.monitor.binotel import LINES

KYIV = ZoneInfo("Europe/Kyiv")
NORM_DAYS = 14
NORM_MIN_DAYS = 5
NORM_THRESHOLD = 0.25
# История Gincore до этого дня неполная (выдачи почти не попадали) — норму по Gincore считаем с него.
GINCORE_NORM_FROM = "2026-12-24"

WEEKDAYS = ("пн", "вт", "ср", "чт", "пт", "сб", "вс")
BRANCH_NAMES = {"karetny": "Каретный", "segedska": "Сегедская", "levitana": "Левитан"}
GINCORE_METRICS = (
    ("accepted", "приёмок", ("accepted",)),
    ("issued", "выдач", ("issued",)),
    ("status", "статусов", ("status",)),
    ("master", "мастеру", ("master",)),
    ("sms", "SMS", ("sms",)),
    ("comments", "комм.", ("comment", "comment_private")),
)
VITRINE_AREAS = {
    "Аутсорс мастера": "аутсорс",
    "Постоянные клиенты": "клиенты",
    "Платная диагностика": "диагностика",
    "Техотдел": "техотдел",
    "Расписание": "расписание",
}


def _dt(iso: Any) -> datetime | None:
    try:
        d = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return d if d.tzinfo else d.replace(tzinfo=KYIV)


def hm(iso: Any) -> str:
    d = _dt(iso)
    return d.astimezone(KYIV).strftime("%H:%M") if d else "—"


def dm(iso: Any) -> str:
    d = _dt(iso)
    return d.astimezone(KYIV).strftime("%d.%m") if d else "—"


def plural(n: int, one: str, few: str, many: str) -> str:
    n10, n100 = n % 10, n % 100
    if n10 == 1 and n100 != 11:
        return one
    if 2 <= n10 <= 4 and not 12 <= n100 <= 14:
        return few
    return many


def with_norm(value: int, norm: float | None, unit: str = "") -> str:
    """«23 ↓ (обычно 38)» — если отклонение от нормы больше порога, иначе просто число."""
    shown = f"{value} {unit}" if unit else str(value)
    if norm is None or norm <= 0:
        return shown
    dev = (value - norm) / norm
    if abs(dev) <= NORM_THRESHOLD:
        return shown
    return f"{shown} {'↑' if dev > 0 else '↓'} (обычно {round(norm)})"


def _below(value: int, norm: float | None) -> bool:
    return bool(norm) and norm >= 2 and (value - norm) / norm < -NORM_THRESHOLD


def _window(day: str) -> list[str]:
    d = date.fromisoformat(day)
    return [(d - timedelta(days=k)).isoformat() for k in range(NORM_DAYS, 0, -1)]


def gincore_norms(gincore_name: str | None, day: str, daily: list[dict[str, Any]]) -> dict[str, float] | None:
    """Медианы по рабочим дням автора (дни, где у него есть события) или None, если дней мало."""
    if not gincore_name:
        return None
    days = {d for d in _window(day) if d >= GINCORE_NORM_FROM}
    per_day: dict[str, dict[str, int]] = {}
    for r in daily:
        if r.get("source") == "gincore" and r.get("actor") == gincore_name and r.get("day") in days:
            per_day.setdefault(r["day"], {})
            per_day[r["day"]][r.get("kind")] = per_day[r["day"]].get(r.get("kind"), 0) + int(r.get("n") or 0)
    if len(per_day) < NORM_MIN_DAYS:
        return None
    return {key: median(sum(v.get(k, 0) for k in kinds) for v in per_day.values()) for key, _, kinds in GINCORE_METRICS}


def call_norms(manager_id: Any, branch_id: str | None, day: str, daily: list[dict[str, Any]], shifts: list[dict[str, Any]]) -> dict[str, float] | None:
    """Медианы звонков точки (вх., исх., минуты) в дни смен менеджера; смен мало — по всем дням точки."""
    if not branch_id:
        return None
    window = set(_window(day))
    per_day: dict[str, dict[str, float]] = {}
    for r in daily:
        if r.get("source") != "binotel" or r.get("day") not in window or LINES.get(str(r.get("actor"))) != branch_id:
            continue
        v = per_day.setdefault(r["day"], {"in": 0, "out": 0, "min": 0.0})
        if r.get("kind") == "call_in":
            v["in"] += int(r.get("n") or 0)
        elif r.get("kind") == "call_out":
            v["out"] += int(r.get("n") or 0)
        if r.get("kind") in ("call_in", "call_out"):
            v["min"] += int(r.get("duration_sec") or 0) / 60
    mine = {
        s.get("date")
        for s in shifts
        if not s.get("default") and str(s.get("manager_id")) == str(manager_id) and s.get("branch_id") == branch_id
    }
    days = [d for d in per_day if d in mine] if len(mine & set(per_day)) >= NORM_MIN_DAYS else list(per_day)
    if len(days) < NORM_MIN_DAYS:
        return None
    return {k: median(per_day[d][k] for d in days) for k in ("in", "out", "min")}


def _manager_block(m: dict[str, Any], day: str, daily: list[dict[str, Any]], shifts: list[dict[str, Any]], local: dict[str, Any]) -> list[str]:
    events = m.get("events") or []
    my_shifts = m.get("shifts") or []
    branches = [s.get("branch_name") or BRANCH_NAMES.get(s.get("branch_id"), s.get("branch_id") or "") for s in my_shifts]
    place = f"{', '.join(dict.fromkeys(branches))} (смена)" if my_shifts else "без смены"
    loc = local.get(str(m.get("login") or "").lower()) or {}
    has_local = bool(loc.get("reviews_day") or loc.get("google_at") or loc.get("debt"))
    if not events and not has_local:
        return [f"👤 {m.get('name')} — {place}: нет активности" if my_shifts else f"👤 {m.get('name')} — нет активности"]

    lines = [f"👤 {m.get('name')} — {place}"]
    times = [e.get("at") for e in events if e.get("at")]
    if times:
        lines.append(f"⏱ {hm(min(times))} → {hm(max(times))}")

    calls_in = sum(1 for e in events if e.get("kind") == "call_in")
    calls_out = sum(1 for e in events if e.get("kind") == "call_out")
    minutes = round(sum(int(e.get("duration_sec") or 0) for e in events if e.get("kind") in ("call_in", "call_out")) / 60)
    if calls_in or calls_out or my_shifts:
        cn = call_norms(m.get("id"), my_shifts[0].get("branch_id") if my_shifts else None, day, daily, shifts) or {}
        lines.append(
            f"📞 вх. {with_norm(calls_in, cn.get('in'))} · исх. {with_norm(calls_out, cn.get('out'))} · "
            f"{with_norm(minutes, cn.get('min'), 'мин')}"
        )

    gn = gincore_norms(m.get("gincore_name"), day, daily) or {}
    parts = []
    for key, label, kinds in GINCORE_METRICS:
        v = sum(1 for e in events if e.get("source") == "gincore" and e.get("kind") in kinds)
        if v or _below(v, gn.get(key)):
            parts.append(f"{label} {with_norm(v, gn.get(key))}")
    if parts:
        lines.append("🧾 " + " · ".join(parts))

    review = []
    if loc.get("reviews_any"):
        n = int(loc.get("reviews_day") or 0)
        if n:
            will = int(loc.get("reviews_will") or 0)
            review.append(f"отзывы: {n} {plural(n, 'звонок', 'звонка', 'звонков')} (оставят {will})")
        elif str(loc.get("reviews_last") or "")[:10] >= _window(day)[0]:
            # «0 звонков» — только у того, кто обзванивал в последние 2 недели (иначе это не его работа)
            review.append(f"отзывы: 0 звонков (последний {dm(loc.get('reviews_last'))})")
    if loc.get("google_at"):
        review.append(f"Google внесён {hm(loc['google_at'])}")
    if review:
        lines.append("⭐ " + " · ".join(review))

    vit: dict[str, int] = {}
    if loc.get("debt"):
        vit["дебиторка"] = int(loc["debt"])
    for e in events:
        if e.get("kind") == "vitrine_action":
            area = VITRINE_AREAS.get(str(e.get("detail") or "").split(":")[0].strip(), "витрина")
            vit[area] = vit.get(area, 0) + 1
    if vit:
        lines.append("🖥 " + " · ".join(f"{k} {v}" for k, v in vit.items()))

    chats: dict[str, int] = {}
    for e in events:
        if e.get("kind") == "tg_message":
            chats[e.get("chat") or "чат"] = chats.get(e.get("chat") or "чат", 0) + 1
    if chats:
        lines.append("💬 " + " · ".join(f"{k} {v}" for k, v in chats.items()))
    return lines


def build_text(day: str, day_data: dict[str, Any], daily: list[dict[str, Any]], shifts: list[dict[str, Any]], local: dict[str, Any]) -> str:
    d = date.fromisoformat(day)
    out = [f"👥 Менеджеры · {WEEKDAYS[d.weekday()]} {d.strftime('%d.%m')}"]
    for m in day_data.get("managers") or []:
        out.append("")
        out.extend(_manager_block(m, day, daily, shifts, local))

    calls = day_data.get("calls") or {}
    missed = calls.get("missed") or []
    out.append("")
    if missed:
        back = [m for m in missed if m.get("callback_at")]
        waits = [(_dt(m["callback_at"]) - _dt(m["at"])).total_seconds() / 60 for m in back if _dt(m.get("at")) and _dt(m.get("callback_at"))]
        line = f"📞 Пропущено {len(missed)}: перезвонили {len(back)}"
        if waits:
            line += f" (обычно за ~{round(median(waits))} мин)"
        line += f", без перезвона {len(missed) - len(back)}"
        out.append(line)
    else:
        out.append("📞 Пропущенных нет")
    unassigned = calls.get("unassigned") or {}
    if unassigned:
        out.append("📞 Отвечено без менеджера в смене: " + " · ".join(f"{BRANCH_NAMES.get(k, k)} {v}" for k, v in unassigned.items()))
    out.append("↑↓ — отличие от обычного больше 25% (медиана за 2 недели)")
    return "\n".join(out)
