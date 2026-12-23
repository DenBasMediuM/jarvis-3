"""События менеджеров из лент квитанций Gincore (монитор СЦ, шаг 4).

Время берём из подсказки у даты (`title="4 Ноябрь 2026, 1:26"`, местное время Киева, до минуты):
на странице видно только «22 Дек.». Звонки из ленты не берём — они привязаны неправильно, звонки будут
из Binotel. Служебные авторы отсеиваются.
"""

from __future__ import annotations

import hashlib
import re
from datetime import date, datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from bs4 import BeautifulSoup

from modules.monitor.authors import SYSTEM_AUTHORS

KYIV = ZoneInfo("Europe/Kyiv")
MONTHS = {
    "янв": 1, "фев": 2, "мар": 3, "апр": 4, "май": 5, "мая": 5, "июн": 6, "июл": 7, "авг": 8,
    "сен": 9, "окт": 10, "ноя": 11, "дек": 12,
    # на случай украинского интерфейса
    "січ": 1, "лют": 2, "бер": 3, "кві": 4, "тра": 5, "чер": 6, "лип": 7, "сер": 8, "вер": 9,
    "жов": 10, "лис": 11, "гру": 12,
}
TITLE_RE = re.compile(r"(\d{1,2})\s+([А-Яа-яЁёІіЇїЄє]+)\.?\s+(\d{4}),?\s+(\d{1,2}):(\d{2})")
STATUS_RE = re.compile(r"изменил\s+статус\s+на\s+(.+)$", re.IGNORECASE)
MASTER_RE = re.compile(r"изменил\s+мастера\s+на\s+(.+)$", re.IGNORECASE)
ACCEPT_SMS_RE = re.compile(r"замовлення\b.*\bприйнято", re.IGNORECASE)
TEXT_MAX = 300

# kind → что это на шкале
KINDS = {
    "accepted": "Приёмка",
    "issued": "Выдача",
    "status": "Смена статуса",
    "master": "Назначение мастера",
    "comment": "Комментарий",
    "comment_private": "Приватный комментарий",
    "sms": "SMS клиенту",
}


def parse_title_time(title: str | None) -> datetime | None:
    """«4 Ноябрь 2026, 1:26» → aware datetime (Киев)."""
    m = TITLE_RE.search(title or "")
    if not m:
        return None
    month = MONTHS.get(m.group(2)[:3].casefold())
    if not month:
        return None
    try:
        return datetime(int(m.group(3)), month, int(m.group(1)), int(m.group(4)), int(m.group(5)), tzinfo=KYIV)
    except ValueError:
        return None


def _row_type(tr: Any, body: Any) -> str:
    ctype = body.get("data-comment_type") or ""
    if ctype:
        return ctype
    classes = " ".join(tr.get("class") or []) + " " + " ".join(body.get("class") or [])
    for t in ("comment-call", "comment-message", "comment-status", "comment-engineer", "comment-private", "comment-public"):
        if t in classes:
            return t
    return ""


def classify(ctype: str, text: str) -> tuple[str | None, str | None]:
    """(kind, detail) или (None, None) — событие не берём."""
    low = text.casefold()
    if ctype == "comment-call" or low.startswith(("входящий", "исходящий")):
        return None, None
    if ctype == "comment-message" or low.startswith("sms"):
        return ("accepted", None) if ACCEPT_SMS_RE.search(text) else ("sms", None)
    sm = STATUS_RE.search(text)
    if sm:
        status = sm.group(1).strip()
        return ("issued" if status.casefold().startswith("выдан") else "status"), status
    mm = MASTER_RE.search(text)
    if mm:
        return "master", mm.group(1).strip()
    if ctype == "comment-status":
        return "status", None
    if ctype == "comment-engineer":
        return "master", None
    if ctype == "comment-private":
        return "comment_private", None
    return "comment", None


def event_key(order_id: str, at: str, author: str, kind: str, text: str) -> str:
    raw = f"{order_id}|{at}|{author}|{kind}|{text}"
    return hashlib.sha1(raw.encode("utf-8")).hexdigest()[:20]


def parse_order_events(html: str, order_id: str | int) -> list[dict[str, Any]]:
    """Все события ленты квитанции с точным временем (без звонков и служебных авторов)."""
    soup = BeautifulSoup(html or "", "lxml")
    out: list[dict[str, Any]] = []
    oid = str(order_id)
    for tr in soup.select(".js-comments-table tr"):
        body = tr.select_one(".order-comments__body")
        if not body:
            continue
        author_el = tr.select_one(".order-comments__author")
        author = " ".join((author_el.get_text(" ", strip=True) if author_el else "").split())
        if not author or author.casefold() in SYSTEM_AUTHORS:
            continue
        tip = tr.select_one(".order-comments__date [title], td.comment_date [title], [data-placement][title]")
        when = parse_title_time(tip.get("title") if tip else None)
        if when is None:
            continue
        text = " ".join(body.get_text(" ", strip=True).split())
        kind, detail = classify(_row_type(tr, body), text)
        if not kind:
            continue
        text = re.sub(r"^SMS\s*:\s*", "", text, flags=re.IGNORECASE)
        at = when.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        out.append(
            {
                "key": event_key(oid, at, author, kind, text),
                "source": "gincore",
                "order_id": oid,
                "at": at,
                "day": when.date().isoformat(),
                "actor": author,
                "kind": kind,
                "detail": detail,
                "text": text[:TEXT_MAX],
            }
        )
    return out


def in_window(events: list[dict[str, Any]], since: date) -> list[dict[str, Any]]:
    s = since.isoformat()
    return [e for e in events if e["day"] >= s]
