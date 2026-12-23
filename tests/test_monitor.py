import asyncio
import json

import httpx

from modules.feedback.client import FeedbackClient
from modules.monitor.authors import collect_authors


def test_collect_authors_skips_system_and_counts():
    feeds = [
        json.dumps(
            [
                {"author": "Інна  Балта", "date_iso": "2026-12-20"},
                {"author": "Система", "date_iso": "2026-12-21"},
                {"author": "J"},
                {"author": "Без оператора"},
                {"author": "Інна Балта", "date_iso": "2026-12-22"},
            ]
        ),
        [{"author": "Златіна Аля", "date_iso": None}],
        None,
        "not json",
    ]
    assert collect_authors(feeds) == [
        {"name": "Інна Балта", "events": 2, "last_day": "2026-12-22"},
        {"name": "Златіна Аля", "events": 1, "last_day": None},
    ]


def test_monitor_client_methods():
    seen = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append((req.method, str(req.url), req.content.decode() if req.content else ""))
        if req.method == "PUT":
            return httpx.Response(200, json={"ok": True, "authors": 1})
        return httpx.Response(200, json={"ok": True, "links": [{"id": 1, "gincore_name": "Інна Балта"}]})

    c = FeedbackClient("https://w.example/", "adm", transport=httpx.MockTransport(handler))
    res = asyncio.run(c.put_monitor_gincore_authors([{"name": "Інна Балта", "events": 2}]))
    assert res["authors"] == 1
    links = asyncio.run(c.get_monitor_links())
    assert links == [{"id": 1, "gincore_name": "Інна Балта"}]
    assert seen[0][0:2] == ("PUT", "https://w.example/admin/monitor/gincore-authors")
    assert json.loads(seen[0][2]) == {"authors": [{"name": "Інна Балта", "events": 2}]}
    assert seen[1][0:2] == ("GET", "https://w.example/admin/monitor/links")
