from __future__ import annotations

from datetime import date

from modules.logistics.compute import (
    NORM_TRIP_DAYS,
    branch_of,
    build_stats,
    cashbox_of,
    kind_of,
    normalize_rows,
    trip_date,
)


def _row(rid, day, box, contractor, amount, note=""):
    return {
        "id": rid,
        "date_iso": day,
        "movement": f"{rid}, 1 Дек. {box} → Почтовые расходы, логистика",
        "contractor": contractor,
        "expense": amount,
        "income": 0,
        "note": note,
    }


def test_cashbox_branch_kind():
    assert cashbox_of("579050, Сегодня Каретный new → Почтовые расходы, логистика") == "Каретный new"
    assert cashbox_of("535468, 03.12.25 Сегедская, безнал → Почтовые расходы, логистика") == "Сегедская, безнал"
    assert branch_of("Сегедская, безнал") == "Сегедская"
    assert branch_of("Сейф") == "Прочие кассы"
    assert kind_of("поставщик") == kind_of("Поставщик") == "supplier"
    assert kind_of("курьер") == "courier" and kind_of("Такси") == "taxi" and kind_of("Новая Почта") == "post"


def test_trip_date_posting_lag():
    # проводка во вторник/среду — поездка накануне; в понедельник — за пятницу–воскресенье прошлой недели
    assert trip_date(date(2026, 12, 9)) == date(2026, 12, 8)  # ср → вт
    assert trip_date(date(2026, 12, 14)) == date(2026, 12, 11)  # пн → пт
    assert trip_date(date(2026, 12, 13)) == date(2026, 12, 12)  # вс → сб


def test_weeks_months_and_norm():
    raw = [
        # неделя 30.11–06.12: поездки вт и чт (проводки ср и пт) + курьер
        _row("1", "2026-12-02", "Сегедская", "Поставщик", 500),
        _row("2", "2026-12-02", "Каретный new", "Поставщик", 300),
        _row("3", "2026-12-04", "Сегедская", "Поставщик", 400),
        _row("4", "2026-12-04", "Каретный new", "курьер", 50, "-50 курьер 0671112233"),
        # понедельничная проводка 07.12 → поездка пт 04.12 той же прошлой недели
        _row("5", "2026-12-07", "Сегедская", "Такси", 250),
        # неделя 07.12–13.12: одна поездка
        _row("6", "2026-12-09", "Сегедская", "поставщик", 600),
        _row("6", "2026-12-09", "Сегедская", "поставщик", 600),  # дубль id — один раз
    ]
    rows = normalize_rows(raw)
    assert len(rows) == 6
    assert "0671112233" not in rows[3]["note"]
    st = build_stats(rows, today=date(2026, 12, 17))
    w = {x["week"]: x for x in st["weeks"]}
    first = w["2026-11-30"]
    assert first["total"] == 1500 and first["trip_days"] == 3  # вт 01.12, чт 03.12, пт 04.12
    assert first["by_kind"]["taxi"] == 250 and first["by_kind"]["supplier"] == 1200
    assert w["2026-12-07"]["trip_days"] == 1
    # помесячно — по дате проводки (как в отчёте Gincore)
    assert [m["month"] for m in st["months"]] == ["2026-12"] and st["months"][0]["total"] == 2100
    s = st["summary"]
    assert s["norm_trip_days"] == NORM_TRIP_DAYS
    assert s["day_cost"] is not None and s["norm_week"] == round(s["day_cost"] * NORM_TRIP_DAYS, 2)
    assert st["recent"][0]["posted"] == "2026-12-09"
