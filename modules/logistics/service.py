"""Сервис «Логистика»: проводки статьи «Почтовые расходы, логистика» из Gincore → графики.

Только чтение CRM. Раз в пересборку берём проводки за 12 месяцев + текущий (около 20 страниц
по 30 строк, по одной странице за раз), раскладываем по неделям и месяцам (compute.py),
храним в settings и выгружаем снимок для витрины (docs/logistics/data.json).
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Awaitable, Callable

from modules.gincore.client import to_gincore_date
from modules.logistics.compute import build_stats, normalize_rows

log = logging.getLogger(__name__)

SYNC_KEY = "logistics_sync"
ROWS_KEY = "logistics_rows"
CATEGORY_ID = "15"  # «Почтовые расходы, логистика» (cg=15 в фильтре транзакций Gincore)
CATEGORY_NAME = "Почтовые расходы, логистика"
MONTHS_BACK = 12
MAX_PAGES = 60
PAGE_PAUSE_S = 0.4


def default_pages_json_path() -> Path:
    from core.config import ROOT  # лениво: core/__init__ импортирует core.main → цикл

    return ROOT / "docs" / "logistics" / "data.json"


def _period_start(today: date) -> date:
    y, m = today.year, today.month - MONTHS_BACK
    while m <= 0:
        m += 12
        y -= 1
    return date(y, m, 1)


class LogisticsService:
    def __init__(self, db: Any, *, gincore_client_factory: Callable[[], Awaitable[Any]]) -> None:
        self.db = db
        self._client_factory = gincore_client_factory
        self._task: asyncio.Task | None = None
        self._lock = asyncio.Lock()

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

    async def get_stats(self) -> dict[str, Any]:
        cache = await self.db.get_setting(ROWS_KEY, None) or {}
        rows = cache.get("rows") or []
        stats = build_stats(rows, today=date.today()) if rows else None
        return {
            "ok": True,
            "sync": await self.get_sync_state(),
            "fetched_at": cache.get("fetched_at"),
            "period": cache.get("period"),
            "rows_count": len(rows),
            "stats": stats,
        }

    async def start_sync(self) -> dict[str, Any]:
        async with self._lock:
            if self._task and not self._task.done():
                return {"ok": True, "started": False, "sync": await self.get_sync_state()}
            await self._set_sync(
                status="running",
                message="Старт…",
                started_at=datetime.now(timezone.utc).isoformat(),
                finished_at=None,
                done=0,
                total=0,
            )
            self._task = asyncio.create_task(self._run_sync())
            return {"ok": True, "started": True, "sync": await self.get_sync_state()}

    async def _fetch_page(self, client: Any, df: str, dt: str, page: int) -> tuple[list[dict[str, Any]], int, dict[str, Any]]:
        html = await client._tab_html(  # noqa: SLF001 — тот же запрос, что вкладка «Транзакции» в CRM
            "accountings_transactions_cashboxes",
            query={"df": to_gincore_date(df), "dt": to_gincore_date(dt), "cg": CATEGORY_ID, "p": page},
        )
        return client._parse_transaction_rows(html, default_year=int(dt[:4]))  # noqa: SLF001

    async def _run_sync(self) -> None:
        client = None
        try:
            today = date.today()
            df, dt = _period_start(today).isoformat(), today.isoformat()
            client = await self._client_factory()
            await self._set_sync(message="Проводки «Почтовые расходы, логистика»: страница 1…")
            rows, pages, meta = await self._fetch_page(client, df, dt, 1)
            if meta.get("record_total") and pages <= 1 and rows:
                pages = max(pages, -(-int(meta["record_total"]) // len(rows)))
            pages = min(pages, MAX_PAGES)
            await self._set_sync(total=pages, done=1)
            for p in range(2, pages + 1):
                await asyncio.sleep(PAGE_PAUSE_S)
                part, _, _ = await self._fetch_page(client, df, dt, p)
                rows.extend(part)
                await self._set_sync(message=f"Проводки: страница {p}/{pages}", done=p)

            normalized = normalize_rows(rows)
            expense_sum = round(sum(r["amount"] for r in normalized), 2)
            footer = meta.get("footer_expense_total")
            warnings: list[str] = []
            if meta.get("record_total") and len(normalized) < int(meta["record_total"]):
                warnings.append(f"загружено {len(normalized)} из {meta['record_total']} проводок")
            if footer is not None and abs(float(footer) - expense_sum) > 1:
                warnings.append(f"сумма {expense_sum:.0f} ≠ итог CRM {float(footer):.0f}")
            await self.db.set_setting(
                ROWS_KEY,
                {
                    "rows": normalized,
                    "period": {"from": df, "to": dt},
                    "fetched_at": datetime.now(timezone.utc).isoformat(),
                    "crm_total": footer,
                    "warnings": warnings,
                },
            )
            try:
                exp = await self.export_pages_snapshot()
                pages_note = f", витрина: {exp.get('weeks')} нед."
            except Exception as exc:  # noqa: BLE001
                pages_note = f", экспорт витрины: {exc}"
            stats = build_stats(normalized, today=today)
            s = stats["summary"]
            msg = (
                f"Готово: {len(normalized)} проводок с {df}; этот месяц {s['month_total']:.0f} грн "
                f"(прошлый {s['prev_month_total']:.0f}); за 4 нед. в среднем {s['avg_week_4'] or 0:.0f} грн/нед., "
                f"{s['avg_trip_days_4'] or 0} дн. поездок при норме {s['norm_trip_days']}{pages_note}"
            )
            if warnings:
                msg += " · " + "; ".join(warnings)
            await self._set_sync(status="idle", message=msg, finished_at=datetime.now(timezone.utc).isoformat())
        except Exception as exc:  # noqa: BLE001
            log.exception("Логистика: синхронизация упала")
            await self._set_sync(
                status="error",
                message=f"{type(exc).__name__}: {exc}" if str(exc) else type(exc).__name__,
                finished_at=datetime.now(timezone.utc).isoformat(),
            )
        finally:
            if client is not None:
                try:
                    await client.aclose()
                except Exception:  # noqa: BLE001
                    pass

    async def export_pages_snapshot(self, path: str | None = None) -> dict[str, Any]:
        """Снимок для витрины: только агрегаты и последние проводки (касса, контрагент, сумма, примечание)."""
        cache = await self.db.get_setting(ROWS_KEY, None) or {}
        rows = cache.get("rows") or []
        stats = build_stats(rows, today=date.today())
        payload = {
            "schema_version": 1,
            "exported_at": datetime.now(timezone.utc).isoformat(),
            "source": "jarvis-logistics",
            "title": "Логистика",
            "category": CATEGORY_NAME,
            "period": cache.get("period"),
            "fetched_at": cache.get("fetched_at"),
            "crm_total": cache.get("crm_total"),
            "warnings": cache.get("warnings") or [],
            **stats,
        }
        out = Path(path) if path else default_pages_json_path()
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
        return {"ok": True, "path": str(out), "weeks": len(stats["weeks"]), "months": len(stats["months"]), "exported_at": payload["exported_at"]}
