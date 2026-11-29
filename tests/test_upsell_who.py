from __future__ import annotations

from datetime import date

from modules.vyrobotka.upsell_who import attribute, export_rows, merge_results, parse_tg_rows, same_person


def _ev(d, author, kind="comment", text="", call_dir=None, call_ok=None):
    return {"date_iso": d, "author": author, "kind": kind, "text": text, "call_dir": call_dir, "call_ok": call_ok}


FEED = [
    _ev("2026-11-27", "Златіна Аля", text="Озвучь 5400 Пред 3000"),
    _ev("2026-11-27", "Перебейнос Игорь", "call", "Исходящий", "outbound", True),
    _ev("2026-11-27", "Інна Балта", "status_changed", "Изменил статус на На согласовании"),
]


def test_parse_dedup_and_serial_dates():
    vals = [
        ["Дата", "", "Автор", "Текст", "№"],
        ["27.11.2026 17:15:56", "-1", "Аля (@Alya_Zlatina)", "125413 +2000", "3094"],
        ["27.11.2026 17:15:56", "-1", "Аля (@Alya_Zlatina)", "125413 +2000", "3094"],
        [46353.7, "-1", "Аля (@Alya_Zlatina)", "125685 +500, 125686 +1 000", "3097"],
    ]
    es = parse_tg_rows(vals)
    assert [(e["ticket"], e["amount"], e["tg"]) for e in es] == [
        ("125413", 2000.0, "Аля"),
        ("125685", 500.0, "Аля"),
        ("125686", 1000.0, "Аля"),
    ]
    assert es[1]["date"] == "2026-11-27"


def test_attribute_editor_after_call_not_line_owner():
    r = attribute({"date": "2026-11-27", "at": "2026-11-27T17:16"}, FEED)
    assert r["method"] == "call_edit" and r["who"] == "Інна Балта" and r["line"] == "Перебейнос Игорь"


def test_attribute_without_call_and_empty_day():
    feed = [_ev("2026-11-27", "Златіна Аля", text="3600 пред 2000")]
    assert attribute({"date": "2026-11-27", "at": "2026-11-27T12:00"}, feed)["method"] == "edit_only"
    assert attribute({"date": "2026-11-28", "at": "2026-11-28T12:00"}, feed)["method"] == "no_events"
    calls = [_ev("2026-11-27", "Линия", "call", "Исходящий", "outbound", True)]
    assert attribute({"date": "2026-11-27", "at": "2026-11-27T12:00"}, calls)["method"] == "call_only"


def test_merge_keeps_tickets_that_left_cache():
    es = parse_tg_rows([["27.11.2026 17:16:45", "-1", "Аля (@Alya_Zlatina)", "125626 +3000", "3095"]])
    st, stats = merge_results({}, es, {"125626": FEED}, today=date(2026, 11, 29))
    assert stats["analyzed"] == 1 and not next(iter(st.values()))["same_as_tg"]
    st2, stats2 = merge_results(st, es, {}, today=date(2026, 11, 30))
    assert st2 == st and stats2["no_feed"] == 0
    assert export_rows(st2)[0]["who"] == "Інна Балта"


def test_same_person():
    assert same_person("Аля (@Alya_Zlatina)", "Златіна Аля")
    assert not same_person("Аля (@Alya_Zlatina)", "Інна Балта")


def test_same_ticket_amount_day_resent_counts_once():
    vals = [
        ["27.11.2026 16:25:26", "-1", "Аля", "125685 +500", "3093"],
        ["27.11.2026 17:17:35", "-1", "Аля", "125685 +500", "3097"],
        ["28.11.2026 10:00:00", "-1", "Аля", "125685 +500", "3101"],
    ]
    assert [e["date"] for e in parse_tg_rows(vals)] == ["2026-11-27", "2026-11-28"]
