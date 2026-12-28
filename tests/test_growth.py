"""«Карта роста»: расчёты на выдуманных данных (без сети, без реальных сумм и фамилий)."""

from __future__ import annotations

from datetime import date

from modules.growth.compute import (
    breakdown,
    cashbox_of,
    clean_person,
    completion,
    diag_month,
    forecast_year,
    lever_values,
    merge_cash_rows,
    month_fraction,
    not_launched,
    order_kind,
    order_metrics,
    plan_to_date,
    profit_by_month,
    profit_status,
    repaired_unpaid,
    reserve_block,
    status_color,
    trend,
)

CFG = {
    "cashboxes": ["Касса А", "Касса Б", "Сейф", "Чужая"],
    "excluded_cashboxes": ["Чужая"],
    "owner_contractors": ["Собственников", "Совладельцев"],
    "thresholds": {"green": 0.95, "yellow": 0.75},
    "constants": {
        "repair_margin": 0.5, "avg_repair": 1000, "zero_pay_keep": 0.5, "zero_pay_base": 100,
        "zero_pay_bonus": 10, "diag_cost": 300, "owner_payouts_plan": 50, "work_days": 20,
        "refusal_start": 0.40, "empty_start": 0.40, "base_profit_avg": 30,
    },
    "plan": {
        "profit": {"base": [10] * 12, "diag": [0, 20] + [40] * 10},
        "diag_per_day": [0, 50] + [100] * 10,
        "refusal_rate": [0.40, 0.35] + [0.30] * 10,
        "empty_rate": [0.40, 0.35] + [0.30] * 10,
        "outsource_active": [2, 4] + [6] * 10,
    },
}


def tx(i, d, box, arrow, cat, income=0.0, expense=0.0, contractor=""):
    return {"id": str(i), "date_iso": d, "movement": f"{i}, 5 Янв. {box} {arrow} {cat}",
            "category": cat, "contractor": contractor, "income": income, "expense": expense}


def test_cashbox_of_parses_movement():
    assert cashbox_of("542092, 31\xa0Янв. Каретный new ← Предоплата заказов на ремонт Заказ: 1") == "Каретный new"
    assert cashbox_of("1, Сегодня Сегедская, безнал → Сейф") == "Сегедская, безнал"
    assert cashbox_of("542068, 31 Янв. (2 транз.) Заказ: 119105") == ""


def test_merge_drops_groups_and_dedupes_by_id():
    main = [
        {"id": "10", "movement": "10, 5 Янв. (2 транз.) Заказ: 7", "category": "", "income": 300},
        tx(11, "2026-01-05", "Касса А", "→", "Аренда", expense=50),
        tx(12, "2026-01-05", "Касса А", "←", "Оплаты за заказы с сайта", income=40),
    ]
    by_cat = {
        "33": [{"id": "8", "date_iso": "2026-01-03", "movement": "8, 3 Янв. Касса А ← Предоплата", "category": "", "income": 100}],
        "1": [{"id": "9", "date_iso": "2026-01-05", "movement": "9, 5 Янв. Касса А ← Оплаты", "category": "", "income": 200},
              tx(12, "2026-01-05", "Касса А", "←", "Оплаты за заказы с сайта", income=40)],
    }
    rows = merge_cash_rows(main, by_cat)
    ids = sorted(r["id"] for r in rows)
    assert ids == ["11", "12", "8", "9"]  # группа 10 ушла, 12 не задвоилась
    cats = {r["id"]: r["category"] for r in rows}
    assert cats["8"] == "Предоплата заказов на ремонт" and cats["9"] == "Оплаты за заказы с сайта"
    assert all(r["cashbox"] == "Касса А" for r in rows)


def test_profit_rules():
    rows = [
        tx(1, "2026-01-05", "Касса А", "←", "Оплаты за заказы с сайта", income=1000),
        tx(2, "2026-01-06", "Касса А", "←", "Предоплата заказов на ремонт", income=200),
        tx(3, "2026-01-06", "Касса А", "→", "Возврат денег за заказ с сайта", expense=50),
        tx(4, "2026-01-07", "Касса А", "→", "Зарплаты", expense=300, contractor="Мастеров Мастер"),
        tx(5, "2026-01-07", "Касса Б", "→", "Зарплаты", expense=100, contractor="Собственников Иван"),
        tx(6, "2026-01-08", "Касса А", "→", "Сейф", income=500, expense=500),           # перевод
        tx(7, "2026-01-08", "Чужая", "←", "Оплаты за заказы с сайта", income=999),     # исключённая касса
        tx(8, "2026-01-09", "Касса Б", "←", "Инвестиции", income=5000),                # не выручка
        tx(9, "2026-02-01", "Касса Б", "←", "Оплата за товар", income=70),
    ]
    p = profit_by_month(rows, CFG)
    jan = p["2026-01"]
    assert jan["revenue"] == 1200
    assert jan["expenses"] == 350  # возврат 50 + зарплата мастеру 300
    assert jan["owners"] == 100
    assert jan["profit"] == 850 and jan["remainder"] == 750
    assert jan["transfers"] == 1 and jan["excluded"] == 1
    assert p["2026-02"]["profit"] == 70


def test_order_kind_and_metrics():
    assert order_kind("Выдан") == "repaired" and order_kind("У курьера БЕЗ РЕМОНТ") == "no_repair"
    assert order_kind("На диагностике") is None
    orders = [
        {"status": "Выдан", "paid": 1000, "engineer": "М1", "device": "ноутбук"},
        {"status": "Выдан", "paid": 0, "engineer": "М1", "device": "картридж Canon"},
        {"status": "Выдан без ремонта", "paid": 150, "engineer": "М2", "device": "принтер"},
        {"status": "Клиент отказался", "paid": 0, "engineer": "", "device": "телефон"},
        {"status": "В процессе ремонта", "paid": 0, "engineer": "М1", "device": "ноутбук"},  # открытый — не считается
    ]
    m = order_metrics(orders)
    assert m["closed"] == 4 and m["no_repair"] == 2 and m["repaired"] == 2
    assert m["refusal_rate"] == 0.5 and m["empty"] == 2 and m["empty_rate"] == 0.5
    assert m["paid_refusals"] == 150 and m["avg_repair"] == 1000
    assert m["repairs_no_cartridge"] == 1
    assert m["no_master"] == 1 and m["no_master_empty"] == 1
    assert [r["status"] for r in repaired_unpaid(orders)] == ["Выдан"]


def test_breakdown_sorted_worst_first_and_red():
    orders = [
        {"status": "Выдан", "paid": 1, "engineer": "Хороший"},
        {"status": "Выдан", "paid": 1, "engineer": "Хороший"},
        {"status": "Выдан без ремонта", "paid": 0, "engineer": "Плохой"},
        {"status": "Выдан", "paid": 1, "engineer": "Плохой"},
    ]
    rows = breakdown(orders, "engineer", red_above=0.36)
    assert [r["name"] for r in rows] == ["Плохой", "Хороший"]
    assert rows[0]["red"] is True and rows[1]["red"] is False
    cats = breakdown([{"status": "Выдан", "paid": 1, "device": "картридж"}], "category")
    assert cats[0]["name"] == "Картриджи / заправка"


def test_month_fraction_and_plan_to_date():
    today = date(2027, 3, 10)
    assert month_fraction(2027, 2, today) == 1.0
    assert month_fraction(2027, 4, today) == 0.0
    assert round(month_fraction(2027, 3, today), 4) == round(10 / 31, 4)
    assert round(plan_to_date(310, 2027, 3, today), 2) == 100.0


def test_completion_color_trend():
    assert completion(96, 100) == 0.96 and status_color(0.96, CFG) == "green"
    assert status_color(0.8, CFG) == "yellow" and status_color(0.5, CFG) == "red"
    # «лучше меньше»: старт 40%, цель 30%, факт 35% → половина пути
    assert round(completion(0.35, 0.30, lower_better=True, start=0.40), 4) == 0.5
    assert completion(0.40, 0.40, lower_better=True, start=0.40) == "start"
    assert status_color("start", CFG) is None
    assert trend(0.30, 0.35, lower_better=True) == "up"
    assert trend(10, 12) == "down" and trend(5, 5) == "flat"


def test_forecast_year():
    fact = {1: 10.0, 2: 20.0, 3: 30.0, 4: 40.0}
    plan = {m: 40.0 for m in range(1, 13)}
    f = forecast_year(fact, plan, last_full_month=4)
    assert f["fact_ytd"] == 100 and f["by_plan"] == 100 + 8 * 40
    # темп: последние 3 месяца 90 / 120 = 0.75
    assert f["pace"] == 0.75 and f["by_pace"] == 100 + 8 * 40 * 0.75
    assert forecast_year({}, plan, last_full_month=0)["by_pace"] is None


def test_diag_month_counts_agreed_by_status_date():
    cases = [
        {"status": "agreed", "price": 500, "status_at": "2027-02-03T10:00:00"},
        {"status": "agreed", "price": 700, "status_at": "2027-02-20T10:00:00"},
        {"status": "declined", "price": 600, "status_at": "2027-02-05T10:00:00"},
        {"status": "agreed", "price": 900, "status_at": "2027-03-01T10:00:00"},
    ]
    d = diag_month(cases, 2027, 2)
    assert (d["count"], d["revenue"], d["avg_check"], d["verified"]) == (2, 1200, 600, False)


def test_diag_month_verified_against_gincore():
    cases = [
        {"ticket": "101", "status": "agreed", "price": 500, "status_at": "2027-02-03T10:00:00"},
        {"ticket": "102", "status": "agreed", "price": 700, "status_at": "2027-02-04T10:00:00"},
        {"ticket": "103", "status": "agreed", "price": 400, "status_at": "2027-02-05T10:00:00"},
    ]
    tickets = {"101": {"status": "Выдан", "paid": 2500}, "102": {"status": "Выдан без ремонта", "paid": 0}}
    d = diag_month(cases, 2027, 2, tickets)
    assert d["count"] == 1 and d["revenue"] == 500 and d["recorded_count"] == 3 and d["recorded_revenue"] == 1600
    assert [i["ticket"] for i in d["issues"]] == ["102", "103"]
    assert d["issues"][0]["reason"] == "в Gincore оплачено меньше цены диагностики"
    assert d["issues"][1]["reason"].startswith("квитанция ещё не выдана")


def test_lever_values_full_month():
    today = date(2027, 3, 1)
    om = {"closed": 100, "refusal_rate": 0.35, "empty_rate": 0.33, "paid_refusals": 300}
    dm = {"count": 4, "revenue": 1200, "avg_check": 300}
    lv = lever_values(cfg=CFG, year=2027, month=2, today=today, orders_m=om, diag_m=dm, avg_rep=1000,
                      outsource_m={"active": 4, "gross": 77})
    assert lv["diag"]["fact"] == 60 and lv["diag"]["plan"] == 50 and lv["diag"]["money"] == 900
    assert lv["diag"]["color"] == "green"
    # (0.40 − 0.35) × 100 × 1000 × 0.5
    assert lv["refusals"]["money"] == 2500 and lv["refusals"]["done"] == 1.0
    # (300 − 100) × 0.5 − 10
    assert lv["zero_pay"]["money"] == 90
    assert lv["warranty"]["fact"] is None and lv["warranty"]["no_data"]
    assert lv["outsource"]["fact"] == 4 and lv["outsource"]["money"] == 77 and lv["outsource"]["color"] == "green"
    assert lv["point"]["no_data"]


def test_lever_values_partial_month_prorates_costs():
    today = date(2027, 2, 14)  # половина февраля
    om = {"closed": 50, "refusal_rate": 0.40, "empty_rate": 0.40, "paid_refusals": 0}
    dm = {"count": 0, "revenue": 0, "avg_check": None}
    lv = lever_values(cfg=CFG, year=2027, month=2, today=today, orders_m=om, diag_m=dm, avg_rep=1000)
    assert lv["diag"]["money"] == -150  # расход 300 × 0,5 месяца
    assert lv["diag"]["fact"] == 0 and not_launched(lv["diag"], 50)
    assert lv["outsource"]["fact"] is None and lv["outsource"]["no_data"]


def test_reserve_block():
    om = {"closed": 100, "refusal_rate": 0.40, "empty_rate": 0.38}
    r = reserve_block(om, CFG, 3, 1000)
    assert r["refusal_target"] == 0.30 and r["empty_target"] == 0.30
    assert r["gap_money"] == 5000  # (0.40 − 0.30) × 100 × 1000 × 0.5


def test_profit_status_ytd_remainder_and_forecast():
    today = date(2027, 2, 14)
    profit_m = {"2027-01": {"profit": 12, "remainder": -38}, "2027-02": {"profit": 15, "remainder": 5}}
    s = profit_status(profit_m, CFG, 2027, today)
    jan, feb = s["months"][0], s["months"][1]
    assert jan["plan"] == 10 and jan["done"] == 1.2 and jan["remainder_warning"] is True  # 10 − 50 < 0
    assert feb["plan"] == 30 and feb["plan_to_date"] == 15 and feb["done"] == 1.0
    assert feb["fact_full_month"] == 30
    assert s["ytd_fact"] == 27 and s["ytd_plan"] == 25
    assert s["forecast"]["fact_ytd"] == 12  # только полные месяцы
    assert s["target_avg"] == round((10 + 30 + 50 * 10) / 12, 2)


def test_clean_person_strips_date_and_doubling():
    assert clean_person("Иванова Анна Иванова Анна 13:00") == "Иванова Анна"
    assert clean_person("Иванова Анна Иванова Анна 26\xa0Дек.") == "Иванова Анна"
    assert clean_person("Петренко Олена Петренко... 24 Дек.") == "Петренко Олена"
    assert clean_person("Мастер Один") == "Мастер Один"
    assert clean_person("") == ""
