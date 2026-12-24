"""Сводка менеджеров в Telegram: работа каждого менеджера за день одним сообщением.

Утром отправляет scripts/rebuild.py (шаг после «Монитора СЦ»), по требованию — кнопка на странице «Обновления».
Группа ищется по названию среди чатов, где есть бот рабочих чатов, и запоминается (settings):
- manager_digest_config — {chat_id, title};
- manager_digest_state — последняя отправка {day, sent_at, title}.
"""

from __future__ import annotations

from datetime import date, datetime, timedelta, timezone
from typing import Any, Awaitable, Callable

from modules.manager_digest.digest import KYIV, NORM_DAYS, build_text

CONFIG_KEY = "manager_digest_config"
STATE_KEY = "manager_digest_state"
CHAT_TITLE = "СТАТИСТИКА ИТСА"


def kyiv_yesterday() -> str:
    return (datetime.now(KYIV).date() - timedelta(days=1)).isoformat()


def _in_day(iso: Any, start: datetime, end: datetime) -> bool:
    try:
        d = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return False
    if not d.tzinfo:
        d = d.replace(tzinfo=timezone.utc)
    return start <= d < end


class ManagerDigestService:
    def __init__(
        self,
        db: Any,
        *,
        feedback_client_factory: Callable[[], Any],
        send_message: Callable[..., Awaitable[Any]] | None = None,
    ) -> None:
        self.db = db
        self._feedback_factory = feedback_client_factory
        self._send = send_message

    async def local_data(self, day: str) -> dict[str, dict[str, Any]]:
        """Данные Jarvis по логинам витрины за местный день: отзывы, Google, дебиторка."""
        d = date.fromisoformat(day)
        start = datetime(d.year, d.month, d.day, tzinfo=KYIV)
        end = start + timedelta(days=1)
        out: dict[str, dict[str, Any]] = {}

        def rec(login: Any) -> dict[str, Any]:
            return out.setdefault(str(login or "").lower(), {"reviews_day": 0, "reviews_will": 0})

        for c in await self.db.reviews_list_calls(limit=100000):
            r = rec(c.get("manager"))
            r["reviews_any"] = True
            if c.get("called_at") and c["called_at"] < end.astimezone(timezone.utc).isoformat():
                r["reviews_last"] = max(r.get("reviews_last") or "", c["called_at"])
            if _in_day(c.get("called_at"), start, end):
                r["reviews_day"] += 1
                r["reviews_will"] += 1 if c.get("outcome") == "will_review" else 0
        for g in await self.db.reviews_list_google_stats(limit=100000):
            if _in_day(g.get("noted_at"), start, end):
                r = rec(g.get("noted_by"))
                r["google_at"] = max(r.get("google_at") or "", g["noted_at"])
        for x in await self.db.vyrobotka_debt_decisions_made():
            if _in_day(x.get("decision_at"), start, end):
                r = rec(x.get("decision_by"))
                r["debt"] = r.get("debt", 0) + 1
        out.pop("", None)
        return out

    async def build(self, day: str | None = None) -> dict[str, Any]:
        day = day or kyiv_yesterday()
        date.fromisoformat(day)  # ValueError на неверную дату
        fb = self._feedback_factory()
        if not getattr(fb, "configured", False):
            raise RuntimeError("облако «Улучшения» не настроено")
        d = date.fromisoformat(day)
        h_from, h_to = (d - timedelta(days=NORM_DAYS)).isoformat(), (d - timedelta(days=1)).isoformat()
        day_data = await fb.get_monitor_day(day)
        daily = await fb.get_monitor_daily(h_from, h_to)
        shifts = await fb.get_schedule(h_from, h_to, include_draft=True)
        text = build_text(day, day_data, daily, shifts, await self.local_data(day))
        return {"day": day, "text": text}

    async def chat(self) -> dict[str, Any]:
        cfg = await self.db.get_setting(CONFIG_KEY, None) or {}
        if cfg.get("chat_id"):
            return cfg
        summary = await self._feedback_factory()._request("GET", "/admin/tg/summary?days=60")
        for c in summary.get("chats") or []:
            if str(c.get("title") or "").strip().casefold() == CHAT_TITLE.casefold():
                cfg = {"chat_id": str(c["chat_id"]), "title": c.get("title")}
                await self.db.set_setting(CONFIG_KEY, cfg)
                return cfg
        raise RuntimeError(f"бот не видит группу «{CHAT_TITLE}» — добавьте его в группу")

    async def send(self, day: str | None = None) -> dict[str, Any]:
        if not self._send:
            raise RuntimeError("отправка в Telegram не настроена")
        cfg = await self.chat()
        built = await self.build(day)
        await self._send(built["text"], chat_id=cfg["chat_id"])
        state = {"day": built["day"], "sent_at": datetime.now(timezone.utc).isoformat(), "title": cfg.get("title")}
        await self.db.set_setting(STATE_KEY, state)
        d = date.fromisoformat(built["day"])
        return {**built, "sent": True, "message": f"сводка за {d.strftime('%d.%m')} отправлена в «{cfg.get('title')}»"}

    async def get_state(self) -> dict[str, Any]:
        return {"state": await self.db.get_setting(STATE_KEY, None) or {}, "config": await self.db.get_setting(CONFIG_KEY, None) or {}}
