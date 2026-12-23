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


ROW = """<tr class="{cls}"><td class="comment_date"><small><span class="tooltips" data-placement="auto right"
 title="{title}">22 Дек.</span></small></td><td class="comment_data"><h4 class="order-comments__author">{author}</h4>
 <div class="order-comments__body" data-comment_type="{ctype}">{text}</div></td></tr>"""


def _page(*rows):
    return '<table class="js-comments-table">' + "".join(ROW.format(cls="", **r) for r in rows) + "</table>"


def test_parse_order_events_time_kinds_and_filters():
    from modules.monitor.gincore_events import parse_order_events, parse_title_time

    assert parse_title_time("4 Ноябрь 2026, 1:26").isoformat() == "2026-11-04T01:26:00+02:00"
    assert parse_title_time("1 Июль 2026, 14:05").isoformat() == "2026-07-01T14:05:00+03:00"
    assert parse_title_time("22 Дек.") is None
    html = _page(
        {"title": "22 Декабрь 2026, 10:05", "author": "Ефимов Игорь Дмитрович", "ctype": "comment-message",
         "text": "SMS : Замовлення фен dyson, №126271 прийнято. ☎ 0931708353"},
        {"title": "22 Декабрь 2026, 11:00", "author": "Златіна Аля", "ctype": "comment-message",
         "text": "SMS : Ваше замовлення №126271 на узгодженнi."},
        {"title": "22 Декабрь 2026, 12:00", "author": "Інна Балта", "ctype": "comment-call", "text": "Входящий"},
        {"title": "22 Декабрь 2026, 12:10", "author": "Система", "ctype": "comment-public", "text": "Изменил статус на Готов"},
        {"title": "22 Декабрь 2026, 12:20", "author": "Демина Виктория", "ctype": "comment-public", "text": "Изменил статус на Выдан"},
        {"title": "22 Декабрь 2026, 12:30", "author": "Демина Виктория", "ctype": "comment-public", "text": "Изменил мастера на Сатаулов Владислав"},
        {"title": "22 Декабрь 2026, 12:40", "author": "Демина Виктория", "ctype": "comment-private", "text": "оплатил 1500 грн"},
        {"title": "", "author": "Демина Виктория", "ctype": "comment-public", "text": "без времени"},
    )
    ev = parse_order_events(html, 126271)
    assert [(e["kind"], e["actor"]) for e in ev] == [
        ("accepted", "Ефимов Игорь Дмитрович"),
        ("sms", "Златіна Аля"),
        ("issued", "Демина Виктория"),
        ("master", "Демина Виктория"),
        ("comment_private", "Демина Виктория"),
    ]
    assert ev[0]["at"] == "2026-12-22T08:05:00.000Z" and ev[0]["day"] == "2026-12-22"
    assert ev[1]["text"] == "Ваше замовлення №126271 на узгодженнi."
    assert ev[2]["detail"] == "Выдан" and ev[3]["detail"] == "Сатаулов Владислав"
    assert len({e["key"] for e in ev}) == len(ev)
    assert parse_order_events(html, 126271)[0]["key"] == ev[0]["key"], "ключ устойчив между запусками"


def test_monitor_service_run(tmp_path):
    from datetime import timedelta

    from core.db import Database
    from modules.monitor import service as svc

    today = svc.kyiv_today()
    t = lambda d, hm: f"{d.day} {['', 'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'][d.month]} {d.year}, {hm}"
    html = _page(
        {"title": t(today, "10:00"), "author": "Інна Балта", "ctype": "comment-public", "text": "Изменил статус на Готов"},
        {"title": t(today - timedelta(days=30), "10:00"), "author": "Інна Балта", "ctype": "comment-public", "text": "Изменил статус на На диагностике"},
    )

    class FakeGincore:
        pages = []

        async def _repair_orders_page(self, *, page, crm_params):
            self.pages.append(crm_params.get("st"))
            from modules.gincore.quality import parse_quality_list_rows  # noqa: F401

            return {"html": ""}

        async def repair_orders(self, **kw):
            return {"orders": [{"id": "126271"}] if kw["filters"]["date_type"] == "issued" else []}

        async def fetch_order_html(self, oid):
            return html

        async def aclose(self):
            pass

    class FakeFb:
        configured = True
        sent = []

        async def put_monitor_events(self, events):
            self.sent.extend(events)
            return {"saved": len(events)}

        async def put_monitor_gincore_authors(self, authors):
            return {"authors": len(authors)}

    async def run():
        db = Database(tmp_path / "m.db")
        await db.connect()
        try:
            await db.conn.execute(
                "INSERT INTO reviews_calls (ticket, manager, outcome, called_at) VALUES ('1', 'vikid1', 'will_review', ?)",
                (f"{today.isoformat()}T09:00:00.000Z",),
            )
            await db.conn.commit()
            fb = FakeFb()
            g = FakeGincore()

            async def gf():
                return g

            s = svc.MonitorService(db, gincore_client_factory=gf, feedback_client_factory=lambda: fb)
            await s.sync()
            await s._task
            st = await s.get_sync_state()
            assert st["status"] == "done", st
            kinds = sorted((e["source"], e["kind"]) for e in fb.sent)
            assert kinds == [("gincore", "status"), ("jarvis", "review_call")], "событие месячной давности вне окна"
            assert "35" in g.pages and "15,20,55,56,59,60,61,64" not in g.pages, "первый запуск — без старых"
            state = await db.get_setting(svc.STATE_KEY)
            assert state["last_day"] == today.isoformat() and state["last_old_at"]
            g.pages.clear()
            await s.sync()
            await s._task
            assert "15,20,55,56,59,60,61,64" not in g.pages, "старые — не чаще раза в неделю"
            await s.sync(include_old=True)
            await s._task
            assert "15,20,55,56,59,60,61,64" in g.pages, "по кнопке — со старыми"
        finally:
            await db.close()

    asyncio.run(run())


# ---------- шаг 6: Binotel ----------
def _bt_call(**kw):
    c = {
        "generalCallID": "7078434716",
        "callID": "7078434716",
        "startTime": "1797959017",  # 2026-12-22 19:03:37 Киев
        "callType": "0",
        "internalNumber": "902",
        "externalNumber": "0931112233",
        "waitsec": "12",
        "billsec": "95",
        "disposition": "ANSWER",
        "pbxNumberData": {"number": "0931703105", "name": "Лайф"},
    }
    c.update(kw)
    return c


def test_binotel_call_event_kinds_and_branch():
    from modules.monitor.binotel import call_event, call_events

    e = call_event(_bt_call())
    assert e["kind"] == "call_in" and e["branch_id"] == "karetny" and e["actor"] == "902"
    assert e["at"] == "2026-12-22T17:03:37.000Z" and e["day"] == "2026-12-22"
    assert (e["duration_sec"], e["wait_sec"], e["phone"], e["text"]) == (95, 12, "0931112233", "0931703105")
    assert e["key"] == "bt7078434716i"
    assert call_event(_bt_call(internalNumber="907"))["branch_id"] == "segedska"
    sah = call_event(_bt_call(internalNumber="903"))
    assert sah["kind"] == "call_in" and sah["branch_id"] is None, "Сахарова — без филиала"
    miss = call_event(_bt_call(internalNumber="822", disposition="CANCEL", billsec="0"))
    assert miss["kind"] == "call_missed" and miss["branch_id"] is None and miss["actor"] == "822"
    vm = call_event(_bt_call(internalNumber="", disposition="VM"))
    assert vm["kind"] == "call_missed" and vm["actor"] == "822"
    out = call_event(_bt_call(callType="1", internalNumber="907", disposition="BUSY", billsec="0"))
    assert out["kind"] == "call_out" and out["branch_id"] == "segedska" and out["key"].endswith("o")
    assert call_events([_bt_call(startTime=""), _bt_call(generalCallID="", callID="")]) == []


def test_binotel_client_period_and_errors():
    import httpx

    from modules.monitor.binotel import BinotelClient, BinotelError

    seen = []

    def handler(req):
        body = json.loads(req.content)
        seen.append((req.url.path, body["startTime"], body["stopTime"], body["key"]))
        if body["key"] == "bad":
            return httpx.Response(200, json={"status": "error", "code": 120, "message": "Wrong key"})
        return httpx.Response(200, json={"status": "success", "callDetails": {"1": _bt_call()}})

    bt = BinotelClient("k", "s", transport=httpx.MockTransport(handler))
    calls = asyncio.run(bt.calls_for_day(__import__("datetime").date(2026, 12, 22)))
    assert len(calls) == 2
    assert [p for p, *_ in seen] == ["/api/4.0/stats/incoming-calls-for-period.json", "/api/4.0/stats/outgoing-calls-for-period.json"]
    assert seen[0][2] - seen[0][1] == 86399 and seen[0][1] == 1797890400, "местные сутки Киева"
    try:
        asyncio.run(BinotelClient("bad", "s", transport=httpx.MockTransport(handler)).calls_for_day(__import__("datetime").date(2026, 12, 22)))
        raise AssertionError("ожидалась ошибка")
    except BinotelError as exc:
        assert "Wrong key" in str(exc)


def test_monitor_service_with_binotel(tmp_path):
    from core.db import Database
    from modules.monitor import service as svc

    class G:
        async def _repair_orders_page(self, **kw):
            return {"html": ""}

        async def repair_orders(self, **kw):
            return {"orders": []}

        async def aclose(self):
            pass

    class Fb:
        configured = True
        sent = []

        async def put_monitor_events(self, events):
            self.sent.extend(events)
            return {"saved": len(events)}

        async def put_monitor_gincore_authors(self, authors):
            return {"authors": 0}

    class Bt:
        configured = True
        days = []

        def __init__(self, fail=False):
            self.fail = fail

        async def calls_for_day(self, day):
            if self.fail:
                raise RuntimeError("нет связи")
            self.days.append(day)
            return [_bt_call(generalCallID=str(len(self.days)))]

    async def run():
        db = Database(tmp_path / "b.db")
        await db.connect()
        try:
            fb = Fb()

            async def gf():
                return G()

            bt = Bt()
            s = svc.MonitorService(db, gincore_client_factory=gf, feedback_client_factory=lambda: fb, binotel_client_factory=lambda: bt)
            await s.sync()
            await s._task
            st = await s.get_sync_state()
            assert st["status"] == "done" and "звонков 14" in st["message"], st
            assert len(bt.days) == svc.FIRST_WINDOW_DAYS and bt.days[-1] == svc.kyiv_today()
            assert sum(1 for e in fb.sent if e["source"] == "binotel") == 14
            s2 = svc.MonitorService(db, gincore_client_factory=gf, feedback_client_factory=lambda: fb, binotel_client_factory=lambda: Bt(fail=True))
            await s2.sync()
            await s2._task
            st = await s2.get_sync_state()
            assert st["status"] == "done" and "Binotel: ошибка" in st["message"], "ошибка Binotel не ломает сборку"
        finally:
            await db.close()

    asyncio.run(run())


def test_binotel_client_waits_when_too_frequent():
    import httpx

    from modules.monitor.binotel import BinotelClient

    n = {"calls": 0}
    slept = []

    def handler(req):
        n["calls"] += 1
        if n["calls"] == 1:
            return httpx.Response(200, json={"status": "error", "code": 202, "message": "Requests are too frequent. You can do this request after 9 sec."})
        return httpx.Response(200, json={"status": "success", "callDetails": {}})

    async def fake_sleep(sec):
        slept.append(sec)

    bt = BinotelClient("k", "s", transport=httpx.MockTransport(handler), sleep=fake_sleep)
    assert asyncio.run(bt.call("stats/incoming-calls-for-period", {})) ["status"] == "success"
    assert slept == [10] and n["calls"] == 2
