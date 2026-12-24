"""Сведение касс без копирования: сообщения чата кассы → текст журнала, сверка строк с проводками Gincore.

Разбор строк — старый код `modules/cash_journal/parser.py` (не меняется, только вызывается).
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any
from zoneinfo import ZoneInfo

from modules.cash_journal.parser import _parse_balance_markers, is_parts_attach_line

KYIV = ZoneInfo("Europe/Kyiv")

_ORDER_RE = re.compile(r"Заказ:\s*(\d+)")
_SUPPLIER_ORDER_RE = re.compile(r"Зак\.\s*пост\.:\s*(\d+)")
_BOX_RE = re.compile(
    r"^\d+,\s*(?:Сегодня|Вчера|\d{1,2}\s+\S+?(?:\s+\d{4})?)\s+(?:\(\d+\s+транз\.\)\s*)?(.+?)\s+[←→]"
)


def _dt(at: str) -> datetime:
    return datetime.fromisoformat(str(at).replace("Z", "+00:00")).astimezone(KYIV)


def local_stamp(at: str) -> str:
    """ISO-время сообщения → «24.12.2026 08:07» (Киев)."""
    return _dt(at).strftime("%d.%m.%Y %H:%M")


def balances_anchor(text: str | None) -> dict[str, float] | None:
    """Сообщение только из «Касса: N» и «Карта: M» (обе суммы) — точка отсчёта (утреннее сообщение Дениса)."""
    cash = card = None
    for raw in str(text or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        wc, wk, rest = _parse_balance_markers(line)
        if rest or (wc is None and wk is None):
            return None
        if wc is not None:
            cash = wc
        if wk is not None:
            card = wk
    if cash is None or card is None:
        return None
    return {"cash": cash, "card": card}


def find_anchor(messages: list[dict[str, Any]], local: dict[str, Any] | None) -> dict[str, Any] | None:
    """Последняя точка отсчёта: сообщение «Касса / Карта» в чате или остатки, отправленные ботом из Jarvis."""
    best = None
    for m in messages:
        b = balances_anchor(m.get("text"))
        if b and (best is None or str(m["at"]) >= str(best["at"])):
            best = {**b, "at": m["at"], "message_id": m.get("message_id"), "source": "chat", "author": m.get("user_name")}
    if local and (best is None or str(local["at"]) > str(best["at"])):
        best = {**local, "source": "bot"}
    return best


def fmt_amount(v: float) -> str:
    return str(int(v)) if float(v) == int(v) else f"{float(v):.2f}"


def journal_text(anchor: dict[str, Any], messages: list[dict[str, Any]]) -> str:
    """Текст как при вставке из Telegram: остатки точки отсчёта, затем сообщения после неё."""
    out = [f"[{local_stamp(anchor['at'])}] Точка отсчёта: Касса: {fmt_amount(anchor['cash'])}", f"Карта: {fmt_amount(anchor['card'])}"]
    for m in messages:
        text = str(m.get("text") or "").strip()
        if text:
            out.append(f"[{local_stamp(m['at'])}] {m.get('user_name') or '?'}: {text}")
    return "\n".join(out)


def after_anchor(messages: list[dict[str, Any]], anchor: dict[str, Any]) -> list[dict[str, Any]]:
    out = []
    for m in messages:
        if str(m["at"]) < str(anchor["at"]):
            continue
        if anchor.get("source") == "chat" and m.get("message_id") == anchor.get("message_id"):
            continue
        if str(m["at"]) == str(anchor["at"]) and balances_anchor(m.get("text")):
            continue
        out.append(m)
    return out


def box_names(transactions: list[dict[str, Any]]) -> list[str]:
    """Названия касс из проводок Gincore («579991, Сегодня Каретный new → Сейф» → «Каретный new»)."""
    names = set()
    for t in transactions:
        m = _BOX_RE.match(str(t.get("movement") or ""))
        if m and not m.group(1).startswith("Заказ"):
            names.add(m.group(1).strip())
    return sorted(names)


GENERIC_CONTRACTORS = {"поставщик", "покупатель", "курьер", "клиент"}


def _norm(s: Any) -> str:
    return re.sub(r"\s+", " ", str(s or "").lower().replace("ё", "е")).strip()


def _text_fits(text: str, t: dict[str, Any]) -> bool:
    """Расход без квитанции: одной суммы мало (по 1000 много) — нужен и текст.

    Старое внесение пишет текст строки в комментарий проводки («-1000 грн Са...»): комментарий — начало строки.
    Комментария нет — фамилия контрагента в тексте строки; контрагент общий («Поставщик») — хватает суммы.
    """
    line = _norm(text)
    note = _norm(re.sub(r"(\.\.\.|…)$", "", str(t.get("note") or "").strip()))
    if note:
        return line.startswith(note)
    contractor = _norm(t.get("contractor"))
    if not contractor or contractor in GENERIC_CONTRACTORS:
        return True
    return any(len(w) > 2 and w in line for w in contractor.split())


def line_spec(line: dict[str, Any], cash_box: str, card_box: str) -> dict[str, Any] | None:
    """Что должно быть в Gincore для строки журнала: направление, касса(ы), сумма, квитанция."""
    if line.get("is_checkpoint") or line.get("is_breakdown_total") or line.get("is_quote"):
        return None
    action = line.get("action")
    text = str(line.get("raw") or line.get("note") or "")
    amount = abs(float(line.get("amount") or 0))
    if not amount:
        return None
    box = {"cash_in": cash_box, "cash_out": cash_box, "card_in": card_box, "card_out": card_box}.get(action)
    if action in ("cash_in", "card_in"):
        return {"dir": "in", "box": box, "amount": amount, "order": str(line.get("order_id") or "") or None, "text": text}
    if action in ("cash_out", "card_out"):
        parts = is_parts_attach_line(line)
        return {"dir": "out", "box": box, "amount": amount, "parts": parts, "text": text,
                "order": (str(line.get("order_id") or "") or None) if parts else None}
    if action == "cash_to_card":
        return {"dir": "move", "src": cash_box, "dst": card_box, "amount": amount}
    if action == "card_to_cash":
        return {"dir": "move", "src": card_box, "dst": cash_box, "amount": amount}
    return None


def _tx_fits(spec: dict[str, Any], t: dict[str, Any], *, need_order: bool) -> bool:
    mv = str(t.get("movement") or "")
    amount = spec["amount"]
    if spec["dir"] == "in":
        if not spec["box"] or f"{spec['box']} ←" not in mv or abs(float(t.get("income") or 0) - amount) > 0.5:
            return False
        tx_order = (_ORDER_RE.search(mv) or [None, None])[1]
        if need_order:
            return bool(spec["order"]) and tx_order == spec["order"]
        if spec["order"]:
            return not (tx_order and tx_order != spec["order"])
        return not tx_order and _text_fits(spec["text"], t)
    if spec["dir"] == "out":
        if not spec["box"] or f"{spec['box']} →" not in mv or abs(float(t.get("expense") or 0) - amount) > 0.5:
            return False
        if spec.get("parts"):
            # запчасть по квитанции — проводка «Оплата заказа поставщику» (комментарий свой, «Выплата за з...»);
            # номер ремонта в заказе поставщику (so_order, читает сервис) — квитанция строки
            return "Оплата заказа поставщику" in mv and bool(spec["order"]) and str(t.get("so_order") or "") == spec["order"]
        return "Оплата заказа поставщику" not in mv and _text_fits(spec["text"], t)
    if spec["dir"] == "move":
        return bool(spec["src"] and spec["dst"]) and f"{spec['src']} → {spec['dst']}" in mv and abs(float(t.get("expense") or t.get("income") or 0) - amount) <= 0.5
    return False


def match_lines(
    lines: list[dict[str, Any]], transactions: list[dict[str, Any]], cash_box: str, card_box: str
) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    """Строки журнала → проводки Gincore (каждая проводка — одной строке).

    Сначала строки с квитанцией (совпадает и номер заказа), потом остальные (касса, направление, сумма).
    → (matched {line_id: проводка}, hints {line_id: подсказка «по квитанции уже есть другая оплата»}).
    """
    specs = {ln["id"]: line_spec(ln, cash_box, card_box) for ln in lines}
    used: set[str] = set()
    matched: dict[str, dict[str, Any]] = {}
    for need_order in (True, False):
        for ln in lines:
            spec = specs[ln["id"]]
            if not spec or ln["id"] in matched or (need_order and not spec.get("order")):
                continue
            for t in transactions:
                tid = str(t.get("id"))
                if tid not in used and _tx_fits(spec, t, need_order=need_order):
                    used.add(tid)
                    matched[ln["id"]] = t
                    break
    hints: dict[str, str] = {}
    for ln in lines:
        spec = specs[ln["id"]]
        if not spec or ln["id"] in matched or not spec.get("order"):
            continue
        if spec.get("parts"):   # запчасть — только оплаты поставщику за этот ремонт (оплаты клиента не подсказка)
            same = [t for t in transactions if str(t.get("so_order") or "") == spec["order"]]
        else:
            same = [t for t in transactions if (_ORDER_RE.search(str(t.get("movement") or "")) or [None, None])[1] == spec["order"]]
        if same:
            hints[ln["id"]] = "; ".join(
                f"№{t.get('id')} {fmt_amount(float(t.get('income') or 0) or float(t.get('expense') or 0))} грн — {t.get('movement')}"
                for t in same[:3]
            )
    return matched, hints


def supplier_order_id(t: dict[str, Any]) -> str | None:
    """Номер заказа поставщику из проводки «… → Оплата заказа поставщику Зак. пост.: 130339»."""
    m = _SUPPLIER_ORDER_RE.search(str(t.get("movement") or ""))
    return m.group(1) if m else None


def parts_candidates(lines: list[dict[str, Any]], transactions: list[dict[str, Any]], cash_box: str) -> list[str]:
    """Заказы поставщику, которые надо открыть: оплата из кассы на сумму какой-нибудь строки запчасти."""
    amounts = [abs(float(ln.get("amount") or 0)) for ln in lines
               if not ln.get("is_checkpoint") and not ln.get("is_breakdown_total") and not ln.get("is_quote")
               and is_parts_attach_line(ln)]
    if not amounts or not cash_box:
        return []
    out: list[str] = []
    for t in transactions:
        mv = str(t.get("movement") or "")
        so = supplier_order_id(t)
        if (so and so not in out and f"{cash_box} →" in mv and "Оплата заказа поставщику" in mv
                and any(abs(float(t.get("expense") or 0) - a) <= 0.5 for a in amounts)):
            out.append(so)
    return out


def line_keys(lines: list[dict[str, Any]]) -> dict[str, str]:
    """Устойчивый ключ строки (текст + сумма + номер повтора) — для «не считать внесённым»."""
    seen: dict[str, int] = {}
    out = {}
    for ln in lines:
        base = f"{ln.get('raw') or ln.get('note') or ''}|{fmt_amount(abs(float(ln.get('amount') or 0)))}"
        seen[base] = seen.get(base, 0) + 1
        out[ln["id"]] = f"{base}|{seen[base]}"
    return out


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
