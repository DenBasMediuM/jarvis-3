"""Авторы лент Gincore для привязки к карточкам менеджеров (монитор СЦ, шаг 3).

Берём из кэша «Качества» (quality_orders.feed_json): имя автора, сколько событий, последний день.
Служебные авторы (система, автоматические записи, звонки без оператора) отсеиваются.
"""

from __future__ import annotations

import json
from collections import Counter
from typing import Any, Iterable

SYSTEM_AUTHORS = {"система", "без оператора", "j"}


def collect_authors(feeds: Iterable[str | list[dict[str, Any]] | None]) -> list[dict[str, Any]]:
    events: Counter[str] = Counter()
    last: dict[str, str] = {}
    for feed in feeds:
        if isinstance(feed, str):
            try:
                feed = json.loads(feed)
            except json.JSONDecodeError:
                continue
        for e in feed or []:
            name = " ".join(str(e.get("author") or "").split())
            if not name or name.casefold() in SYSTEM_AUTHORS:
                continue
            events[name] += 1
            day = e.get("date_iso")
            if day and day > last.get(name, ""):
                last[name] = day
    return [{"name": n, "events": c, "last_day": last.get(n)} for n, c in events.most_common()]


async def push_gincore_authors(db: Any, feedback: Any) -> dict[str, Any]:
    """Собрать авторов из кэша «Качества» и отправить в облако."""
    async with db.conn.execute("SELECT feed_json FROM quality_orders WHERE feed_json IS NOT NULL") as cur:
        rows = await cur.fetchall()
    authors = collect_authors(r[0] for r in rows)
    res = await feedback.put_monitor_gincore_authors(authors)
    return {"ok": True, "authors": len(authors), "cloud": res.get("authors")}
