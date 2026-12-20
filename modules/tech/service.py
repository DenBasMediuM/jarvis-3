"""Сервис «Техотдел»: собирает снимок из кэшей Jarvis и отправляет его в облако (Worker jarvis-feedback, D1).

Источники только читаются: строки выработки (vyrobotka_rows), рабочие заказы «Качества» с лентами,
история ремонтов «Постоянных клиентов». Своё состояние — только в настройках tech_*:
накопительная выработка по дням (tech_days), накопитель скорости (tech_ready), статус синхронизации.
Записи консультанта, ступени оплаты и «беру» живут в облаке.
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import date, datetime, timezone
from typing import Any, Awaitable, Callable

from modules.tech.compute import add_day_point, build_snapshot, merge_ready_store, output_by_month, ready_record

log = logging.getLogger(__name__)

SYNC_KEY = "tech_sync"
DAYS_KEY = "tech_days"
READY_KEY = "tech_ready"
SUMMARY_KEY = "tech_summary"
HISTORY_KEYS = ("clients_history_v2", "outsource_history")


class TechService:
    def __init__(
        self,
        db: Any,
        *,
        quality_service: Any,
        gincore_client_factory: Callable[[], Awaitable[Any]] | None,
        feedback_client_factory: Callable[[], Any],
    ) -> None:
        self.db = db
        self.quality_service = quality_service
        self._client_factory = gincore_client_factory
        self._feedback_factory = feedback_client_factory
        self._task: asyncio.Task | None = None
        self._lock = asyncio.Lock()

    async def get_sync_state(self) -> dict[str, Any]:
        st = await self.db.get_setting(SYNC_KEY, None) or {}
        return {
            "status": st.get("status") or "idle",
            "message": st.get("message"),
            "started_at": st.get("started_at"),
            "finished_at": st.get("finished_at"),
        }

    async def _set_sync(self, **fields: Any) -> None:
        st = await self.db.get_setting(SYNC_KEY, None) or {}
        st.update(fields)
        await self.db.set_setting(SYNC_KEY, st)

    async def get_stats(self) -> dict[str, Any]:
        summary = await self.db.get_setting(SUMMARY_KEY, None) or {}
        return {"ok": True, **summary, "sync": await self.get_sync_state()}

    async def sync(self) -> dict[str, Any]:
        async with self._lock:
            if self._task and not self._task.done():
                return {"ok": True, "started": False, "sync": await self.get_sync_state()}
            await self._set_sync(
                status="running",
                message="Старт…",
                started_at=datetime.now(timezone.utc).isoformat(),
                finished_at=None,
            )
            self._task = asyncio.create_task(self._run_sync())
            return {"ok": True, "started": True, "sync": await self.get_sync_state()}

    async def _vyr_rows(self) -> list[dict[str, Any]]:
        cur = await self.db.conn.execute("SELECT sheet_title, total_repair FROM vyrobotka_rows")
        rows = await cur.fetchall()
        return [{"sheet_title": r[0], "total_repair": r[1]} for r in rows]

    async def _history_rows(self) -> list[dict[str, Any]]:
        for key in HISTORY_KEYS:
            cache = await self.db.get_setting(key, None) or {}
            rows = [r for m in (cache.get("months") or {}).values() for r in (m.get("rows") or [])]
            if rows:
                return rows
        return []

    async def _run_sync(self) -> None:
        warnings: list[str] = []
        try:
            today = date.today()
            fb = self._feedback_factory()
            if not getattr(fb, "configured", False):
                raise RuntimeError("облако «Улучшения» не настроено (JARVIS_FEEDBACK_URL / ADMIN_KEY)")

            await self._set_sync(message="Выработка…")
            vyr = await self._vyr_rows()
            if not vyr:
                warnings.append("нет строк выработки — сначала синхронизация «Выработки»")
            months = output_by_month(vyr)
            cur = today.strftime("%Y-%m")
            points = await self.db.get_setting(DAYS_KEY, None) or {}
            if cur in months:
                points = add_day_point(points, cur, today, months[cur]["total"])
                await self.db.set_setting(DAYS_KEY, points)

            await self._set_sync(message="Заказы из Качества…")
            working: list[dict[str, Any]] = []
            if self.quality_service is not None:
                working = list((await self.quality_service.list_rows()).get("orders") or [])
            if not working:
                warnings.append("кэш Качества пуст — скорость и зависшие не обновлены")
            feeds: dict[str, list[dict[str, Any]]] = {}
            try:
                for r in await self.db.quality_list_orders():
                    try:
                        feeds[str(r.get("order_id"))] = json.loads(r.get("feed_json") or "[]")
                    except (TypeError, ValueError):
                        pass
            except Exception as exc:  # noqa: BLE001
                warnings.append(f"ленты заказов: {exc}")

            store = await self.db.get_setting(READY_KEY, None) or {}
            current = {}
            for o in working:
                rec = ready_record(o, feeds.get(str(o.get("order_id")), []), today)
                if rec:
                    current[rec["order_id"]] = rec
            if working:
                store = merge_ready_store(store, current, today)
                await self.db.set_setting(READY_KEY, store)

            history = await self._history_rows()
            if not history:
                warnings.append("нет истории ремонтов — отказы и справочник квитанций неполные")

            base_url = ""
            if self._client_factory is not None:
                try:
                    client = await self._client_factory()
                    base_url = str(getattr(client, "base_url", "") or "").rstrip("/")
                except Exception as exc:  # noqa: BLE001
                    warnings.append(f"Gincore: {exc}")

            def order_url(oid: str) -> str | None:
                return f"{base_url}/orders/{oid}" if base_url else None

            snap = build_snapshot(
                vyr_rows=vyr,
                day_points=points,
                working=working,
                history=history,
                ready_store=store,
                today=today,
                order_url=order_url,
            )
            snap["warnings"] = warnings
            await self._set_sync(message="Отправка в облако…")
            await fb._request("PUT", "/admin/tech/snapshot", json=snap)  # noqa: SLF001 — общий метод клиента

            summary = {
                "updated_at": datetime.now(timezone.utc).isoformat(),
                "month": cur,
                "month_total": snap["output"]["current"]["total"],
                "forecast": snap["output"]["current"].get("forecast"),
                "speed_last4": snap["speed"]["last4"],
                "hung": len(snap["hung"]),
                "refusals": len(snap["refusals"]),
                "tickets": len(snap["tickets"]),
                "ready_store": len(store),
                "warnings": warnings,
            }
            await self.db.set_setting(SUMMARY_KEY, summary)
            await self._set_sync(
                status="done",
                message="Готово" + (f" ({'; '.join(warnings)})" if warnings else ""),
                finished_at=datetime.now(timezone.utc).isoformat(),
            )
        except Exception as exc:  # noqa: BLE001
            log.exception("tech sync failed")
            await self._set_sync(status="error", message=str(exc), finished_at=datetime.now(timezone.utc).isoformat())
