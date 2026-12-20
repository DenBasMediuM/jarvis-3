from datetime import date

from modules.tech.compute import (
    add_day_point,
    build_snapshot,
    forecast,
    hung_orders,
    merge_ready_store,
    month_of_sheet,
    output_by_month,
    parts_wait_days,
    ready_record,
    refusals,
    speed_stats,
    ticket_index,
    workdays,
)


def test_month_and_output():
    assert month_of_sheet("202612(09-15)") == "2026-12"
    assert month_of_sheet("Лист1") is None
    rows = [
        {"sheet_title": "202612(01-08)", "total_repair": 1000},
        {"sheet_title": "202612(09-15)", "total_repair": "500"},
        {"sheet_title": "202611(24-30)", "total_repair": None},
    ]
    out = output_by_month(rows)
    assert out["2026-12"] == {"total": 1500, "count": 2}
    assert out["2026-11"]["total"] == 0


def test_workdays_and_forecast():
    assert workdays(date(2026, 12, 1), date(2026, 12, 31)) == 27  # 4 воскресенья
    f = forecast(270000, "2026-12", date(2026, 12, 12))
    assert f["workdays_done"] == 11
    assert f["forecast"] == round(270000 / 11 * 27)


def test_parts_days_and_ready_store():
    feed = [
        {"status_name": "Ожидает запчастей", "date_iso": "2026-12-03"},
        {"status_name": "В процессе ремонта", "date_iso": "2026-12-07"},
    ]
    assert parts_wait_days(feed, date(2026, 12, 2), date(2026, 12, 9)) == 4
    o = {"order_id": 1, "accepted_at": "2026-12-01", "agreement_at": "2026-12-02", "is_ready": True, "ready_at": "2026-12-09"}
    rec = ready_record(o, feed, date(2026, 12, 10))
    assert rec["parts_days"] == 4 and rec["ready"] == "2026-12-09"
    o2 = {"order_id": 2, "accepted_at": "2026-12-01", "agreement_at": "2026-12-03"}
    store = merge_ready_store({}, {"1": rec, "2": ready_record(o2, [], date(2026, 12, 10))}, date(2026, 12, 10))
    assert store["2"]["ready"] is None
    store = merge_ready_store(store, {}, date(2026, 12, 11))  # заказ 2 пропал из рабочих → готов (оценка)
    assert store["2"]["ready"] == "2026-12-10" and store["2"]["estimated"]
    s = speed_stats(store, date(2026, 12, 11))
    assert s["last4"]["diag"] == 1.5
    assert s["last4"]["repair"] == 5.0  # 7-2-4=3 и 10-3=7
    assert s["last4"]["cycle"] == 8.5


def test_hung_refusals_index_no_pii():
    today = date(2026, 12, 20)
    working = [
        {"order_id": 10, "status": "В процессе ремонта", "accepted_at": "2026-11-20", "device": "ноутбук 0671234567", "client": "Иван", "repair_cost": 900},
        {"order_id": 11, "status": "Ожидает запчастей", "accepted_at": "2026-10-01", "device": "ТВ"},
        {"order_id": 12, "status": "Принят в ремонт", "accepted_at": "2026-12-15", "device": "ПК"},
    ]
    h = hung_orders(working, today, lambda o: f"u/{o}")
    assert [x["ticket"] for x in h] == ["10"] and h[0]["days"] == 30
    assert "0671234567" not in h[0]["device"] and "client" not in h[0]
    hist = [
        {"order_id": 20, "status": "Клиент отказался", "accepted_at": "2026-12-10", "device": "МФУ", "name": "Пётр", "phone": "0501112233", "cost": 0},
        {"order_id": 21, "status": "Выдан", "accepted_at": "2026-12-10", "device": "ноут"},
        {"order_id": 22, "status": "Не подлежит ремонту", "accepted_at": "2026-07-10", "device": "x"},
    ]
    r = refusals(hist, today)
    assert [x["ticket"] for x in r] == ["20"] and "name" not in r[0] and "phone" not in r[0]
    idx = ticket_index(working, hist, today)
    assert idx["10"][2] == 900 and "22" not in idx
    assert all("Пётр" not in str(v) and "Иван" not in str(v) for v in idx.values())


def test_snapshot_and_points():
    pts = add_day_point({}, "2026-12", date(2026, 12, 20), 336283.4)
    assert pts == {"2026-12": {"2026-12-20": 336283}}
    snap = build_snapshot(
        vyr_rows=[{"sheet_title": "202612(01-08)", "total_repair": 300000}],
        day_points=pts, working=[], history=[], ready_store={}, today=date(2026, 12, 20),
    )
    assert snap["output"]["current"]["total"] == 300000
    assert snap["output"]["current"]["forecast"] > 300000
    assert snap["speed"]["last4"]["cycle"] is None


def test_backfill_record():
    from modules.tech.compute import backfill_candidates, backfill_record
    feed = [
        {"status_name": "В процессе ремонта", "date_iso": "2026-12-03"},
        {"status_name": "Готов", "date_iso": "2026-12-05"},
        {"status_name": "Выдан", "date_iso": "2026-12-09"},
    ]
    rec = backfill_record("7", "2026-12-01", {"agreement_at": "2026-12-02", "closed_at": "2026-12-09"}, feed)
    assert rec["ready"] == "2026-12-05" and not rec["estimated"]
    rec2 = backfill_record("8", "2026-12-01", {"agreement_at": "2026-12-02", "closed_at": "2026-12-09"}, [])
    assert rec2["ready"] == "2026-12-09" and rec2["estimated"]
    assert backfill_record("9", "2026-12-01", {}, feed) is None
    hist = [{"order_id": 7, "status": "Выдан", "accepted_at": "2026-12-01"}, {"order_id": 8, "status": "Выдан", "accepted_at": "2026-12-01"}, {"order_id": 9, "status": "Клиент отказался", "accepted_at": "2026-12-01"}]
    assert [r["order_id"] for r in backfill_candidates(hist, {"7": rec}, date(2026, 12, 20))] == [8]
