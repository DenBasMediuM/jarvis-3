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

from modules.tech.compute import (
    REFUSAL_STATUSES,
    add_day_point,
    backfill_candidates,
    backfill_record,
    build_snapshot,
    clean_text,
    merge_ready_store,
    output_by_month,
    ready_record,
    refusal_candidates,
    refusal_details,
)

log = logging.getLogger(__name__)

SYNC_KEY = "tech_sync"
DAYS_KEY = "tech_days"
READY_KEY = "tech_ready"
REFUSAL_CACHE_KEY = "tech_refusal_cache"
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
            "done": int(st.get("done") or 0),
            "total": int(st.get("total") or 0),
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

    async def backfill(self, days: int = 63) -> dict[str, Any]:
        """Разово: скорость по уже закрытым заказам из карточек Gincore (только чтение), затем снимок."""
        async with self._lock:
            if self._task and not self._task.done():
                return {"ok": True, "started": False, "sync": await self.get_sync_state()}
            await self._set_sync(
                status="running",
                message="Дозагрузка скорости…",
                started_at=datetime.now(timezone.utc).isoformat(),
                finished_at=None,
                done=0,
                total=0,
            )
            self._task = asyncio.create_task(self._run_backfill(days))
            return {"ok": True, "started": True, "sync": await self.get_sync_state()}

    async def _run_backfill(self, days: int) -> None:
        from modules.gincore.quality import compute_quality_metrics, parse_order_feed_events, parse_order_page_meta

        try:
            if self._client_factory is None:
                raise RuntimeError("Gincore не настроен")
            today = date.today()
            store = await self.db.get_setting(READY_KEY, None) or {}
            # записи первой дозагрузки считали диагностику от приёмки — пересчитываем по-новому
            store = {k: v for k, v in store.items() if not (v.get("backfill") and "diag_start" not in v)}
            todo = backfill_candidates(await self._vyr_rows(), await self._history_rows(), store, today, days=days)
            await self._set_sync(total=len(todo), done=0, message=f"Карточки Gincore: 0 из {len(todo)}")
            client = await self._client_factory()
            added, failed = 0, 0
            for i, oid in enumerate(todo, 1):
                try:
                    meta, feed, metrics = await self._card(client, oid)
                    rec = backfill_record(oid, meta.get("accepted_at"), metrics, feed)
                    if rec:
                        store[oid] = rec
                        added += 1
                except Exception as exc:  # noqa: BLE001
                    failed += 1
                    log.warning("tech backfill %s: %s", oid, exc)
                if i % 20 == 0 or i == len(todo):
                    await self.db.set_setting(READY_KEY, store)
                    await self._set_sync(done=i, message=f"Карточки Gincore: {i} из {len(todo)}, в скорость {added}")
                await asyncio.sleep(0.35)
            await self.db.set_setting(READY_KEY, store)
            await self._set_sync(message=f"Дозагружено {added} заказов (ошибок {failed}), отправляю снимок…")
            await self._run_sync()
            st = await self.db.get_setting(SYNC_KEY, None) or {}
            if st.get("status") == "done":
                await self._set_sync(message=f"Готово: дозагружено {added} заказов, ошибок {failed}")
        except Exception as exc:  # noqa: BLE001
            log.exception("tech backfill failed")
            await self._set_sync(status="error", message=str(exc), finished_at=datetime.now(timezone.utc).isoformat())

    async def _vyr_rows(self) -> list[dict[str, Any]]:
        cur = await self.db.conn.execute("SELECT sheet_title, master, ticket, report_amount FROM vyrobotka_rows")
        rows = await cur.fetchall()
        return [{"sheet_title": r[0], "master": r[1], "ticket": r[2], "report_amount": r[3]} for r in rows]

    async def _sheet_titles(self) -> list[str]:
        try:
            cur = await self.db.conn.execute("SELECT sheet_title FROM vyrobotka_sheet_stats")
            return [r[0] for r in await cur.fetchall()]
        except Exception:  # noqa: BLE001
            return []

    async def _card(self, client: Any, oid: str) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, Any]]:
        """Карточка заказа Gincore (только чтение): meta, лента, метрики как в «Качестве»."""
        from modules.gincore.quality import compute_quality_metrics, parse_order_feed_events, parse_order_page_meta

        html = await client.fetch_order_html(oid)
        meta = parse_order_page_meta(html)
        acc_iso = str(meta.get("accepted_at") or "")[:10] or None
        acc = date.fromisoformat(acc_iso) if acc_iso else None
        feed = parse_order_feed_events(html, accepted=acc)
        metrics = compute_quality_metrics(
            accepted_at=acc_iso, repair_cost=meta.get("repair_cost"), feed=feed, status=meta.get("status_name")
        )
        return meta, feed, metrics

    async def _refusals(self, client: Any, history: list[dict[str, Any]], today: date, order_url, warnings: list[str]) -> list[dict[str, Any]]:
        """Свежие отказы, которые ещё у нас: статус и причину берём из карточки (кэш на день)."""
        cache = await self.db.get_setting(REFUSAL_CACHE_KEY, None) or {}
        day = today.isoformat()
        out = []
        for r in refusal_candidates(history, today)[:40]:
            oid = str(r.get("order_id"))
            item = cache.get(oid)
            if (not item or item.get("checked") != day) and client is not None:
                try:
                    meta, feed, _ = await self._card(client, oid)
                    det = refusal_details(feed, meta.get("status_name") or r.get("status"), meta.get("repair_cost") or r.get("cost"))
                    item = {**det, "device": clean_text(r.get("device")), "accepted_at": str(r.get("accepted_at"))[:10], "checked": day}
                    cache[oid] = item
                    await asyncio.sleep(0.3)
                except Exception as exc:  # noqa: BLE001
                    warnings.append(f"карточка {oid}: {exc}")
            item = item or {"status": r.get("status"), "device": clean_text(r.get("device")), "accepted_at": str(r.get("accepted_at"))[:10]}
            if str(item.get("status") or "") not in REFUSAL_STATUSES:
                continue  # уже выдан / в доноре / на возврате — не у нас
            out.append({**{k: v for k, v in item.items() if k != "checked"}, "ticket": oid, "url": order_url(oid)})
            if len(out) >= 20:
                break
        keep = {str(r.get("order_id")) for r in refusal_candidates(history, today)}
        await self.db.set_setting(REFUSAL_CACHE_KEY, {k: v for k, v in cache.items() if k in keep})
        return out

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
            titles = await self._sheet_titles()
            months = output_by_month(vyr, titles, today)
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
            client = None
            if self._client_factory is not None:
                try:
                    client = await self._client_factory()
                    base_url = str(getattr(client, "base_url", "") or "").rstrip("/")
                except Exception as exc:  # noqa: BLE001
                    warnings.append(f"Gincore: {exc}")

            def order_url(oid: str) -> str | None:
                return f"{base_url}/orders/{oid}" if base_url else None

            await self._set_sync(message="Отказы: карточки Gincore…")
            refusals = await self._refusals(client, history, today, order_url, warnings)

            snap = build_snapshot(
                vyr_rows=vyr,
                sheet_titles=titles,
                feeds=feeds,
                refusals=refusals,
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
