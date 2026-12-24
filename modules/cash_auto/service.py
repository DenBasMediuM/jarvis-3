"""Сервис «Сведение касс» (Финансы): журналы касс из чатов Telegram без копирования.

Данные — только в локальной базе Jarvis (settings):
- cash_auto_config — чаты касс: включён, касса наличных и касса карты в Gincore (названия, как в проводках);
- cash_auto_anchors — остатки, отправленные ботом из Jarvis (бот своих сообщений не видит — точка отсчёта хранится тут);
- cash_auto_unmark — строки, которые не считать внесёнными (ошибочное совпадение с проводкой Gincore);
- cash_auto_state — последний сбор: журналы по чатам;
- cash_auto_supplier_orders — номер ремонта (квитанция) заказов поставщику, уже прочитанных из Gincore;
- cash_auto_sync — статус сбора.
"""

from __future__ import annotations

import asyncio
import logging
from datetime import date, timedelta
from typing import Any, Awaitable, Callable

from modules.cash_auto.match import (
    _dt,
    after_anchor,
    box_names,
    find_anchor,
    fmt_amount,
    journal_text,
    line_keys,
    local_stamp,
    match_lines,
    now_iso,
    parts_candidates,
    supplier_order_id,
)
from modules.cash_journal.parser import reconcile_cash_journal

log = logging.getLogger(__name__)

CONFIG_KEY = "cash_auto_config"
ANCHORS_KEY = "cash_auto_anchors"
UNMARK_KEY = "cash_auto_unmark"
STATE_KEY = "cash_auto_state"
SYNC_KEY = "cash_auto_sync"
SO_CACHE_KEY = "cash_auto_supplier_orders"
SO_CACHE_MAX = 1000     # сколько заказов поставщику помнить

LOOKBACK_DAYS = 10      # сколько дней сообщений смотреть в поисках точки отсчёта
CHAT_HINTS = ("касс", "каса", "деньги", "гроші")
TG_ATTEMPTS = 3
TG_RETRY_PAUSE_S = 2.0


def _guess_boxes(title: str, names: list[str]) -> tuple[str, str]:
    """Касса наличных и карты по названию чата: «Касса Сегедская» → «Сегедская» / «Сегедская, безнал».

    «Касса каретный» → «Каретный new» / «Каретный new» (отдельной кассы карты нет)."""
    words = [w for w in str(title or "").lower().replace(",", " ").split() if len(w) > 3]
    cash = card = ""
    for n in names:
        low = n.lower()
        if not any(w[:5] in low for w in words):
            continue
        if "безнал" in low or "карт" in low:
            card = card or n
        else:
            cash = cash or n
    # нет отдельной кассы «…, безнал» — оплаты на карту/ФОП вносятся в ту же кассу (так у каретного)
    return cash, card or cash


class CashAutoService:
    def __init__(
        self,
        db: Any,
        *,
        gincore_client_factory: Callable[[], Awaitable[Any]],
        feedback_client_factory: Callable[[], Any],
        send_message: Callable[..., Awaitable[Any]] | None = None,
    ) -> None:
        self.db = db
        self._gincore_factory = gincore_client_factory
        self._feedback_factory = feedback_client_factory
        self._send = send_message
        self._task: asyncio.Task | None = None
        self._lock = asyncio.Lock()

    # ---------- настройки ----------
    async def get_config(self) -> dict[str, Any]:
        cfg = await self.db.get_setting(CONFIG_KEY, None) or {}
        cfg.setdefault("chats", {})
        return cfg

    async def save_chat(self, chat_id: Any, *, title: str | None = None, enabled: bool | None = None,
                        cash_box: str | None = None, card_box: str | None = None) -> dict[str, Any]:
        cid = str(int(chat_id))
        cfg = await self.get_config()
        cur = dict(cfg["chats"].get(cid) or {})
        if title is not None:
            cur["title"] = str(title)
        if enabled is not None:
            cur["enabled"] = bool(enabled)
        if cash_box is not None:
            cur["cash_box"] = str(cash_box).strip()
        if card_box is not None:
            cur["card_box"] = str(card_box).strip()
        cfg["chats"][cid] = cur
        await self.db.set_setting(CONFIG_KEY, cfg)
        return cur

    async def set_unmark(self, chat_id: Any, key: str, on: bool) -> list[str]:
        cid = str(int(chat_id))
        data = await self.db.get_setting(UNMARK_KEY, None) or {}
        keys = [k for k in data.get(cid) or [] if k != key]
        if on:
            keys.append(key)
        data[cid] = keys
        await self.db.set_setting(UNMARK_KEY, data)
        return keys

    async def discover(self) -> dict[str, Any]:
        """Чаты, где есть бот (для настройки), и названия касс из проводок Gincore за 14 дней."""
        fb = self._feedback_factory()
        summary = await fb._request("GET", "/admin/tg/summary?days=30")
        chats = [
            {"chat_id": str(c["chat_id"]), "title": c.get("title") or "", "messages": c.get("messages") or 0}
            for c in summary.get("chats") or []
            if c.get("active") and any(h in str(c.get("title") or "").lower() for h in CHAT_HINTS)
        ]
        client = await self._gincore_factory()
        try:
            today = date.today()
            data = await client.fetch_transactions(date_from=(today - timedelta(days=14)).isoformat(), date_to=today.isoformat())
        finally:
            close = getattr(client, "aclose", None)
            if close:
                await close()
        names = box_names(data.get("rows") or [])
        cfg = await self.get_config()
        changed = False
        for c in chats:
            if c["chat_id"] not in cfg["chats"]:
                cash, card = _guess_boxes(c["title"], names)
                cfg["chats"][c["chat_id"]] = {"title": c["title"], "enabled": True, "cash_box": cash, "card_box": card}
                changed = True
        if changed:
            await self.db.set_setting(CONFIG_KEY, cfg)
        return {"chats": chats, "boxes": names, "config": cfg}

    # ---------- остатки в чат ----------
    async def send_balances(self, chat_id: Any, cash: float, card: float) -> dict[str, Any]:
        cid = str(int(chat_id))
        if self._send is None:
            raise ValueError("Отправка в Telegram не настроена")
        text = f"Касса: {fmt_amount(float(cash))}\nКарта: {fmt_amount(float(card))}"
        await self._send(text, chat_id=cid)
        anchors = await self.db.get_setting(ANCHORS_KEY, None) or {}
        anchors[cid] = {"at": now_iso(), "cash": float(cash), "card": float(card)}
        await self.db.set_setting(ANCHORS_KEY, anchors)
        return {"sent": True, "anchor": anchors[cid]}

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
        state = await self.db.get_setting(STATE_KEY, None) or {}
        return {
            "ok": True,
            "config": await self.get_config(),
            "journals": state.get("journals") or [],
            "synced_at": state.get("synced_at"),
            "sync": await self.get_sync_state(),
        }

    # ---------- сбор ----------
    async def sync(self) -> dict[str, Any]:
        async with self._lock:
            if self._task and not self._task.done():
                return {"ok": True, "started": False, "sync": await self.get_sync_state()}
            await self._set_sync(status="running", message="Старт…", started_at=now_iso(), finished_at=None)
            self._task = asyncio.create_task(self._run())
            return {"ok": True, "started": True, "sync": await self.get_sync_state()}

    async def _run(self) -> None:
        try:
            journals = await self.build()
            await self.db.set_setting(STATE_KEY, {"synced_at": now_iso(), "journals": journals})
            await self._set_sync(status="ok", message=summary_message(journals), finished_at=now_iso())
        except Exception as exc:  # noqa: BLE001
            log.exception("cash auto sync")
            await self._set_sync(status="error", message=f"{type(exc).__name__}: {exc}", finished_at=now_iso())

    async def _tg_messages(self, fb: Any, cid: str, since: str) -> dict[str, Any]:
        """Сообщения чата из Worker; изредка ответ дольше таймаута (20 с) — до 3 попыток."""
        last: Exception | None = None
        for attempt in range(TG_ATTEMPTS):
            try:
                return await fb.get_tg_messages(int(cid), since=since)
            except Exception as exc:  # noqa: BLE001
                last = exc
                if attempt + 1 < TG_ATTEMPTS:
                    await asyncio.sleep(TG_RETRY_PAUSE_S)
        title = ((await self.get_config())["chats"].get(cid) or {}).get("title") or cid
        raise RuntimeError(f"сообщения чата «{title}» не получены за {TG_ATTEMPTS} попытки: {last or 'нет ответа'} "
                           "(Worker не ответил вовремя) — нажмите «Собрать журналы» ещё раз")

    async def build(self, today: date | None = None) -> list[dict[str, Any]]:
        today = today or date.today()
        cfg = await self.get_config()
        chats = {cid: c for cid, c in cfg["chats"].items() if c.get("enabled", True)}
        if not chats:
            return []
        anchors = await self.db.get_setting(ANCHORS_KEY, None) or {}
        unmark = await self.db.get_setting(UNMARK_KEY, None) or {}
        fb = self._feedback_factory()
        since = (today - timedelta(days=LOOKBACK_DAYS)).isoformat() + "T00:00:00Z"

        await self._set_sync(message="Сообщения чатов…")
        raw: dict[str, dict[str, Any]] = {}
        for cid in chats:
            data = await self._tg_messages(fb, cid, since)
            msgs = data.get("messages") or []
            raw[cid] = {"messages": msgs, "anchor": find_anchor(msgs, anchors.get(cid)), "truncated": data.get("truncated")}

        starts = [_dt(r["anchor"]["at"]).date() for r in raw.values() if r["anchor"]]
        txs: list[dict[str, Any]] = []
        client = None
        try:
            if starts:
                await self._set_sync(message="Проводки Gincore…")
                client = await self._gincore_factory()
                data = await client.fetch_transactions(date_from=min(starts).isoformat(), date_to=today.isoformat())
                txs = list(data.get("rows") or [])
                truncated_tx = bool(data.get("truncated"))
            else:
                truncated_tx = False
            return await self._journals(chats, raw, txs, truncated_tx, unmark, client)
        finally:
            close = getattr(client, "aclose", None)
            if close:
                await close()

    async def _supplier_repairs(self, client: Any, so_ids: list[str], cache: dict[str, str]) -> list[str]:
        """Номер ремонта (поле «Номер ремонта» формы заказа поставщику) → cache; → не прочитанные заказы."""
        failed = []
        for so in so_ids:
            if so in cache:
                continue
            try:
                form = await client.edit_supplier_order_form(so)
                fields = form.get("fields") or {}
                cache[so] = str(fields.get(f"so_co[{so}]") or next(
                    (v for k, v in fields.items() if k.startswith("so_co[") and v), "")).strip()
            except Exception as exc:  # noqa: BLE001
                log.warning("cash auto: заказ поставщику %s не прочитан: %s", so, exc)
                failed.append(so)
        return failed

    async def _journals(self, chats: dict[str, Any], raw: dict[str, dict[str, Any]], txs: list[dict[str, Any]],
                        truncated_tx: bool, unmark: dict[str, Any], client: Any) -> list[dict[str, Any]]:
        so_cache: dict[str, str] = dict(await self.db.get_setting(SO_CACHE_KEY, None) or {})
        so_known = len(so_cache)

        out = []
        for cid, c in chats.items():
            r = raw[cid]
            item: dict[str, Any] = {"chat_id": cid, "title": c.get("title") or cid, "cash_box": c.get("cash_box") or "",
                                    "card_box": c.get("card_box") or "", "warnings": []}
            if r["truncated"]:
                item["warnings"].append("сообщений больше 5000 — показаны не все")
            if truncated_tx:
                item["warnings"].append("проводки Gincore пришли не полностью (много страниц)")
            if not c.get("cash_box"):
                item["warnings"].append("не задана касса наличных в Gincore — «уже внесено» не проверяется")
            anchor = r["anchor"]
            if not anchor:
                item["anchor"] = None
                item["warnings"].append("нет точки отсчёта: сообщения «Касса: … / Карта: …» за последние дни")
                out.append(item)
                continue
            window = after_anchor(r["messages"], anchor)
            result = reconcile_cash_journal(journal_text(anchor, window))
            journal = result["cash_journal"]
            journal["title"] = f"Сведение кассы — {item['title']}"
            lines = journal["lines"]
            anchor_day = _dt(anchor["at"]).date().isoformat()
            day_txs = [t for t in txs if not t.get("date_iso") or str(t["date_iso"]) >= anchor_day]
            so_ids = parts_candidates(lines, day_txs, item["cash_box"])
            if so_ids and client is not None:
                await self._set_sync(message="Заказы поставщику…")
                failed = await self._supplier_repairs(client, so_ids, so_cache)
                if failed:
                    item["warnings"].append("не удалось проверить заказ поставщику №" + ", №".join(failed)
                                            + " — запчасти с такой суммой оставлены к внесению")
            for t in day_txs:
                so = supplier_order_id(t)
                if so and so in so_cache:
                    t["so_order"] = so_cache[so]
            matched, hints = match_lines(lines, day_txs, item["cash_box"], item["card_box"])
            keys = line_keys(lines)
            off = set(unmark.get(cid) or [])
            in_gincore = []
            for ln in lines:
                ln["key"] = keys[ln["id"]]
                t = matched.get(ln["id"])
                if t and ln["key"] not in off:
                    ln["posted"] = True
                if t:
                    in_gincore.append({"line_id": ln["id"], "key": ln["key"], "raw": ln.get("raw"), "amount": ln.get("amount"),
                                       "tx_id": t.get("id"), "movement": t.get("movement"), "off": ln["key"] in off})
                if ln["id"] in hints:
                    ln["gincore_hint"] = hints[ln["id"]]
            item.update(
                anchor={**anchor, "local": local_stamp(anchor["at"])},
                journal=journal,
                closing_cash=result["closing_cash"],
                closing_card=result["closing_card"],
                in_gincore=in_gincore,
                hints=[{"raw": ln.get("raw"), "amount": ln.get("amount"), "hint": ln["gincore_hint"]} for ln in lines if ln.get("gincore_hint")],
                edited=[
                    {"at": local_stamp(m["at"]), "author": m.get("user_name"), "was": m.get("original_text"), "now": m.get("text")}
                    for m in window if m.get("edited_at") and (m.get("original_text") or "") != (m.get("text") or "")
                ],
                photos=[
                    {"at": local_stamp(m["at"]), "author": m.get("user_name"), "kind": m.get("kind")}
                    for m in window if not str(m.get("text") or "").strip() and m.get("kind") not in ("text", None)
                ],
                counts=journal_counts(lines),
                messages=len(window),
            )
            out.append(item)
        if len(so_cache) != so_known:
            keep = list(so_cache.items())[-SO_CACHE_MAX:]
            await self.db.set_setting(SO_CACHE_KEY, dict(keep))
        return out


def journal_counts(lines: list[dict[str, Any]]) -> dict[str, int]:
    actionable = [ln for ln in lines if not ln.get("is_checkpoint") and not ln.get("is_breakdown_total")
                  and not ln.get("is_quote") and ln.get("action") != "ignore"]
    return {
        "to_import": sum(1 for ln in actionable if not ln.get("posted")),
        "in_gincore": sum(1 for ln in actionable if ln.get("posted")),
        "unclear": sum(1 for ln in lines if ln.get("source") == "unrecognized" and not ln.get("is_checkpoint")
                       and not ln.get("is_quote") and float(ln.get("amount") or 0) > 0),
        "mismatch": sum(1 for ln in lines if ln.get("is_checkpoint") and (ln.get("cash_match") is False or ln.get("card_match") is False)),
    }


def summary_message(journals: list[dict[str, Any]]) -> str:
    if not journals:
        return "нет включённых чатов касс (настройте в «Финансы → Сведение касс»)"
    parts = []
    for j in journals:
        if not j.get("anchor"):
            parts.append(f"{j['title']}: нет точки отсчёта")
            continue
        c = j["counts"]
        parts.append(
            f"{j['title']}: к внесению {c['to_import']}, уже в Gincore {c['in_gincore']}, "
            f"непонятных {c['unclear']}, сверка не сошлась {c['mismatch']}"
        )
    return "; ".join(parts)
