"""Логистика: расходы на развозки и курьеров по кассовым проводкам Gincore (без сети).

Источник — проводки статьи «Почтовые расходы, логистика» по всем кассам.
Проводку заносят в кассу обычно на следующий рабочий день: поездку вторника — в среду,
пятницы/субботы/воскресенья — в понедельник. Поэтому для понедельных графиков считаем
«оценку дня поездки», а помесячные суммы — по дате проводки (как в отчёте Gincore).
"""

from __future__ import annotations

import re
from datetime import date, timedelta
from statistics import median
from typing import Any

NORM_TRIP_DAYS = 2  # идеал: два дня поездок в неделю (Каретный/Сегедская/Левитан/Андрусяк и обратно)
NORM_BASE_WEEKS = 12  # по скольким последним полным неделям считать «типичный день поездок»

# Группы контрагентов, как их записывают в кассе. Делить расходы на «развозки» и «прочее» по ним
# нельзя: до мая 2026 развозки проводили через «курьер» (1000–4000 грн), с июня — через «Поставщик».
KINDS = {
    "supplier": "Поставщик",
    "courier": "Курьер",
    "taxi": "Такси",
    "post": "Новая Почта / доставка",
    "other": "Другое",
}

_ID_DATE_PREFIX = re.compile(r"^\s*\d+\s*,\s*(?:Сегодня|Вчера|\d{1,2}\.\d{2}\.\d{2,4}|\d{1,2}\s+[А-Яа-яЁё]+\.?)\s*", re.I)
_PHONE_RE = re.compile(r"(?<!\d)(?:\+?\s*3\s*8\s*)?(?:\(\s*)?0\s*\d{2}\s*\)?[\s\-.]*\d{3}[\s\-.]*\d{2}[\s\-.]*\d{2}(?!\d)")


def cashbox_of(movement: str) -> str:
    """«579050, Сегодня Каретный new → Почтовые расходы…» → «Каретный new»."""
    left = str(movement or "").split("→", 1)[0]
    return _ID_DATE_PREFIX.sub("", left).strip() or "—"


def branch_of(cashbox: str) -> str:
    c = cashbox.lower()
    if "каретн" in c:
        return "Каретный"
    if "сегед" in c:
        return "Сегедская"
    if "левитан" in c:
        return "Левитан"
    return "Прочие кассы"


def kind_of(contractor: str) -> str:
    c = str(contractor or "").lower()
    if "поставщик" in c or "постачальн" in c:
        return "supplier"
    if "курьер" in c or "кур'єр" in c or "курʼєр" in c:
        return "courier"
    if "такси" in c or "таксі" in c:
        return "taxi"
    if "почт" in c or "доставк" in c:
        return "post"
    return "other"


def trip_date(posted: date) -> date:
    """Оценка дня поездки: предыдущий день; понедельничная проводка — за пятницу–воскресенье."""
    wd = posted.weekday()  # 0 = пн
    if wd == 0:
        return posted - timedelta(days=3)  # пятница прошлой недели (пт–вс)
    return posted - timedelta(days=1)


def week_start(d: date) -> date:
    return d - timedelta(days=d.weekday())


def scrub_note(note: Any) -> str:
    return _PHONE_RE.sub("[скрыто]", str(note or "")).strip()[:120]


def normalize_rows(raw_rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Строки парсера Gincore → записи модуля (только расходы, без персональных данных)."""
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for r in raw_rows or []:
        rid = str(r.get("id") or "").strip()
        iso = r.get("date_iso")
        if not rid or not iso or rid in seen:
            continue
        seen.add(rid)
        expense = float(r.get("expense") or 0)
        income = float(r.get("income") or 0)
        amount = round(expense - income, 2)  # возврат/сторно уменьшает расход
        if abs(amount) < 0.005:
            continue
        posted = date.fromisoformat(str(iso)[:10])
        trip = trip_date(posted)
        cashbox = cashbox_of(r.get("movement"))
        note = scrub_note(r.get("note"))
        out.append(
            {
                "id": rid,
                "posted": posted.isoformat(),
                "trip": trip.isoformat(),
                "week": week_start(trip).isoformat(),
                "month": posted.isoformat()[:7],
                "cashbox": cashbox,
                "branch": branch_of(cashbox),
                "contractor": str(r.get("contractor") or "").strip() or "—",
                "kind": kind_of(r.get("contractor")),
                "amount": amount,
                "note": note,
            }
        )
    out.sort(key=lambda x: (x["posted"], x["id"]))
    return out


def _sum(rows: list[dict[str, Any]]) -> float:
    return round(sum(r["amount"] for r in rows), 2)


def _by(rows: list[dict[str, Any]], key: str) -> dict[str, float]:
    acc: dict[str, float] = {}
    for r in rows:
        acc[r[key]] = round(acc.get(r[key], 0.0) + r["amount"], 2)
    return acc


def build_stats(rows: list[dict[str, Any]], *, today: date) -> dict[str, Any]:
    """Понедельные и помесячные ряды, норма, сводка для витрины."""
    this_week = week_start(today).isoformat()
    weeks_keys = sorted({r["week"] for r in rows})
    weeks: list[dict[str, Any]] = []
    for wk in weeks_keys:
        wr = [r for r in rows if r["week"] == wk]
        trip_days = sorted({r["trip"] for r in wr})
        weeks.append(
            {
                "week": wk,
                "week_end": (date.fromisoformat(wk) + timedelta(days=6)).isoformat(),
                "partial": wk == this_week,
                "total": _sum(wr),
                "by_kind": {k: _sum([r for r in wr if r["kind"] == k]) for k in KINDS},
                "by_branch": _by(wr, "branch"),
                "count": len(wr),
                "trip_days": len(trip_days),
                "trip_day_list": trip_days,
            }
        )

    # Типичная стоимость дня поездок — медиана расходов за день по последним полным неделям
    full = [w for w in weeks if not w["partial"]][-NORM_BASE_WEEKS:]
    day_costs: list[float] = []
    for w in full:
        for d in w["trip_day_list"]:
            day_costs.append(_sum([r for r in rows if r["trip"] == d]))
    day_cost = round(median(day_costs), 2) if day_costs else None
    norm_week = round(day_cost * NORM_TRIP_DAYS, 2) if day_cost else None
    for w in weeks:
        w["norm"] = norm_week
        w["over_norm"] = round(w["total"] - norm_week, 2) if norm_week is not None else None
        w["days_over"] = max(0, w["trip_days"] - NORM_TRIP_DAYS)

    months_keys = sorted({r["month"] for r in rows})
    months = []
    for mk in months_keys:
        mr = [r for r in rows if r["month"] == mk]
        mweeks = [w for w in weeks if w["week"][:7] == mk and not w["partial"]]
        months.append(
            {
                "month": mk,
                "total": _sum(mr),
                "by_kind": {k: _sum([r for r in mr if r["kind"] == k]) for k in KINDS},
                "by_branch": _by(mr, "branch"),
                "count": len(mr),
                "trip_days": len({r["trip"] for r in mr}),
                "avg_week": round(sum(w["total"] for w in mweeks) / len(mweeks), 2) if mweeks else None,
            }
        )

    cur_month = today.isoformat()[:7]
    prev_month = (today.replace(day=1) - timedelta(days=1)).isoformat()[:7]
    by_month = {m["month"]: m for m in months}
    last_full = full[-4:]
    summary = {
        "today": today.isoformat(),
        "month": cur_month,
        "month_total": by_month.get(cur_month, {}).get("total", 0.0),
        "prev_month": prev_month,
        "prev_month_total": by_month.get(prev_month, {}).get("total", 0.0),
        "day_cost": day_cost,
        "norm_week": norm_week,
        "norm_trip_days": NORM_TRIP_DAYS,
        "avg_week_4": round(sum(w["total"] for w in last_full) / len(last_full), 2) if last_full else None,
        "avg_trip_days_4": round(sum(w["trip_days"] for w in last_full) / len(last_full), 1) if last_full else None,
        "weeks_over_norm_4": sum(1 for w in last_full if norm_week is not None and w["total"] > norm_week),
        "over_norm_4": round(sum(max(0.0, w["total"] - norm_week) for w in last_full), 2) if last_full and norm_week else None,
        "current_week": next((w for w in weeks if w["partial"]), None),
    }
    return {
        "kinds": KINDS,
        "summary": summary,
        "weeks": weeks,
        "months": months,
        "by_cashbox": _by(rows, "cashbox"),
        "recent": [
            {k: r[k] for k in ("posted", "trip", "cashbox", "branch", "contractor", "kind", "amount", "note")}
            for r in rows[-80:][::-1]
        ],
    }
