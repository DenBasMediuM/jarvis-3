"""Кто на самом деле провёл досогласование (без сети).

Источник событий — лист «dosoglasi» (сообщения из ТГ-чата: «125413 +2000», время, автор).
Для квитанций, которые есть в кэше «Качества», смотрим живую ленту CRM за день сообщения:
исходящий звонок → кто первым правил квитанцию после него. Автор звонка в ленте — это линия
(телефон), а не тот, кто говорил, поэтому засчитываем автора правки после звонка.
Результаты копятся: квитанция выпала из кэша — запись остаётся.
"""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta
from typing import Any

# «125413 +2000» / «125626 +3000 на пс» / «125003+1 000»
TG_ITEM_RE = re.compile(r"(?<!\d)(?P<ticket>\d{5,7})\s*[+＋]\s*(?P<amount>\d[\d\s ]{0,9})")
AUTO_AUTHORS = {"", "без оператора", "система", "system"}
AUTO_TEXT_RE = re.compile(r"^(sms\b|шаблон\b|viber\b|telegram\b|e-?mail\b)", re.I)
# правки, которые не говорят о разговоре с клиентом
WEAK_EDIT_RE = re.compile(r"^(заказ перемещен|изменил мастера)", re.I)

METHODS = {
    "call_edit": "звонок → правка",
    "edit_only": "правка без исходящего звонка",
    "call_only": "звонок без правки",
    "no_events": "в ленте за день пусто",
}
KEEP_DAYS = 200


def _norm_name(s: Any) -> str:
    return re.sub(r"\s+", " ", str(s or "").replace(" ", " ")).strip()


def tg_display_name(raw: Any) -> str:
    """«Аля (@Alya_Zlatina)» → «Аля»."""
    s = re.sub(r"\(@[^)]*\)", "", _norm_name(raw))
    return _norm_name(s) or _norm_name(raw)


def _name_tokens(s: Any) -> set[str]:
    t = _norm_name(s).lower().replace("ё", "е").replace("і", "и").replace("ї", "и").replace("є", "е")
    return {w for w in re.findall(r"[a-zа-я]+", t) if len(w) >= 3}


def same_person(tg_name: Any, crm_name: Any) -> bool:
    a, b = _name_tokens(tg_display_name(tg_name)), _name_tokens(crm_name)
    return bool(a and b and a & b)


def _parse_dt(v: Any) -> datetime | None:
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        # серийная дата Google Sheets (дни с 1899-12-30)
        try:
            return datetime(1899, 12, 30) + timedelta(days=float(v))
        except (OverflowError, ValueError):
            return None
    s = _norm_name(v)
    for fmt in ("%d.%m.%Y %H:%M:%S", "%d.%m.%Y %H:%M", "%d.%m.%Y", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    return None


def _money(s: str) -> float | None:
    try:
        return float(re.sub(r"[\s ]", "", s))
    except ValueError:
        return None


def parse_tg_rows(values: list[list[Any]], *, since: date | None = None) -> list[dict[str, Any]]:
    """Строки листа dosoglasi (A время, C автор, D текст, E № сообщения) → записи по квитанциям.

    Строки в листе дублируются — склеиваем по № сообщения (или времени+тексту).
    """
    out: list[dict[str, Any]] = []
    seen: set[str] = set()
    for row in values or []:
        if not isinstance(row, list) or len(row) < 4:
            continue
        dt = _parse_dt(row[0])
        if dt is None:
            continue
        if since and dt.date() < since:
            continue
        text = _norm_name(row[3])
        msg = _norm_name(row[4]) if len(row) > 4 else ""
        msg_key = msg or f"{dt.isoformat()}|{text}"
        for m in TG_ITEM_RE.finditer(text):
            amount = _money(m.group("amount"))
            key = f"{msg_key}:{m.group('ticket')}"
            # повтор того же «квитанция +сумма» в тот же день (переслали ещё раз) — одно досогласование
            same_day = f"{dt.date().isoformat()}|{m.group('ticket')}|{amount}"
            if key in seen or same_day in seen or not amount:
                continue
            seen.add(key)
            seen.add(same_day)
            out.append(
                {
                    "key": key,
                    "at": dt.isoformat(timespec="minutes"),
                    "date": dt.date().isoformat(),
                    "ticket": m.group("ticket"),
                    "amount": amount,
                    "tg": tg_display_name(row[2] if len(row) > 2 else ""),
                    "text": text[:160],
                }
            )
    return out


def _is_human(ev: dict[str, Any]) -> bool:
    return _norm_name(ev.get("author")).lower() not in AUTO_AUTHORS


def _is_edit(ev: dict[str, Any]) -> bool:
    if ev.get("kind") == "call" or not _is_human(ev):
        return False
    return not AUTO_TEXT_RE.match(_norm_name(ev.get("text")))


def _is_outbound_call(ev: dict[str, Any]) -> bool:
    return ev.get("kind") == "call" and ev.get("call_dir") == "outbound" and ev.get("call_ok") is not False


def attribute(entry: dict[str, Any], feed: list[dict[str, Any]]) -> dict[str, Any]:
    """Кто досогласовал по ленте за день сообщения. Лента — от старых к новым."""
    day = entry["date"]
    days = [day]
    try:
        hour = datetime.fromisoformat(entry["at"]).hour
        if hour < 9:  # сообщение ночью/рано утром — разговор мог быть накануне
            days.append((date.fromisoformat(day) - timedelta(days=1)).isoformat())
    except (KeyError, ValueError):
        pass
    for d in days:
        evs = [e for e in feed or [] if e.get("date_iso") == d]
        if evs:
            break
    else:
        return {"who": None, "method": "no_events", "line": None, "evidence": None}

    pairs: list[tuple[dict[str, Any], dict[str, Any]]] = []
    calls = [i for i, e in enumerate(evs) if _is_outbound_call(e)]
    for i in calls:
        nxt = next((e for e in evs[i + 1 :] if _is_edit(e)), None)
        if nxt is not None:
            pairs.append((evs[i], nxt))
    if pairs:
        strong = [p for p in pairs if not WEAK_EDIT_RE.match(_norm_name(p[1].get("text")))]
        call, edit = (strong or pairs)[-1]
        return {
            "who": _norm_name(edit.get("author")),
            "method": "call_edit",
            "line": _norm_name(call.get("author")) or None,
            "evidence": _norm_name(edit.get("text"))[:120],
        }
    if calls:
        return {
            "who": None,
            "method": "call_only",
            "line": _norm_name(evs[calls[-1]].get("author")) or None,
            "evidence": None,
        }
    edits = [e for e in evs if _is_edit(e) and not WEAK_EDIT_RE.match(_norm_name(e.get("text")))]
    if edits:
        last = edits[-1]
        return {
            "who": _norm_name(last.get("author")),
            "method": "edit_only",
            "line": None,
            "evidence": _norm_name(last.get("text"))[:120],
        }
    return {"who": None, "method": "no_events", "line": None, "evidence": None}


def merge_results(
    stored: dict[str, dict[str, Any]],
    entries: list[dict[str, Any]],
    feeds: dict[str, list[dict[str, Any]]],
    *,
    today: date,
) -> tuple[dict[str, dict[str, Any]], dict[str, Any]]:
    """Пересчитать записи, у которых квитанция в кэше; остальные — как были. Старше KEEP_DAYS — удалить."""
    out = dict(stored or {})
    current = {e["key"] for e in entries}
    first_day = min((e["date"] for e in entries), default=None)
    if first_day:
        out = {k: v for k, v in out.items() if k in current or str(v.get("date") or "") < first_day}
    stats: dict[str, Any] = {"messages": len(entries), "analyzed": 0, "no_feed": 0, "by_month": {}}
    for e in entries:
        ym = e["date"][:7].replace("-", "")
        stats["by_month"][ym] = stats["by_month"].get(ym, 0) + 1
        feed = feeds.get(e["ticket"])
        if feed is None:
            if e["key"] not in out:
                stats["no_feed"] += 1
            continue
        res = attribute(e, feed)
        out[e["key"]] = {
            **{k: e[k] for k in ("at", "date", "ticket", "amount", "tg")},
            **res,
            "same_as_tg": bool(res.get("who")) and same_person(e["tg"], res.get("who")),
            "checked_at": today.isoformat(),
        }
        stats["analyzed"] += 1
    cutoff = (today - timedelta(days=KEEP_DAYS)).isoformat()
    out = {k: v for k, v in out.items() if str(v.get("date") or "") >= cutoff}
    stats["stored"] = len(out)
    return out, stats


def export_rows(stored: dict[str, dict[str, Any]]) -> list[dict[str, Any]]:
    """Компактные строки для витрины (без текстов ленты)."""
    rows = [
        {
            "date": v.get("date"),
            "ticket": v.get("ticket"),
            "amount": v.get("amount"),
            "tg": v.get("tg"),
            "who": v.get("who"),
            "method": v.get("method"),
            "line": v.get("line"),
            "same": bool(v.get("same_as_tg")),
        }
        for v in (stored or {}).values()
    ]
    rows.sort(key=lambda r: (str(r["date"] or ""), str(r["ticket"] or "")), reverse=True)
    return rows
