"""«Карта роста»: бережная загрузка из Gincore, кэш по месяцам, снимок (выдуманные данные)."""

from __future__ import annotations

import asyncio
import json
from datetime import date

import httpx
import pytest

from modules.growth.service import (
    GentleFetcher,
    GincoreRateLimited,
    build_snapshot,
    calc_config,
    month_is_final,
    months_to_fetch,
    outsource_by_month,
    prev_months,
    validate_config,
)


def _429() -> httpx.HTTPStatusError:
    req = httpx.Request("GET", "https://g.example/x")
    return httpx.HTTPStatusError("429", request=req, response=httpx.Response(429, request=req))


def _fetcher(client=None):
    waits: list[float] = []

    async def sleep(s: float) -> None:
        waits.append(s)

    return GentleFetcher(client, pause=1, wait_429=60, wait_net=10, sleep=sleep), waits


def test_fetcher_waits_after_first_429_and_retries():
    f, waits = _fetcher()
    calls = {"n": 0}

    async def fn():
        calls["n"] += 1
        if calls["n"] == 1:
            raise _429()
        return "ok"

    assert asyncio.run(f.call(fn)) == "ok"
    assert waits == [1, 60, 1] and f.requests == 2 and f.rate_limited == 1


def test_fetcher_stops_on_second_429():
    f, _ = _fetcher()

    async def fn():
        raise _429()

    with pytest.raises(GincoreRateLimited):
        asyncio.run(f.call(fn))
    assert f.requests == 2


def test_fetcher_retries_network_error_once():
    f, waits = _fetcher()
    calls = {"n": 0}

    async def fn():
        calls["n"] += 1
        raise httpx.ReadError("x")

    with pytest.raises(httpx.ReadError):
        asyncio.run(f.call(fn))
    assert calls["n"] == 2 and 10 in waits


def test_month_is_final_and_months_to_fetch():
    assert month_is_final("2027-01", "2027-02-03T05:00:00+00:00") is True
    assert month_is_final("2027-01", "2027-01-31T20:00:00+00:00") is False
    cache = {
        "cash": {"2027-01": {"fetched_at": "2027-02-05T00:00:00+00:00"}, "2027-02": {"fetched_at": "2027-02-28T00:00:00+00:00"}},
        "orders": {"2027-01": {"fetched_at": "2027-02-05T00:00:00+00:00"}, "2027-02": {"fetched_at": "2027-02-28T00:00:00+00:00"}},
    }
    # январь закрыт; февраль скачан до конца месяца → перекачать; март — текущий
    assert months_to_fetch(cache, 2027, date(2027, 3, 10)) == ["2027-02", "2027-03"]
    # в январе: предыдущий декабрь тоже (если не закрыт) + текущий
    assert months_to_fetch({"cash": {}, "orders": {}}, 2027, date(2027, 1, 5)) == ["2026-12", "2027-01"]
    assert prev_months(2027, 2, 3) == ["2027-01", "2026-12", "2026-11"]


class FakeOrdersClient:
    """Список выданных заказов: 230 штук, 100 на странице."""

    def __init__(self):
        self.pages: list[int] = []

    async def _repair_orders_page(self, *, date_from, date_to, crm_params, page):
        assert crm_params == {"date-type": "issued"}
        self.pages.append(page)
        start = (page - 1) * 100
        n = max(0, min(100, 230 - start))
        rows = "".join(
            f"<tr><td></td><td>{100000 + start + i}</td><td></td><td>Приёмщик</td><td>Менеджер</td><td>Мастер</td>"
            f"<td><span class='btn-title'>Выдан</span></td><td></td><td></td><td>принтер</td><td></td>"
            f"<td>500</td><td>500</td><td>Клиент Тест +380000000000</td></tr>"
            for i in range(n)
        )
        html = f"<table class='table-of-repair-orders'><tbody>{rows}</tbody></table><span>Всего записей: 230</span>"
        return {"html": html}


def test_orders_month_pages_by_100_and_checks_total():
    client = FakeOrdersClient()
    f, _ = _fetcher(client)
    res = asyncio.run(f.orders_month("2027-01"))
    assert client.pages == [1, 2, 3]
    assert res["total"] == 230 and len(res["rows"]) == 230 and res["complete"] is True
    row = res["rows"][0]
    assert "phone" not in row and "name" not in row  # данные клиента не храним
    assert row["paid"] == 500


class FakeCashClient:
    def __init__(self):
        self.calls: list[tuple] = []

    async def fetch_transactions_page(self, *, date_from, date_to, category_id=None, page=1):
        self.calls.append((category_id, page))
        last = 2 if category_id is None else 1
        rows = [{"id": f"{category_id}-{page}", "date_iso": date_from, "movement": "1, 5 Янв. Касса А ← x",
                 "category": "", "contractor": "Кто-то", "income": 1, "expense": 0, "responsible": "Р", "note": "N"}]
        return rows, last, {}


def test_cash_month_main_plus_order_categories():
    client = FakeCashClient()
    f, _ = _fetcher(client)
    res = asyncio.run(f.cash_month("2027-01"))
    assert (None, 1) in client.calls and (None, 2) in client.calls
    assert sorted(res["by_category"]) == ["1", "2", "33", "37", "5"]
    assert len(client.calls) == 2 + 5 and f.requests == 7
    assert set(res["main"][0]) == {"id", "date_iso", "movement", "category", "contractor", "income", "expense"}


def test_validate_and_calc_config():
    cfg = validate_config({
        "year": 2027,
        "constants": {"repair_margin": "0,5", "work_days": 20},
        "plan": {"refusal_rate": [0.4, 0.35], "profit": {"base": [10, 20]}},
        "owner_contractors": "Собственников\nСовладельцев",
        "decisions": "Первое решение\n\nВторое",
    })
    assert cfg["decisions"] == ["Первое решение", "Второе"]
    assert cfg["constants"]["repair_margin"] == 0.5 and cfg["constants"]["avg_repair"] is None
    assert cfg["plan"]["refusal_rate"][:3] == [0.4, 0.35, None] and len(cfg["plan"]["refusal_rate"]) == 12
    assert cfg["owner_contractors"] == ["Собственников", "Совладельцев"]
    assert calc_config(cfg)["plan"]["profit"]["base"][:2] == [10000, 20000]
    with pytest.raises(ValueError):
        validate_config({"constants": {"repair_margin": "много"}})


def test_outsource_by_month():
    snap = {"outsourcers": {"1": {"bound": True, "crm_engineer": "Аутсорсер 1", "orders_total": 5, "issued": 3,
                                  "refusals": 1, "in_work": 1, "return_rate": 0.25, "payouts": 900,
                                  "by_month": [{"month": "2027-01", "orders": 5, "gross": 2000, "payouts": 900}]},
                            "2": {"bound": False}}}
    months, table = outsource_by_month(snap)
    assert months["2027-01"]["active"] == 1 and months["2027-01"]["gross"] == 1100
    assert table == [{"name": "Аутсорсер 1", "taken": 5, "repaired": 3, "no_repair": 1, "in_work": 1,
                      "refusal_rate": 0.25, "paid_out": 900, "logistics": None}]


def test_build_snapshot_has_no_cash_lines_or_contractors():
    cfg = calc_config(validate_config({
        "year": 2027,
        "cashboxes": ["Касса А", "Сейф"],
        "owner_contractors": ["Собственников"],
        "constants": {"repair_margin": 0.5, "refusal_start": 0.5, "empty_start": 0.5, "work_days": 20,
                      "zero_pay_base": 0, "zero_pay_keep": 0.5},
        "plan": {"refusal_rate": [0.5, 0.4], "empty_rate": [0.5, 0.4], "profit": {"base": [1, 1]}},
    }))
    cache = {
        "cash": {"2027-01": {
            "main": [{"id": "7", "date_iso": "2027-01-10", "movement": "7, 10 Янв. Касса А → Зарплаты",
                      "category": "Зарплаты", "contractor": "Собственников Иван", "income": 0, "expense": 300}],
            "by_category": {"1": [{"id": "8", "date_iso": "2027-01-11", "movement": "8, 11 Янв. Касса А ← Оплаты",
                                   "category": "", "contractor": "Покупатель", "income": 2000, "expense": 0}]},
            "fetched_at": "2027-02-05T00:00:00+00:00"}},
        "orders": {"2027-01": {"rows": [
            {"order_id": "1", "status": "Выдан", "paid": 2000, "engineer": "Мастер", "device": "ноутбук"},
            {"order_id": "2", "status": "Выдан без ремонта", "paid": 0, "engineer": "Мастер", "device": "принтер"},
        ], "total": 2, "fetched_at": "2027-02-05T00:00:00+00:00"}},
    }
    cases = [{"ticket": "1", "status": "agreed", "price": 500, "status_at": "2027-01-12T10:00:00"}]
    snap = build_snapshot(cache=cache, cfg=cfg, today=date(2027, 2, 1), diag_cases=cases, outsource_snapshot=None)
    text = json.dumps(snap, ensure_ascii=False)
    assert "Собственников" not in text and "Покупатель" not in text and "movement" not in text
    jan = snap["months"][0]
    assert snap["profit_months"]["2027-01"] == {"revenue": 2000, "expenses": 0, "owners": 300, "profit": 2000, "remainder": 1700}
    assert jan["orders"]["refusal_rate"] == 0.5 and jan["levers"]["refusals"]["done"] == "start"
    assert jan["levers"]["diag"]["count"] == 1  # подтверждено: по квитанции 1 оплачено 2000 ≥ 500
    assert snap["breakdowns"]["ytd"]["engineer"][0]["name"] == "Мастер"
    assert snap["breakdowns"]["month"]["engineer"] == []  # 1 февраля заказов месяца ещё нет
    assert len(snap["months"]) == 2  # январь + текущий февраль
    assert snap["view"]["state"] == "green" and snap["view"]["ytd"]["months"] == 1  # 1 февраля: январь закрыт, 2000 при плане 1000
    assert snap["prev"]["profit"] == [None] * 12  # прошлого года в кэше нет
