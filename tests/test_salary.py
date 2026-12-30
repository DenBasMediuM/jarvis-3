"""Зарплаты мастеров: разбор отчётов в чате, отчёты Drive, пересчёт, ставка (фамилии в тестах выдуманные)."""

import asyncio
from datetime import date
from pathlib import Path

import httpx

from modules.feedback.client import FeedbackClient
from modules.salary.chat import (
    extract_entries,
    latest_amounts,
    match_master,
    norm_name,
    parse_import_text,
    parse_lines,
    period_label,
    repeated_reports,
    repeated_text,
    resolve_period,
)
from modules.salary.ledger import compute_recount, match_payout, split_payouts, stavka_rows, stavka_text, table_text
from modules.salary.reports import check_amount, name_date, parse_report, periods_from_reports, total_of_row
from modules.salary.service import SalaryService, month_ranges

CHAT = (Path(__file__).parent / "fixtures" / "salary_chat.txt").read_text(encoding="utf-8")
NAMES = "Ткач Коваль Гончар Кравчинский Шевчук Мельник Бондар Лисенко Марченко Поліщук Руденко Савчук Олійник".split()
MASTERS = [{"id": n, "name": n, "aliases": []} for n in NAMES]


def test_names_and_periods():
    assert norm_name("Кравчинський") == norm_name("Кравчинский")
    assert norm_name("Сергієнко") == norm_name("Сергиенко")
    assert norm_name("Зеленёв") == norm_name("Зеленев")
    assert match_master("Кравчинський", MASTERS) == "Кравчинский"
    assert match_master("Руденко Петро", MASTERS) == "Руденко"
    assert match_master("Невідомий", MASTERS) is None
    assert match_master("Лісенко", [{"id": "l", "name": "Лисенко Іван", "aliases": []}]) == "l"
    assert resolve_period(24, 30, date(2026, 12, 1)) == "2026-11-24"
    assert resolve_period(1, 8, date(2026, 12, 9)) == "2026-12-01"
    assert resolve_period(24, 31, date(2026, 12, 9)) == "2026-11-24"
    assert resolve_period(16, 23, date(2026, 1, 5)) == "2025-12-16"
    assert period_label("2026-11-24") == "24-30.11"
    assert period_label("2026-12-24") == "24-31.12"


def test_report_name_dates():
    t = date(2026, 12, 24)
    assert name_date("11 - отчет Шевчук 16,11 - 23,11", t) == date(2026, 11, 16)
    assert name_date("62 Отчет Бондар от 09.12.26", t) == date(2026, 12, 9)
    assert name_date("25 отчет Савчук от 09.12.2026", t) == date(2026, 12, 9)
    assert name_date("отчет 28.12", t) == date(2025, 12, 28)
    assert name_date("Отчет Гончар Петро", t) is None


def test_parse_lines():
    got = parse_lines("ЗВІТ 16-23\n\nКоваль 19000 \nМельник  немає звіту\nРуденко Петро (стажер) 30% типу ставка\nЛисенко 3 699 грн\n16-23")
    assert [(x["name"], x["amount"]) for x in got] == [("Коваль", 19000), ("Мельник", None), ("Лисенко", 3699)]


def test_chat_history_gives_added_column():
    """Дельта сумм Али между таблицами 02.12 07:03 и 11.12 10:41 = колонка «Добавилось» таблицы 11.12."""
    msgs = parse_import_text(CHAT)
    assert len(msgs) == 21
    parsed = extract_entries(msgs, MASTERS)
    assert parsed["unknown"] == [] and parsed["unresolved"] == []
    # ответ с выделенной цитатой «Лисенко 7205» связан с отчётом 24-30
    fix = next(m for m in msgs if "не правильно порахувала" in m["text"])
    parent = next(m for m in msgs if m["key"] == fix["reply_to"])
    assert parent["text"].startswith("ЗВІТ 24-30")
    a = latest_amounts(parsed["entries"], "2026-12-02T05:03:00.000Z")
    b = latest_amounts(parsed["entries"], "2026-12-11T08:41:00.000Z")
    added = {n: sum(v - a.get(n, {}).get(p, 0) for p, v in b.get(n, {}).items()) for n in NAMES}
    assert added == {
        "Ткач": 10675, "Коваль": 525, "Гончар": 7450, "Кравчинский": 10175, "Шевчук": 0, "Мельник": 12575,
        "Бондар": 5800, "Лисенко": 12425, "Марченко": 9000, "Поліщук": 0, "Руденко": 14900, "Савчук": 2750, "Олійник": 0,
    }
    # «Савчук за месяц уже взял …» — не отчёт
    assert not any(e["line"].startswith("Савчук за") for e in parsed["entries"])
    # первое сообщение ответа на отчёт 09-15 до начала истории — период из цитаты
    assert b["Кравчинский"]["2026-11-09"] == 5200


def test_bot_reply_to_message_before_bot():
    msgs = [
        {"key": "tg5", "at": "2026-12-26T10:00:00.000Z", "text": "Бондар 11000", "reply_to": "tg1", "reply_text": "ЗВІТ 16-23\nКоваль 1"},
        {"key": "tg6", "at": "2026-12-26T10:05:00.000Z", "text": "Коваль 500", "reply_to": "tg5", "reply_text": "Бондар 11000"},
        {"key": "tg7", "at": "2026-12-26T10:06:00.000Z", "text": "Мельник 700", "reply_to": "tg2", "reply_text": "привет"},
        {"key": "tg8", "at": "2026-12-26T10:07:00.000Z", "text": "Ткач 900"},
    ]
    parsed = extract_entries(msgs, MASTERS)
    got = {(e["master_id"], e["period"], e["amount"]) for e in parsed["entries"]}
    assert got == {("Бондар", "2026-12-16", 11000), ("Коваль", "2026-12-16", 500)}
    assert [u["key"] for u in parsed["unresolved"]] == ["tg7"]


REPEATED_MSGS = [
    {"key": "tg1", "at": "2026-12-18T10:00:00.000Z", "text": "ЗВІТ 09-15\nКоваль 7000\nБондар 6000"},
    {"key": "tg2", "at": "2026-12-18T11:00:00.000Z", "text": "ЗВІТ 09-15\nМельник 500", "reply_to": "tg1"},
    {"key": "tg3", "at": "2026-12-25T10:00:00.000Z", "text": "ЗВІТ 09-15\nКоваль 2500\nБондар 14000"},
    {"key": "tg4", "at": "2026-12-29T10:00:00.000Z", "text": "Ткач 1200", "reply_to": "tg3"},
]


def test_repeated_report_and_manual_period():
    """Новый «ЗВІТ 09-15» после уже учтённого 09-15 — предупреждение; период можно выбрать вручную."""
    parsed = extract_entries(REPEATED_MSGS, MASTERS)
    rep = repeated_reports(parsed, since="2026-12-24T09:00:00.000Z")
    # досылка-ответ с заголовком (tg2) — не повтор; tg3 — повтор, вероятно 16-23.12
    assert [(x["key"], x["period"], x["suggest"], x["masters"]) for x in rep] == [("tg3", "2026-12-09", "2026-12-16", 2)]
    assert "16-23.12" in repeated_text(rep[0]) and "«ЗВІТ 09-15»" in repeated_text(rep[0])
    assert latest_amounts(parsed["entries"])["Коваль"] == {"2026-12-09": 2500}
    assert repeated_reports(parsed, since="2026-12-26T00:00:00.000Z") == []  # уже зафиксирован — не напоминаем

    fixed = extract_entries(REPEATED_MSGS, MASTERS, {"tg3": "2026-12-16"})
    a = latest_amounts(fixed["entries"])
    assert a["Коваль"] == {"2026-12-09": 7000, "2026-12-16": 2500}
    assert a["Ткач"] == {"2026-12-16": 1200}  # ответ на сообщение идёт в выбранный период
    assert repeated_reports(fixed) == []
    r3 = next(r for r in fixed["reports"] if r["key"] == "tg3")
    assert r3["forced"] and r3["header"] == "2026-12-09" and {"2026-12-09", "2026-12-16", "2026-12-24"} <= set(r3["options"])
    # «это правда 09-15» — подтверждение заголовка снимает предупреждение
    assert repeated_reports(extract_entries(REPEATED_MSGS, MASTERS, {"tg3": "2026-12-09"})) == []


def test_repeated_report_blocks_auto_and_manual_period_recounts():
    class FakeGincore:
        async def fetch_transactions(self, **kw):
            return {"rows": []}

    async def gincore():
        return FakeGincore()

    class FakeFb:
        configured = True

        async def get_tg_messages(self, chat_id, since=None):
            return {"messages": [
                {"message_id": int(m["key"][2:]), "at": m["at"], "text": m["text"],
                 "reply_to": int(m["reply_to"][2:]) if m.get("reply_to") else None}
                for m in REPEATED_MSGS
            ]}

    sent = []

    async def send(text, **kw):
        sent.append(text)

    async def drive():
        return {}

    async def run():
        db = FakeDb()
        svc = SalaryService(db, gincore_client_factory=gincore, feedback_client_factory=FakeFb,
                            drive_settings_factory=drive, send_message=send)
        await svc.save_settings(chat_id="-100500", category_id="29")
        k = (await svc.save_master({"name": "Коваль"}))["id"]
        await svc.save_master({"name": "Бондар"})
        await svc.create_baseline("2026-12-20T10:00", "2026-12-20", {k: 0})
        msg = await svc.run_auto(today=date(2026, 12, 29))
        assert "повторный ЗВІТ 09-15.12" in msg and "нужна проверка" in msg, msg
        assert not sent and len(await svc.list_recounts()) == 1
        draft = await db.get_setting("salary_draft")
        assert draft["repeated"][0]["suggest"] == "2026-12-16"
        assert {x["name"]: x["added"] for x in draft["rows"]}["Коваль"] == 2500 - 7000
        assert [r["key"] for r in draft["reports"]] == ["tg3", "tg2", "tg1"] and draft["reports"][0]["label"] == "09-15.12"

        try:
            await svc.set_period("tg3", "2026-12-17")
            raise AssertionError("неверный период")
        except ValueError:
            pass
        res = await svc.set_period("tg3", "2026-12-16")
        assert res["started"]
        await svc._task
        draft = await db.get_setting("salary_draft")
        assert draft["repeated"] == []
        assert {x["name"]: x["added"] for x in draft["rows"]}["Коваль"] == 2500
        assert (await svc.get_config())["period_overrides"] == {"tg3": "2026-12-16"}
        await svc.set_period("tg3", None)
        await svc._task
        assert (await svc.get_config())["period_overrides"] == {}

    asyncio.run(run())


def test_report_blocks_and_checks():
    rows = [
        ["5", "", "Что делалось", "Сумма", "", "Дата"],
        ["Кв-я", "Устройство", "Диагностика / Ремонт", "Стоимость работ", "Время", "Дата готовности"],
        ["125390", "усилитель", "ремонт", "4000", "", "24.11"],
        ["125677", "моноблок", "система", "8 000", "", "30.11"],
        ["", "", "", "12 000", "", "6000 (50%)"],
        ["125792", "картридж", "заправка", "360", "", "1.12"],
        ["125967", "картридж", "заправка", "8 640", "", "8.12"],
        ["", "", "", "9 000", "", "4500 (50%)"],
        ["", "", "", "10000 грн (45%)", "4500"],
        ["126148", "картридж", "заправка", "360", "", "16.12"],
        ["126277", "ноут", "ТО", "2950", "", "23.12"],
    ]
    blocks = parse_report(rows, file_name="Отчет Лисенко", today=date(2026, 12, 24))
    assert [(b["period"], b["salary"], b["has_total"]) for b in blocks] == [
        ("2026-11-24", 6000, True),
        ("2026-12-01", 4500, True),
        (None, 4500, True),
        ("2026-12-16", None, False),
    ]
    assert blocks[0]["rows_work"] == 12000 and blocks[3]["rows_work"] == 3310
    assert total_of_row(["", "", "10000 грн (45%)", "4500"]) == {"salary": 4500, "work": 10000, "pct": 45}
    # файл на каждый период: дат нет — период по имени файла
    one = parse_report(
        [["Кв-я", "Диагностика / Ремонт", "Стоимость работ", "Дата готовности"], ["125387", "", "1500"], ["", "", "20 000", "10 000 (50%)"]],
        file_name="62 Отчет Бондар от 09.12.26",
        today=date(2026, 12, 24),
    )
    assert [(b["period"], b["salary"], b["work"]) for b in one] == [("2026-12-09", 10000, 20000)]
    # общий файл с 2025 года: даты без года идут по порядку, через январь — следующий год
    long = parse_report(
        [
            ["Кв-я", "Диагностика / Ремонт", "Стоимость работ", "Время", "Дата готовности"],
            ["1", "a", "1000", "", "27.11"],
            ["", "", "3070 грн", "1013 грн (33%)"],
            ["2", "b", "1000", "", "29.12"],
            ["", "", "1000 грн", "450 грн (45%)"],
            ["3", "c", "2000", "", "05.01"],
            ["", "", "2000 грн", "900 грн (45%)"],
            ["4", "d", "4000", "", "8.12"],
            ["", "", "4000 грн", "1800 грн (45%)"],
        ],
        file_name="1 отчет Мельник от 11.08.25",
        today=date(2026, 12, 24),
    )
    assert [b["period"] for b in long] == ["2025-11-24", "2025-12-24", "2026-01-01", "2026-12-01"]
    # «дата приема» вместо готовности и итог «ЗП видана 5000» без процента
    zn = parse_report(
        [
            ["дата приема", "Модель устройства", "Акт", "Заявленная неисправность", "Стоимость работ", "Диагностика", "Ремонт", "Дата готовности"],
            ["23.11.2026", "LED", "125434", "-", "500", "", ""],
            ["27.11.2026", "TV", "125560", "-", "4500", "", ""],
            ["", "ЗП видана", "", "", "5000"],
        ],
        file_name="Отчет Гончар",
        today=date(2026, 12, 24),
    )
    assert [(b["period"], b["salary"], b["pct"]) for b in zn] == [("2026-11-24", 5000, None)]
    # xlsx: строка-дата начала блока, итог «0.45 | 10000 | 4500»
    import datetime as dt

    vv = parse_report(
        [
            [5.0, "Что делалось", "Сумма", "Время"],
            ["Кв-я", "Диагностика / Ремонт", "Стоимость работ", "Время"],
            [None, dt.datetime(2026, 11, 24), None, None],
            [125619.0, "замена провода", 1300.0, None],
            [125735.0, "ремонт", 8700.0, 0.5],
            [None, 0.45, 10000.0, 4500.0],
            [None, "ЗП", None, -3000.0, dt.datetime(2026, 12, 3)],
        ],
        file_name="24-01.09.xlsx",
        today=date(2026, 12, 24),
    )
    assert [(b["period"], b["salary"], b["work"], b["pct"]) for b in vv] == [("2026-11-24", 4500, 10000, 45)]
    reps = periods_from_reports([({"name": "a", "modifiedTime": "1"}, blocks)])
    assert check_amount(6000, reps["2026-11-24"])["status"] == "ok"
    assert check_amount(5000, reps["2026-12-01"])["status"] == "diff"
    assert check_amount(None, reps["2026-12-01"])["status"] == "no_ali"
    assert check_amount(1000, reps["2026-12-16"])["status"] == "no_total"
    assert check_amount(100, None)["status"] == "no_report"


def test_ledger_recount_and_stavka():
    masters = [
        {"id": "a", "name": "Коваль Вадим", "aliases": [], "contractor": ""},
        {"id": "b", "name": "Бондар", "aliases": ["Бондарь"], "contractor": "Бондар Влад ФОП"},
        {"id": "s", "name": "Олійник", "aliases": [], "scheme": "stavka", "rate": 10000, "rate_from": "2026-01", "active": True},
    ]
    rows = [
        {"id": "1", "date_iso": "2026-12-12", "contractor": "Коваль Вадим", "expense": 15000},
        {"id": "2", "date_iso": "2026-12-13", "contractor": "Бондар Влад ФОП", "expense": 10000},
        {"id": "3", "date_iso": "2026-12-14", "contractor": "Невідомий", "expense": 500},
        {"id": "4", "date_iso": "2026-12-15", "contractor": "Коваль Вадим", "income": 1000},
        {"id": "5", "date_iso": "2026-03-01", "contractor": "Олійник Іван", "expense": 130000},
    ]
    assert match_payout(rows[0], masters) == "a"
    by_master, unmatched = split_payouts(rows, masters)
    assert [x["id"] for x in unmatched] == ["3"]
    prev = {"totals": {"a": 5000, "b": 20000}, "counted": {"a": {"2026-12-01": 10000}}, "tx_ids": ["2"]}
    current = {"a": {"2026-12-01": 10100, "2026-12-09": 8000}, "b": {"2026-12-09": 9000}}
    rec = compute_recount(masters=masters, prev=prev, current=current, payouts_by_master=by_master)
    r = {x["master_id"]: x for x in rec["rows"]}
    assert set(r) == {"a", "b"}
    assert (r["a"]["was"], r["a"]["added"], r["a"]["paid"], r["a"]["total"]) == (5000, 8100, 14000, -900)
    assert (r["b"]["added"], r["b"]["paid"], r["b"]["total"]) == (9000, 0, 29000), "операция 2 уже учтена"
    assert rec["counted"]["a"] == {"2026-12-01": 10100, "2026-12-09": 8000}
    st = stavka_rows(masters, by_master, date(2026, 12, 24))
    assert st[0]["due"] == 120000 and st[0]["paid"] == 130000 and st[0]["balance"] == -10000
    assert "Коваль Вадим" in table_text(rec)


class FakeDb:
    def __init__(self):
        self.s = {}

    async def get_setting(self, key, default=None):
        return self.s.get(key, default)

    async def set_setting(self, key, value):
        self.s[key] = value


def test_service_flow():
    tx = [
        {"id": "10", "date_iso": "2026-12-11", "contractor": "Коваль", "expense": 999},
        {"id": "11", "date_iso": "2026-12-15", "contractor": "Коваль", "expense": 15000},
        {"id": "12", "date_iso": "2026-12-24", "contractor": "Бондар", "expense": 10000},
        {"id": "13", "date_iso": "2026-12-20", "contractor": "Петренко Ольга", "expense": 700},
    ]
    calls = []

    class FakeGincore:
        async def fetch_transactions(self, **kw):
            calls.append(kw)
            return {"rows": list(tx)}

        async def aclose(self):
            pass

    async def gincore():
        return FakeGincore()

    class FakeFb:
        configured = True

        async def get_tg_messages(self, chat_id, since=None):
            return {
                "messages": [
                    {"message_id": 7, "at": "2026-12-24T07:00:00.000Z", "text": "Бондар 500", "reply_to": 3,
                     "reply_text": "ЗВІТ 09-15\nКоваль 1000", "user_name": "Оля"},
                ]
            }

    sent = []

    async def send(text, **kw):
        sent.append((text, kw))

    async def drive():
        return {}

    async def run():
        db = FakeDb()
        svc = SalaryService(db, gincore_client_factory=gincore, feedback_client_factory=FakeFb, drive_settings_factory=drive, send_message=send)
        await svc.save_settings(chat_id="-100500", category_id="29")
        ids = {}
        for n in ("Коваль", "Бондар", "Кравчинський"):
            ids[n] = (await svc.save_master({"name": n}))["id"]
        res = await svc.import_chat(CHAT.replace("Кравчинський", "Кравчинський"))
        assert res["messages"] == 21
        base = await svc.create_baseline("2026-12-11T10:41", "2026-12-12", {ids["Коваль"]: 400, ids["Бондар"]: 20000, "чужой": 1})
        assert base["counted"][ids["Кравчинський"]]["2026-11-24"] == 2200
        assert set(base["totals"]) == {ids["Коваль"], ids["Бондар"]}
        draft = await svc.build_draft(today=date(2026, 12, 24))
        assert calls[0]["date_from"] == "2026-12-12" and calls[0]["category_id"] == "29"
        r = {x["name"]: x for x in draft["rows"]}
        # Коваль: 3925 за 09-15 (импорт), выдано 15000 (операция 11.12 до окна)
        assert (r["Коваль"]["added"], r["Коваль"]["paid"], r["Коваль"]["total"]) == (3925, 15000, 400 + 3925 - 15000)
        # Бондар: 3000 (импорт) и исправление ботом на 500 → последнее = 500
        assert r["Бондар"]["added"] == 500 and r["Бондар"]["paid"] == 10000
        assert r["Кравчинський"]["added"] == 10900 + 12925
        assert any("Drive" in w for w in draft["warnings"])
        await db.set_setting("salary_draft", draft)
        await svc.save_settings(not_masters=["Петренко"])  # «не мастер» в черновике — из показа пропадает сразу
        assert (await svc.get_state())["draft"]["unmatched"] == []
        await svc.save_settings(not_masters=[])
        rec = await svc.commit_draft()
        assert rec["tx_from"] == "2026-12-24" and rec["tx_ids"] == ["12"]
        assert rec["warnings"] == draft["warnings"] and "unmatched" in rec
        last = (await svc.get_state())["recounts"][-1]
        assert last["warnings"] == draft["warnings"] and last["unmatched"] == draft["unmatched"]
        assert [u["id"] for u in last["unmatched"]] == ["13"]
        await svc.save_settings(not_masters="Петренко")  # добавили после фиксации — из показа пропадает
        assert (await svc.get_state())["recounts"][-1]["unmatched"] == []
        await svc.save_settings(not_masters="")
        again = await svc.build_draft(today=date(2026, 12, 24))
        r2 = {x["name"]: x for x in again["rows"]}
        assert r2["Бондар"]["paid"] == 0 and r2["Бондар"]["was"] == rec["totals"][ids["Бондар"]]
        assert r2["Коваль"]["added"] == 0
        await svc.send_to_chat()
        assert sent and sent[0][1]["chat_id"] == "-100500" and "<pre>" in sent[0][0]
        await svc.delete_last_recount()
        assert len(await svc.list_recounts()) == 1
        try:
            await svc.commit_draft()
            raise AssertionError("черновика нет")
        except ValueError:
            pass

    asyncio.run(run())


def test_payouts_fetched_by_month():
    assert month_ranges("2026-11-12", "2027-01-05") == [
        ("2026-11-12", "2026-11-30"), ("2026-12-01", "2026-12-31"), ("2027-01-01", "2027-01-05"),
    ]
    tx = [
        {"id": "1", "date_iso": "2026-10-05", "contractor": "Коваль Петро", "expense": 7000},
        {"id": "2", "date_iso": "2026-11-20", "contractor": "Коваль Петро", "expense": 8000},
        {"id": "3", "date_iso": "2026-12-02", "contractor": "Коваль Петро", "expense": 9000, "income": 1000},
        {"id": "4", "date_iso": "2026-12-20", "contractor": "Петренко Ольга", "expense": 1000},
        {"id": "5", "date_iso": "2026-12-21", "contractor": "Сидоренко Ольга", "expense": 1500},
        {"id": "6", "date_iso": "2026-12-22", "contractor": "Ткач Іван", "expense": 500},
    ]
    calls = []

    class FakeGincore:
        async def fetch_transactions(self, **kw):
            calls.append((kw["date_from"], kw["date_to"]))
            rows = [t for t in tx if kw["date_from"] <= t["date_iso"] <= kw["date_to"]]
            return {"rows": rows, "truncated": kw["date_from"].startswith("2026-11")}

        async def aclose(self):
            pass

    async def gincore():
        return FakeGincore()

    class FakeFb:
        configured = False

    async def drive():
        return {}

    async def run():
        db = FakeDb()
        svc = SalaryService(db, gincore_client_factory=gincore, feedback_client_factory=FakeFb, drive_settings_factory=drive)
        await svc.save_settings(chat_id="-100500", category_id="29", not_masters="Петренко, Ольга Сидоренко")
        assert (await svc.get_config())["not_masters"] == ["Петренко", "Ольга Сидоренко"]
        mid = (await svc.save_master({"name": "Коваль", "scheme": "stavka", "rate": 10000, "rate_from": "2026-10"}))["id"]
        await svc.create_baseline("2026-12-11T10:41", "2026-12-12", {})
        draft = await svc.build_draft(today=date(2026, 12, 24))
        assert calls == [("2026-10-01", "2026-10-31"), ("2026-11-01", "2026-11-30"), ("2026-12-01", "2026-12-24")]
        st = {x["master_id"]: x for x in draft["stavka"]}[mid]
        assert st["paid"] == 7000 + 8000 + 8000 and st["due"] == 30000
        assert any("2026-11" in w for w in draft["warnings"])
        assert [u["id"] for u in draft["unmatched"]] == ["6"]  # Петренко и Сидоренко — «не мастера»

    asyncio.run(run())


def test_auto_recount(monkeypatch):
    import modules.salary.service as svc_mod

    monkeypatch.setattr(svc_mod, "READ_PAUSE_S", 0)
    chat = {"amount": 10000}

    class FakeDrive:
        def __init__(self, raw):
            pass

        async def list_master_folders(self, root):
            return [{"id": "f2", "name": "Бондар Влад"}]

        async def list_report_files(self, folder_id):
            return [{"id": "b62", "name": "62 Отчет Бондар от 09.12.26", "mimeType": "sheet", "modifiedTime": "2026-12-16T10:00:00Z"}]

        async def read_sheet_formatted(self, fid):
            head = ["Кв-я", "Диагностика / Ремонт", "Стоимость работ"]
            return [head, ["9", "a", "20 000"], ["", "", "20 000", "10 000 (50%)"]]

    class FakeGincore:
        async def fetch_transactions(self, **kw):
            return {"rows": []}

    async def gincore():
        return FakeGincore()

    class FakeFb:
        configured = True

        async def get_tg_messages(self, chat_id, since=None):
            return {"messages": [{"message_id": 5, "at": "2026-12-16T07:00:00.000Z",
                                  "text": f"ЗВІТ 09-15\nБондар {chat['amount']}", "user_name": "Оля"}]}

    sent = []

    async def send(text, **kw):
        sent.append(text)

    async def drive():
        return {"service_account_json": "{}"}

    async def run():
        db = FakeDb()
        svc = SalaryService(db, gincore_client_factory=gincore, feedback_client_factory=FakeFb,
                            drive_settings_factory=drive, send_message=send, drive_client_factory=FakeDrive)
        await svc.save_settings(chat_id="-100500", category_id="29")
        b = (await svc.save_master({"name": "Бондар"}))["id"]
        await svc.save_master({"name": "Ткач", "scheme": "stavka", "rate": 10000, "rate_from": "2026-12"})
        await svc.create_baseline("2026-12-11T10:41", "2026-12-12", {b: 500})

        # сумма Али не совпала с отчётом — только черновик, в чат ничего
        chat["amount"] = 9000
        msg = await svc.run_auto(today=date(2026, 12, 17))
        assert "нужна проверка" in msg and "Бондар 09-15.12" in msg, msg
        assert not sent and len(await svc.list_recounts()) == 1
        assert (await db.get_setting("salary_draft"))["rows"][0]["added"] == 9000

        # совпало — фиксация и выкладка (основная таблица + индивидуальные условия)
        chat["amount"] = 10000
        msg = await svc.run_auto(today=date(2026, 12, 17))
        assert msg == "ЗВІТ 09-15.12 → зафиксировано и отправлено в чат", msg
        recs = await svc.list_recounts()
        assert len(recs) == 2 and recs[-1]["auto"] and recs[-1]["sent_at"] and recs[-1]["totals"][b] == 10500
        assert len(sent) == 1 and "Индивидуальные условия" in sent[0] and "Ткач" in sent[0]

        # тот же отчёт ещё раз — ничего не делаем
        assert await svc.run_auto(today=date(2026, 12, 17)) == "новых отчётов Али нет"
        assert len(sent) == 1

    asyncio.run(run())


def test_stavka_text():
    t = stavka_text([{"name": "Ткач", "rate": 16000, "due": 192000, "paid": 209415, "balance": -17415, "paid_this_month": 9000}], 12)
    assert "В дек." in t and "-17415" in t and "перебрал" in t


def test_feedback_client_tg_messages():
    seen = {}

    def handler(req):
        seen["url"] = str(req.url)
        return httpx.Response(200, json={"ok": True, "messages": [], "truncated": False})

    c = FeedbackClient("https://w.test", "k", transport=httpx.MockTransport(handler))
    asyncio.run(c.get_tg_messages(-100500, "2026-01-01T00:00:00Z"))
    assert "/admin/tg/messages?chat_id=-100500&since=2026-01-01" in seen["url"]


def test_drive_checks_with_shifted_block(monkeypatch):
    import modules.salary.service as svc_mod

    monkeypatch.setattr(svc_mod, "READ_PAUSE_S", 0)

    class FakeDrive:
        def __init__(self, raw):
            pass

        async def list_master_folders(self, root):
            return [{"id": "f1", "name": "Мельник Дмитро"}, {"id": "f2", "name": "Бондар Влад"}]

        async def list_report_files(self, folder_id):
            if folder_id == "f1":
                return [{"id": "m1", "name": "Отчет Мельник", "mimeType": "sheet", "modifiedTime": "2026-12-20T10:00:00Z"}]
            return [
                {"id": "b62", "name": "62 Отчет Бондар от 09.12.26", "mimeType": "sheet", "modifiedTime": "2026-12-18T10:00:00Z"},
                {"id": "b52", "name": "52 Отчет Бондар т 24.09.26", "mimeType": "sheet", "modifiedTime": "2026-12-23T10:00:00Z"},
            ]

        async def read_sheet_formatted(self, fid):
            head = ["Кв-я", "Диагностика / Ремонт", "Стоимость работ", "Время", "Дата готовности"]
            if fid == "m1":
                return [head, ["1", "a", "3000", "", "7.12"], ["", "", "3000 грн", "990 (33%)"],
                        ["2", "b", "4000", "", "16.12"], ["", "", "4000 грн", "1800 (45%)"]]
            if fid == "b62":
                return [head, ["9", "a", "20 000"], ["", "", "20 000", "10 000 (50%)"]]
            raise AssertionError("старый файл по имени не читаем")

    async def drive():
        return {"service_account_json": "{}"}

    async def run():
        svc = SalaryService(FakeDb(), gincore_client_factory=None, feedback_client_factory=None,
                            drive_settings_factory=drive, drive_client_factory=FakeDrive)
        masters = [{"id": "m", "name": "Мельник"}, {"id": "b", "name": "Бондар"}, {"id": "x", "name": "Ткач"}]
        current = {"m": {"2026-12-01": 990, "2026-12-09": 1800}, "b": {"2026-12-09": 11000}}
        warnings = []
        out = await svc._drive_checks(masters, current, {}, [], date(2026, 12, 24), warnings)
        m = {c["label"]: c["status"] for c in out["m"]}
        assert m == {"01-08.12": "ok", "09-15.12": "ok"}, out["m"]
        assert "16.12" in out["m"][1]["note"] or "2026-12-16" in out["m"][1]["note"]
        assert [(c["label"], c["status"]) for c in out["b"]] == [("09-15.12", "diff")]
        assert out["x"][0]["status"] == "no_folder"
        assert warnings == []

    asyncio.run(run())
