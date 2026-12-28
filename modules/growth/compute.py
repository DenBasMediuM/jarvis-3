"""«Карта роста»: расчёты без сети — прибыль по кассам, отказы, пустые квитанции, рычаги, статусы, прогноз.

Все суммы, план, константы и получатели выплат собственникам приходят из настроек (cfg),
в коде их нет. Данные на входе:
  - операции касс Gincore (строки `_parse_transaction_rows`), уже без свёрнутых групп;
  - заказы, выданные в месяце (фильтр Gincore «дата выдачи»): статус, мастер, приёмщик, канал,
    устройство, «Оплачено»;
  - записи модуля «Платная диагностика» (облако): статус, цена, дата смены статуса;
  - по желанию — вклад аутсорса за месяц (из модуля «Аутсорс мастера»).
"""

from __future__ import annotations

import calendar
import re
from datetime import date
from typing import Any, Iterable

from modules.diag.compute import CATEGORY_LABELS, categorize

# ── Кассы ─────────────────────────────────────────────────────────────────────

REVENUE_CATEGORIES = (
    "Оплаты за заказы с сайта",
    "Предоплата заказов на ремонт",
    "Оплата за товар",
    "Оплата заказа с баланса контрагента",
    "Вознаграждение за прием (9%)",
)
# Статьи заказов, которые общий список касс сворачивает в «группы системных транзакций»:
# их операции берутся отдельным запросом по статье (id статьи Gincore → название).
ORDER_CATEGORY_IDS = {
    "1": "Оплаты за заказы с сайта",
    "33": "Предоплата заказов на ремонт",
    "2": "Возврат денег за заказ с сайта",
    "37": "Оплата за товар",
    "5": "Оплата заказа с баланса контрагента",
}
SALARY_CATEGORY = "Зарплаты"
INVESTMENT_CATEGORY = "Инвестиции"
IGNORED_INCOME_CATEGORIES = ("Ввод денежных остатков",)

_BOX_RE = re.compile(r"^\s*\d+,\s*(?:\d{1,2}\s+\S+|Сегодня|Вчера|\d{2}\.\d{2}\.\d{4})\s+(.+?)\s*[←→]")


def cashbox_of(movement: str) -> str:
    """Касса из строки движения: «542092, 31 Янв. Каретный new ← Предоплата…» → «Каретный new»."""
    m = _BOX_RE.match(str(movement or "").replace("\xa0", " "))
    return m.group(1).strip() if m else ""


def merge_cash_rows(
    main_rows: Iterable[dict[str, Any]],
    by_category: dict[str, Iterable[dict[str, Any]]],
) -> list[dict[str, Any]]:
    """Общий список (без свёрнутых групп) + операции статей заказов; повторы убираются по номеру операции.

    by_category: {id статьи Gincore: строки}. Название статьи у таких строк берём из запроса.
    """
    out: dict[str, dict[str, Any]] = {}
    for r in main_rows:
        if not r.get("category"):  # «(N транз.)» — группа, её операции придут по статьям
            continue
        out[str(r.get("id"))] = dict(r)
    for cat_id, rows in by_category.items():
        name = ORDER_CATEGORY_IDS.get(str(cat_id), "")
        for r in rows:
            row = dict(r)
            row["category"] = row.get("category") or name
            out[str(row.get("id"))] = row
    for row in out.values():
        row["cashbox"] = row.get("cashbox") or cashbox_of(row.get("movement") or "")
    return list(out.values())


def _is_owner(contractor: str, owners: list[str]) -> bool:
    c = str(contractor or "").lower().replace("ё", "е")
    return any(o and o.lower().replace("ё", "е") in c for o in owners)


def profit_by_month(rows: Iterable[dict[str, Any]], cfg: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Выручка, расходы, выплаты собственникам, прибыль и остаток по месяцам (ключ YYYY-MM).

    cfg: cashboxes (список касс — по ним узнаются переводы), excluded_cashboxes, owner_contractors.
    """
    boxes = {str(b).strip() for b in cfg.get("cashboxes") or []}
    excluded = [str(b).lower() for b in cfg.get("excluded_cashboxes") or []]
    owners = [str(o) for o in cfg.get("owner_contractors") or []]
    out: dict[str, dict[str, Any]] = {}
    for r in rows:
        month = str(r.get("date_iso") or "")[:7]
        if len(month) != 7:
            continue
        m = out.setdefault(
            month,
            {"revenue": 0.0, "expenses": 0.0, "owners": 0.0, "transfers": 0, "excluded": 0,
             "uncategorized": 0, "expense_by_category": {}},
        )
        cat = str(r.get("category") or "").strip()
        box = str(r.get("cashbox") or cashbox_of(r.get("movement") or "")).lower()
        if cat in boxes:  # перевод между кассами: «Сегедская → Сейф»
            m["transfers"] += 1
            continue
        if any(x and x in box for x in excluded):
            m["excluded"] += 1
            continue
        if not cat:
            m["uncategorized"] += 1
            continue
        if cat == INVESTMENT_CATEGORY or cat in IGNORED_INCOME_CATEGORIES:
            continue
        inc = float(r.get("income") or 0)
        exp = float(r.get("expense") or 0)
        if cat in REVENUE_CATEGORIES:
            m["revenue"] += inc - exp
        elif exp > 0:
            if cat == SALARY_CATEGORY and _is_owner(r.get("contractor") or "", owners):
                m["owners"] += exp
            else:
                m["expenses"] += exp
                m["expense_by_category"][cat] = m["expense_by_category"].get(cat, 0.0) + exp
    for m in out.values():
        m["profit"] = m["revenue"] - m["expenses"]
        m["remainder"] = m["profit"] - m["owners"]
        for k in ("revenue", "expenses", "owners", "profit", "remainder"):
            m[k] = round(m[k], 2)
    return out


# ── Заказы ────────────────────────────────────────────────────────────────────

NO_REPAIR_STATUSES = frozenset({
    "Выдан без ремонта", "Переведен в донор", "Собран на возврат", "Собираем на возврат",
    "Не подлежит ремонту", "Клиент отказался", "У курьера БЕЗ РЕМОНТ",
})
REPAIRED_STATUSES = frozenset({"Выдан", "Готов", "У курьера ГОТОВ"})


def order_kind(status: Any) -> str | None:
    """no_repair | repaired | None (открытый или прочий статус — в расчёт не входит)."""
    s = re.sub(r"\s+", " ", str(status or "")).strip()
    if s in NO_REPAIR_STATUSES:
        return "no_repair"
    if s in REPAIRED_STATUSES:
        return "repaired"
    return None


def _paid(r: dict[str, Any]) -> float:
    try:
        return float(r.get("paid") or 0)
    except (TypeError, ValueError):
        return 0.0


def is_cartridge(device: Any) -> bool:
    return categorize(device)[0] == "cartridge"


def order_metrics(orders: Iterable[dict[str, Any]]) -> dict[str, Any]:
    """Отказы и пустые квитанции по закрытым заказам (один месяц или любой набор)."""
    no = rep = empty = no_master = no_master_empty = repairs_no_cart = 0
    paid_refusals = paid_repairs = 0.0
    paid_repairs_n = 0
    for r in orders:
        kind = order_kind(r.get("status"))
        if not kind:
            continue
        paid = _paid(r)
        if kind == "no_repair":
            no += 1
            paid_refusals += paid
        else:
            rep += 1
            if paid > 0:
                paid_repairs += paid
                paid_repairs_n += 1
            if not is_cartridge(r.get("device")):
                repairs_no_cart += 1
        if paid <= 0:
            empty += 1
        if not str(r.get("engineer") or "").strip():
            no_master += 1
            if paid <= 0:
                no_master_empty += 1
    closed = no + rep
    return {
        "closed": closed,
        "no_repair": no,
        "repaired": rep,
        "repairs_no_cartridge": repairs_no_cart,
        "refusal_rate": round(no / closed, 4) if closed else None,
        "empty": empty,
        "empty_rate": round(empty / closed, 4) if closed else None,
        "paid_refusals": round(paid_refusals, 2),
        "avg_repair": round(paid_repairs / paid_repairs_n, 2) if paid_repairs_n else None,
        "paid_repairs_n": paid_repairs_n,
        "paid_repairs_sum": round(paid_repairs, 2),
        "no_master": no_master,
        "no_master_empty": no_master_empty,
    }


_TAIL_DATE_RE = re.compile(
    r"\s+(?:\d{1,2}:\d{2}|\d{1,2}\s+[А-Яа-яІіЇїЄєA-Za-z]+\.?|\d{2}\.\d{2}\.\d{2,4}|Сегодня|Вчера)\s*$"
)


def clean_person(value: Any) -> str:
    """Имя сотрудника из ячейки списка: без даты/времени в конце и без задвоения
    («Иванова Анна Иванова Анна 24 Дек.» → «Иванова Анна»; «Петренко Олена Петренко О...» → «Петренко Олена»)."""
    s = re.sub(r"\s+", " ", str(value or "").replace("\xa0", " ")).strip()
    while True:
        t = _TAIL_DATE_RE.sub("", s).strip()
        if t == s:
            break
        s = t
    words = s.split()
    if len(words) >= 2 and len(words) % 2 == 0:
        a, b = " ".join(words[: len(words) // 2]), " ".join(words[len(words) // 2:]).replace("...", "").strip()
        if b and (a == b or a.startswith(b)):
            s = a
    else:
        n = len(words)
        for half in range((n + 1) // 2, n):  # «Фамилия Имя Фамилия...» — задвоение с обрезкой
            a, b = " ".join(words[:half]), " ".join(words[half:]).replace("...", "").strip()
            if b and a.startswith(b) and len(b) >= 3:
                s = a
                break
    return s.replace("...", "").strip()


def _group_key(r: dict[str, Any], by: str) -> str:
    if by == "category":
        return CATEGORY_LABELS.get(categorize(r.get("device"))[0], "Прочее")
    v = clean_person(r.get(by)) if by in ("engineer", "accepter", "manager") else re.sub(r"\s+", " ", str(r.get(by) or "")).strip()
    return v or "— не указан"


def breakdown(
    orders: Iterable[dict[str, Any]], by: str, *, red_above: float | None = None, metric: str = "refusal_rate"
) -> list[dict[str, Any]]:
    """Доля отказов / пустых по мастеру, приёмщику, каналу или категории; от худшего к лучшему."""
    groups: dict[str, list[dict[str, Any]]] = {}
    for r in orders:
        if order_kind(r.get("status")):
            groups.setdefault(_group_key(r, by), []).append(r)
    rows = []
    for name, items in groups.items():
        m = order_metrics(items)
        rate = m.get(metric)
        rows.append({
            "name": name,
            "closed": m["closed"],
            "no_repair": m["no_repair"],
            "empty": m["empty"],
            "refusal_rate": m["refusal_rate"],
            "empty_rate": m["empty_rate"],
            "red": bool(red_above is not None and rate is not None and rate > red_above),
        })
    rows.sort(key=lambda x: (-(x.get(metric) or 0), -x["closed"], x["name"]))
    return rows


def repaired_unpaid(orders: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """«Отремонтирован, но оплачено 0» — проверить: гарантия или долг."""
    out = []
    for r in orders:
        if order_kind(r.get("status")) == "repaired" and _paid(r) <= 0:
            item = {k: r.get(k) for k in ("order_id", "status", "device", "engineer", "accepter", "cost")}
            item["engineer"], item["accepter"] = clean_person(item["engineer"]), clean_person(item["accepter"])
            out.append(item)
    return out


# ── Периоды и план ────────────────────────────────────────────────────────────


def month_key(year: int, month: int) -> str:
    return f"{year:04d}-{month:02d}"


def month_fraction(year: int, month: int, today: date) -> float:
    """Доля прошедшего месяца: прошлый — 1, будущий — 0, текущий — прошло_дней / дней_в_месяце."""
    if (year, month) < (today.year, today.month):
        return 1.0
    if (year, month) > (today.year, today.month):
        return 0.0
    return today.day / calendar.monthrange(year, month)[1]


def plan_to_date(plan_month: float | None, year: int, month: int, today: date) -> float | None:
    if plan_month is None:
        return None
    return plan_month * month_fraction(year, month, today)


def to_full_month(fact: float | None, year: int, month: int, today: date) -> float | None:
    """Факт текущего месяца с пересчётом на полный месяц."""
    if fact is None:
        return None
    f = month_fraction(year, month, today)
    return fact / f if f > 0 else None


def completion(
    fact: float | None,
    plan: float | None,
    *,
    lower_better: bool = False,
    start: float | None = None,
) -> float | str | None:
    """Выполнение плана. Для «лучше меньше» — путь от старта к цели; если старт = план → «start»."""
    if fact is None or plan is None:
        return None
    if lower_better:
        if start is None:
            return None
        if abs(start - plan) < 1e-9:
            return "start"
        return (start - fact) / (start - plan)
    if plan == 0:
        return None if fact == 0 else 1.0
    return fact / plan


def status_color(done: float | str | None, cfg: dict[str, Any]) -> str | None:
    if done is None or isinstance(done, str):
        return None
    th = cfg.get("thresholds") or {}
    green = float(th.get("green", 0.95))
    yellow = float(th.get("yellow", 0.75))
    if done >= green:
        return "green"
    if done >= yellow:
        return "yellow"
    return "red"


def trend(cur: float | None, prev: float | None, *, lower_better: bool = False, eps: float = 1e-9) -> str | None:
    """up / down / flat — направление к лучшему, а не просто рост числа."""
    if cur is None or prev is None:
        return None
    d = cur - prev
    if abs(d) <= eps:
        return "flat"
    better = d < 0 if lower_better else d > 0
    return "up" if better else "down"


def forecast_year(
    fact_by_month: dict[int, float],
    plan_by_month: dict[int, float],
    *,
    last_full_month: int,
) -> dict[str, float | None]:
    """Прогноз прибыли на конец года: «по плану» и «темп как сейчас» (последние ≤3 полных месяца)."""
    done = [m for m in range(1, last_full_month + 1) if m in fact_by_month]
    fact_ytd = sum(fact_by_month[m] for m in done)
    rest = [m for m in range(last_full_month + 1, 13)]
    plan_rest = sum(plan_by_month.get(m, 0.0) for m in rest)
    window = done[-3:]
    plan_w = sum(plan_by_month.get(m, 0.0) for m in window)
    pace = (sum(fact_by_month[m] for m in window) / plan_w) if window and plan_w else None
    return {
        "fact_ytd": round(fact_ytd, 2),
        "by_plan": round(fact_ytd + plan_rest, 2),
        "by_pace": round(fact_ytd + plan_rest * pace, 2) if pace is not None else None,
        "pace": round(pace, 4) if pace is not None else None,
    }


# ── Рычаги ────────────────────────────────────────────────────────────────────

LEVERS = ("diag", "refusals", "zero_pay", "warranty", "outsource", "point")


def _const(cfg: dict[str, Any], key: str) -> float | None:
    v = (cfg.get("constants") or {}).get(key)
    try:
        return float(v) if v is not None and v != "" else None
    except (TypeError, ValueError):
        return None


def _plan(cfg: dict[str, Any], key: str, month: int) -> float | None:
    arr = (cfg.get("plan") or {}).get(key)
    if not isinstance(arr, list) or len(arr) < month:
        return None
    v = arr[month - 1]
    return float(v) if v is not None and v != "" else None


def diag_month(
    cases: Iterable[dict[str, Any]],
    year: int,
    month: int,
    tickets: dict[str, dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Платная диагностика из инструмента: согласованные записи, месяц — по дате смены статуса.

    tickets: {номер квитанции: строка заказа Gincore (status, paid)} — сверка с базой.
    Подтверждена запись, если в Gincore по квитанции оплачено не меньше цены диагностики.
    Выручка рычага считается только по подтверждённым; если сверить не с чем — по записям.
    """
    key = month_key(year, month)
    n = 0
    total = 0.0
    confirmed_n = 0
    confirmed = 0.0
    issues: list[dict[str, Any]] = []
    for c in cases:
        if str(c.get("status") or "") != "agreed":
            continue
        if str(c.get("status_at") or c.get("updated_at") or "")[:7] != key:
            continue
        price = float(c.get("price") or 0)
        n += 1
        total += price
        if tickets is None:
            continue
        t = tickets.get(str(c.get("ticket") or "").strip())
        paid = _paid(t) if t else None
        if t is not None and paid is not None and price > 0 and paid >= price:
            confirmed_n += 1
            confirmed += price
        else:
            issues.append({
                "ticket": c.get("ticket"),
                "price": price,
                "gincore_status": (t or {}).get("status"),
                "gincore_paid": paid,
                "reason": "квитанция ещё не выдана (нет среди выданных заказов)" if t is None
                else ("в записи нет цены" if price <= 0 else "в Gincore оплачено меньше цены диагностики"),
            })
    revenue = confirmed if tickets is not None else total
    count = confirmed_n if tickets is not None else n
    return {
        "count": count,
        "revenue": round(revenue, 2),
        "avg_check": round(revenue / count, 2) if count else None,
        "recorded_count": n,
        "recorded_revenue": round(total, 2),
        "verified": tickets is not None,
        "issues": issues,
    }


def avg_repair(monthly: dict[str, dict[str, Any]], months: list[str], fallback: float | None) -> float | None:
    """Средний оплаченный ремонт за указанные месяцы (обычно 3 последних полных), иначе константа."""
    s = n = 0.0
    for k in months:
        m = monthly.get(k) or {}
        s += float(m.get("paid_repairs_sum") or 0)
        n += float(m.get("paid_repairs_n") or 0)
    return round(s / n, 2) if n else fallback


def lever_values(
    *,
    cfg: dict[str, Any],
    year: int,
    month: int,
    today: date,
    orders_m: dict[str, Any],
    diag_m: dict[str, Any],
    avg_rep: float | None,
    outsource_m: dict[str, Any] | None = None,
) -> dict[str, dict[str, Any]]:
    """Факт, план на сегодня, деньги и статус по каждому рычагу за месяц."""
    frac = month_fraction(year, month, today)
    margin = _const(cfg, "repair_margin")
    work_days = _const(cfg, "work_days") or 25.0
    out: dict[str, dict[str, Any]] = {}

    # Платная диагностика: выручка в рабочий день
    days_passed = work_days * frac
    per_day = diag_m["revenue"] / days_passed if days_passed > 0 else None
    plan_day = _plan(cfg, "diag_per_day", month)
    diag_cost = _const(cfg, "diag_cost")
    out["diag"] = {
        "fact": round(per_day, 2) if per_day is not None else None,
        "plan": plan_day,
        "done": completion(per_day, plan_day),
        "money": round(diag_m["revenue"] - (diag_cost or 0) * frac, 2) if diag_cost is not None else None,
        "count": diag_m["count"],
        "avg_check": diag_m["avg_check"],
    }

    # Меньше отказов
    start_ref = _const(cfg, "refusal_start")
    rate = orders_m.get("refusal_rate")
    plan_ref = _plan(cfg, "refusal_rate", month)
    money_ref = None
    if None not in (start_ref, rate, avg_rep, margin):
        money_ref = round((start_ref - rate) * orders_m["closed"] * avg_rep * margin, 2)
    out["refusals"] = {
        "fact": rate,
        "plan": plan_ref,
        "done": completion(rate, plan_ref, lower_better=True, start=start_ref),
        "money": money_ref,
    }

    # Пустые квитанции (только сверх отказов)
    start_empty = _const(cfg, "empty_start")
    e_rate = orders_m.get("empty_rate")
    plan_empty = _plan(cfg, "empty_rate", month)
    base = _const(cfg, "zero_pay_base")
    keep = _const(cfg, "zero_pay_keep")
    bonus = _const(cfg, "zero_pay_bonus")
    money_zero = None
    if None not in (base, keep):
        money_zero = round((orders_m["paid_refusals"] - base * frac) * keep - (bonus or 0) * frac, 2)
    out["zero_pay"] = {
        "fact": e_rate,
        "plan": plan_empty,
        "done": completion(e_rate, plan_empty, lower_better=True, start=start_empty),
        "money": money_zero,
        "paid_refusals": orders_m["paid_refusals"],
    }

    # Допгарантия — пока в Gincore не отмечается
    out["warranty"] = {"fact": None, "plan": _plan(cfg, "warranty_share", month), "done": None, "money": None,
                       "no_data": "продажа допгарантии в Gincore не отмечается"}

    # Аутсорс: статус по числу работающих, деньги — валовой вклад для справки
    plan_out = _plan(cfg, "outsource_active", month)
    o = outsource_m or {}
    active = o.get("active")
    out["outsource"] = {
        "fact": active,
        "plan": plan_out,
        "done": completion(float(active), plan_out) if active is not None else None,
        "money": o.get("gross"),
        "no_data": None if outsource_m else "нет данных аутсорса за месяц",
    }

    # Точка самоприёма — источника приёмки пока нет
    out["point"] = {"fact": None, "plan": _plan(cfg, "point_per_day", month), "done": None, "money": None,
                    "no_data": "в Gincore нет признака приёмки через точку"}

    for v in out.values():
        v["color"] = status_color(v["done"], cfg)
    return out


def not_launched(lever: dict[str, Any], plan_month: float | None) -> bool:
    """Рычаг уже должен работать (план > 0), а факт — 0."""
    return bool(plan_month and plan_month > 0 and lever.get("fact") is not None and float(lever["fact"]) == 0)


def reserve_block(orders_m: dict[str, Any], cfg: dict[str, Any], month: int, avg_rep: float | None) -> dict[str, Any]:
    """«Главный резерв»: пустые и отказы против цели и сколько это денег в месяц."""
    margin = _const(cfg, "repair_margin")
    target_ref = _plan(cfg, "refusal_rate", month)
    rate = orders_m.get("refusal_rate")
    gap = None
    if None not in (rate, target_ref, avg_rep, margin):
        gap = round(max(0.0, rate - target_ref) * orders_m["closed"] * avg_rep * margin, 2)
    return {
        "empty_rate": orders_m.get("empty_rate"),
        "empty_target": _plan(cfg, "empty_rate", month),
        "refusal_rate": rate,
        "refusal_target": target_ref,
        "gap_money": gap,
    }


def data_quality(
    orders: Iterable[dict[str, Any]],
    profit_m: dict[str, dict[str, Any]],
    *,
    loaded_at: str | None,
) -> dict[str, Any]:
    """Проверки качества данных для подвала модуля."""
    om = order_metrics(orders)
    uncategorized = sum(int(m.get("uncategorized") or 0) for m in profit_m.values())
    return {
        "orders_without_master": om["no_master"],
        "orders_without_master_empty_rate": round(om["no_master_empty"] / om["no_master"], 4) if om["no_master"] else None,
        "cash_without_category": uncategorized,
        "loaded_at": loaded_at,
    }


def profit_plan(cfg: dict[str, Any]) -> dict[int, float]:
    """План прибыли по месяцам = сумма строк таблицы «месяц × рычаг» (база + рычаги)."""
    table = (cfg.get("plan") or {}).get("profit") or {}
    out: dict[int, float] = {}
    for _lever, arr in table.items():
        if not isinstance(arr, list):
            continue
        for i, v in enumerate(arr[:12], start=1):
            if v is not None and v != "":
                out[i] = out.get(i, 0.0) + float(v)
    return out


def profit_status(profit_m: dict[str, dict[str, Any]], cfg: dict[str, Any], year: int, today: date) -> dict[str, Any]:
    """Главная цифра: факт против плана по месяцам, с начала года, остаток после выплат, прогноз."""
    plan = profit_plan(cfg)
    owners_plan = _const(cfg, "owner_payouts_plan")
    months = []
    fact_full: dict[int, float] = {}
    ytd_fact = ytd_plan = 0.0
    for mth in range(1, 13):
        frac = month_fraction(year, mth, today)
        m = profit_m.get(month_key(year, mth))
        fact = m["profit"] if m else None
        p = plan.get(mth)
        p_today = plan_to_date(p, year, mth, today)
        if frac > 0:
            ytd_fact += fact or 0.0
            ytd_plan += p_today or 0.0
        if frac == 1.0 and fact is not None:
            fact_full[mth] = fact
        rem_plan = (p - owners_plan) if (p is not None and owners_plan is not None) else None
        months.append({
            "month": mth,
            "plan": p,
            "plan_to_date": round(p_today, 2) if p_today is not None else None,
            "fact": fact,
            "fact_full_month": round(to_full_month(fact, year, mth, today), 2) if fact is not None and 0 < frac < 1 else fact,
            "done": completion(fact, p_today) if frac > 0 else None,
            "remainder_fact": m["remainder"] if m else None,
            "remainder_plan": round(rem_plan, 2) if rem_plan is not None else None,
            "remainder_warning": bool(rem_plan is not None and rem_plan < 0),
        })
        months[-1]["color"] = status_color(months[-1]["done"], cfg)
    last_full = max([mm for mm in range(1, 13) if month_fraction(year, mm, today) == 1.0], default=0)
    plan_vals = [v for v in plan.values()]
    return {
        "months": months,
        "ytd_fact": round(ytd_fact, 2),
        "ytd_plan": round(ytd_plan, 2),
        "ytd_done": completion(ytd_fact, ytd_plan),
        "target_avg": round(sum(plan_vals) / len(plan_vals), 2) if plan_vals else None,
        "base_avg": _const(cfg, "base_profit_avg"),
        "forecast": forecast_year(fact_full, plan, last_full_month=last_full),
    }


# ── Сравнение с прошлым годом и «почему» ─────────────────────────────────────

LEVER_PLAN_KEYS = {"diag": "diag_per_day", "refusals": "refusal_rate", "zero_pay": "empty_rate",
                   "warranty": "warranty_share", "outsource": "outsource_active", "point": "point_per_day"}
LOWER_BETTER = ("refusals", "zero_pay")
UNTRACKED = ("warranty", "point")  # в Gincore не отмечаются: факта и денег нет
EARLY_DAYS = 5  # первые дни месяца: прибыль по кассам ещё не показательна (аренда, зарплаты в начале месяца)


def profit_to_day(rows: Iterable[dict[str, Any]], cfg: dict[str, Any], key: str, day: int) -> float | None:
    """Прибыль месяца key (ГГГГ-ММ) с 1-го по day-е число включительно — для сравнения «на эту же дату»."""
    sel = []
    for r in rows:
        d = str(r.get("date_iso") or "")
        if d.startswith(key + "-") and d[8:10].isdigit() and int(d[8:10]) <= day:
            sel.append(r)
    m = profit_by_month(sel, cfg).get(key)
    return m["profit"] if m else None


def _sum(values: Iterable[float | None]) -> float:
    return float(sum(v for v in values if v is not None))


def year_view(
    *,
    pstatus: dict[str, Any],
    months_out: list[dict[str, Any]],
    prev: dict[str, Any],
    prev_to_day: float | None,
    cfg: dict[str, Any],
    year: int,
    today: date,
) -> dict[str, Any]:
    """Ответ на «успеваем или нет и почему»: год, месяц и рычаги против плана и прошлого года.

    Оценка года — по закрытым месяцам (прибыль по кассам внутри месяца неровная). Текущий месяц сравнивается
    с прошлым годом на ту же дату. Деньги рычагов: факт минус план на сегодня; «остальное» — разница прибыли,
    которую рычаги не объясняют (обычная работа, сезон, расходы, неотслеживаемые рычаги).
    """
    plan_profit = (cfg.get("plan") or {}).get("profit") or {}
    prev_profit = list(prev.get("profit") or [None] * 12)
    plan_total = _sum(_sum((plan_profit.get(k) or [])) for k in plan_profit)
    out: dict[str, Any] = {
        "plan_total": round(plan_total, 2),
        "prev_total": round(_sum(prev_profit), 2) if any(v is not None for v in prev_profit) else None,
        "prev_year": year - 1,
    }
    started = [m for m in range(1, 13) if month_fraction(year, m, today) > 0]
    if not started:
        out["state"] = "before_year"
        out["levers"] = [_lever_row(lk, cfg, prev, None, {}, year, today, [], early=False) for lk in LEVERS]
        return out
    pm = {x["month"]: x for x in pstatus.get("months") or []}
    full = [m for m in started if month_fraction(year, m, today) == 1.0]
    cur = started[-1]
    frac = month_fraction(year, cur, today)
    running = 0 < frac < 1
    days = calendar.monthrange(year, cur)[1]
    early = running and today.day <= EARLY_DAYS

    ytd_fact = _sum(pm[m]["fact"] for m in full)
    ytd_plan = _sum(pm[m]["plan"] for m in full)
    ytd_prev = _sum(prev_profit[m - 1] for m in full)
    ytd_done = completion(ytd_fact, ytd_plan) if full else None
    out["ytd"] = {
        "months": len(full),
        "fact": round(ytd_fact, 2),
        "plan": round(ytd_plan, 2),
        "prev": round(ytd_prev, 2),
        "done": ytd_done,
        "color": status_color(ytd_done, cfg),
        "vs_prev": round(ytd_fact / ytd_prev - 1, 4) if full and ytd_prev > 0 else None,
    }
    c = pm.get(cur) or {}
    prev_full = prev_profit[cur - 1]
    fact_m, plan_m = c.get("fact"), c.get("plan")
    prev_td = prev_to_day if running else prev_full
    # Прибыль по кассам внутри месяца неровная (аренда, зарплаты — в начале), поэтому «план на сегодня» —
    # прошлый год на эту же дату + запланированный прирост к прошлому году, растянутый ровно по дням;
    # прогноз месяца — прошлый год за месяц + нынешний прирост к прошлому году, растянутый на весь месяц.
    if running and None not in (prev_td, prev_full, plan_m):
        plan_td = prev_td + (plan_m - prev_full) * frac
        proj = prev_full + (fact_m - prev_td) / frac if fact_m is not None and not early else None
        method = "prev_year"
    else:
        plan_td = c.get("plan_to_date")
        proj = c.get("fact_full_month") if not early else None
        method = "linear" if running else "full"
    m_done = completion(proj, plan_m) if proj is not None and plan_m else None
    out["month"] = {
        "month": cur,
        "running": running,
        "day": today.day if running else days,
        "days": days,
        "early": early,
        "fact": fact_m,
        "plan": plan_m,
        "plan_to_date": round(plan_td, 2) if plan_td is not None else None,
        "projection": round(proj, 2) if proj is not None else None,
        "method": method,
        "prev_full": prev_full,
        "prev_to_date": prev_td,
        "done": m_done,
        "color": status_color(m_done, cfg),
    }
    out["state"] = out["ytd"]["color"] if full else "first_month"

    # рычаги: 2026 → сейчас → цель, и деньги против плана
    by_month = {mo["month"]: mo for mo in months_out}
    levers = [_lever_row(lk, cfg, prev, cur, by_month, year, today, full, early=early) for lk in LEVERS]
    gaps_month = _sum(x["gap_month"] for x in levers if x["tracked"])
    gaps_ytd = _sum(x["gap_ytd"] for x in levers if x["tracked"])
    out["levers"] = levers
    m_gap = (fact_m - plan_td) if None not in (fact_m, plan_td) else None
    out["month"]["gap"] = round(m_gap, 2) if m_gap is not None else None
    out["month"]["other_gap"] = round(m_gap - gaps_month, 2) if m_gap is not None else None
    out["ytd"]["gap"] = round(ytd_fact - ytd_plan, 2) if full else None
    out["ytd"]["other_gap"] = round(ytd_fact - ytd_plan - gaps_ytd, 2) if full else None
    return out


def _prev_year_value(lk: str, prev: dict[str, Any]) -> float | None:
    """Значение рычага за весь прошлый год: доли — средневзвешенные по закрытым заказам, прочее — среднее."""
    arr = (prev.get("levers") or {}).get(lk) or []
    if lk in LOWER_BETTER:
        closed = prev.get("closed") or [None] * 12
        pairs = [(v, c) for v, c in zip(arr, closed) if v is not None and c]
        n = sum(c for _, c in pairs)
        return round(sum(v * c for v, c in pairs) / n, 4) if n else None
    vals = [v for v in arr if v is not None]
    return round(sum(vals) / len(vals), 2) if vals else None


def _lever_row(
    lk: str,
    cfg: dict[str, Any],
    prev: dict[str, Any],
    cur: int | None,
    by_month: dict[int, dict[str, Any]],
    year: int,
    today: date,
    full: list[int],
    *,
    early: bool,
) -> dict[str, Any]:
    """Строка таблицы рычагов: прошлый год → сейчас → план месяца → цель года, деньги против плана."""
    arr = list((cfg.get("plan") or {}).get(LEVER_PLAN_KEYS[lk]) or [])
    vals = [v for v in arr if v is not None]
    money_plan = ((cfg.get("plan") or {}).get("profit") or {}).get(lk) or []
    lv = ((by_month.get(cur) or {}).get("levers") or {}).get(lk) or {} if cur else {}

    def plan_money(m: int) -> float | None:
        v = money_plan[m - 1] if len(money_plan) >= m else None
        return None if v is None else v * month_fraction(year, m, today)

    tracked = lk not in UNTRACKED  # аутсорс без данных за месяц — отслеживается, просто пусто
    gap_m = None
    if cur and lv.get("money") is not None and plan_money(cur) is not None:
        gap_m = lv["money"] - plan_money(cur)
    gap_y = None
    for m in full:
        mv = (((by_month.get(m) or {}).get("levers") or {}).get(lk) or {}).get("money")
        pmv = plan_money(m)
        if mv is not None and pmv is not None:
            gap_y = (gap_y or 0.0) + mv - pmv
    prev_arr = (prev.get("levers") or {}).get(lk) or [None] * 12
    plan_cur = (arr[cur - 1] if cur and len(arr) >= cur else None) if cur else (arr[0] if arr else None)
    return {
        "key": lk,
        "tracked": tracked,
        "lower_better": lk in LOWER_BETTER,
        "prev": prev_arr[cur - 1] if cur else _prev_year_value(lk, prev),
        "prev_is_year": cur is None,
        "fact": lv.get("fact"),
        "plan": lv.get("plan", plan_cur),
        "start": (vals[0] if vals else None) if lk in LOWER_BETTER else 0.0,
        "target": vals[-1] if vals else None,
        "done": lv.get("done"),
        "color": None if early else lv.get("color"),
        "trend": lv.get("trend"),
        "not_launched": bool(lv.get("not_launched")),
        "no_data": lv.get("no_data") if lv else (None if tracked else "не отмечается в Gincore"),
        "money": lv.get("money"),
        "money_plan": round(plan_money(cur), 2) if cur and plan_money(cur) is not None else None,
        "gap_month": round(gap_m, 2) if gap_m is not None else None,
        "gap_ytd": round(gap_y, 2) if gap_y is not None else None,
        "plan_year_money": round(_sum(money_plan), 2),
        "issues": len(lv.get("issues") or []) if lk == "diag" else None,
    }
