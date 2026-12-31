"""Монитор СЦ, шаги 4 и 6 — утренняя сборка событий Gincore, звонков Binotel и «Сбора отзывов» в облако.

Каждое утро: ленты квитанций в работе, «Готов», выданных и переведённых в готовые вчера (~450, 7–8 мин);
раз в неделю — ещё старые отказы и курьер/склад/возврат. События с последних дней (окно) уходят
в облако (`PUT /admin/monitor/events`, повторная отправка не создаёт дублей). Сообщения бота Telegram
и действия на витрине Worker берёт сам из своих таблиц.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import date, datetime, timedelta, timezone
from typing import Any, Awaitable, Callable

from modules.monitor.authors import push_gincore_authors
from modules.monitor.binotel import call_events
from modules.monitor.gincore_events import KYIV, in_window, parse_order_events

log = logging.getLogger(__name__)

SYNC_KEY = "monitor_sync"
STATE_KEY = "monitor_state"  # {last_day, last_old_at}
DAILY_WINDOW_DAYS = 2  # вчера и сегодня
FIRST_WINDOW_DAYS = 14  # первый запуск — две недели истории
OLD_EVERY_DAYS = 7
PAGE_PAUSE_S = 1.0  # между запросами к Gincore — не чаще раза в секунду
UPLOAD_CHUNK = 500

READY_STATUSES = "35"  # «Готов» — ждут клиента
OLD_STATUSES = "15,20,55,56,59,60,61,64"  # отказ, не подлежит, курьер/склад/возврат


def kyiv_today() -> date:
    return datetime.now(KYIV).date()


class MonitorService:
    def __init__(
        self,
        db: Any,
        *,
        gincore_client_factory: Callable[[], Awaitable[Any]],
        feedback_client_factory: Callable[[], Any],
        binotel_client_factory: Callable[[], Any] | None = None,
    ) -> None:
        self.db = db
        self._binotel_factory = binotel_client_factory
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

    async def sync(self, *, include_old: bool | None = None) -> dict[str, Any]:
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
            self._task = asyncio.create_task(self._run_sync(include_old=include_old))
            return {"ok": True, "started": True, "sync": await self.get_sync_state()}

    # ---------- какие квитанции читать ----------
    async def _list_ids(self, client: Any, *, include_old: bool) -> dict[str, set[str]]:
        from modules.gincore.quality import parse_quality_list_rows, quality_crm_params

        params = quality_crm_params()
        dep = params["dep"]

        async def paged(crm: dict[str, str]) -> set[str]:
            ids: set[str] = set()
            for page in range(1, 61):
                meta = await client._repair_orders_page(page=page, crm_params=crm)
                rows = parse_quality_list_rows(meta.get("html") or "")
                new = {r["order_id"] for r in rows} - ids
                ids |= new
                await asyncio.sleep(PAGE_PAUSE_S)
                if not new or len(rows) < 20:
                    break
            return ids

        async def by_date(date_type: str, day: date) -> set[str]:
            res = await client.repair_orders(
                date_from=day.isoformat(), date_to=day.isoformat(), filters={"date_type": date_type}, group_by="list", max_sample=400
            )
            orders = list(res.get("orders") or res.get("sample") or [])
            return {str(o.get("id") or o.get("ticket") or "").strip() for o in orders} - {""}

        yesterday = kyiv_today() - timedelta(days=1)
        out = {
            "work": await paged(params),
            "ready": await paged({"dep": dep, "st": READY_STATUSES}),
            "issued": await by_date("issued", yesterday),
            "ready_y": await by_date("ready", yesterday),
        }
        if include_old:
            out["old"] = await paged({"dep": dep, "st": OLD_STATUSES})
        return out

    # ---------- звонки «Сбора отзывов» (локальная база Jarvis) ----------
    async def _review_events(self, since: date) -> list[dict[str, Any]]:
        start = datetime(since.year, since.month, since.day, tzinfo=KYIV).astimezone(timezone.utc).isoformat()
        async with self.db.conn.execute(
            "SELECT id, ticket, manager, outcome, called_at FROM reviews_calls WHERE called_at >= ? AND manager IS NOT NULL",
            (start.replace("+00:00", "Z"),),
        ) as cur:
            rows = await cur.fetchall()
        out = []
        for r in rows:
            at = str(r[4])
            try:
                local = datetime.fromisoformat(at.replace("Z", "+00:00")).astimezone(KYIV)
            except ValueError:
                continue
            out.append(
                {
                    "key": f"rv{r[0]}",
                    "source": "jarvis",
                    "order_id": str(r[1] or ""),
                    "at": at,
                    "day": local.date().isoformat(),
                    "actor": str(r[2]),
                    "kind": "review_call",
                    "detail": str(r[3] or ""),
                    "text": None,
                }
            )
        return out

    # ---------- звонки Binotel ----------
    async def _binotel_events(self, since: date, today: date) -> tuple[list[dict[str, Any]], str]:
        bt = self._binotel_factory() if self._binotel_factory else None
        if not bt or not getattr(bt, "configured", False):
            return [], "Binotel не настроен"
        events: list[dict[str, Any]] = []
        day = since
        while day <= today:
            events.extend(call_events(await bt.calls_for_day(day)))
            day += timedelta(days=1)
        kinds = {k: sum(1 for e in events if e["kind"] == k) for k in ("call_in", "call_out", "call_missed")}
        return events, f"звонков {len(events)} (вх. {kinds['call_in']}, исх. {kinds['call_out']}, не отвечено {kinds['call_missed']})"

    async def _run_sync(self, *, include_old: bool | None) -> None:
        client = None
        try:
            fb = self._feedback_factory()
            if not getattr(fb, "configured", False):
                raise RuntimeError("облако «Улучшения» не настроено")
            state = await self.db.get_setting(STATE_KEY, None) or {}
            today = kyiv_today()
            window = DAILY_WINDOW_DAYS if state.get("last_day") else FIRST_WINDOW_DAYS
            since = today - timedelta(days=window - 1)
            if include_old is None:
                # первый запуск — без старых (~50 мин); дальше раз в неделю или по кнопке
                last_old = state.get("last_old_at")
                include_old = bool(last_old) and (datetime.now(timezone.utc) - datetime.fromisoformat(last_old)).days >= OLD_EVERY_DAYS
                if not last_old:
                    state["last_old_at"] = datetime.now(timezone.utc).isoformat()

            client = await self._client_factory()
            await self._set_sync(message="Список квитанций…")
            groups = await self._list_ids(client, include_old=bool(include_old))
            ids = sorted(set().union(*groups.values()), key=lambda x: int(x) if x.isdigit() else 0)
            await self._set_sync(total=len(ids), done=0, message=f"Ленты: 0/{len(ids)}")

            events: list[dict[str, Any]] = []
            failed = 0
            for i, oid in enumerate(ids):
                try:
                    html = await client.fetch_order_html(oid)
                    events.extend(in_window(parse_order_events(html, oid), since))
                except Exception as exc:  # noqa: BLE001
                    failed += 1
                    log.warning("monitor: лента %s: %s", oid, exc)
                if (i + 1) % 10 == 0 or i + 1 == len(ids):
                    await self._set_sync(done=i + 1, message=f"Ленты: {i + 1}/{len(ids)} · событий {len(events)}")
                await asyncio.sleep(PAGE_PAUSE_S)

            events.extend(await self._review_events(since))
            await self._set_sync(message="Звонки Binotel…")
            try:
                calls, calls_msg = await self._binotel_events(since, today)
                events.extend(calls)
            except Exception as exc:  # noqa: BLE001 — Gincore всё равно отправляем
                log.warning("monitor: Binotel: %s", exc)
                calls_msg = f"Binotel: ошибка — {exc}"
            sent = 0
            for k in range(0, len(events), UPLOAD_CHUNK):
                res = await fb.put_monitor_events(events[k : k + UPLOAD_CHUNK])
                sent += int(res.get("saved") or 0)
            authors = await push_gincore_authors(self.db, fb)

            new_state = {**state, "last_day": today.isoformat()}
            if include_old:
                new_state["last_old_at"] = datetime.now(timezone.utc).isoformat()
            await self.db.set_setting(STATE_KEY, new_state)
            counts = ", ".join(f"{k} {len(v)}" for k, v in groups.items())
            await self._set_sync(
                status="done",
                finished_at=datetime.now(timezone.utc).isoformat(),
                message=(
                    f"Квитанций {len(ids)} ({counts}); событий с {since.isoformat()}: {len(events)}, новых в облаке {sent}"
                    + (f"; не открылись {failed}" if failed else "")
                    + f"; авторов Gincore {authors.get('authors')}; {calls_msg}"
                ),
            )
        except Exception as exc:  # noqa: BLE001
            log.exception("monitor sync failed")
            await self._set_sync(status="error", finished_at=datetime.now(timezone.utc).isoformat(), message=f"Ошибка: {exc}")
        finally:
            if client is not None and hasattr(client, "aclose"):
                try:
                    await client.aclose()
                except Exception:  # noqa: BLE001
                    pass
