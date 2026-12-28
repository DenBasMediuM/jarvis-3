"""Сервис «Карта роста»: кэш касс и выданных заказов по месяцам → расчёт → снимок в облако (право «Финансы»).

Нагрузка на Gincore (договорённость 28.12.2026): один запрос за раз, пауза 1 с; при первом 429 — минута
ожидания, при втором — остановка загрузки. Заказы — по 100 на страницу (cookie `qty-onp`). Каждый день
перекачивается только текущий месяц; закончившийся месяц — ещё один раз после конца (поправки задним
числом), дальше хранится и не запрашивается.

Ничего не меняет в Gincore. План, константы и получатели выплат собственникам — только в настройках
(база Jarvis на этом компьютере), не в коде.
"""

from __future__ import annotations

import asyncio
import calendar
import json
import logging
import re
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable

import httpx

from modules.gincore.client import GincoreClient, month_bounds
from modules.growth.compute import (
    LEVERS,
    ORDER_CATEGORY_IDS,
    avg_repair,
    breakdown,
    clean_person,
    data_quality,
    diag_month,
    lever_values,
    merge_cash_rows,
    month_fraction,
    month_key,
    not_launched,
    order_metrics,
    profit_by_month,
    profit_status,
    profit_to_day,
    repaired_unpaid,
    reserve_block,
    trend,
    year_view,
)

log = logging.getLogger(__name__)

SYNC_KEY = "growth_sync"
CACHE_KEY = "growth_cache_v1"
CONFIG_KEY = "growth_config"
SUMMARY_KEY = "growth_summary"
SNAPSHOT_NAME = "finance"

REQUEST_PAUSE_S = 1.0
RATE_LIMIT_WAIT_S = 60.0
NET_RETRY_WAIT_S = 10.0
ORDERS_PAGE_SIZE = 100
MAX_PAGES = 120
FINAL_AFTER_DAYS = 2  # месяц считается закрытым, если скачан позже чем через 2 дня после конца

# Поля заказа, которые храним (без имени и телефона клиента).
ORDER_FIELDS = ("order_id", "status", "device", "engineer", "accepter", "manager", "channel", "cost", "paid", "accepted_at")
# Поля операции кассы, которые храним (получатель нужен для выплат собственникам; в снимок не попадает).
CASH_FIELDS = ("id", "date_iso", "movement", "category", "contractor", "income", "expense")

# Месяц выхода рычага на полную силу (из промпта; правится в настройках).
DEFAULT_FULL_POWER = {"diag": 6, "refusals": 7, "zero_pay": 5, "warranty": 5, "outsource": 4, "point": 9}
LEVER_TITLES = {
    "diag": "Платная диагностика",
    "refusals": "Меньше отказов",
    "zero_pay": "Пустые квитанции",
    "warranty": "Допгарантия",
    "outsource": "Аутсорс-мастера",
    "point": "Точка самоприёма",
}
# Константы, которые настраиваются в админке (ключ → подпись). Значений по умолчанию нет.
CONSTANT_FIELDS = {
    "repair_margin": "Доля сервиса с гривны ремонта (0–1)",
    "avg_repair": "Средний оплаченный ремонт, грн (если нет факта за 3 мес.)",
    "zero_pay_keep": "Доля платежа с бывшей пустой квитанции, которая остаётся сервису (0–1)",
    "zero_pay_base": "База: оплачено по отказам в месяц в 2026, грн",
    "zero_pay_bonus": "Доплата за цель по пустым квитанциям в месяц, грн",
    "diag_cost": "Расходы платной диагностики в месяц, грн",
    "warranty_keep": "Доля допгарантии, которая остаётся сервису (0–1)",
    "point_cost": "Расходы точки самоприёма в месяц, грн",
    "owner_payouts_plan": "План выплат собственникам в месяц, грн",
    "work_days": "Рабочих дней в месяце",
    "refusal_start": "Старт: доля отказов 2026 (0–1)",
    "empty_start": "Старт: доля пустых квитанций 2026 (0–1)",
    "base_profit_avg": "Было: средняя прибыль в месяц 2026, грн",
}
# Помесячные планы (12 чисел). profit — таблица «месяц × рычаг» в тыс. грн.
PLAN_FIELDS = {
    "diag_per_day": "Платная диагностика, грн в рабочий день",
    "refusal_rate": "Доля отказов (0–1)",
    "empty_rate": "Доля пустых квитанций (0–1)",
    "warranty_share": "Доля ремонтов с допгарантией (0–1)",
    "outsource_active": "Работающих аутсорсеров",
    "point_per_day": "Приёмок в день через точку",
}
PROFIT_ROWS = {
    "base": "База 2026",
    "diag": "Диагностика",
    "refusals": "Отказы",
    "zero_pay": "Пустые квитанции",
    "warranty": "Допгарантия",
    "outsource": "Аутсорс",
    "point": "Точка",
}


class GincoreRateLimited(RuntimeError):
    """Gincore дважды ответил 429 — загрузку остановили, чтобы не нагружать CRM."""


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def month_is_final(key: str, fetched_at: str | None) -> bool:
    """Скачан ли месяц уже после его конца (+FINAL_AFTER_DAYS) — тогда больше не перекачиваем."""
    if not fetched_at:
        return False
    try:
        y, m = int(key[:4]), int(key[5:7])
        fetched = datetime.fromisoformat(str(fetched_at).replace("Z", "+00:00")).date()
    except ValueError:
        return False
    end = date(y, m, calendar.monthrange(y, m)[1])
    return fetched >= end + timedelta(days=FINAL_AFTER_DAYS)


def months_to_fetch(cache: dict[str, Any], year: int, today: date) -> list[str]:
    """Текущий месяц всегда; прошлые месяцы года плана и предыдущий месяц — если их нет или не закрыты."""
    keys: list[str] = []
    prev = date(today.year, today.month, 1) - timedelta(days=1)
    wanted = [month_key(year, m) for m in range(1, 13) if (year, m) <= (today.year, today.month)]
    if month_key(prev.year, prev.month) not in wanted:
        wanted.insert(0, month_key(prev.year, prev.month))
    cur = month_key(today.year, today.month)
    for k in wanted:
        cash = (cache.get("cash") or {}).get(k) or {}
        orders = (cache.get("orders") or {}).get(k) or {}
        if k == cur or not (month_is_final(k, cash.get("fetched_at")) and month_is_final(k, orders.get("fetched_at"))):
            keys.append(k)
    return keys


def prev_months(year: int, month: int, n: int) -> list[str]:
    """n месяцев перед указанным: (2027, 2, 3) → ['2027-01', '2026-12', '2026-11']."""
    out = []
    y, m = year, month
    for _ in range(n):
        m -= 1
        if m == 0:
            y, m = y - 1, 12
        out.append(month_key(y, m))
    return out


def slim_order(r: dict[str, Any]) -> dict[str, Any]:
    return {k: r.get(k) for k in ORDER_FIELDS}


def slim_cash(r: dict[str, Any]) -> dict[str, Any]:
    return {k: r.get(k) for k in CASH_FIELDS}


def parse_orders_page(html: str) -> list[dict[str, Any]]:
    """Строки списка ремонтов: статус, мастер, приёмщик, канал, устройство, стоимость, оплачено."""
    from modules.clients.compute import parse_history_rows

    rows = parse_history_rows(html)
    extra = {o["id"]: o for o in GincoreClient._parse_repair_order_rows(html)}
    out = []
    for r in rows:
        e = extra.get(r["order_id"], {})
        r = dict(r)
        for k in ("engineer", "accepter", "manager"):
            r[k] = clean_person(e.get(k))
        r["channel"] = e.get("channel")
        out.append(slim_order(r))
    return out


def orders_total(html: str) -> int | None:
    m = re.search(r"Всего записей:\s*([\d\s\xa0]+)", html or "")
    return int(re.sub(r"\D", "", m.group(1))) if m else None


class GentleFetcher:
    """Запросы к Gincore по одному: пауза, 429 → минута, повторный 429 → стоп; разрыв связи → один повтор."""

    def __init__(self, client: Any, *, pause: float = REQUEST_PAUSE_S, wait_429: float = RATE_LIMIT_WAIT_S,
                 wait_net: float = NET_RETRY_WAIT_S, sleep: Callable[[float], Awaitable[None]] = asyncio.sleep) -> None:
        self.client = client
        self.pause = pause
        self.wait_429 = wait_429
        self.wait_net = wait_net
        self.sleep = sleep
        self.requests = 0
        self.rate_limited = 0

    async def call(self, fn: Callable[[], Awaitable[Any]]) -> Any:
        net_retry = True
        limited_once = False
        while True:
            await self.sleep(self.pause)
            self.requests += 1
            try:
                return await fn()
            except httpx.HTTPStatusError as exc:
                if exc.response is not None and exc.response.status_code == 429:
                    self.rate_limited += 1
                    if limited_once:
                        raise GincoreRateLimited("Gincore дважды ответил «слишком много запросов» — загрузка остановлена") from exc
                    limited_once = True
                    await self.sleep(self.wait_429)
                    continue
                raise
            except (httpx.ReadError, httpx.ConnectError, httpx.RemoteProtocolError, httpx.ReadTimeout):
                if not net_retry:
                    raise
                net_retry = False
                await self.sleep(self.wait_net)

    async def cash_month(self, key: str) -> dict[str, Any]:
        """Операции касс за месяц: общий список (без свёрнутых групп) + 5 статей заказов отдельно."""
        y, m = int(key[:4]), int(key[5:7])
        df, dt = month_bounds(y, m)

        async def pages(category_id: str | None) -> list[dict[str, Any]]:
            rows, last, _meta = await self.call(
                lambda: self.client.fetch_transactions_page(date_from=df, date_to=dt, category_id=category_id, page=1)
            )
            out = list(rows)
            for p in range(2, min(int(last or 1), MAX_PAGES) + 1):
                chunk, _, _ = await self.call(
                    lambda p=p: self.client.fetch_transactions_page(date_from=df, date_to=dt, category_id=category_id, page=p)
                )
                out += chunk
            return out

        main = await pages(None)
        by_cat = {cid: await pages(cid) for cid in ORDER_CATEGORY_IDS}
        return {"main": [slim_cash(r) for r in main], "by_category": {k: [slim_cash(r) for r in v] for k, v in by_cat.items()}}

    async def orders_month(self, key: str) -> dict[str, Any]:
        """Заказы, выданные в месяце (фильтр «дата выдачи»), по 100 на страницу; сверка с «Всего записей»."""
        y, m = int(key[:4]), int(key[5:7])
        df, dt = month_bounds(y, m)
        params = {"date-type": "issued"}
        rows: list[dict[str, Any]] = []
        seen: set[str] = set()
        total = None
        for p in range(1, MAX_PAGES + 1):
            res = await self.call(
                lambda p=p: self.client._repair_orders_page(date_from=df, date_to=dt, crm_params=params, page=p)
            )
            html = res.get("html") or ""
            if total is None:
                total = orders_total(html)
            chunk = parse_orders_page(html)
            new = [r for r in chunk if r["order_id"] not in seen]
            rows += new
            seen |= {r["order_id"] for r in new}
            if len(chunk) < ORDERS_PAGE_SIZE or not new or (total is not None and len(rows) >= total):
                break
        return {"rows": rows, "total": total, "complete": total is None or len(rows) >= total}


def _diag_tickets(orders_cache: dict[str, Any]) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for m in orders_cache.values():
        for r in m.get("rows") or []:
            out[str(r.get("order_id"))] = r
    return out


def outsource_by_month(snapshot: dict[str, Any] | None) -> tuple[dict[str, dict[str, Any]], list[dict[str, Any]]]:
    """Из снимка «Аутсорс мастера»: по месяцам — работающие и валовой вклад; таблица аутсорсеров."""
    snap = snapshot or {}
    outs = snap.get("outsourcers") or {}
    items = outs.values() if isinstance(outs, dict) else outs
    months: dict[str, dict[str, Any]] = {}
    table = []
    for o in items:
        if not isinstance(o, dict) or not o.get("bound"):
            continue
        for mr in o.get("by_month") or []:
            k = str(mr.get("month") or "")
            if len(k) != 7:
                continue
            agg = months.setdefault(k, {"active": 0, "orders": 0, "gross": 0.0, "payouts": 0.0, "per_outsourcer": []})
            if int(mr.get("orders") or 0) > 0:
                agg["active"] += 1
                agg["per_outsourcer"].append(int(mr.get("orders") or 0))
            agg["orders"] += int(mr.get("orders") or 0)
            agg["gross"] += float(mr.get("gross") or 0) - float(mr.get("payouts") or 0)
            agg["payouts"] += float(mr.get("payouts") or 0)
        closed = int(o.get("issued") or 0) + int(o.get("refusals") or 0)
        table.append({
            "name": o.get("crm_engineer"),
            "taken": int(o.get("orders_total") or 0),
            "repaired": int(o.get("issued") or 0),
            "no_repair": int(o.get("refusals") or 0),
            "in_work": int(o.get("in_work") or 0),
            "refusal_rate": o.get("return_rate") if o.get("return_rate") is not None else (round(int(o.get("refusals") or 0) / closed, 4) if closed else None),
            "paid_out": o.get("payouts"),
            "logistics": None,
        })
    for agg in months.values():
        agg["gross"] = round(agg["gross"], 2)
        agg["payouts"] = round(agg["payouts"], 2)
    return months, table


def build_snapshot(
    *,
    cache: dict[str, Any],
    cfg: dict[str, Any],
    today: date,
    diag_cases: list[dict[str, Any]] | None,
    outsource_snapshot: dict[str, Any] | None,
) -> dict[str, Any]:
    """Снимок для витрины: только итоги (без клиентов и без строк касс)."""
    year = int(cfg.get("year") or today.year)
    cash_cache = cache.get("cash") or {}
    orders_cache = cache.get("orders") or {}

    rows = []
    for m in cash_cache.values():
        rows += merge_cash_rows(m.get("main") or [], m.get("by_category") or {})
    profit_m = profit_by_month(rows, cfg)
    pstatus = profit_status(profit_m, cfg, year, today)

    monthly_orders = {k: order_metrics(v.get("rows") or []) for k, v in orders_cache.items()}
    tickets = _diag_tickets(orders_cache)
    out_months, out_table = outsource_by_month(outsource_snapshot)
    red = float((cfg.get("constants") or {}).get("refusal_red") or 0.36)

    months_out = []
    prev_levers: dict[str, Any] | None = None
    full_power = {**DEFAULT_FULL_POWER, **(cfg.get("full_power") or {})}
    for mth in range(1, 13):
        if month_fraction(year, mth, today) == 0:
            break
        key = month_key(year, mth)
        om = monthly_orders.get(key) or order_metrics([])
        last3 = prev_months(year, mth, 3)
        avg_rep = avg_repair(monthly_orders, last3, (cfg.get("constants") or {}).get("avg_repair"))
        dm = diag_month(diag_cases or [], year, mth, tickets if diag_cases is not None else None)
        om_out = out_months.get(key)
        lv = lever_values(cfg=cfg, year=year, month=mth, today=today, orders_m=om, diag_m=dm, avg_rep=avg_rep,
                          outsource_m=om_out)
        for lk, v in lv.items():
            plan_key = {"diag": "diag_per_day", "refusals": "refusal_rate", "zero_pay": "empty_rate",
                        "warranty": "warranty_share", "outsource": "outsource_active", "point": "point_per_day"}[lk]
            arr = (cfg.get("plan") or {}).get(plan_key) or []
            plan_m = arr[mth - 1] if len(arr) >= mth else None
            v["not_launched"] = not_launched(v, float(plan_m) if plan_m not in (None, "") else None)
            v["trend"] = trend(v.get("fact"), (prev_levers or {}).get(lk, {}).get("fact"),
                               lower_better=lk in ("refusals", "zero_pay"))
            v["full_power_month"] = full_power.get(lk)
        lv["diag"]["issues"] = dm.get("issues") or []
        lv["diag"]["recorded_count"] = dm.get("recorded_count")
        lv["diag"]["recorded_revenue"] = dm.get("recorded_revenue")
        if om_out:
            lv["outsource"]["orders_per_outsourcer_max"] = max(om_out["per_outsourcer"] or [0])
        months_out.append({
            "month": mth,
            "orders": {k: om.get(k) for k in ("closed", "no_repair", "repaired", "refusal_rate", "empty", "empty_rate",
                                              "paid_refusals", "repairs_no_cartridge")},
            "avg_repair": avg_rep,
            "levers": lv,
            "reserve": reserve_block(om, cfg, mth, avg_rep),
        })
        prev_levers = lv

    cur_key = month_key(year, months_out[-1]["month"]) if months_out else None
    cur_orders = (orders_cache.get(cur_key) or {}).get("rows") or [] if cur_key else []
    ytd_orders = [r for k, v in orders_cache.items() if k.startswith(f"{year}-") for r in v.get("rows") or []]

    # прошлый год — для сравнения «2026 → план → факт»
    py = year - 1
    work_days = float((cfg.get("constants") or {}).get("work_days") or 25)
    prev_orders = [monthly_orders.get(month_key(py, m)) for m in range(1, 13)]

    def prev_diag(m: int) -> float | None:
        if diag_cases is None:
            return None
        return round(diag_month(diag_cases, py, m, None)["revenue"] / work_days, 2)

    prev = {
        "profit": [(profit_m.get(month_key(py, m)) or {}).get("profit") for m in range(1, 13)],
        "refusal_rate": [(o or {}).get("refusal_rate") for o in prev_orders],
        "empty_rate": [(o or {}).get("empty_rate") for o in prev_orders],
        "closed": [(o or {}).get("closed") for o in prev_orders],
    }
    prev["levers"] = {
        "diag": [prev_diag(m) for m in range(1, 13)],
        "refusals": prev["refusal_rate"],
        "zero_pay": prev["empty_rate"],
        "outsource": [(out_months.get(month_key(py, m)) or {}).get("active") for m in range(1, 13)],
        "warranty": [None] * 12,
        "point": [None] * 12,
    }
    prev_to_day = None
    cur_m = months_out[-1]["month"] if months_out else None
    if cur_m and 0 < month_fraction(year, cur_m, today) < 1:
        day = min(today.day, calendar.monthrange(py, cur_m)[1])
        prev_to_day = profit_to_day(rows, cfg, month_key(py, cur_m), day)
    view = year_view(pstatus=pstatus, months_out=months_out, prev=prev, prev_to_day=prev_to_day, cfg=cfg,
                     year=year, today=today)

    def bd(orders: list[dict[str, Any]], prev_list: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        # один список на разрез (в строке обе доли), от худшего по отказам; витрина пересортирует по пустым;
        # prev_* — те же доли у того же человека / канала за тот же период прошлого года
        out = {}
        for by in ("engineer", "accepter", "channel", "category"):
            rows_b = breakdown(orders, by, red_above=red)
            if prev_list is not None:
                pmap = {x["name"]: x for x in breakdown(prev_list, by)}
                for x in rows_b:
                    px = pmap.get(x["name"]) or {}
                    x["prev_refusal_rate"] = px.get("refusal_rate")
                    x["prev_empty_rate"] = px.get("empty_rate")
            out[by] = rows_b
        return out

    prev_month_orders = (orders_cache.get(month_key(py, cur_m)) or {}).get("rows") or [] if cur_m else []
    prev_ytd_orders = [r for m in range(1, (cur_m or 0) + 1) for r in (orders_cache.get(month_key(py, m)) or {}).get("rows") or []]

    loaded = [v.get("fetched_at") for v in list(cash_cache.values()) + list(orders_cache.values()) if v.get("fetched_at")]
    plan_public = {k: (cfg.get("plan") or {}).get(k) for k in PLAN_FIELDS}
    plan_public["profit"] = (cfg.get("plan") or {}).get("profit") or {}
    return {
        "exported_at": _now(),
        "year": year,
        "today": today.isoformat(),
        "levers": list(LEVERS),
        "lever_titles": LEVER_TITLES,
        "profit": pstatus,
        "profit_months": {k: {kk: v.get(kk) for kk in ("revenue", "expenses", "owners", "profit", "remainder")}
                          for k, v in sorted(profit_m.items())},
        "months": months_out,
        "breakdowns": {"month": bd(cur_orders, prev_month_orders), "ytd": bd(ytd_orders, prev_ytd_orders)},
        "prev": {k: prev[k] for k in ("profit", "refusal_rate", "empty_rate", "closed")},
        "view": view,
        "repaired_unpaid": repaired_unpaid(cur_orders)[:200],
        "outsource_table": out_table,
        "plan": plan_public,
        "full_power": full_power,
        "decisions": list(cfg.get("decisions") or []),
        "quality": data_quality(cur_orders, {k: v for k, v in profit_m.items() if k == cur_key},
                                loaded_at=max(loaded) if loaded else None),
        "orders_complete": {k: bool(v.get("complete", True)) for k, v in orders_cache.items()},
    }


def validate_config(body: dict[str, Any]) -> dict[str, Any]:
    """Привести настройки к виду: числа, 12 значений в планах, списки строк."""

    def num(v: Any) -> float | None:
        if v is None or v == "":
            return None
        try:
            return float(str(v).replace(",", ".").replace(" ", "").replace("\xa0", ""))
        except ValueError as exc:
            raise ValueError(f"не число: {v}") from exc

    def twelve(arr: Any) -> list[float | None]:
        arr = list(arr or [])[:12]
        arr += [None] * (12 - len(arr))
        return [num(v) for v in arr]

    def strs(v: Any) -> list[str]:
        if isinstance(v, str):
            v = re.split(r"[\n,;]", v)
        return [str(x).strip() for x in (v or []) if str(x).strip()]

    out: dict[str, Any] = {
        "year": int(body.get("year") or date.today().year),
        "constants": {k: num((body.get("constants") or {}).get(k)) for k in CONSTANT_FIELDS},
        "plan": {k: twelve((body.get("plan") or {}).get(k)) for k in PLAN_FIELDS},
        "owner_contractors": strs(body.get("owner_contractors")),
        "excluded_cashboxes": strs(body.get("excluded_cashboxes")),
        "cashboxes": strs(body.get("cashboxes")),
        "thresholds": {
            "green": num((body.get("thresholds") or {}).get("green")) or 0.95,
            "yellow": num((body.get("thresholds") or {}).get("yellow")) or 0.75,
        },
        "full_power": {k: int(v) for k, v in ((body.get("full_power") or {}).items()) if k in LEVERS and v not in (None, "")},
        "decisions": [x for x in (str(v).strip() for v in (body.get("decisions") if isinstance(body.get("decisions"), list)
                                                             else re.split(r"\n", str(body.get("decisions") or "")))) if x][:10],
    }
    profit = (body.get("plan") or {}).get("profit") or {}
    out["plan"]["profit"] = {k: twelve(profit.get(k)) for k in PROFIT_ROWS}
    # план прибыли в настройках — тыс. грн; расчёт ведётся в гривнах
    out["plan_profit_unit"] = "thousand"
    return out


def calc_config(cfg: dict[str, Any]) -> dict[str, Any]:
    """Настройки для расчёта: план прибыли из тыс. грн в гривны."""
    c = json.loads(json.dumps(cfg or {}))
    if c.get("plan_profit_unit") == "thousand":
        prof = (c.get("plan") or {}).get("profit") or {}
        for k, arr in prof.items():
            prof[k] = [v * 1000 if v is not None else None for v in arr]
    return c


class GrowthService:
    def __init__(
        self,
        db: Any,
        *,
        gincore_client_factory: Callable[[], Awaitable[Any]],
        feedback_client_factory: Callable[[], Any],
        snapshot_path: Path,
    ) -> None:
        self.db = db
        self._client_factory = gincore_client_factory
        self._feedback_factory = feedback_client_factory
        self.snapshot_path = Path(snapshot_path)
        self._task: asyncio.Task | None = None
        self._lock = asyncio.Lock()

    # ── состояние и настройки ──

    async def get_sync_state(self) -> dict[str, Any]:
        st = await self.db.get_setting(SYNC_KEY, None) or {}
        return {
            "status": st.get("status") or "idle",
            "message": st.get("message"),
            "started_at": st.get("started_at"),
            "finished_at": st.get("finished_at"),
            "done": int(st.get("done") or 0),
            "total": int(st.get("total") or 0),
        }

    async def _set_sync(self, **fields: Any) -> None:
        st = await self.db.get_setting(SYNC_KEY, None) or {}
        st.update(fields)
        await self.db.set_setting(SYNC_KEY, st)

    async def get_config(self) -> dict[str, Any]:
        return await self.db.get_setting(CONFIG_KEY, None) or validate_config({})

    async def save_config(self, body: dict[str, Any]) -> dict[str, Any]:
        cfg = validate_config(body)
        await self.db.set_setting(CONFIG_KEY, cfg)
        return cfg

    async def _cache(self) -> dict[str, Any]:
        return await self.db.get_setting(CACHE_KEY, None) or {"cash": {}, "orders": {}}

    async def get_state(self) -> dict[str, Any]:
        cache = await self._cache()
        months = sorted(set(cache.get("cash", {})) | set(cache.get("orders", {})))
        overview = []
        for k in months:
            c = cache["cash"].get(k) or {}
            o = cache["orders"].get(k) or {}
            overview.append({
                "month": k,
                "cash_rows": len(c.get("main") or []) + sum(len(v) for v in (c.get("by_category") or {}).values()),
                "orders": len(o.get("rows") or []),
                "orders_total": o.get("total"),
                "fetched_at": max([x for x in (c.get("fetched_at"), o.get("fetched_at")) if x] or [None]) if (c or o) else None,
                "final": month_is_final(k, c.get("fetched_at")) and month_is_final(k, o.get("fetched_at")),
                "source": c.get("source") or o.get("source"),
            })
        return {
            "ok": True,
            "config": await self.get_config(),
            "fields": {"constants": CONSTANT_FIELDS, "plan": PLAN_FIELDS, "profit_rows": PROFIT_ROWS,
                       "levers": LEVER_TITLES, "full_power_default": DEFAULT_FULL_POWER},
            "months": overview,
            "summary": await self.db.get_setting(SUMMARY_KEY, None) or {},
            "sync": await self.get_sync_state(),
        }

    async def import_months(self, *, cash_main: dict[str, list], cash_by_category: dict[str, dict[str, list]],
                            orders: dict[str, dict[str, Any]], fetched_at: str, source: str) -> dict[str, Any]:
        """Положить в кэш уже скачанные месяцы (например, 2026 год из проверки) — без запросов к Gincore."""
        cache = await self._cache()
        for k, rows in cash_main.items():
            cache["cash"][k] = {
                "main": [slim_cash(r) for r in rows],
                "by_category": {cid: [slim_cash(r) for r in v] for cid, v in (cash_by_category.get(k) or {}).items()},
                "fetched_at": fetched_at,
                "source": source,
            }
        for k, v in orders.items():
            cache["orders"][k] = {"rows": [slim_order(r) for r in v.get("rows") or []], "total": v.get("total"),
                                  "complete": True, "fetched_at": fetched_at, "source": source}
        await self.db.set_setting(CACHE_KEY, cache)
        return {"ok": True, "cash_months": sorted(cash_main), "order_months": sorted(orders)}

    # ── загрузка ──

    async def sync(self) -> dict[str, Any]:
        async with self._lock:
            if self._task and not self._task.done():
                return {"ok": True, "started": False, "sync": await self.get_sync_state()}
            await self._set_sync(status="running", message="Старт…", started_at=_now(), finished_at=None, done=0, total=0)
            self._task = asyncio.create_task(self._run_sync())
            return {"ok": True, "started": True, "sync": await self.get_sync_state()}

    async def _run_sync(self) -> None:
        client = None
        warnings: list[str] = []
        fetcher: GentleFetcher | None = None
        try:
            today = date.today()
            cfg = await self.get_config()
            year = int(cfg.get("year") or today.year)
            cache = await self._cache()
            todo = months_to_fetch(cache, year, today)
            await self._set_sync(total=len(todo), message=f"Месяцев к загрузке: {len(todo)}")
            if todo:
                client = await self._client_factory()
                await client.ensure_login()
                client._client.cookies.set("qty-onp", str(ORDERS_PAGE_SIZE))  # 100 заказов на странице
                fetcher = GentleFetcher(client)
                if not cfg.get("cashboxes"):
                    boxes = await fetcher.call(client.list_cashboxes)
                    cfg["cashboxes"] = [b.get("name") for b in boxes if b.get("name")]
                    await self.db.set_setting(CONFIG_KEY, cfg)
                for i, k in enumerate(todo, 1):
                    await self._set_sync(message=f"{k}: кассы… (запросов {fetcher.requests})", done=i - 1)
                    cash = await fetcher.cash_month(k)
                    await self._set_sync(message=f"{k}: заказы… (запросов {fetcher.requests})")
                    orders = await fetcher.orders_month(k)
                    at = _now()
                    cache["cash"][k] = {**cash, "fetched_at": at, "source": "gincore"}
                    cache["orders"][k] = {**orders, "fetched_at": at, "source": "gincore"}
                    if not orders.get("complete"):
                        warnings.append(f"{k}: заказов скачано {len(orders['rows'])} из {orders.get('total')}")
                    await self.db.set_setting(CACHE_KEY, cache)

            await self._set_sync(message="Платная диагностика и аутсорс…", done=len(todo))
            diag_cases: list[dict[str, Any]] | None = None
            fb = self._feedback_factory()
            if getattr(fb, "configured", False):
                try:
                    diag_cases = list((await fb.get_diag_state()).get("cases") or [])
                except Exception as exc:  # noqa: BLE001
                    warnings.append(f"платная диагностика: {exc}")
            else:
                warnings.append("облако не настроено — платная диагностика не загружена")
            outsource = await self.db.get_setting("outsource_snapshot", None)
            if not outsource:
                warnings.append("нет снимка «Аутсорс мастера»")

            snapshot = build_snapshot(cache=cache, cfg=calc_config(cfg), today=today, diag_cases=diag_cases,
                                      outsource_snapshot=outsource)
            snapshot["warnings"] = warnings
            self.snapshot_path.parent.mkdir(parents=True, exist_ok=True)
            self.snapshot_path.write_text(json.dumps(snapshot, ensure_ascii=False), encoding="utf-8")
            from core.snapshot_cloud import upload_snapshot  # не на уровне модуля: core/__init__ тянет core.main

            cloud = await upload_snapshot(self._feedback_factory, SNAPSHOT_NAME, self.snapshot_path)
            if not cloud.get("ok"):
                warnings.append(f"облако: {cloud.get('error') or cloud.get('skipped')}")
            cur = snapshot["months"][-1] if snapshot["months"] else {}
            summary = {
                "finished_at": _now(),
                "requests": fetcher.requests if fetcher else 0,
                "rate_limited": fetcher.rate_limited if fetcher else 0,
                "months_fetched": todo,
                "profit_ytd": snapshot["profit"]["ytd_fact"],
                "current_month": cur.get("month"),
                "refusal_rate": (cur.get("orders") or {}).get("refusal_rate"),
                "empty_rate": (cur.get("orders") or {}).get("empty_rate"),
                "cloud": cloud,
                "warnings": warnings,
            }
            await self.db.set_setting(SUMMARY_KEY, summary)
            msg = f"Готово: месяцев {len(todo)}, запросов к Gincore {summary['requests']}"
            if warnings:
                msg += f" · предупреждений: {len(warnings)}"
            await self._set_sync(status="ok", message=msg, finished_at=_now())
        except GincoreRateLimited as exc:
            await self._set_sync(status="error", message=str(exc), finished_at=_now())
        except Exception as exc:  # noqa: BLE001
            log.exception("growth sync failed")
            await self._set_sync(status="error", message=str(exc)[:300], finished_at=_now())
        finally:
            if client is not None:
                try:
                    await client.aclose()
                except Exception:  # noqa: BLE001
                    pass
