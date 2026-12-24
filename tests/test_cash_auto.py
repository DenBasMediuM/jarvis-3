import asyncio
from datetime import date

from modules.cash_auto.match import balances_anchor, box_names, find_anchor, journal_text, match_lines
from modules.cash_auto.service import CashAutoService, _guess_boxes, summary_message


def msg(mid, at, text, user="Оля", **kw):
    return {"message_id": mid, "at": at, "text": text, "user_name": user, "kind": "text" if text else "photo", **kw}


def test_balances_anchor():
    assert balances_anchor("Касса: 884\nКарта: 397") == {"cash": 884.0, "card": 397.0}
    assert balances_anchor("Касса: 884") is None          # только касса — сверка сотрудника, не точка отсчёта
    assert balances_anchor("125899 +2500") is None
    assert balances_anchor("Касса: 884\nКарта: 397\n125899 +2500") is None


def test_find_anchor_prefers_latest():
    msgs = [msg(1, "2026-12-23T06:00:00.000Z", "Касса: 100\nКарта: 50"),
            msg(2, "2026-12-24T06:07:52.000Z", "Касса: 884\nКарта: 397", user="Денис")]
    a = find_anchor(msgs, None)
    assert a["cash"] == 884 and a["message_id"] == 2 and a["source"] == "chat"
    bot = {"at": "2026-12-24T07:00:00.000Z", "cash": 900.0, "card": 10.0}
    assert find_anchor(msgs, bot)["source"] == "bot"
    assert find_anchor(msgs, {**bot, "at": "2026-12-20T07:00:00.000Z"})["source"] == "chat"


def test_box_names():
    rows = [{"movement": "579991, Сегодня Каретный new → Сейф"},
            {"movement": "579946, Сегодня Сегедская, безнал ← Оплаты за заказы с сайта Заказ: 126139"},
            {"movement": "579949, Сегодня (2 транз.) Заказ: 126277"},
            {"movement": "570001, 23 Дек. Левитан ← Оплаты за заказы с сайта Заказ: 1"}]
    assert box_names(rows) == ["Каретный new", "Левитан", "Сегедская, безнал"]


def test_guess_boxes():
    names = ["Каретный new", "Левитан", "Сегедская", "Сегедская, безнал", "Сейф"]
    assert _guess_boxes("Касса Сегедская", names) == ("Сегедская", "Сегедская, безнал")
    assert _guess_boxes("касса каретный", names) == ("Каретный new", "Каретный new")
    assert _guess_boxes("Задачи", names) == ("", "")


def test_match_lines():
    lines = [
        {"id": "op-0", "action": "cash_in", "order_id": "125899", "amount": 2500, "raw": "125899 +2500"},
        {"id": "op-1", "action": "card_in", "order_id": "126277", "amount": 2700, "raw": "126277 +2700 на карту"},
        {"id": "op-2", "action": "cash_out", "order_id": None, "amount": 1000, "raw": "-1000 грн Петренко аванс"},
        {"id": "op-4", "action": "cash_out", "order_id": None, "amount": 1000, "raw": "-1000 Вовчук"},
        {"id": "op-5", "action": "cash_out", "order_id": "120088", "amount": 1600, "raw": "120088 - 1600 - тонер"},
        {"id": "op-6", "action": "cash_out", "order_id": None, "amount": 50, "raw": "50 грн курьер"},
        {"id": "op-7", "action": "cash_out", "order_id": "126101", "amount": 200, "raw": "126101 -200 радиодетали"},
        {"id": "op-3", "action": "cash_in", "order_id": "125454", "amount": 3600, "raw": "125454 +3600"},
        {"id": "u-0", "action": "ignore", "amount": 884, "raw": "Касса: 884", "is_checkpoint": True},
    ]
    txs = [
        {"id": "1", "movement": "1, Сегодня Каретный new ← Оплаты за заказы с сайта Заказ: 125899", "income": 2500, "expense": 0},
        {"id": "2", "movement": "2, Сегодня (2 транз.) Заказ: 126277", "income": 3450, "expense": 0},
        {"id": "5", "movement": "5, Сегодня Каретный new → Зарплаты", "income": 0, "expense": 1000,
         "contractor": "Садоян Дмитрий", "note": "-1000 грн Са..."},   # другой аванс на ту же сумму
        {"id": "3", "movement": "3, Сегодня Каретный new → Зарплаты", "income": 0, "expense": 1000,
         "contractor": "Петренко Иван", "note": "-1000 грн Петренко..."},
        {"id": "4", "movement": "4, Сегодня Каретный new ← Оплаты за заказы с сайта Заказ: 999", "income": 3600, "expense": 0},
        {"id": "6", "movement": "6, Сегодня Каретный new → Оплата заказа поставщику Зак. пост.: 130336", "income": 0,
         "expense": 1600, "contractor": "prom.ua", "note": "Выплата за з...", "so_order": "120088"},
        {"id": "9", "movement": "9, Сегодня Каретный new ← Оплаты за заказы с сайта Заказ: 126101", "income": 500, "expense": 0},
        {"id": "8", "movement": "8, Сегодня Каретный new → Оплата заказа поставщику Зак. пост.: 130339", "income": 0,
         "expense": 200, "contractor": "Поставщик", "note": "Выплата за з...", "so_order": "123492"},  # другой ремонт
        {"id": "7", "movement": "7, Сегодня Каретный new → Почтовые расходы, логистика", "income": 0, "expense": 50,
         "contractor": "курьер", "note": ""},
    ]
    matched, hints = match_lines(lines, txs, "Каретный new", "Каретный, безнал")
    assert set(matched) == {"op-0", "op-2", "op-5", "op-6"}
    assert matched["op-0"]["id"] == "1" and matched["op-2"]["id"] == "3"
    assert matched["op-5"]["id"] == "6" and matched["op-6"]["id"] == "7"
    assert "op-4" not in matched                       # «-1000 Вовчук» ≠ аванс Садояну на ту же сумму
    assert "op-3" not in matched                       # сумма та же, но квитанция другая
    assert "3450" in hints["op-1"]                      # по квитанции уже есть другая оплата
    assert "op-7" not in matched and "op-7" not in hints  # оплата поставщику на ту же сумму, но за другой ремонт
    txs[5]["so_order"] = None                            # номер ремонта не прочитан — не отмечаем
    assert "op-5" not in match_lines(lines, txs, "Каретный new", "Каретный, безнал")[0]


class FakeDb:
    def __init__(self):
        self.s = {}

    async def get_setting(self, key, default=None):
        return self.s.get(key, default)

    async def set_setting(self, key, value):
        self.s[key] = value


def test_service_build_and_send():
    messages = [
        msg(1, "2026-12-23T15:51:50.000Z", "125258 +2000 грн на моно"),     # до точки отсчёта — уже сведено
        msg(2, "2026-12-24T06:07:52.000Z", "Касса: 884\nКарта: 397", user="Денис"),
        msg(3, "2026-12-24T08:18:43.000Z", "Касса: 884"),
        msg(4, "2026-12-24T09:00:36.000Z", "125899 +2500"),
        msg(5, "2026-12-24T09:14:17.000Z", "125454 +3600", edited_at="2026-12-24T09:20:00.000Z", original_text="125454 +3500"),
        msg(6, "2026-12-24T09:30:00.000Z", None),
    ]

    class FakeFb:
        async def get_tg_messages(self, chat_id, since=None):
            return {"messages": messages}

    class FakeGincore:
        async def fetch_transactions(self, **kw):
            return {"rows": [{"id": "1", "date_iso": "2026-12-24",
                              "movement": "1, Сегодня Каретный new ← Оплаты за заказы с сайта Заказ: 125899",
                              "income": 2500, "expense": 0}]}

        async def aclose(self):
            pass

    async def gincore():
        return FakeGincore()

    sent = []

    async def send(text, **kw):
        sent.append((text, kw))

    async def run():
        db = FakeDb()
        svc = CashAutoService(db, gincore_client_factory=gincore, feedback_client_factory=FakeFb, send_message=send)
        await svc.save_chat("-100", title="касса каретный", enabled=True, cash_box="Каретный new", card_box="")
        [j] = await svc.build(today=date(2026, 12, 24))
        assert j["anchor"]["cash"] == 884 and j["messages"] == 4
        w = j["journal"]
        assert (w["opening_cash"], w["opening_card"]) == (884, 397)
        raws = {ln["raw"]: ln for ln in w["lines"]}
        assert "125258 +2000 грн на моно" not in raws          # сообщение до точки отсчёта не берём
        assert raws["125899 +2500"].get("posted") is True       # уже в Gincore
        assert not raws["125454 +3600"].get("posted")
        assert j["counts"] == {"to_import": 1, "in_gincore": 1, "unclear": 0, "mismatch": 0}
        assert j["edited"][0]["was"] == "125454 +3500" and len(j["photos"]) == 1
        assert j["closing_cash"] == 884 + 2500 + 3600
        assert "к внесению 1" in summary_message([j])

        # «не считать внесённым» — строка снова к внесению
        key = raws["125899 +2500"]["key"]
        await svc.set_unmark("-100", key, True)
        [j2] = await svc.build(today=date(2026, 12, 24))
        assert j2["counts"]["to_import"] == 2 and j2["in_gincore"][0]["off"] is True

        # остатки в чат — новая точка отсчёта, журнал пустой
        await svc.send_balances("-100", 6984, 397)
        assert sent[0] == ("Касса: 6984\nКарта: 397", {"chat_id": "-100"})
        [j3] = await svc.build(today=date(2026, 12, 24))
        assert j3["anchor"]["source"] == "bot" and j3["messages"] == 0 and j3["journal"]["opening_cash"] == 6984

        # без точки отсчёта — предупреждение, журнала нет
        messages[:] = [m for m in messages if m["message_id"] != 2]
        await db.set_setting("cash_auto_anchors", {})
        [j4] = await svc.build(today=date(2026, 12, 24))
        assert j4["anchor"] is None and any("точки отсчёта" in w for w in j4["warnings"])

    asyncio.run(run())


def test_journal_text_parses_like_paste():
    from modules.cash_journal.parser import reconcile_cash_journal

    anchor = {"at": "2026-12-24T06:07:52.000Z", "cash": 884.0, "card": 397.0}
    text = journal_text(anchor, [msg(4, "2026-12-24T09:00:36.000Z", "125899 +2500")])
    w = reconcile_cash_journal(text)["cash_journal"]
    assert (w["opening_cash"], w["opening_card"], w["closing_cash"]) == (884, 397, 3384)


def test_worker_retry(monkeypatch):
    import modules.cash_auto.service as svc_mod

    monkeypatch.setattr(svc_mod, "TG_RETRY_PAUSE_S", 0)
    calls = {"n": 0}

    class FlakyFb:
        def __init__(self, fail):
            self.fail = fail

        async def get_tg_messages(self, chat_id, since=None):
            calls["n"] += 1
            if calls["n"] <= self.fail:
                raise RuntimeError("Worker недоступен: ")
            return {"messages": []}

    async def gincore():
        raise AssertionError("без точки отсчёта Gincore не нужен")

    async def run(fail):
        calls["n"] = 0
        svc = CashAutoService(FakeDb(), gincore_client_factory=gincore, feedback_client_factory=lambda: FlakyFb(fail))
        await svc.save_chat("-100", title="касса каретный", enabled=True, cash_box="Каретный new")
        return await svc.build(today=date(2026, 12, 24))

    [j] = asyncio.run(run(2))                      # две неудачи, третья попытка — ок
    assert calls["n"] == 3 and j["anchor"] is None
    try:
        asyncio.run(run(3))
        raise AssertionError("ожидали ошибку")
    except RuntimeError as exc:
        assert "касса каретный" in str(exc) and "3 попытки" in str(exc)


def test_service_parts_checked_by_repair_number():
    messages = [msg(2, "2026-12-24T06:07:52.000Z", "Касса: 884\nКарта: 397", user="Денис"),
                msg(4, "2026-12-24T09:00:36.000Z", "126101 -200 радиодетали"),
                msg(5, "2026-12-24T09:10:00.000Z", "126278 -250 блок питания"),
                msg(6, "2026-12-24T09:20:00.000Z", "126052 -520 зч модчип")]
    rows = [{"id": "1", "date_iso": "2026-12-24", "income": 0, "expense": 200,
             "movement": "1, Сегодня Каретный new → Оплата заказа поставщику Зак. пост.: 130339"},
            {"id": "2", "date_iso": "2026-12-24", "income": 0, "expense": 250,
             "movement": "2, Сегодня Каретный new → Оплата заказа поставщику Зак. пост.: 130351"},
            {"id": "3", "date_iso": "2026-12-24", "income": 0, "expense": 520,
             "movement": "3, Сегодня Каретный new → Оплата заказа поставщику Зак. пост.: 130360"},
            {"id": "4", "date_iso": "2026-12-24", "income": 0, "expense": 999,     # сумма не из журнала — не открываем
             "movement": "4, Сегодня Каретный new → Оплата заказа поставщику Зак. пост.: 130400"}]
    repairs = {"130339": "126101", "130351": "124097"}
    opened = []

    class FakeFb:
        async def get_tg_messages(self, chat_id, since=None):
            return {"messages": messages}

    class FakeGincore:
        async def fetch_transactions(self, **kw):
            return {"rows": [dict(r) for r in rows]}

        async def edit_supplier_order_form(self, so):
            opened.append(so)
            if so not in repairs:
                raise RuntimeError("Gincore не ответил")
            return {"fields": {f"so_co[{so}]": repairs[so]}}

        async def aclose(self):
            pass

    async def gincore():
        return FakeGincore()

    async def run():
        db = FakeDb()
        svc = CashAutoService(db, gincore_client_factory=gincore, feedback_client_factory=FakeFb)
        await svc.save_chat("-100", title="касса каретный", enabled=True, cash_box="Каретный new", card_box="")
        [j] = await svc.build(today=date(2026, 12, 24))
        posted = {ln["raw"]: bool(ln.get("posted")) for ln in j["journal"]["lines"] if ln.get("raw")}
        assert posted["126101 -200 радиодетали"] is True        # номер ремонта = квитанция
        assert posted["126278 -250 блок питания"] is False      # оплата за другой ремонт
        assert posted["126052 -520 зч модчип"] is False         # заказ не прочитан
        assert any("№130360" in w for w in j["warnings"])
        assert sorted(opened) == ["130339", "130351", "130360"]
        assert db.s["cash_auto_supplier_orders"] == {"130339": "126101", "130351": "124097"}
        opened.clear()
        await svc.build(today=date(2026, 12, 24))
        assert opened == ["130360"]                              # прочитанные не открываем повторно

    asyncio.run(run())
