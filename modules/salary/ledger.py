"""Зарплаты мастеров: расчёт пересчёта (как сводная таблица Дениса).

Итог = Было (итог прошлого пересчёта) + Добавилось (суммы Али, появившиеся или изменившиеся после прошлого
пересчёта) − Выдано (операции Gincore по статье зарплат, ещё не учтённые).
Мастер на ставке: сальдо = стартовое + ставка × месяцев (с месяца начала по текущий включительно) − выдано.
"""

from __future__ import annotations

from datetime import date
from typing import Any

from modules.salary.chat import norm_name, period_label


def money(v: Any) -> float:
    try:
        return float(v or 0)
    except (TypeError, ValueError):
        return 0.0


# ---------- выплаты ----------


def payout_amount(row: dict[str, Any]) -> float:
    """Выдано по операции: расход минус приход (возврат денег мастером уменьшает выданное)."""
    return round(money(row.get("expense")) - money(row.get("income")), 2)


def match_payout(row: dict[str, Any], masters: list[dict[str, Any]]) -> str | None:
    """Операция кассы → id мастера: по контрагенту из настроек, иначе по фамилии в имени контрагента."""
    ct = norm_name(row.get("contractor"))
    if not ct:
        return None
    exact = [m["id"] for m in masters if m.get("contractor") and norm_name(m["contractor"]) == ct]
    if len(exact) == 1:
        return exact[0]
    toks = set(ct.split())
    hits = []
    for m in masters:
        if m.get("contractor"):
            continue
        surnames = {norm_name(m.get("name")).split()[0]} if norm_name(m.get("name")) else set()
        surnames |= {norm_name(a).split()[0] for a in m.get("aliases") or [] if norm_name(a)}
        if surnames & toks:
            hits.append(m["id"])
    return hits[0] if len(hits) == 1 else None


def not_master(contractor: Any, names: list[str]) -> bool:
    """Контрагент из списка «не мастера» (все слова записи есть в имени: «Петренко» = «Петренко Ольга»)."""
    toks = set(norm_name(contractor).split())
    return bool(toks) and any(set(norm_name(n).split()) <= toks for n in names if norm_name(n))


def split_payouts(
    rows: list[dict[str, Any]], masters: list[dict[str, Any]]
) -> tuple[dict[str, list[dict[str, Any]]], list[dict[str, Any]]]:
    by_master: dict[str, list[dict[str, Any]]] = {}
    unmatched: list[dict[str, Any]] = []
    for r in rows:
        amount = payout_amount(r)
        if not amount:
            continue
        item = {
            "id": str(r.get("id") or ""),
            "date": r.get("date_iso"),
            "amount": amount,
            "contractor": r.get("contractor") or "",
            "note": r.get("note") or "",
            "responsible": r.get("responsible") or "",
        }
        mid = match_payout(r, masters)
        if mid is None:
            unmatched.append(item)
        else:
            by_master.setdefault(mid, []).append(item)
    return by_master, unmatched


# ---------- пересчёт ----------


def compute_recount(
    *,
    masters: list[dict[str, Any]],
    prev: dict[str, Any],
    current: dict[str, dict[str, int]],
    payouts_by_master: dict[str, list[dict[str, Any]]],
) -> dict[str, Any]:
    """prev: прошлый пересчёт {totals: {id: итог}, counted: {id: {period: сумма}}, tx_ids: [...]}.
    current: последние суммы Али {id: {period: сумма}}. payouts_by_master: операции с даты prev.tx_from.

    → {rows: [...], counted, tx_ids}: строки таблицы по мастерам «по отчётам».
    """
    prev_totals = {str(k): money(v) for k, v in (prev.get("totals") or {}).items()}
    prev_counted = {str(k): dict(v) for k, v in (prev.get("counted") or {}).items()}
    seen_ids = {str(x) for x in prev.get("tx_ids") or []}
    rows: list[dict[str, Any]] = []
    counted: dict[str, dict[str, int]] = {k: dict(v) for k, v in prev_counted.items()}
    tx_ids: list[str] = []
    for m in masters:
        mid = m["id"]
        if m.get("scheme") == "stavka":
            continue
        added_items = []
        for p, amount in sorted((current.get(mid) or {}).items()):
            before = int((prev_counted.get(mid) or {}).get(p, 0))
            if int(amount) != before:
                added_items.append(
                    {"period": p, "label": period_label(p), "amount": int(amount), "before": before, "delta": int(amount) - before}
                )
            counted.setdefault(mid, {})[p] = int(amount)
        pays = [x for x in payouts_by_master.get(mid) or [] if x["id"] not in seen_ids]
        tx_ids += [x["id"] for x in pays]
        was = prev_totals.get(mid, 0.0)
        added = sum(x["delta"] for x in added_items)
        paid = round(sum(x["amount"] for x in pays), 2)
        if not m.get("active", True) and not (was or added or paid):
            continue
        rows.append(
            {
                "master_id": mid,
                "name": m.get("name"),
                "was": round(was, 2),
                "added": added,
                "paid": paid,
                "total": round(was + added - paid, 2),
                "added_items": added_items,
                "payouts": sorted(pays, key=lambda x: (str(x["date"]), x["id"])),
            }
        )
    return {"rows": rows, "counted": counted, "tx_ids": tx_ids}


# ---------- ставка ----------


def months_between(start_ym: str, today: date) -> int:
    """Месяцев с start_ym (ГГГГ-ММ) по текущий включительно."""
    try:
        y, m = (int(x) for x in str(start_ym)[:7].split("-"))
    except ValueError:
        return 0
    n = (today.year - y) * 12 + (today.month - m) + 1
    return max(0, n)


def stavka_rows(
    masters: list[dict[str, Any]],
    payouts_by_master: dict[str, list[dict[str, Any]]],
    today: date,
) -> list[dict[str, Any]]:
    """Мастера на ставке: положено, выдано с начала учёта, сальдо (плюс — недобрал, минус — перебрал)."""
    out = []
    month = today.strftime("%Y-%m")
    for m in masters:
        if m.get("scheme") != "stavka" or not m.get("active", True):
            continue
        start = str(m.get("rate_from") or "")[:7]
        rate = money(m.get("rate"))
        pays = [x for x in payouts_by_master.get(m["id"]) or [] if str(x.get("date") or "")[:7] >= start]
        months = months_between(start, today) if start else 0
        due = round(money(m.get("opening")) + rate * months, 2)
        paid = round(sum(x["amount"] for x in pays), 2)
        out.append(
            {
                "master_id": m["id"],
                "name": m.get("name"),
                "rate": rate,
                "rate_from": start,
                "months": months,
                "opening": money(m.get("opening")),
                "due": due,
                "paid": paid,
                "balance": round(due - paid, 2),
                "paid_this_month": round(sum(x["amount"] for x in pays if str(x.get("date") or "")[:7] == month), 2),
            }
        )
    return out


def table_text(recount: dict[str, Any]) -> str:
    """Таблица для Telegram (моноширинный блок)."""
    rows = recount.get("rows") or []
    def f(v: Any) -> str:
        v = money(v)
        return "" if not v else (str(int(v)) if v == int(v) else f"{v:.2f}")
    name_w = max([len("Сотрудник")] + [len(str(r.get("name") or "")) for r in rows])
    head = f"{'Сотрудник':<{name_w}} {'Было':>7} {'Добав.':>7} {'Выдано':>7} {'Итог':>7}"
    lines = [head, "-" * len(head)]
    for r in rows:
        lines.append(
            f"{str(r.get('name') or ''):<{name_w}} {f(r['was']):>7} {f(r['added']):>7} {f(r['paid']):>7} {f(r['total']) or '0':>7}"
        )
    return "\n".join(lines)


MONTHS_SHORT = ("янв.", "фев.", "мар.", "апр.", "мая", "июн.", "июл.", "авг.", "сен.", "окт.", "нояб.", "дек.")


def stavka_text(stavka: list[dict[str, Any]], month: int) -> str:
    """Мастера с индивидуальными условиями (ставка) — вторая таблица для Telegram."""
    def f(v: Any) -> str:
        v = money(v)
        return str(int(v)) if v == int(v) else f"{v:.2f}"
    month_h = f"В {MONTHS_SHORT[month - 1]}"
    name_w = max([len("Мастер")] + [len(str(r.get("name") or "")) for r in stavka])
    head = f"{'Мастер':<{name_w}} {'Ставка':>7} {'Положено':>8} {'Выдано':>7} {'Сальдо':>7} {month_h:>8}"
    lines = [head, "-" * len(head)]
    for r in stavka:
        lines.append(
            f"{str(r.get('name') or ''):<{name_w}} {f(r['rate']):>7} {f(r['due']):>8} {f(r['paid']):>7} {f(r['balance']):>7} {f(r['paid_this_month']):>8}"
        )
    lines.append("Сальдо: плюс — недобрал, минус — перебрал")
    return "\n".join(lines)
