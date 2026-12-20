"""Техотдел: чистые расчёты (без БД и сети). Тесты: tests/test_tech.py

Источники только читаются:
- выработка — столбец «В отчете» (report_amount) недельных листов выработки; месяц листа — по периоду в имени;
- скорость — ленты заказов Gincore (как в «Качестве»): назначение мастера → согласование → «Готов»;
- подсказки — рабочие заказы «Качества», история ремонтов и карточки отказов (только №, устройство, статус, суммы).
"""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta
from statistics import median
from typing import Any, Iterable

PARTS_STATUSES = {"Ожидает запчастей", "Ждем запч с Китая"}
WORK_STATUSES = {"Принят в ремонт", "В процессе ремонта", "На диагностике", "Принят на доработку"}
READY_FEED_STATUSES = {"Готов", "Готов частично", "У курьера ГОТОВ"}
# отказы, которые ещё у нас и которые можно попробовать превратить в ремонт
REFUSAL_STATUSES = {"Клиент отказался", "Не подлежит ремонту"}
HUNG_MIN, HUNG_SAVE_MAX, HUNG_OLD = 10, 60, 90
TARGETS = {"diag": 3, "repair": 2, "cycle": 5}
NULL_SHARE_MAX = 0.05
PHONE_RE = re.compile(r"(?:\+?38)?0\d{2}[\s\-()]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2}")
SHEET_RE = re.compile(r"^\s*!?(\d{4})(\d{2})(\d{2})?\((\d{2})-(\d{2})\)\s*$")


def _d(v: Any) -> date | None:
    if not v:
        return None
    if isinstance(v, date) and not isinstance(v, datetime):
        return v
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        return None


def _num(v: Any) -> float | None:
    try:
        return None if v is None or v == "" else float(v)
    except (TypeError, ValueError):
        return None


def clean_text(v: Any, limit: int = 80) -> str:
    s = PHONE_RE.sub("…", re.sub(r"\s+", " ", str(v or "")).strip())
    return s[:limit]


clean_device = clean_text


# ---------- листы выработки ----------
def _shift_month(y: int, m: int, k: int) -> tuple[int, int]:
    n = y * 12 + (m - 1) + k
    return n // 12, n % 12 + 1


def sheet_period(title: Any) -> tuple[str, date, date] | None:
    """(месяц, начало, конец) периода листа.

    «202612(09-15)» → декабрь 2026, 9–15.
    Старый формат «20251101(24-31)»: в имени дата создания; если первый день периода больше дня создания,
    период относится к прошлому месяцу (24–31 октября).
    """
    m = SHEET_RE.match(str(title or ""))
    if not m:
        return None
    y, mo, d, a, b = m.groups()
    y, mo, a, b = int(y), int(mo), int(a), int(b)
    if d and a > int(d):
        y, mo = _shift_month(y, mo, -1)
    try:
        start = date(y, mo, a)
    except ValueError:
        return None
    if b >= a:
        last = month_bounds(f"{y}-{mo:02d}")[1].day
        end = date(y, mo, min(b, last))
    else:  # период переходит в следующий месяц: (28-03)
        ny, nm = _shift_month(y, mo, 1)
        end = date(ny, nm, b)
    return f"{y}-{mo:02d}", start, end


def month_of_sheet(title: Any) -> str | None:
    p = sheet_period(title)
    return p[0] if p else None


def month_bounds(month: str) -> tuple[date, date]:
    y, m = int(month[:4]), int(month[5:7])
    first = date(y, m, 1)
    ny, nm = _shift_month(y, m, 1)
    return first, date(ny, nm, 1) - timedelta(days=1)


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


def output_by_month(rows: Iterable[dict[str, Any]], sheet_titles: Iterable[str] = (), today: date | None = None) -> dict[str, dict[str, Any]]:
    """Выработка по месяцам = сумма «В отчете» всех мастеров. С раскладкой по листам и мастерам и проверкой полноты.

    Месяц полный, если периоды листов покрывают все его дни (текущий — до последнего дня с листом)
    и строк без суммы не больше 5%.
    """
    today = today or date.today()
    cur = today.strftime("%Y-%m")
    months: dict[str, dict[str, Any]] = {}
    covered: dict[str, set[date]] = {}

    def month_rec(month: str) -> dict[str, Any]:
        return months.setdefault(month, {"total": 0.0, "count": 0, "null_count": 0, "sheets": {}, "masters": {}})

    def cover(title: str, with_rows: bool) -> tuple[str, date, date] | None:
        """Период листа считается покрытым, только если в листе есть строки (пустой лист = данных нет)."""
        p = sheet_period(title)
        if not p:
            return None
        month, start, end = p
        if with_rows:
            d = start
            while d <= end:
                covered.setdefault(d.strftime("%Y-%m"), set()).add(d)
                d += timedelta(days=1)
        rec = month_rec(month)
        rec["sheets"].setdefault(title, {"title": title, "rows": 0, "sum": 0.0, "null": 0, "start": start.isoformat(), "end": end.isoformat()})
        return p

    for t in sheet_titles:
        cover(str(t), False)
    for r in rows:
        title = str(r.get("sheet_title") or "")
        p = cover(title, True)
        if not p:
            continue
        rec = month_rec(p[0])
        sh = rec["sheets"][title]
        amount = _num(r.get("report_amount"))
        rec["count"] += 1
        sh["rows"] += 1
        master = str(r.get("master") or "—").strip() or "—"
        ms = rec["masters"].setdefault(master, {"name": master, "rows": 0, "sum": 0.0})
        ms["rows"] += 1
        if amount is None:
            rec["null_count"] += 1
            sh["null"] += 1
            continue
        rec["total"] += amount
        sh["sum"] += amount
        ms["sum"] += amount

    out: dict[str, dict[str, Any]] = {}
    for month in sorted(months):
        rec = months[month]
        first, last = month_bounds(month)
        days = covered.get(month, set())
        last_cov = max(days) if days else None
        upto = last if month < cur else (last_cov or first)
        gaps = []
        d = first
        while d <= upto:
            if d not in days:
                gaps.append(d)
            d += timedelta(days=1)
        null_share = rec["null_count"] / rec["count"] if rec["count"] else 0
        reasons = []
        empty = [s["title"] for s in rec["sheets"].values() if not s["rows"]]
        if gaps:
            reasons.append(f"нет данных за {_ranges(gaps)}" + (f" (пустые листы: {', '.join(empty)})" if empty else ""))
        if null_share > NULL_SHARE_MAX:
            reasons.append(f"{rec['null_count']} строк без суммы «В отчете»")
        if not rec["count"]:
            reasons.append("нет строк")
        out[month] = {
            "total": round(rec["total"]),
            "count": rec["count"],
            "null_count": rec["null_count"],
            "complete": not reasons,
            "in_progress": month == cur,
            "reasons": reasons,
            "covered_to": last_cov.isoformat() if last_cov else None,
            "sheets": sorted(
                ({**s, "sum": round(s["sum"])} for s in rec["sheets"].values()), key=lambda s: s["start"]
            ),
            "masters": sorted(({**m, "sum": round(m["sum"])} for m in rec["masters"].values()), key=lambda m: -m["sum"]),
        }
    return out


def _ranges(days: list[date]) -> str:
    """[1,2,3,7] → «1–3, 7 дек»."""
    if not days:
        return ""
    parts, start, prev = [], days[0], days[0]
    for d in days[1:] + [None]:
        if d is not None and (d - prev).days == 1:
            prev = d
            continue
        parts.append(f"{start.day}" if start == prev else f"{start.day}–{prev.day}")
        if d is not None:
            start = prev = d
    return ", ".join(parts) + days[0].strftime(".%m")


def forecast(total: float, month: str, as_of: date) -> dict[str, Any]:
    """Прогноз на конец месяца по темпу рабочих дней (пн–сб). as_of — последний день, за который есть лист."""
    first, last = month_bounds(month)
    as_of = min(max(as_of, first), last)
    done = max(1, workdays(first, as_of))
    all_days = workdays(first, last)
    return {
        "as_of": as_of.isoformat(),
        "workdays_done": done,
        "workdays_total": all_days,
        "workdays_left": max(0, all_days - done),
        "per_day": round(total / done),
        "forecast": round(total / done * all_days),
    }


def add_day_point(points: dict[str, dict[str, float]], month: str, day: date, total: float) -> dict[str, dict[str, float]]:
    out = {k: dict(v) for k, v in (points or {}).items()}
    out.setdefault(month, {})[day.isoformat()] = round(total)
    for k in sorted(out)[:-14]:
        out.pop(k, None)
    return out


# ---------- скорость ----------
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


def first_ready_date(feed: Iterable[dict[str, Any]], after: date | None) -> date | None:
    days = sorted(
        d
        for e in (feed or [])
        if str(e.get("status_name") or "") in READY_FEED_STATUSES and (d := _d(e.get("date_iso"))) and (not after or d >= after)
    )
    return days[0] if days else None


def _record(order_id: Any, accepted: date, metrics: dict[str, Any], feed: list[dict[str, Any]], ready: date | None, seen: date, **extra: Any) -> dict[str, Any]:
    agreement = _d(metrics.get("agreement_at"))
    diag_start = _d(metrics.get("master_assigned_at")) or accepted
    return {
        "order_id": str(order_id),
        "accepted": accepted.isoformat(),
        "diag_start": diag_start.isoformat(),
        "agreement": agreement.isoformat() if agreement else None,
        "ready": ready.isoformat() if ready else None,
        "rework": int(metrics.get("rework_count") or 0) > 0,
        "parts_days": parts_wait_days(feed, agreement or accepted, ready or seen),
        "last_seen": seen.isoformat(),
        "estimated": False,
        **extra,
    }


def ready_record(o: dict[str, Any], feed: list[dict[str, Any]], seen: date) -> dict[str, Any] | None:
    """Заказ «Качества» в накопитель скорости (метрики — те же, что в «Качестве»)."""
    accepted = _d(o.get("accepted_at"))
    if not accepted:
        return None
    ready = (_d(o.get("ready_at")) if o.get("is_ready") else None) or None
    return _record(o.get("order_id"), accepted, o, feed, ready, seen)


def backfill_record(order_id: str, accepted_at: Any, metrics: dict[str, Any], feed: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Закрытый заказ из карточки Gincore: дата «Готов» — первый переход в «Готов» по ленте."""
    accepted = _d(accepted_at)
    if not accepted:
        return None
    agreement = _d(metrics.get("agreement_at"))
    ready = first_ready_date(feed, agreement or accepted) or _d(metrics.get("ready_at"))
    estimated = False
    if not ready:
        ready = _d(metrics.get("closed_at"))
        estimated = True
    if not ready or ready < accepted:
        return None
    rec = _record(order_id, accepted, metrics, feed, ready, ready, backfill=True)
    rec["estimated"] = estimated
    return rec


def backfill_candidates(
    vyr_rows: Iterable[dict[str, Any]], history: Iterable[dict[str, Any]], store: dict[str, Any], today: date, days: int = 63, limit: int = 900
) -> list[str]:
    """Квитанции для разовой дозагрузки: все из листов выработки за последние `days` дней
    (отремонтированные) и закрытые из истории, которых ещё нет в накопителе."""
    since = today - timedelta(days=days)
    out: dict[str, str] = {}
    for r in vyr_rows:
        p = sheet_period(r.get("sheet_title"))
        tk = str(r.get("ticket") or "").strip()
        if p and p[2] >= since and tk.isdigit():
            out[tk] = p[2].isoformat()
    done = {"Выдан", "Готов", "Готов частично", "У курьера ГОТОВ"}
    for r in history:
        acc = str(r.get("accepted_at") or "")
        if str(r.get("status") or "") in done and acc >= (since - timedelta(days=30)).isoformat():
            out.setdefault(str(r.get("order_id")), acc)
    todo = [t for t in out if not (store.get(t) or {}).get("ready")]
    todo.sort(key=lambda t: out[t], reverse=True)
    return todo[:limit]


def merge_ready_store(store: dict[str, dict[str, Any]], current: dict[str, dict[str, Any]], today: date, keep_days: int = 200) -> dict[str, dict[str, Any]]:
    """Накопитель. Заказ, пропавший из рабочих без даты «готов», считаем готовым в день,
    когда видели его последним (оценка, флаг estimated). Уже известную дату «готов» не затираем."""
    out = {k: dict(v) for k, v in (store or {}).items()}
    for oid, rec in current.items():
        prev = out.get(oid) or {}
        merged = {**prev, **rec}
        if prev.get("ready") and not rec.get("ready") and prev.get("backfill"):
            merged["ready"] = prev["ready"]
        out[oid] = merged
    for oid, rec in out.items():
        if oid not in current and not rec.get("ready"):
            rec["ready"] = rec.get("last_seen")
            rec["estimated"] = True
    cutoff = (today - timedelta(days=keep_days)).isoformat()
    return {k: v for k, v in out.items() if (v.get("ready") or v.get("last_seen") or "") >= cutoff}


def _week(d: date) -> date:
    return d - timedelta(days=d.weekday())


def _med(xs: list[int]) -> float | None:
    return round(float(median(xs)), 1) if xs else None


def _values(rec: dict[str, Any]) -> dict[str, int] | None:
    ready, acc = _d(rec.get("ready")), _d(rec.get("accepted"))
    if not ready or not acc:
        return None
    out = {"cycle": max(0, (ready - acc).days)}
    agr = _d(rec.get("agreement"))
    start = _d(rec.get("diag_start")) or acc
    if agr:
        out["diag"] = max(0, (agr - start).days)
        out["repair"] = max(0, (ready - agr).days - int(rec.get("parts_days") or 0))
    return out


def speed_stats(store: dict[str, dict[str, Any]], today: date, weeks: int = 12) -> dict[str, Any]:
    """Медианы скорости. Диагностика — от назначения мастера до согласования (как в «Качестве»),
    ремонт — от согласования до «Готов» без ожидания запчастей, весь путь — от приёмки до «Готов».
    Доработки исключаются; заказы без даты согласования идут только в «весь путь»."""
    keys = ("diag", "repair", "cycle")
    since4 = today - timedelta(days=28)
    start = _week(today) - timedelta(weeks=weeks - 1)
    recent: dict[str, list[int]] = {k: [] for k in keys}
    buckets: dict[str, dict[str, list[int]]] = {}
    by_month: dict[str, dict[str, list[int]]] = {}
    reworks = no_agreement = estimated = 0
    for rec in store.values():
        vals = _values(rec)
        if not vals:
            continue
        ready = _d(rec["ready"])
        if rec.get("rework"):
            if ready >= since4:
                reworks += 1
            continue
        mk = ready.strftime("%Y-%m")
        mb = by_month.setdefault(mk, {k: [] for k in keys})
        for k, v in vals.items():
            mb[k].append(v)
        if ready < start:
            continue
        wb = buckets.setdefault(_week(ready).isoformat(), {k: [] for k in keys})
        for k, v in vals.items():
            wb[k].append(v)
        if ready >= since4:
            for k, v in vals.items():
                recent[k].append(v)
            if "diag" not in vals:
                no_agreement += 1
            if rec.get("estimated"):
                estimated += 1

    week_list, d = [], start
    while d <= _week(today):
        b = buckets.get(d.isoformat(), {k: [] for k in keys})
        week_list.append({"week": d.isoformat(), "count": len(b["cycle"]), **{k: _med(v) for k, v in b.items()}})
        d += timedelta(weeks=1)
    cur = today.strftime("%Y-%m")
    py, pm = _shift_month(today.year, today.month, -1)
    prev = f"{py}-{pm:02d}"
    months = {m: {"count": len(v["cycle"]), **{k: _med(x) for k, x in v.items()}} for m, v in sorted(by_month.items())[-6:]}
    prev_m = months.get(prev) or {}
    goals = {}
    for k in keys:
        base = prev_m.get(k)
        if base is not None and (prev_m.get("count") or 0) >= 15:
            goals[k] = max(TARGETS[k], round(base * 0.8 * 2) / 2)  # −20%, шаг полдня, не лучше конечной цели
    return {
        "targets": TARGETS,
        "goals": goals,
        "goal_base_month": prev if goals else None,
        "last4": {k: _med(v) for k, v in recent.items()},
        "last4_count": len(recent["cycle"]),
        "last4_counts": {k: len(v) for k, v in recent.items()},
        "last4_ok": {k: (sum(1 for x in v if x <= TARGETS[k]) / len(v) if v else None) for k, v in recent.items()},
        "last4_goal_ok": {k: (sum(1 for x in v if x <= goals[k]) / len(v) if v and k in goals else None) for k, v in recent.items()},
        "no_agreement": no_agreement,
        "estimated": estimated,
        "weeks": week_list,
        "months": months,
        "current_month": cur,
        "reworks_excluded": reworks,
    }


# ---------- подсказки ----------
def days_in_status(feed: Iterable[dict[str, Any]], today: date) -> int | None:
    last = None
    for e in feed or []:
        if e.get("status_name") and (d := _d(e.get("date_iso"))):
            last = d if last is None or d > last else last
    return (today - last).days if last else None


def hung_orders(
    working: Iterable[dict[str, Any]], today: date, order_url=None, feeds: dict[str, list[dict[str, Any]]] | None = None
) -> dict[str, Any]:
    """Зависшие: в работе дольше 10 дней с приёмки (ожидание клиента и запчастей не считаем).
    «Можно спасти» — 10–60 дней, по сумме заказа; «давние» — больше 60 дней, вопрос к управляющей."""
    save, old = [], []
    for o in working:
        st = str(o.get("status") or "")
        acc = _d(o.get("accepted_at"))
        if st not in WORK_STATUSES or not acc:
            continue
        days = (today - acc).days
        if days <= HUNG_MIN:
            continue
        oid = str(o.get("order_id"))
        item = {
            "ticket": oid,
            "device": clean_text(o.get("device")),
            "status": st,
            "status_days": days_in_status((feeds or {}).get(oid, []), today),
            "master": o.get("engineer") or o.get("master_name") or None,
            "days": days,
            "cost": round(_num(o.get("repair_cost")) or 0),
            "url": order_url(oid) if order_url else None,
        }
        (save if days <= HUNG_SAVE_MAX else old).append(item)
    save.sort(key=lambda x: (-x["cost"], -x["days"]))
    old.sort(key=lambda x: -x["days"])
    return {
        "save": save[:10],
        "save_total": len(save),
        "save_sum": sum(x["cost"] for x in save),
        "old": old[:200],
        "old_total": len(old),
        "old_sum": sum(x["cost"] for x in old),
        "old_over90": sum(1 for x in old if x["days"] > HUNG_OLD),
    }


def refusal_candidates(history: Iterable[dict[str, Any]], today: date, days: int = 21) -> list[dict[str, Any]]:
    since = today - timedelta(days=days)
    out = [
        r
        for r in history
        if str(r.get("status") or "") in REFUSAL_STATUSES and (acc := _d(r.get("accepted_at"))) and acc >= since
    ]
    out.sort(key=lambda r: str(r.get("accepted_at")), reverse=True)
    return out


def refusal_details(feed: list[dict[str, Any]], status: str | None, cost: Any) -> dict[str, Any]:
    """Причина отказа (последний комментарий до/в день отказа) и названная цена."""
    refusal_at = None
    for e in feed or []:
        if str(e.get("status_name") or "") in REFUSAL_STATUSES and (d := _d(e.get("date_iso"))):
            refusal_at = d
    reason = None
    for e in feed or []:
        d = _d(e.get("date_iso"))
        if e.get("kind") != "comment" or (refusal_at and d and d > refusal_at):
            continue
        txt = clean_text(e.get("text"), 160)
        if len(txt) >= 4 and not re.fullmatch(r"[\d\s.,грнuah₴]+", txt, re.I):
            reason = txt
    price = None
    for e in feed or []:
        txt = str(e.get("text") or "").strip()
        m = re.fullmatch(r"(\d[\d\s]{1,8})(?:[.,]\d+)?\s*(?:грн|uah|₴)?", txt, re.I)
        if m and e.get("kind") == "comment":
            v = float(m.group(1).replace(" ", ""))
            if v >= 100:
                price = v
    if price is None:
        price = _num(cost)
    return {"status": status, "reason": reason, "price": round(price) if price else None, "refusal_at": refusal_at.isoformat() if refusal_at else None}


def ticket_index(working: Iterable[dict[str, Any]], history: Iterable[dict[str, Any]], today: date, months: int = 4) -> dict[str, list[Any]]:
    """№ → [устройство, статус, сумма] для подсказки в форме. Только данные квитанции, без клиента."""
    since = (today - timedelta(days=31 * months)).isoformat()
    idx: dict[str, list[Any]] = {}
    for r in history:
        if str(r.get("accepted_at") or "") < since:
            continue
        idx[str(r.get("order_id"))] = [clean_text(r.get("device"), 60), str(r.get("status") or ""), round(_num(r.get("cost")) or 0)]
    for o in working:
        idx[str(o.get("order_id"))] = [clean_text(o.get("device"), 60), str(o.get("status") or ""), round(_num(o.get("repair_cost")) or 0)]
    return idx


def build_snapshot(
    *,
    vyr_rows: list[dict[str, Any]],
    sheet_titles: list[str] | None = None,
    day_points: dict[str, dict[str, float]] | None = None,
    working: list[dict[str, Any]],
    history: list[dict[str, Any]],
    ready_store: dict[str, dict[str, Any]],
    today: date,
    order_url=None,
    feeds: dict[str, list[dict[str, Any]]] | None = None,
    refusals: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    months = output_by_month(vyr_rows, sheet_titles or [], today)
    cur = today.strftime("%Y-%m")
    m = months.get(cur) or {}
    total = m.get("total", 0)
    as_of = _d(m.get("covered_to")) or (today - timedelta(days=1))
    hung = hung_orders(working, today, order_url, feeds)
    tickets = ticket_index(working, history, today)
    for r in refusals or []:
        tickets.setdefault(str(r["ticket"]), [r.get("device") or "", r.get("status") or "", r.get("price") or 0])
    return {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "today": today.isoformat(),
        "output": {
            "source": "столбец «В отчете» недельных листов выработки",
            "months": months,
            "current_month": cur,
            "current": {"total": total, **forecast(total, cur, as_of)},
            "days": day_points or {},
        },
        "speed": speed_stats(ready_store, today),
        "hung": hung["save"],
        "hung_total": hung["save_total"],
        "hung_split": hung,
        "refusals": refusals or [],
        "tickets": tickets,
    }
