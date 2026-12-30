"""Сервис «Зарплаты мастеров» (Финансы).

Данные — только в локальной базе Jarvis (settings), в репозиторий и на витрину не уходят:
- salary_config — группа Telegram, статья зарплат Gincore, мастера (схема, ставка, контрагент, папка Drive),
  period_overrides — период, выбранный вручную для сообщения Али с ошибочным заголовком;
- salary_recounts — зафиксированные пересчёты (первый — стартовая точка из таблицы Дениса);
- salary_import — история чата до подключения бота (вставленный текст);
- salary_draft — последний расчёт по кнопке «Пересчитать» (не зафиксирован).
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Any, Awaitable, Callable

from modules.masters_kpi.config import ROOT_FOLDER_ID
from modules.masters_kpi.drive import MIME_XLSX, MastersDriveClient, SHEETS_API
from modules.salary.chat import (
    extract_entries,
    is_period_key,
    latest_amounts,
    local_date,
    norm_name,
    parse_import_text,
    period_end,
    period_label,
    period_of_date,
    repeated_reports,
    repeated_text,
)
from modules.salary.ledger import compute_recount, not_master, split_payouts, stavka_rows, stavka_text, table_text
from modules.salary.reports import check_amount, name_date, parse_report, periods_from_reports

log = logging.getLogger(__name__)

CONFIG_KEY = "salary_config"
RECOUNTS_KEY = "salary_recounts"
IMPORT_KEY = "salary_import"
DRAFT_KEY = "salary_draft"
SYNC_KEY = "salary_sync"

DEFAULT_CATEGORY_ID = "29"  # статья «Зарплата» в кассе Gincore
CHECK_DAYS = 45             # отчёты мастеров: периоды и файлы за последние N дней
MAX_FILES_PER_MASTER = 6
READ_PAUSE_S = 1.1          # пауза между чтениями файлов (лимит Sheets 60 в минуту)
MESSAGES_SINCE = "2026-01-01T00:00:00Z"
REPORTS_SHOWN = 12          # блок «Отчёты Али»: последние сообщения-отчёты с выбором периода

RECOUNT_FIELDS = (
    "id", "kind", "at", "committed_at", "tx_from", "rows", "stavka", "unmatched", "unknown", "unresolved", "warnings",
    "sent_at", "auto",
)
OK_CHECKS = ("ok", "no_folder")  # нет папки с отчётами — сверять не с чем, это не ошибка расчёта
MASTER_FIELDS = ("name", "aliases", "contractor", "scheme", "rate", "rate_from", "opening", "drive_folder", "active")


def new_periods(prev: dict[str, Any], entries: list[dict[str, Any]], masters: list[dict[str, Any]]) -> list[str]:
    """Периоды из отчётов Али, которых нет в прошлом пересчёте ни у одного мастера «по отчётам»."""
    reports = {m["id"] for m in masters if m.get("scheme") != "stavka" and m.get("active", True)}
    known = {p for v in (prev.get("counted") or {}).values() for p in v}
    return sorted({e["period"] for e in entries if e["master_id"] in reports and e.get("amount") is not None} - known)


def draft_problems(draft: dict[str, Any], periods: list[str]) -> list[str]:
    """Что мешает зафиксировать расчёт без проверки человеком (пусто — расчёт чистый)."""
    out: list[str] = []
    if draft.get("unknown"):
        out.append("не узнал мастера: " + ", ".join(sorted({f"«{x['name']}»" for x in draft["unknown"]})))
    if draft.get("unresolved"):
        out.append(f"ответов без периода: {len(draft['unresolved'])}")
    if draft.get("unmatched"):
        out.append("выплаты без мастера: " + ", ".join(sorted({x.get("contractor") or "без контрагента" for x in draft["unmatched"]})))
    out += [repeated_text(x) for x in draft.get("repeated") or []]
    out += list(draft.get("warnings") or [])
    for r in draft.get("rows") or []:
        check = set(periods) | {x["period"] for x in r.get("added_items") or []}
        for c in r.get("checks") or []:
            if c.get("period") in check and c.get("status") not in OK_CHECKS:
                out.append(f"{r['name']} {c.get('label')}: {c.get('note')}")
    return out


def month_ranges(date_from: str, date_to: str) -> list[tuple[str, str]]:
    """Делит [date_from, date_to] (YYYY-MM-DD) на календарные месяцы."""
    start = date.fromisoformat(date_from)
    end = date.fromisoformat(date_to)
    out: list[tuple[str, str]] = []
    while start <= end:
        nxt = date(start.year + (start.month == 12), start.month % 12 + 1, 1)
        out.append((start.isoformat(), min(end, nxt - timedelta(days=1)).isoformat()))
        start = nxt
    return out


class SalaryDriveClient(MastersDriveClient):
    """Чтение отчёта с видимыми значениями (даты «9.12» и суммы «10 000 (50%)» — как в таблице)."""

    async def read_sheet_formatted(self, spreadsheet_id: str) -> list[list[Any]]:
        # один запрос на файл (диапазон без имени листа — первый лист): лимит Sheets — 60 чтений в минуту
        data = await self._request(
            "GET",
            f"{SHEETS_API}/{spreadsheet_id}/values/A:Z",
            params={"valueRenderOption": "FORMATTED_VALUE"},
        )
        values = data.get("values") or []
        return values if isinstance(values, list) else []


def neighbor_periods(p: str) -> list[str]:
    start = date.fromisoformat(p)
    return [period_of_date(period_end(p) + timedelta(days=1)), period_of_date(start - timedelta(days=1))]


def pick_report_files(files: list[dict[str, Any]], since: date) -> list[dict[str, Any]]:
    """Файлы для проверки. Файл на период — по дате в имени (старые отчёты тоже «изменяются», когда их открывают);
    иначе (один файл на всё время) — изменённые за окно."""
    dated = []
    for f in files:
        d = name_date(str(f.get("name") or ""))
        if d and d >= since - timedelta(days=10) and d <= date.today() + timedelta(days=1):
            dated.append((d, f))
    if dated:
        dated.sort(key=lambda x: x[0], reverse=True)
        return [f for _, f in dated[:MAX_FILES_PER_MASTER]]
    fresh = [f for f in files if str(f.get("modifiedTime") or "")[:10] >= since.isoformat()]
    fresh.sort(key=lambda f: str(f.get("modifiedTime") or ""), reverse=True)
    return fresh[:MAX_FILES_PER_MASTER]


def _now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def clean_master(raw: dict[str, Any], existing: dict[str, Any] | None = None) -> dict[str, Any]:
    m = dict(existing or {})
    m.setdefault("id", raw.get("id") or uuid.uuid4().hex[:8])
    for k in MASTER_FIELDS:
        if k in raw:
            m[k] = raw[k]
    name = str(m.get("name") or "").strip()
    if not name:
        raise ValueError("Укажите имя мастера")
    m["name"] = name
    aliases = m.get("aliases") or []
    if isinstance(aliases, str):
        aliases = [a.strip() for a in aliases.split(",")]
    m["aliases"] = [a for a in (str(x).strip() for x in aliases) if a]
    m["contractor"] = str(m.get("contractor") or "").strip()
    m["scheme"] = "stavka" if m.get("scheme") == "stavka" else "reports"
    m["rate"] = float(m.get("rate") or 0)
    m["rate_from"] = str(m.get("rate_from") or "")[:7]
    m["opening"] = float(m.get("opening") or 0)
    m["drive_folder"] = str(m.get("drive_folder") or "").strip()
    m["active"] = bool(m.get("active", True))
    return m


class SalaryService:
    def __init__(
        self,
        db: Any,
        *,
        gincore_client_factory: Callable[[], Awaitable[Any]],
        feedback_client_factory: Callable[[], Any],
        drive_settings_factory: Callable[[], Awaitable[dict[str, Any]]],
        send_message: Callable[..., Awaitable[Any]] | None = None,
        drive_client_factory: Callable[[str], Any] | None = None,
    ) -> None:
        self.db = db
        self._gincore_factory = gincore_client_factory
        self._feedback_factory = feedback_client_factory
        self._drive_settings = drive_settings_factory
        self._send = send_message
        self._drive_client = drive_client_factory or SalaryDriveClient
        self._task: asyncio.Task | None = None
        self._lock = asyncio.Lock()

    # ---------- настройки ----------
    async def get_config(self) -> dict[str, Any]:
        cfg = await self.db.get_setting(CONFIG_KEY, None) or {}
        cfg.setdefault("chat_id", None)
        cfg.setdefault("category_id", DEFAULT_CATEGORY_ID)
        cfg.setdefault("masters", [])
        cfg.setdefault("not_masters", [])
        cfg.setdefault("period_overrides", {})
        return cfg

    @staticmethod
    def _extract(msgs: list[dict[str, Any]], cfg: dict[str, Any]) -> dict[str, Any]:
        return extract_entries(msgs, cfg["masters"], cfg.get("period_overrides") or {})

    async def set_period(self, key: str, period: str | None) -> dict[str, Any]:
        """Период для сообщения Али вручную (None — как в заголовке) и пересчёт."""
        key = str(key or "").strip()
        if not key:
            raise ValueError("Не указано сообщение")
        if period and not is_period_key(period):
            raise ValueError(f"Неверный период: {period}")
        cfg = await self.get_config()
        overrides = dict(cfg.get("period_overrides") or {})
        if period:
            overrides[key] = period
        else:
            overrides.pop(key, None)
        cfg["period_overrides"] = overrides
        await self.db.set_setting(CONFIG_KEY, cfg)
        if not await self.list_recounts():
            return {"ok": True, "started": False}
        return await self.recount()

    async def save_settings(
        self, chat_id: Any = None, category_id: Any = None, not_masters: list[str] | str | None = None
    ) -> dict[str, Any]:
        cfg = await self.get_config()
        if not_masters is not None:
            items = not_masters.split(",") if isinstance(not_masters, str) else not_masters
            cfg["not_masters"] = [str(x).strip() for x in items if str(x).strip()]
        if chat_id is not None:
            cfg["chat_id"] = int(chat_id) if str(chat_id).strip() else None
        if category_id is not None:
            cfg["category_id"] = str(category_id).strip() or DEFAULT_CATEGORY_ID
        await self.db.set_setting(CONFIG_KEY, cfg)
        return cfg

    async def save_master(self, raw: dict[str, Any]) -> dict[str, Any]:
        cfg = await self.get_config()
        masters = list(cfg["masters"])
        idx = next((i for i, m in enumerate(masters) if m["id"] == raw.get("id")), None)
        m = clean_master(raw, masters[idx] if idx is not None else None)
        if idx is None:
            masters.append(m)
        else:
            masters[idx] = m
        cfg["masters"] = masters
        await self.db.set_setting(CONFIG_KEY, cfg)
        return m

    async def delete_master(self, master_id: str) -> None:
        cfg = await self.get_config()
        cfg["masters"] = [m for m in cfg["masters"] if m["id"] != master_id]
        await self.db.set_setting(CONFIG_KEY, cfg)

    # ---------- история чата до бота ----------
    async def import_chat(self, raw: str) -> dict[str, Any]:
        msgs = parse_import_text(raw)
        if not msgs:
            raise ValueError("Не нашёл сообщений: нужен текст вида «[18.12.2026 18:53] Аля: ЗВІТ 09-15 …»")
        await self.db.set_setting(IMPORT_KEY, msgs)
        cfg = await self.get_config()
        parsed = self._extract(msgs, cfg)
        return {
            "messages": len(msgs),
            "entries": len(parsed["entries"]),
            "unknown": parsed["unknown"],
            "from": msgs[0]["at"],
            "to": msgs[-1]["at"],
        }

    async def _messages(self, warnings: list[str]) -> list[dict[str, Any]]:
        imported = list(await self.db.get_setting(IMPORT_KEY, None) or [])
        cfg = await self.get_config()
        bot: list[dict[str, Any]] = []
        if cfg.get("chat_id"):
            fb = self._feedback_factory()
            if getattr(fb, "configured", False):
                try:
                    data = await fb.get_tg_messages(int(cfg["chat_id"]), MESSAGES_SINCE)
                    if data.get("truncated"):
                        warnings.append("из облака пришли не все сообщения чата (лимит)")
                    for m in data.get("messages") or []:
                        bot.append(
                            {
                                "key": f"tg{m['message_id']}",
                                "at": m["at"],
                                "user_name": m.get("user_name"),
                                "text": m.get("text") or "",
                                "reply_to": f"tg{m['reply_to']}" if m.get("reply_to") else None,
                                "reply_text": m.get("reply_text"),
                                "edited_at": m.get("edited_at"),
                            }
                        )
                except Exception as exc:  # noqa: BLE001
                    warnings.append(f"сообщения чата из облака: {exc}")
            else:
                warnings.append("облако не настроено — сообщения бота не прочитаны")
        else:
            warnings.append("не задана группа Telegram — только импортированная история")
        # импорт — только то, что раньше первого сообщения бота (бот видит чат с момента подключения)
        if bot:
            first = min(m["at"] for m in bot)
            imported = [m for m in imported if m["at"] < first]
        return imported + bot

    # ---------- пересчёты ----------
    async def list_recounts(self) -> list[dict[str, Any]]:
        return list(await self.db.get_setting(RECOUNTS_KEY, None) or [])

    async def create_baseline(self, at_local: str, tx_from: str, totals: dict[str, Any]) -> dict[str, Any]:
        """Стартовая точка: итоги из последней таблицы Дениса; всё, что Аля написала до неё, — уже учтено."""
        from zoneinfo import ZoneInfo

        dt = datetime.fromisoformat(at_local)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=ZoneInfo("Europe/Kyiv"))
        at = dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        date.fromisoformat(tx_from)
        cfg = await self.get_config()
        warnings: list[str] = []
        msgs = await self._messages(warnings)
        parsed = self._extract(msgs, cfg)
        known = {m["id"] for m in cfg["masters"]}
        clean_totals = {k: float(v or 0) for k, v in (totals or {}).items() if k in known}
        rec = {
            "id": uuid.uuid4().hex[:8],
            "kind": "start",
            "at": at,
            "committed_at": _now_iso(),
            "tx_from": tx_from,
            "tx_ids": [],
            "counted": latest_amounts(parsed["entries"], until=at),
            "totals": clean_totals,
            "rows": [
                {"master_id": m["id"], "name": m["name"], "was": None, "added": None, "paid": None, "total": clean_totals.get(m["id"], 0.0)}
                for m in cfg["masters"]
                if m["id"] in clean_totals
            ],
        }
        await self.db.set_setting(RECOUNTS_KEY, [rec])
        await self.db.set_setting(DRAFT_KEY, None)
        return rec

    async def delete_last_recount(self) -> dict[str, Any]:
        recs = await self.list_recounts()
        if not recs:
            raise ValueError("Пересчётов нет")
        removed = recs.pop()
        await self.db.set_setting(RECOUNTS_KEY, recs)
        await self.db.set_setting(DRAFT_KEY, None)
        return removed

    async def commit_draft(self) -> dict[str, Any]:
        draft = await self.db.get_setting(DRAFT_KEY, None)
        recs = await self.list_recounts()
        if not draft:
            raise ValueError("Сначала нажмите «Пересчитать»")
        if not recs or draft.get("based_on") != recs[-1]["id"]:
            raise ValueError("Расчёт устарел (пересчёты изменились) — пересчитайте заново")
        rec = {
            "id": uuid.uuid4().hex[:8],
            "kind": "recount",
            "at": draft["at"],
            "committed_at": _now_iso(),
            "tx_from": draft["next_tx_from"],
            "tx_ids": draft["next_tx_ids"],
            "counted": draft["counted"],
            "totals": {r["master_id"]: r["total"] for r in draft["rows"]},
            "rows": draft["rows"],
            "stavka": draft.get("stavka") or [],
            "unmatched": draft.get("unmatched") or [],
            "unknown": draft.get("unknown") or [],
            "unresolved": draft.get("unresolved") or [],
            "warnings": draft.get("warnings") or [],
        }
        recs.append(rec)
        await self.db.set_setting(RECOUNTS_KEY, recs)
        await self.db.set_setting(DRAFT_KEY, None)
        return rec

    async def send_to_chat(self) -> dict[str, Any]:
        recs = await self.list_recounts()
        cfg = await self.get_config()
        if not recs or recs[-1].get("kind") != "recount":
            raise ValueError("Нет зафиксированного пересчёта")
        if not cfg.get("chat_id"):
            raise ValueError("Не задана группа Telegram")
        if self._send is None:
            raise ValueError("Отправка в Telegram не настроена")
        import html

        rec = recs[-1]
        when = datetime.fromisoformat(rec["at"].replace("Z", "+00:00")).astimezone().strftime("%d.%m.%Y")
        text = f"<b>{when}</b>\n<pre>{html.escape(table_text(rec))}</pre>"
        if rec.get("stavka"):
            month = int(rec["at"][5:7])
            text += f"\n<b>Индивидуальные условия</b>\n<pre>{html.escape(stavka_text(rec['stavka'], month))}</pre>"
        await self._send(text, chat_id=str(cfg["chat_id"]), parse_mode="HTML")
        rec["sent_at"] = _now_iso()
        await self.db.set_setting(RECOUNTS_KEY, recs)
        return {"sent": True}

    # ---------- состояние ----------
    async def get_sync_state(self) -> dict[str, Any]:
        st = await self.db.get_setting(SYNC_KEY, None) or {}
        return {k: st.get(k) for k in ("status", "message", "started_at", "finished_at")} | {
            "status": st.get("status") or "idle"
        }

    async def _set_sync(self, **fields: Any) -> None:
        st = await self.db.get_setting(SYNC_KEY, None) or {}
        st.update(fields)
        await self.db.set_setting(SYNC_KEY, st)

    async def get_state(self) -> dict[str, Any]:
        recs = await self.list_recounts()
        imported = await self.db.get_setting(IMPORT_KEY, None) or []
        cfg = await self.get_config()
        shown = []
        for r in recs:
            item = {k: r.get(k) for k in RECOUNT_FIELDS}
            # «Не мастера» могли добавить после фиксации — их выплаты тоже не показываем
            item["unmatched"] = [x for x in r.get("unmatched") or [] if not not_master(x.get("contractor"), cfg["not_masters"])]
            shown.append(item)
        draft = await self.db.get_setting(DRAFT_KEY, None)
        if draft:
            draft = {**draft, "unmatched": [x for x in draft.get("unmatched") or [] if not not_master(x.get("contractor"), cfg["not_masters"])]}
        return {
            "ok": True,
            "config": cfg,
            "recounts": shown,
            "draft": draft,
            "import": {"messages": len(imported), "from": imported[0]["at"] if imported else None, "to": imported[-1]["at"] if imported else None},
            "sync": await self.get_sync_state(),
        }

    # ---------- расчёт ----------
    async def recount(self) -> dict[str, Any]:
        async with self._lock:
            if self._task and not self._task.done():
                return {"ok": True, "started": False, "sync": await self.get_sync_state()}
            if not await self.list_recounts():
                raise ValueError("Сначала задайте стартовую точку (итоги последней таблицы)")
            await self._set_sync(status="running", message="Старт…", started_at=_now_iso(), finished_at=None)
            self._task = asyncio.create_task(self._run())
            return {"ok": True, "started": True, "sync": await self.get_sync_state()}

    async def auto(self) -> dict[str, Any]:
        """Утренний автопересчёт (scripts/rebuild.py): новый отчёт Али → пересчёт; чистый — фиксация и выкладка."""
        async with self._lock:
            if self._task and not self._task.done():
                return {"ok": True, "started": False, "sync": await self.get_sync_state()}
            await self._set_sync(status="running", message="Автопересчёт: старт…", started_at=_now_iso(), finished_at=None)
            self._task = asyncio.create_task(self._run_auto())
            return {"ok": True, "started": True, "sync": await self.get_sync_state()}

    async def _run_auto(self) -> None:
        try:
            message = await self.run_auto()
            await self._set_sync(status="ok", message=message, finished_at=_now_iso())
        except Exception as exc:  # noqa: BLE001
            log.exception("salary auto")
            await self._set_sync(status="error", message=f"{type(exc).__name__}: {exc}", finished_at=_now_iso())

    async def run_auto(self, today: date | None = None) -> str:
        cfg = await self.get_config()
        recs = await self.list_recounts()
        if not recs:
            return "пропущено: нет стартовой точки"
        prev = recs[-1]
        msgs = await self._messages([])
        parsed = self._extract(msgs, cfg)
        periods = new_periods(prev, parsed["entries"], cfg["masters"])
        repeated = repeated_reports(parsed, since=prev["at"])
        if not periods and not repeated:
            return "новых отчётов Али нет"
        labels = ", ".join(
            [f"ЗВІТ {period_label(p)}" for p in periods] + [f"повторный ЗВІТ {period_label(x['period'])}" for x in repeated]
        )
        draft = await self.build_draft(today=today)
        await self.db.set_setting(DRAFT_KEY, draft)
        problems = draft_problems(draft, periods)
        if problems:
            return f"{labels} → черновик, нужна проверка: " + "; ".join(problems)
        rec = await self.commit_draft()
        recs = await self.list_recounts()
        recs[-1]["auto"] = True
        await self.db.set_setting(RECOUNTS_KEY, recs)
        try:
            await self.send_to_chat()
        except Exception as exc:  # noqa: BLE001
            return f"{labels} → зафиксировано, но в чат не отправлено: {exc}"
        return f"{labels} → зафиксировано и отправлено в чат"

    async def _run(self) -> None:
        try:
            draft = await self.build_draft()
            await self.db.set_setting(DRAFT_KEY, draft)
            n = len(draft.get("warnings") or [])
            await self._set_sync(
                status="ok",
                message="Готово" + (f", предупреждений {n}" if n else ""),
                finished_at=_now_iso(),
            )
        except Exception as exc:  # noqa: BLE001
            log.exception("salary recount")
            await self._set_sync(status="error", message=f"{type(exc).__name__}: {exc}", finished_at=_now_iso())

    async def build_draft(self, today: date | None = None) -> dict[str, Any]:
        today = today or date.today()
        cfg = await self.get_config()
        masters = cfg["masters"]
        recs = await self.list_recounts()
        prev = recs[-1]
        warnings: list[str] = []

        await self._set_sync(message="Сообщения Али…")
        msgs = await self._messages(warnings)
        parsed = self._extract(msgs, cfg)
        current = latest_amounts(parsed["entries"])
        no_report = {}
        for e in parsed["entries"]:
            if e["amount"] is None:
                no_report.setdefault(e["master_id"], set()).add(e["period"])

        await self._set_sync(message="Выплаты из Gincore…")
        starts = [prev["tx_from"]] + [
            f"{m['rate_from']}-01" for m in masters if m.get("scheme") == "stavka" and m.get("rate_from")
        ]
        date_from = min(starts)
        client = await self._gincore_factory()
        rows: list[dict[str, Any]] = []
        seen: set[str] = set()
        try:
            # помесячно: за год проводок больше, чем клиент Gincore читает за один запрос (лимит страниц)
            for m_from, m_to in month_ranges(date_from, today.isoformat()):
                data = await client.fetch_transactions(
                    date_from=m_from, date_to=m_to, category_id=str(cfg["category_id"])
                )
                if data.get("truncated"):
                    warnings.append(f"Gincore: выплаты за {m_from[:7]} пришли не полностью (много страниц)")
                for r in data.get("rows") or []:
                    key = str(r.get("id") or "")
                    if key and key in seen:
                        continue
                    seen.add(key)
                    rows.append(r)
        finally:
            close = getattr(client, "aclose", None)
            if close:
                await close()
        by_master, unmatched = split_payouts(rows, masters)
        window = {
            mid: [x for x in items if str(x["date"] or "") >= prev["tx_from"]] for mid, items in by_master.items()
        }
        unmatched = [
            x for x in unmatched
            if str(x["date"] or "") >= prev["tx_from"] and not not_master(x["contractor"], cfg["not_masters"])
        ]
        rec = compute_recount(masters=masters, prev=prev, current=current, payouts_by_master=window)
        stavka = stavka_rows(masters, by_master, today)

        checks: dict[str, list[dict[str, Any]]] = {}
        try:
            await self._set_sync(message="Отчёты мастеров на Drive…")
            history_from = local_date(min(m["at"] for m in msgs)) if msgs else today
            checks = await self._drive_checks(
                masters, current, no_report, rec["rows"], today, warnings, history_from=history_from
            )
        except Exception as exc:  # noqa: BLE001
            warnings.append(f"Drive: {exc}")
        for r in rec["rows"]:
            r["checks"] = checks.get(r["master_id"], [])

        today_s = today.isoformat()
        counted_today = [x["id"] for items in window.values() for x in items if str(x["date"] or "") >= today_s]
        prev_today = [i for i in prev.get("tx_ids") or [] if prev["tx_from"] >= today_s]
        return {
            "based_on": prev["id"],
            "at": _now_iso(),
            "prev_at": prev["at"],
            "tx_from": prev["tx_from"],
            "rows": rec["rows"],
            "counted": rec["counted"],
            "next_tx_from": today_s,
            "next_tx_ids": sorted(set(counted_today) | set(prev_today)),
            "stavka": stavka,
            "unmatched": unmatched,
            "unknown": parsed["unknown"],
            "unresolved": parsed["unresolved"],
            "warnings": warnings,
            "repeated": repeated_reports(parsed, since=prev["at"]),
            "reports": [
                {**r, "label": period_label(r["period"]), "header_label": period_label(r["header"]) if r["header"] else None,
                 "option_labels": {o: period_label(o) for o in r["options"]}}
                for r in reversed(parsed["reports"][-REPORTS_SHOWN:])
            ],
            "messages": len(msgs),
        }

    async def _drive_checks(
        self,
        masters: list[dict[str, Any]],
        current: dict[str, dict[str, int]],
        no_report: dict[str, set[str]],
        rows: list[dict[str, Any]],
        today: date,
        warnings: list[str],
        history_from: date | None = None,
    ) -> dict[str, list[dict[str, Any]]]:
        cfg = await self._drive_settings()
        raw = cfg.get("service_account_json") or ""
        if not raw:
            warnings.append("Drive: нет service_account_json в настройках «Выработки» — отчёты не проверены")
            return {}
        client = self._drive_client(str(raw))
        folders = await client.list_master_folders(ROOT_FOLDER_ID)
        since = today - timedelta(days=CHECK_DAYS)
        added_periods = {r["master_id"]: {x["period"] for x in r.get("added_items") or []} for r in rows}
        out: dict[str, list[dict[str, Any]]] = {}
        for m in masters:
            if m.get("scheme") == "stavka" or not m.get("active", True):
                continue
            want = norm_name(m.get("drive_folder")) if m.get("drive_folder") else None
            surname = norm_name(m["name"]).split()[0] if norm_name(m["name"]) else ""
            folder = None
            for f in folders:
                fn = norm_name(f["name"])
                if (want and fn == want) or (not want and surname and fn.split()[:1] == [surname]):
                    folder = f
                    break
            if folder is None:
                out[m["id"]] = [{"period": None, "label": "", "status": "no_folder", "note": "нет папки с отчётами"}]
                continue
            files = await client.list_report_files(folder["id"])
            fresh = pick_report_files(files, since)
            parsed_files = []
            for f in fresh:
                await asyncio.sleep(READ_PAUSE_S)
                try:
                    if f.get("mimeType") == MIME_XLSX or str(f.get("name") or "").lower().endswith(".xlsx"):
                        values = await client.read_xlsx_values(f["id"])
                    else:
                        values = await client.read_sheet_formatted(f["id"])
                    parsed_files.append((f, parse_report(values, file_name=str(f.get("name") or ""), today=today)))
                except Exception as exc:  # noqa: BLE001
                    warnings.append(f"Drive «{f.get('name')}»: {exc}")
            reports = periods_from_reports(parsed_files)
            ali = current.get(m["id"]) or {}
            periods = set(added_periods.get(m["id"], set()))
            periods |= {p for p in reports if p >= since.isoformat()}
            periods |= {p for p in ali if p >= since.isoformat()}
            items = []
            # блок отчёта захватил день соседнего периода (итог в блоке 09.12–16.12, а Аля пишет его за 09-15)
            shifted: dict[str, str] = {}
            for p, amount in ali.items():
                if p not in periods or check_amount(amount, reports.get(p))["status"] in ("ok", "no_total"):
                    continue
                for q in neighbor_periods(p):
                    r = reports.get(q)
                    if r and r.get("has_total") and r.get("salary") is not None and abs(int(r["salary"]) - int(amount)) <= 1 and ali.get(q) is None:
                        shifted[p] = q
                        break
            for p in sorted(periods):
                amount = ali.get(p)
                rep = reports.get(p)
                if amount is None and rep is None:
                    continue
                if p in shifted.values() and amount is None:
                    continue
                if amount is None and history_from and period_end(p) < history_from:
                    continue  # период раньше начала истории чата — суммы Али за него просто нет у нас
                if p in shifted:
                    rep = reports[shifted[p]]
                    items.append({"period": p, "label": period_label(p), "ali": amount, "file": rep.get("file"), "file_id": rep.get("file_id"), "status": "ok", "note": f"итог {rep.get('salary')} в блоке отчёта по {rep.get('last_date') or '?'}"})
                    continue
                res = check_amount(amount, rep)
                if res["status"] == "no_ali" and p in no_report.get(m["id"], set()):
                    res["note"] += " (Аля писала «немає звіту»)"
                items.append({"period": p, "label": period_label(p), "ali": amount, "file": (rep or {}).get("file"), "file_id": (rep or {}).get("file_id"), **res})
            out[m["id"]] = items
        return out
