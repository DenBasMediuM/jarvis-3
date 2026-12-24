"""Зарплаты мастеров: отчёты мастеров с Drive для проверки сумм Али.

Отчёт — лист с квитанциями: «Стоимость работ» и «Дата готовности». Итог периода — строка с суммой
работ и ЗП «10 000 (50%)». Два способа ведения:
- файл на каждый период («62 Отчет Иванов от 09.12.26») — период по датам квитанций или по имени файла;
- один файл, куда дописывают периоды, итог после каждого — период блока по последней дате квитанции.
Квитанции после последнего итога — период «в работе» (итога ещё нет).
"""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta
from typing import Any

from modules.masters_kpi.parse import parse_ready_date
from modules.salary.chat import period_of_date

_PCT_RE = re.compile(r"(-?\d[\d \u00a0]*(?:[.,]\d+)?)\s*(?:грн\.?)?\s*\(\s*(\d{1,2})\s*%\s*\)", re.I)
_NUM_RE = re.compile(r"^-?\d[\d \u00a0]*(?:[.,]\d+)?\s*(?:грн\.?)?$", re.I)


_NAME_DATE_RE = re.compile(r"(?<!\d)(\d{1,2})[.,](\d{1,2})(?:[.,](\d{2,4}))?(?!\d)")


def name_date(name: str, today: date | None = None) -> date | None:
    """Первая дата в имени отчёта: «от 09.12.26», «16,11 - 23,11» (без года — ближайшая не позже сегодня)."""
    today = today or date.today()
    m = _NAME_DATE_RE.search(name or "")
    if not m:
        return None
    d, mo, y = int(m.group(1)), int(m.group(2)), m.group(3)
    try:
        if y:
            yy = int(y) + (2000 if len(y) == 2 else 0)
            return date(yy, mo, d)
        got = date(today.year, mo, d)
        return got if got <= today + timedelta(days=1) else date(today.year - 1, mo, d)
    except ValueError:
        return None


def _num(v: Any) -> float | None:
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    s = str(v).strip()
    if not s or not _NUM_RE.match(s):
        return None
    s = re.sub(r"[ \u00a0]|грн\.?", "", s, flags=re.I).replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def _header_cols(rows: list[list[Any]]) -> tuple[int | None, list[int]]:
    """Колонка «Стоимость работ» и колонки дат по шапке (первые 6 строк): «Дата готовности», затем «дата приема»."""
    work = ready = intake = None
    for row in rows[:6]:
        for i, c in enumerate(row):
            s = str(c or "").casefold().strip()
            if work is None and s in {"стоимость работ", "вартість робіт"}:
                work = i
            if ready is None and "дата готов" in s:
                ready = i
            if intake is None and ("дата прием" in s or "дата приём" in s or "дата прийом" in s):
                intake = i
    return work, [c for c in (ready, intake) if c is not None]


_PAID_RE = re.compile(r"\bзп\s+(?:выдан|видан)", re.I)


def total_of_row(row: list[Any]) -> dict[str, Any] | None:
    """Строка итога: ЗП с процентом «10 000 (50%)» и сумма работ рядом. Мастера иногда меняют их местами."""
    pct_cell = None
    for i, c in enumerate(row):
        if isinstance(c, str):
            m = _PCT_RE.search(c)
            if m:
                pct_cell = (i, _num(m.group(1)), int(m.group(2)))
                break
    if pct_cell is None:
        # процент долей в отдельной ячейке: «0.45 | 10000 | 4500» (первая ячейка пустая)
        if not row or row[0] is None or not str(row[0]).strip():
            nums = [_num(c) for c in row]
            fracs = [x for x in nums if x is not None and 0.2 <= x <= 0.7]
            big = [x for x in nums if x is not None and x >= 1]
            for f in fracs:
                for a in big:
                    for b in big:
                        if a > b and abs(a * f - b) <= max(2.0, b * 0.02):
                            return {"salary": round(b), "work": round(a), "pct": round(f * 100)}
        # «ЗП видана | 5000» без процента — сумма к выплате (последнее число строки)
        if any(isinstance(c, str) and _PAID_RE.search(c) for c in row):
            nums = [x for c in row if (x := _num(c)) is not None and x > 0]
            if nums:
                return {"salary": round(nums[-1]), "work": None, "pct": None}
        return None
    idx, a, pct = pct_cell
    if a is None or pct <= 0:
        return None
    others = [x for j, c in enumerate(row) if j != idx and (x := _num(c)) is not None and x > 0]
    salary, work = a, None
    for b in others:
        if abs(b * pct / 100 - a) <= max(2.0, a * 0.02):
            salary, work = a, b
            break
        if abs(a * pct / 100 - b) <= max(2.0, b * 0.02):
            salary, work = b, a
            break
    else:
        if others:
            work = max(others)
    return {"salary": round(salary), "work": round(work) if work is not None else None, "pct": pct}


def _ticket_like(v: Any) -> bool:
    s = str(v or "").strip()
    return bool(s) and s.casefold() not in {"кв-я", "квитанция", "кв"}


def parse_report(
    rows: list[list[Any]], *, file_name: str = "", today: date | None = None
) -> list[dict[str, Any]]:
    """Лист отчёта → блоки [{period, salary, work, pct, rows_work, tickets, last_date, has_total}]."""
    today = today or date.today()
    work_col, date_cols = _header_cols(rows)
    nd = name_date(file_name, today)
    # даты без года: год из имени файла («от 11.08.25»), дальше по ходу файла — переход через январь
    year = nd.year if nd and nd <= today else today.year
    prev_month: int | None = None
    blocks: list[dict[str, Any]] = []
    cur: dict[str, Any] = {"rows_work": 0.0, "tickets": 0, "dates": [], "section": None}

    def close(total: dict[str, Any] | None) -> None:
        nonlocal cur
        if total is None and cur["tickets"] == 0:
            return
        last = max(cur["dates"]) if cur["dates"] else cur["section"]
        blocks.append(
            {
                "period": period_of_date(last) if last else None,
                "salary": total["salary"] if total else None,
                "work": total["work"] if total else None,
                "pct": total["pct"] if total else None,
                "rows_work": round(cur["rows_work"]),
                "tickets": cur["tickets"],
                "last_date": last.isoformat() if last else None,
                "has_total": total is not None,
            }
        )
        cur = {"rows_work": 0.0, "tickets": 0, "dates": [], "section": None}

    for row in rows:
        row = list(row or [])
        total = total_of_row(row)
        if total is not None:
            close(total)
            continue
        if work_col is None or work_col >= len(row):
            continue
        w = _num(row[work_col])
        if w is None and (row[0] is None or not str(row[0]).strip()):
            # строка-дата начала блока («24.11.2026» во второй колонке, xlsx — дата ячейкой)
            for c in row[:work_col]:
                if isinstance(c, (date, datetime)):
                    cur["section"] = c.date() if isinstance(c, datetime) else c
                    break
            continue
        if w is None or not any(_ticket_like(c) for c in row[:work_col]):
            continue
        if isinstance(row[0], str) and row[0].strip().casefold() in {"кв-я"}:
            continue
        cur["rows_work"] += w
        cur["tickets"] += 1
        for col in date_cols:
            if col >= len(row):
                continue
            d = parse_ready_date(row[col], fallback_year=2000)  # 2000 — признак «года в ячейке нет»
            if d is None:
                continue
            if d.year == 2000:
                if prev_month is not None and d.month < prev_month - 6:
                    year += 1
                try:
                    d = d.replace(year=year)
                except ValueError:
                    break
            else:
                year = d.year
            prev_month = d.month
            if d > today + timedelta(days=1):
                d = d.replace(year=d.year - 1) if d.month != 2 or d.day != 29 else d
            if abs((today - d).days) < 800:
                cur["dates"].append(d)
            break
    close(None)
    # дат готовности в файле нет совсем (файл на один период) — период по дате в имени файла
    if nd and blocks and not any(b["last_date"] for b in blocks):
        for b in blocks:
            b["period"] = period_of_date(nd)
    return blocks


def periods_from_reports(blocks_by_file: list[tuple[dict[str, Any], list[dict[str, Any]]]]) -> dict[str, dict[str, Any]]:
    """Все файлы мастера → {period: блок} (по периоду — блок из самого свежего файла; с итогом важнее, чем без)."""
    out: dict[str, dict[str, Any]] = {}
    ordered = sorted(blocks_by_file, key=lambda fb: str(fb[0].get("modifiedTime") or ""))
    for f, blocks in ordered:
        for b in blocks:
            p = b.get("period")
            if not p:
                continue
            prev = out.get(p)
            if prev is not None and prev.get("has_total") and not b.get("has_total"):
                continue
            out[p] = {**b, "file": f.get("name"), "file_id": f.get("id")}
    return out


def _sal_text(rep: dict[str, Any]) -> str:
    return f"{rep.get('salary')}" + (f" ({rep['pct']}%)" if rep.get("pct") else "")


def check_amount(ali: int | None, rep: dict[str, Any] | None) -> dict[str, Any]:
    """Сумма Али против отчёта мастера → {status, note}.

    status: ok | diff | no_total (квитанции есть, итога нет) | no_report | no_ali (в отчёте есть, у Али нет).
    """
    if rep is None:
        return {"status": "no_report", "note": "в отчёте мастера периода нет"}
    if not rep.get("has_total"):
        return {
            "status": "no_total",
            "note": f"в отчёте {rep.get('tickets')} кв. на {rep.get('rows_work')} грн, итога нет",
        }
    sal = rep.get("salary")
    if ali is None:
        return {"status": "no_ali", "note": f"в отчёте {sal} ({rep.get('pct')}%), у Али суммы нет"}
    if sal is not None and abs(int(ali) - int(sal)) <= 1:
        note = _sal_text(rep)
        if rep.get("work") and abs(rep["work"] - rep.get("rows_work", 0)) > 1:
            note += f"; сумма строк {rep.get('rows_work')} ≠ итогу работ {rep.get('work')}"
        return {"status": "ok", "note": note}
    return {"status": "diff", "note": f"в отчёте {sal} ({rep.get('pct')}%), у Али {ali}"}
