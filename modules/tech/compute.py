"""Техотдел: чистые расчёты (без БД и сети). Тесты: tests/test_tech.py

Источники только читаются:
- выработка — суммы «стоимость ремонта» (total_repair) по листам выработки (лист = месяц);
- скорость — метрики заказов «Качества» (приёмка → согласование → готов), накапливаются между пересборками;
- подсказки — рабочие заказы «Качества» и история ремонтов (только №, устройство, статус, сумма — без клиента).
"""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta
from statistics import median
from typing import Any, Iterable

PARTS_STATUSES = {"Ожидает запчастей", "Ждем запч с Китая"}
CLIENT_WAIT_STATUSES = {"На согласовании", "Не дозвонились", "Ждем оплату"}
WORK_STATUSES = {"Принят в ремонт", "В процессе ремонта", "На диагностике", "Принят на доработку"}
READY_STATUSES = {"Готов", "Готов частично", "У курьера ГОТОВ", "Выдан", "Ждем оплату"}
REFUSAL_STATUSES = {
    "Клиент отказался",
    "Не подлежит ремонту",
    "Собран на возврат",
    "Собираем на возврат",
    "У курьера БЕЗ РЕМОНТ",
    "Переведен в донор",
    "Выдан без ремонта",
}
HUNG_DAYS = 10
TARGETS = {"diag": 3, "repair": 2, "cycle": 5}
PHONE_RE = re.compile(r"(?:\+?38)?0\d{2}[\s\-()]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2}")


def _d(v: Any) -> date | None:
    if not v:
        return None
    if isinstance(v, date) and not isinstance(v, datetime):
        return v
    s = str(v)[:10]
    try:
        return date.fromisoformat(s)
    except ValueError:
        return None


def month_of_sheet(title: Any) -> str | None:
    """«202612(09-15)» → «2026-12»."""
    m = re.match(r"\s*(20\d{2})(0[1-9]|1[0-2])", str(title or ""))
    return f"{m.group(1)}-{m.group(2)}" if m else None


def clean_device(v: Any, limit: int = 80) -> str:
    s = PHONE_RE.sub("…", re.sub(r"\s+", " ", str(v or "")).strip())
    return s[:limit]


def output_by_month(rows: Iterable[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Выработка по месяцам: сумма стоимости ремонтов всех мастеров (включая аутсорс)."""
    out: dict[str, dict[str, Any]] = {}
    for r in rows:
        month = month_of_sheet(r.get("sheet_title"))
        if not month:
            continue
        try:
            amount = float(r.get("total_repair") or 0)
        except (TypeError, ValueError):
            amount = 0.0
        m = out.setdefault(month, {"total": 0.0, "count": 0})
        m["total"] += amount
        m["count"] += 1
    for m in out.values():
        m["total"] = round(m["total"])
    return dict(sorted(out.items()))


def workdays(start: date, end: date) -> int:
    """Рабочие дни пн–сб включительно."""
    if end < start:
        return 0
    n, d = 0, start
    while d <= end:
        if d.weekday() < 6:
            n += 1
        d += timedelta(days=1)
    return n


def month_bounds(month: str) -> tuple[date, date]:
    y, m = int(month[:4]), int(month[5:7])
    first = date(y, m, 1)
    nxt = date(y + (m == 12), m % 12 + 1, 1)
    return first, nxt - timedelta(days=1)


def forecast(total: float, month: str, as_of: date) -> dict[str, Any]:
    """Прогноз на конец месяца по темпу рабочих дней (пн–сб). as_of — последний учтённый день."""
    first, last = month_bounds(month)
    as_of = min(max(as_of, first), last)
    done = max(1, workdays(first, as_of))
    all_days = workdays(first, last)
    return {
        "workdays_done": done,
        "workdays_total": all_days,
        "per_day": round(total / done),
        "forecast": round(total / done * all_days),
    }


def add_day_point(points: dict[str, dict[str, float]], month: str, day: date, total: float) -> dict[str, dict[str, float]]:
    """Накопительная выработка месяца по дням пересборок (для графика)."""
    out = {k: dict(v) for k, v in (points or {}).items()}
    out.setdefault(month, {})[day.isoformat()] = round(total)
    # храним 14 месяцев
    for k in sorted(out)[:-14]:
        out.pop(k, None)
    return out


def parts_wait_days(feed: Iterable[dict[str, Any]], start: date | None, end: date | None) -> int:
    """Сколько дней между start и end заказ стоял в статусах ожидания запчастей (по ленте)."""
    if not start or not end:
        return 0
    events = sorted(
        ((d, str(e.get("status_name"))) for e in (feed or []) if e.get("status_name") and (d := _d(e.get("date_iso")))),
        key=lambda x: x[0],
    )
    total, since = 0, None
    for d, st in events:
        if st in PARTS_STATUSES:
            if since is None:
                since = max(d, start)
        elif since is not None:
            total += max(0, (min(d, end) - since).days)
            since = None
    if since is not None:
        total += max(0, (end - since).days)
    return total


def ready_record(o: dict[str, Any], feed: list[dict[str, Any]], seen: date) -> dict[str, Any] | None:
    """Запись для накопителя скорости; None, если заказ ещё без согласования."""
    accepted = _d(o.get("accepted_at"))
    agreement = _d(o.get("agreement_at"))
    if not accepted or not agreement:
        return None
    ready = _d(o.get("ready_at")) if o.get("is_ready") else None
    return {
        "order_id": str(o.get("order_id")),
        "accepted": accepted.isoformat(),
        "agreement": agreement.isoformat(),
        "ready": ready.isoformat() if ready else None,
        "rework": int(o.get("rework_count") or 0) > 0,
        "parts_days": parts_wait_days(feed, agreement, ready or seen),
        "last_seen": seen.isoformat(),
        "estimated": False,
    }


READY_FEED_STATUSES = {"Готов", "Готов частично", "У курьера ГОТОВ"}


def first_ready_date(feed: Iterable[dict[str, Any]], after: date | None) -> date | None:
    """Первая дата перехода в «Готов» по ленте (после согласования)."""
    days = sorted(
        d
        for e in (feed or [])
        if str(e.get("status_name") or "") in READY_FEED_STATUSES and (d := _d(e.get("date_iso"))) and (not after or d >= after)
    )
    return days[0] if days else None


def backfill_record(order_id: str, accepted_at: Any, metrics: dict[str, Any], feed: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Запись скорости по закрытому заказу (разовая дозагрузка из карточки Gincore)."""
    accepted = _d(accepted_at)
    agreement = _d(metrics.get("agreement_at"))
    if not accepted or not agreement:
        return None
    ready = first_ready_date(feed, agreement) or _d(metrics.get("ready_at"))
    estimated = False
    if not ready:
        ready = _d(metrics.get("closed_at"))
        estimated = True
    if not ready or ready < agreement:
        return None
    return {
        "order_id": str(order_id),
        "accepted": accepted.isoformat(),
        "agreement": agreement.isoformat(),
        "ready": ready.isoformat(),
        "rework": int(metrics.get("rework_count") or 0) > 0,
        "parts_days": parts_wait_days(feed, agreement, ready),
        "last_seen": ready.isoformat(),
        "estimated": estimated,
        "backfill": True,
    }


def backfill_candidates(history: Iterable[dict[str, Any]], store: dict[str, Any], today: date, days: int = 70, limit: int = 600) -> list[dict[str, Any]]:
    """Закрытые заказы, принятые за последние `days` дней, которых ещё нет в накопителе."""
    since = (today - timedelta(days=days)).isoformat()
    done = {"Выдан", "Готов", "Готов частично", "У курьера ГОТОВ"}
    out = [
        r
        for r in history
        if str(r.get("status") or "") in done
        and str(r.get("accepted_at") or "") >= since
        and not (store.get(str(r.get("order_id"))) or {}).get("ready")
    ]
    out.sort(key=lambda r: str(r.get("accepted_at")), reverse=True)
    return out[:limit]


def merge_ready_store(
    store: dict[str, dict[str, Any]], current: dict[str, dict[str, Any]], today: date, keep_days: int = 200
) -> dict[str, dict[str, Any]]:
    """Накопитель заказов для скорости. Заказ, пропавший из рабочих без даты «готов», считаем готовым
    в день, когда видели его последним (оценка, флаг estimated)."""
    out = {k: dict(v) for k, v in (store or {}).items()}
    for oid, rec in current.items():
        prev = out.get(oid) or {}
        out[oid] = {**prev, **rec}
    for oid, rec in out.items():
        if oid not in current and not rec.get("ready"):
            rec["ready"] = rec.get("last_seen")
            rec["estimated"] = True
    cutoff = (today - timedelta(days=keep_days)).isoformat()
    return {k: v for k, v in out.items() if (v.get("ready") or v.get("last_seen") or "") >= cutoff}


def _week(d: date) -> date:
    return d - timedelta(days=d.weekday())


def speed_stats(store: dict[str, dict[str, Any]], today: date, weeks: int = 12) -> dict[str, Any]:
    """Скорость по неделям готовности: медианы диагностики, ремонта без ЗЧ и полного цикла. Доработки — отдельно."""
    buckets: dict[str, dict[str, list[int]]] = {}
    recent: dict[str, list[int]] = {"diag": [], "repair": [], "cycle": []}
    since4 = _week(today) - timedelta(weeks=4)
    start = _week(today) - timedelta(weeks=weeks - 1)
    reworks = 0
    for rec in store.values():
        ready = _d(rec.get("ready"))
        acc, agr = _d(rec.get("accepted")), _d(rec.get("agreement"))
        if not ready or not acc or not agr or ready < start:
            continue
        if rec.get("rework"):
            reworks += 1
            continue
        vals = {
            "diag": max(0, (agr - acc).days),
            "repair": max(0, (ready - agr).days - int(rec.get("parts_days") or 0)),
            "cycle": max(0, (ready - acc).days),
        }
        wk = _week(ready).isoformat()
        b = buckets.setdefault(wk, {"diag": [], "repair": [], "cycle": []})
        for k, v in vals.items():
            b[k].append(v)
            if ready >= since4:
                recent[k].append(v)

    def med(xs: list[int]) -> float | None:
        return round(float(median(xs)), 1) if xs else None

    week_list = []
    d = start
    while d <= _week(today):
        b = buckets.get(d.isoformat(), {"diag": [], "repair": [], "cycle": []})
        week_list.append({"week": d.isoformat(), "count": len(b["cycle"]), **{k: med(v) for k, v in b.items()}})
        d += timedelta(weeks=1)
    return {
        "targets": TARGETS,
        "last4": {k: med(v) for k, v in recent.items()},
        "last4_count": len(recent["cycle"]),
        "last4_ok": {k: (sum(1 for x in v if x <= TARGETS[k]) / len(v) if v else None) for k, v in recent.items()},
        "weeks": week_list,
        "reworks_excluded": reworks,
    }


def hung_orders(working: Iterable[dict[str, Any]], today: date, order_url=None, limit: int = 10) -> list[dict[str, Any]]:
    """Зависшие: в работе дольше HUNG_DAYS дней с приёмки; ожидание клиента и запчастей не считаем."""
    out = []
    for o in working:
        st = str(o.get("status") or "")
        if st not in WORK_STATUSES:
            continue
        acc = _d(o.get("accepted_at"))
        if not acc:
            continue
        days = (today - acc).days
        if days <= HUNG_DAYS:
            continue
        oid = str(o.get("order_id"))
        out.append(
            {
                "ticket": oid,
                "device": clean_device(o.get("device")),
                "status": st,
                "master": o.get("engineer") or o.get("master_name") or None,
                "days": days,
                "url": order_url(oid) if order_url else None,
            }
        )
    out.sort(key=lambda x: -x["days"])
    return out[:limit]


def refusals(history: Iterable[dict[str, Any]], today: date, order_url=None, days: int = 21, limit: int = 20) -> list[dict[str, Any]]:
    """Свежие отказы / «без ремонта» — кандидаты превратить в ремонт."""
    since = today - timedelta(days=days)
    out = []
    for r in history:
        st = str(r.get("status") or "")
        acc = _d(r.get("accepted_at"))
        if st not in REFUSAL_STATUSES or not acc or acc < since:
            continue
        oid = str(r.get("order_id"))
        out.append(
            {
                "ticket": oid,
                "device": clean_device(r.get("device")),
                "status": st,
                "accepted_at": acc.isoformat(),
                "url": order_url(oid) if order_url else None,
            }
        )
    out.sort(key=lambda x: x["accepted_at"], reverse=True)
    return out[:limit]


def ticket_index(working: Iterable[dict[str, Any]], history: Iterable[dict[str, Any]], today: date, months: int = 4) -> dict[str, list[Any]]:
    """№ → [устройство, статус, сумма] для подсказки в форме. Только данные квитанции, без клиента."""
    since = (today - timedelta(days=31 * months)).isoformat()
    idx: dict[str, list[Any]] = {}
    for r in history:
        if str(r.get("accepted_at") or "") < since:
            continue
        try:
            cost = round(float(r.get("cost") or 0))
        except (TypeError, ValueError):
            cost = 0
        idx[str(r.get("order_id"))] = [clean_device(r.get("device"), 60), str(r.get("status") or ""), cost]
    for o in working:
        try:
            cost = round(float(o.get("repair_cost") or 0))
        except (TypeError, ValueError):
            cost = 0
        idx[str(o.get("order_id"))] = [clean_device(o.get("device"), 60), str(o.get("status") or ""), cost]
    return idx


def build_snapshot(
    *,
    vyr_rows: list[dict[str, Any]],
    day_points: dict[str, dict[str, float]],
    working: list[dict[str, Any]],
    history: list[dict[str, Any]],
    ready_store: dict[str, dict[str, Any]],
    today: date,
    order_url=None,
) -> dict[str, Any]:
    months = output_by_month(vyr_rows)
    cur = today.strftime("%Y-%m")
    as_of = today - timedelta(days=1)
    cur_total = (months.get(cur) or {}).get("total", 0)
    return {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "today": today.isoformat(),
        "output": {
            "months": months,
            "current_month": cur,
            "current": {"total": cur_total, **forecast(cur_total, cur, as_of)} if cur_total else {"total": 0, **forecast(0, cur, as_of)},
            "days": day_points,
        },
        "speed": speed_stats(ready_store, today),
        "hung": hung_orders(working, today, order_url),
        "hung_total": len(hung_orders(working, today, None, limit=10_000)),
        "refusals": refusals(history, today, order_url),
        "tickets": ticket_index(working, history, today),
    }
