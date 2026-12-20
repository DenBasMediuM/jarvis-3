from datetime import date

from modules.tech.compute import (
    backfill_candidates,
    backfill_record,
    build_snapshot,
    forecast,
    hung_orders,
    merge_ready_store,
    month_of_sheet,
    output_by_month,
    parts_wait_days,
    ready_record,
    refusal_details,
    sheet_period,
    speed_stats,
    ticket_index,
    workdays,
)


def test_sheet_period_formats():
    assert sheet_period("202612(09-15)") == ("2026-12", date(2026, 12, 9), date(2026, 12, 15))
    # старый формат: дата создания + период прошлого месяца
    assert month_of_sheet("20251101(24-31)") == "2025-10"
    assert month_of_sheet("20251201(24-30)") == "2025-11"
    assert month_of_sheet("20251209(01-08)") == "2025-12"
    assert month_of_sheet("!202601(09-15)") == "2026-01"
    p = sheet_period("!20250804(28-03)")
    assert p == ("2025-07", date(2025, 7, 28), date(2025, 8, 3))
    assert month_of_sheet("Лист1") is None


def test_output_uses_report_and_completeness():
    titles = ["202611(01-08)", "202611(09-15)", "202611(16-23)", "202611(24-30)", "202610(01-08)", "202612(01-08)"]
    rows = [
        {"sheet_title": "202611(01-08)", "master": "А", "report_amount": 1000, "total_repair": None},
        {"sheet_title": "202611(09-15)", "master": "Б", "report_amount": "500"},
        {"sheet_title": "202611(16-23)", "master": "А", "report_amount": 300},
        {"sheet_title": "202611(24-30)", "master": "А", "report_amount": 200},
        {"sheet_title": "202610(01-08)", "master": "А", "report_amount": 100},
        {"sheet_title": "202612(01-08)", "master": "А", "report_amount": 700},
    ]
    out = output_by_month(rows, titles, date(2026, 12, 20))
    nov = out["2026-11"]
    assert nov["total"] == 2000 and nov["complete"] and nov["masters"][0] == {"name": "А", "rows": 3, "sum": 1500}
    assert len(nov["sheets"]) == 4
    oct_ = out["2026-10"]
    assert not oct_["complete"] and "нет данных за 9–31.10" in oct_["reasons"][0]
    dec = out["2026-12"]
    assert dec["in_progress"] and dec["complete"] and dec["covered_to"] == "2026-12-08"


def test_null_share_makes_month_incomplete():
    titles = ["202611(01-08)", "202611(09-15)", "202611(16-23)", "202611(24-30)"]
    rows = [{"sheet_title": t, "report_amount": 10} for t in titles] * 3 + [{"sheet_title": "202611(09-15)", "report_amount": None}]
    out = output_by_month(rows, titles, date(2026, 12, 20))
    assert not out["2026-11"]["complete"] and "без суммы" in out["2026-11"]["reasons"][-1]


def test_workdays_and_forecast():
    assert workdays(date(2026, 12, 1), date(2026, 12, 31)) == 27
    f = forecast(270000, "2026-12", date(2026, 12, 15))
    assert f["workdays_done"] == 13 and f["workdays_left"] == 14
    assert f["forecast"] == round(270000 / 13 * 27)


def test_speed_like_quality():
    feed = [
        {"status_name": "Ожидает запчастей", "date_iso": "2026-12-05"},
        {"status_name": "В процессе ремонта", "date_iso": "2026-12-08"},
        {"status_name": "Готов", "date_iso": "2026-12-10"},
    ]
    assert parts_wait_days(feed, date(2026, 12, 4), date(2026, 12, 10)) == 3
    m = {"agreement_at": "2026-12-04", "master_assigned_at": "2026-12-02", "closed_at": "2026-12-12"}
    rec = backfill_record("1", "2026-12-01", m, feed)
    assert rec["ready"] == "2026-12-10" and rec["diag_start"] == "2026-12-02"
    rec2 = backfill_record("2", "2026-12-01", {"closed_at": "2026-12-06"}, [])  # без согласования
    assert rec2["agreement"] is None and rec2["estimated"]
    s = speed_stats({"1": rec, "2": rec2}, date(2026, 12, 20))
    assert s["last4"]["diag"] == 2.0  # от мастера, не от приёмки
    assert s["last4"]["repair"] == 3.0  # 6 дней минус 3 дня ожидания ЗЧ
    assert s["last4"]["cycle"] == 7.0  # медиана 9 и 5
    assert s["no_agreement"] == 1 and s["last4_counts"]["diag"] == 1


def test_speed_goals_from_prev_month():
    store = {}
    for i in range(20):
        store[str(i)] = {"accepted": "2026-11-01", "diag_start": "2026-11-01", "agreement": "2026-11-11", "ready": "2026-11-21", "parts_days": 0}
    s = speed_stats(store, date(2026, 12, 20))
    assert s["months"]["2026-11"]["diag"] == 10.0
    assert s["goals"] == {"diag": 8.0, "repair": 8.0, "cycle": 16.0}


def test_ready_store_keeps_backfill_ready():
    o = {"order_id": 5, "accepted_at": "2026-12-01", "agreement_at": "2026-12-02"}
    cur = {"5": ready_record(o, [], date(2026, 12, 10))}
    store = merge_ready_store({"5": {"ready": "2026-12-08", "backfill": True}}, cur, date(2026, 12, 10))
    assert store["5"]["ready"] == "2026-12-08"
    store = merge_ready_store({}, cur, date(2026, 12, 10))
    store = merge_ready_store(store, {}, date(2026, 12, 11))
    assert store["5"]["ready"] == "2026-12-10" and store["5"]["estimated"]


def test_backfill_candidates_from_sheets():
    vyr = [{"sheet_title": "202612(01-08)", "ticket": "126000"}, {"sheet_title": "202609(01-08)", "ticket": "120000"}]
    hist = [{"order_id": 126100, "status": "Выдан", "accepted_at": "2026-12-01"}]
    got = backfill_candidates(vyr, hist, {"126100": {"ready": "2026-12-05"}}, date(2026, 12, 20))
    assert got == ["126000"]


def test_hung_split_and_no_pii():
    today = date(2026, 12, 20)
    working = [
        {"order_id": 10, "status": "В процессе ремонта", "accepted_at": "2026-11-20", "device": "ноутбук 0671234567", "client": "Иван", "repair_cost": 900},
        {"order_id": 13, "status": "На диагностике", "accepted_at": "2026-11-25", "device": "ТВ", "repair_cost": 5000},
        {"order_id": 11, "status": "Ожидает запчастей", "accepted_at": "2026-10-01", "device": "ТВ"},
        {"order_id": 12, "status": "Принят в ремонт", "accepted_at": "2025-12-15", "device": "ПК", "repair_cost": 300},
    ]
    feeds = {"13": [{"status_name": "На диагностике", "date_iso": "2026-12-15"}]}
    h = hung_orders(working, today, lambda o: f"u/{o}", feeds)
    assert [x["ticket"] for x in h["save"]] == ["13", "10"]  # дороже — выше
    assert h["save"][0]["status_days"] == 5
    assert "0671234567" not in h["save"][1]["device"] and "client" not in h["save"][1]
    assert h["old_total"] == 1 and h["old_sum"] == 300 and h["old_over90"] == 1


def test_refusal_details():
    feed = [
        {"kind": "comment", "text": "2500", "date_iso": "2026-12-10"},
        {"kind": "comment", "text": "дорого, купит новый. тел 0671234567", "date_iso": "2026-12-11"},
        {"kind": "status_changed", "status_name": "Клиент отказался", "date_iso": "2026-12-11"},
        {"kind": "comment", "text": "забрал", "date_iso": "2026-12-15"},
    ]
    d = refusal_details(feed, "Клиент отказался", 0)
    assert d["price"] == 2500 and d["reason"].startswith("дорого") and "0671234567" not in d["reason"]


def test_snapshot():
    snap = build_snapshot(
        vyr_rows=[{"sheet_title": "202612(01-08)", "report_amount": 300000}],
        sheet_titles=["202612(01-08)"],
        working=[],
        history=[{"order_id": 1, "status": "Выдан", "accepted_at": "2026-12-01", "device": "x", "name": "Пётр", "phone": "0501112233"}],
        ready_store={},
        today=date(2026, 12, 20),
    )
    cur = snap["output"]["current"]
    assert cur["total"] == 300000 and cur["as_of"] == "2026-12-08" and cur["workdays_done"] == 7
    assert "Пётр" not in str(snap) and "0501112233" not in str(snap)
    assert ticket_index([], [], date(2026, 12, 20)) == {}


def test_empty_sheet_is_gap():
    titles = ["202611(01-08)", "202611(09-15)", "202611(16-23)", "202611(24-30)"]
    rows = [{"sheet_title": t, "report_amount": 10} for t in titles[:3]]
    out = output_by_month(rows, titles, date(2026, 12, 20))
    assert not out["2026-11"]["complete"] and "24–30.11" in out["2026-11"]["reasons"][0] and "202611(24-30)" in out["2026-11"]["reasons"][0]
