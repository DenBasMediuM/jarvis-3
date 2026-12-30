"""Зарплаты мастеров: разбор отчётов Али из Telegram-группы.

Сообщение-отчёт: заголовок «ЗВІТ 09-15» и строки «Фамилия сумма» / «Фамилия немає звіту».
Досылка или исправление — ответ на отчёт (или на другую досылку): период берётся из своего заголовка
или строки «16-23», иначе — из сообщения, на которое ответили (у бота — reply_text, у импорта — цитата).
По каждой паре (мастер, период) действует последняя названная сумма.
"""

from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

KYIV = ZoneInfo("Europe/Kyiv")
PERIOD_STARTS = (1, 9, 16, 24)

_HEADER_RE = re.compile(r"(?:зв[іиi]т|отч[её]т)\s*(?:за\s*)?(\d{1,2})\s*[-–—]\s*(\d{1,2})", re.I)
_BARE_PERIOD_RE = re.compile(r"^\s*(\d{1,2})\s*[-–—]\s*(\d{1,2})\s*$")
_NAME = r"[A-Za-zА-Яа-яЁёІіЇїЄєҐґ'’ʼ`\-]{2,}"
_LINE_RE = re.compile(
    rf"^\s*(?P<name>{_NAME}(?:\s+{_NAME})?)\s*[:\-–—]?\s*(?P<amount>-?\d[\d \u00a0]*)(?:[.,]\d+)?\s*(?:грн|гр|uah|₴)?\.?\s*$",
    re.I,
)
_NO_REPORT_RE = re.compile(
    rf"^\s*(?P<name>{_NAME}(?:\s+{_NAME})?)\s*[:\-–—]?\s*(?:немає|нема|нет|ні)\s+(?:зв[іи]ту|зв[іи]та|отч[её]та)\b",
    re.I,
)
# слова, которые похожи на фамилию в строке «… 30%» или «Звіт 01-08», но мастером не являются
_NOT_NAMES = {"звіт", "звит", "отчет", "отчёт", "итого", "разом", "всього", "всего", "аванс", "ставка"}

_TRANS = str.maketrans({"ё": "е", "і": "и", "ї": "и", "є": "е", "ґ": "г", "ь": "", "ъ": "", "'": "", "’": "", "ʼ": "", "`": ""})


def norm_name(s: Any) -> str:
    """Фамилия для сравнения: регистр, украинские буквы и мягкий знак не важны (Кравчинський = Кравчинский)."""
    t = str(s or "").casefold().translate(_TRANS)
    t = re.sub(r"[^a-zа-я\s-]", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def master_keys(m: dict[str, Any]) -> set[str]:
    name = norm_name(m.get("name"))
    keys = {name} if name else set()
    if name:
        keys.add(name.split()[0])
    for a in m.get("aliases") or []:
        a = norm_name(a)
        if a:
            keys.add(a)
    return keys


def match_master(name: str, masters: list[dict[str, Any]]) -> str | None:
    """Имя из строки Али → id мастера (полное имя, потом первое слово — фамилия)."""
    n = norm_name(name)
    if not n:
        return None
    tries = [n, n.split()[0]]
    for t in tries:
        hits = [m["id"] for m in masters if t in master_keys(m)]
        if len(hits) == 1:
            return hits[0]
    return None


# ---------- периоды ----------


def period_start_day(day: int) -> int:
    return max(s for s in PERIOD_STARTS if s <= max(1, day))


def period_key(year: int, month: int, start_day: int) -> str:
    return f"{year:04d}-{month:02d}-{period_start_day(start_day):02d}"


def period_end(key: str) -> date:
    d = date.fromisoformat(key)
    starts = list(PERIOD_STARTS)
    i = starts.index(d.day)
    if i + 1 < len(starts):
        return date(d.year, d.month, starts[i + 1] - 1)
    nxt = date(d.year + (d.month == 12), d.month % 12 + 1, 1)
    return nxt - timedelta(days=1)


def period_of_date(d: date) -> str:
    return period_key(d.year, d.month, d.day)


def next_period(key: str) -> str:
    return period_of_date(period_end(key) + timedelta(days=1))


def prev_period(key: str) -> str:
    return period_of_date(date.fromisoformat(key) - timedelta(days=1))


def is_period_key(key: Any) -> bool:
    try:
        return date.fromisoformat(str(key)).day in PERIOD_STARTS
    except ValueError:
        return False


def period_label(key: str) -> str:
    d = date.fromisoformat(key)
    return f"{d.day:02d}-{period_end(key).day:02d}.{d.month:02d}"


def resolve_period(start: int, end: int, posted: date) -> str | None:
    """«09-15», написанное posted → ключ периода: месяц сообщения, если конец периода уже наступил, иначе прошлый."""
    if not (1 <= start <= 31 and 1 <= end <= 31) or end < start:
        return None
    y, m = posted.year, posted.month
    if end > posted.day:
        y, m = (y - 1, 12) if m == 1 else (y, m - 1)
    return period_key(y, m, start)


def local_date(at_iso: str) -> date:
    dt = datetime.fromisoformat(str(at_iso).replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(KYIV).date()


def header_period(text: str, posted: date) -> str | None:
    """Период из заголовка «ЗВІТ 09-15» или отдельной строки «16-23»."""
    m = _HEADER_RE.search(text or "")
    if not m:
        for line in (text or "").splitlines():
            m = _BARE_PERIOD_RE.match(line)
            if m:
                break
    if not m:
        return None
    return resolve_period(int(m.group(1)), int(m.group(2)), posted)


def parse_lines(text: str) -> list[dict[str, Any]]:
    """Строки «Фамилия сумма» и «Фамилия немає звіту» (без заголовков и пояснений)."""
    out: list[dict[str, Any]] = []
    for raw in (text or "").splitlines():
        line = raw.strip()
        if not line or _HEADER_RE.search(line) or _BARE_PERIOD_RE.match(line):
            continue
        m = _NO_REPORT_RE.match(line)
        if m:
            if norm_name(m.group("name")).split()[0] not in _NOT_NAMES:
                out.append({"name": m.group("name").strip(), "amount": None, "line": line})
            continue
        m = _LINE_RE.match(line)
        if m and norm_name(m.group("name")).split()[0] not in _NOT_NAMES:
            amount = int(re.sub(r"[ \u00a0]", "", m.group("amount")))
            out.append({"name": m.group("name").strip(), "amount": amount, "line": line})
    return out


# ---------- отчёты из сообщений ----------


def period_options(posted: date, header: str | None) -> list[str]:
    """Периоды на выбор для сообщения-отчёта: текущий на дату сообщения и три прошлых (+ из заголовка и следующий за ним)."""
    opts = [period_of_date(posted)]
    for _ in range(3):
        opts.append(prev_period(opts[-1]))
    if header:
        opts += [header, next_period(header)]
    return sorted(set(opts), reverse=True)


def extract_entries(
    messages: list[dict[str, Any]], masters: list[dict[str, Any]], overrides: dict[str, str] | None = None
) -> dict[str, Any]:
    """Сообщения чата → строки отчётов.

    messages: {key, at (ISO UTC), text, reply_to (key) | None, reply_text | None}.
    overrides: {key сообщения: период}, выбранный вручную (заголовок Али ошибочен) — ответы на него идут туда же.
    → {entries: [{master_id, period, amount|None, key, at, line}], unknown: [...], unresolved: [...],
       reports: [{key, at, text, header, period, forced, reply, options}] — сообщения с заголовком или выбранным периодом}
    Сообщение учитывается, если в нём есть заголовок периода или оно ответ на учтённое сообщение
    (или на текст с заголовком). Прочие сообщения (обсуждения, «Иванов за месяц уже взял…») — пропускаются.
    """
    overrides = overrides or {}
    msgs = sorted(messages, key=lambda m: (str(m.get("at") or ""), str(m.get("key"))))
    period_by_key: dict[str, str] = {}
    entries: list[dict[str, Any]] = []
    unknown: list[dict[str, Any]] = []
    unresolved: list[dict[str, Any]] = []
    reports: list[dict[str, Any]] = []
    for msg in msgs:
        text = str(msg.get("text") or "")
        posted = local_date(msg["at"])
        own = header_period(text, posted)
        forced = overrides.get(str(msg["key"]))
        period = forced or own
        is_reply = bool(msg.get("reply_to") or msg.get("reply_text"))
        if period:
            reports.append(
                {
                    "key": str(msg["key"]),
                    "at": msg["at"],
                    "text": text[:300],
                    "header": own,
                    "period": period,
                    "forced": bool(forced),
                    "reply": is_reply,
                    "options": period_options(posted, own),
                }
            )
        if period is None and is_reply:
            parent = msg.get("reply_to")
            if parent and str(parent) in period_by_key:
                period = period_by_key[str(parent)]
            elif msg.get("reply_text"):
                period = header_period(str(msg["reply_text"]), posted)
        lines = parse_lines(text)
        if period is None:
            if is_reply and lines:
                # ответ с суммами, но период не определить (ответ на сообщение без заголовка, которого у нас нет)
                unresolved.append({"key": msg["key"], "at": msg["at"], "text": text[:200]})
            continue
        period_by_key[str(msg["key"])] = period
        for ln in lines:
            mid = match_master(ln["name"], masters)
            if mid is None:
                unknown.append({"name": ln["name"], "line": ln["line"], "key": msg["key"], "at": msg["at"]})
                continue
            entries.append(
                {
                    "master_id": mid,
                    "period": period,
                    "amount": ln["amount"],
                    "key": msg["key"],
                    "at": msg["at"],
                    "line": ln["line"],
                }
            )
    return {"entries": entries, "unknown": unknown, "unresolved": unresolved, "reports": reports}


def repeated_reports(parsed: dict[str, Any], since: str | None = None) -> list[dict[str, Any]]:
    """Новые отчёты с заголовком периода, по которому отчёт уже был (вероятно, Аля ошиблась в заголовке).

    Ответы на сообщения (досылки, исправления) и сообщения с выбранным вручную периодом не проверяются.
    since: проверяем только сообщения позже (последний зафиксированный пересчёт).
    → [{key, at, period, first_at, masters, suggest}]
    """
    first: dict[str, dict[str, Any]] = {}
    out: list[dict[str, Any]] = []
    for r in parsed.get("reports") or []:
        header = r.get("header")
        if not header or r.get("forced") or r.get("reply") or header not in first:
            first.setdefault(r["period"], r)
            continue
        if since and str(r["at"]) <= since:
            continue
        masters = {e["master_id"] for e in parsed.get("entries") or [] if e["key"] == r["key"] and e.get("amount") is not None}
        if not masters:
            continue
        latest = max((p for p in first if p <= period_of_date(local_date(r["at"]))), default=header)
        out.append(
            {
                "key": r["key"],
                "at": r["at"],
                "period": header,
                "first_at": first[header]["at"],
                "masters": len(masters),
                "suggest": next_period(latest),
            }
        )
    return out


def repeated_text(x: dict[str, Any]) -> str:
    day = lambda iso: local_date(iso).strftime("%d.%m")  # noqa: E731
    label = period_label(x["period"])
    return (
        f"Отчёт Али от {day(x['at'])} озаглавлен «ЗВІТ {label[:5]}», но отчёт за {label} уже был {day(x['first_at'])}: "
        f"суммы за этот период заменены у {x['masters']} мастеров. Возможно, это отчёт за {period_label(x['suggest'])} — "
        "выберите период в блоке «Отчёты Али»"
    )


def latest_amounts(entries: list[dict[str, Any]], until: str | None = None) -> dict[str, dict[str, int]]:
    """{master_id: {period: сумма}} — последняя названная сумма (сообщения до until включительно)."""
    out: dict[str, dict[str, int]] = {}
    for e in sorted(entries, key=lambda e: (str(e["at"]), str(e["key"]))):
        if e.get("amount") is None:
            continue
        if until and str(e["at"]) > until:
            continue
        out.setdefault(e["master_id"], {})[e["period"]] = int(e["amount"])
    return out


# ---------- импорт истории (текст, скопированный из Telegram) ----------

_IMPORT_HEAD_RE = re.compile(
    r"^\[(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})(?::\d{2})?\]\s+(.+?)(?:\s+в ответ\s+(.+?))?:\s?(.*)$"
)


def _collapse(s: str) -> str:
    return re.sub(r"\s+", " ", s or "").strip()


def parse_import_text(raw: str) -> list[dict[str, Any]]:
    """Текст вида «[18.12.2026 18:53] Аля в ответ Аля:\\n> цитата\\nтекст» → сообщения с key imp1, imp2…

    Ответ связывается с более ранним сообщением, в тексте которого есть цитата (Telegram копирует
    начало сообщения или выделенный фрагмент; «...» в конце отбрасывается). Если такого нет —
    цитата остаётся в reply_text, и период берётся из неё.
    """
    items: list[dict[str, Any]] = []
    cur: dict[str, Any] | None = None
    for line in (raw or "").replace("\r\n", "\n").split("\n"):
        m = _IMPORT_HEAD_RE.match(line)
        if m:
            d, mo, y, hh, mi, author, reply_author, rest = m.groups()
            local = datetime(int(y), int(mo), int(d), int(hh), int(mi), tzinfo=KYIV)
            cur = {
                "at": local.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                "user_name": author.strip(),
                "reply_author": reply_author.strip() if reply_author else None,
                "quote": [],
                "body": [rest] if rest else [],
            }
            items.append(cur)
            continue
        if cur is None:
            continue
        if line.startswith(">") and not cur["body"]:
            cur["quote"].append(line[1:].strip())
        else:
            cur["body"].append(line)
    out: list[dict[str, Any]] = []
    for i, it in enumerate(items, 1):
        text = "\n".join(it["body"]).strip()
        quote = " ".join(it["quote"]).strip()
        msg = {"key": f"imp{i}", "at": it["at"], "user_name": it["user_name"], "text": text, "reply_to": None, "reply_text": None}
        if it["reply_author"] is not None:
            q = _collapse(re.sub(r"(?:\.\.\.|…)\s*$", "", quote))
            parent = None
            if q:
                for prev in reversed(out):
                    if prev["user_name"] == it["reply_author"] and q in _collapse(prev["text"]):
                        parent = prev
                        break
            if parent is not None:
                msg["reply_to"] = parent["key"]
            else:
                msg["reply_text"] = quote or " "
        out.append(msg)
    return out
