"""Монитор СЦ, шаг 6 — звонки Binotel (REST API 4.0, только чтение статистики).

Входящие идут на группу 822: она звонит сразу на все телефоны (902 Каретный, 903 Сахарова,
907 и 911 Сегедская, 912), трубку берёт кто первый — в звонке это `internalNumber` линии.
Никто не ответил за 60 с или нерабочее время (голосовая почта) — звонок остаётся на 822: это общий
пропущенный, без филиала. Звонки 903/912 тоже уходят в облако (для общего числа входящих),
но без филиала — на шкалу менеджеров они не попадают. Записи разговоров не трогаем.
"""

from __future__ import annotations

import asyncio
import re
from datetime import date, datetime, timedelta, timezone
from typing import Any

import httpx

from modules.monitor.gincore_events import KYIV

API_URL = "https://api.binotel.com/api/4.0"
GROUP_LINE = "822"
# линия → филиал расписания (кто в смене на филиале — тот и говорил)
LINES = {"902": "karetny", "907": "segedska", "911": "segedska"}
# Binotel ограничивает частоту: «Requests are too frequent. You can do this request after 9 sec.»
TOO_FREQUENT_RE = re.compile(r"too frequent.*?after (\d+) sec", re.I)
MAX_RETRIES = 3


class BinotelError(RuntimeError):
    pass


class BinotelClient:
    def __init__(self, key: str, secret: str, *, transport: Any = None, timeout: float = 60.0, sleep: Any = None) -> None:
        self._sleep = sleep or asyncio.sleep
        self.key = key
        self.secret = secret
        self._transport = transport
        self.timeout = timeout

    @property
    def configured(self) -> bool:
        return bool(self.key and self.secret)

    async def call(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        for attempt in range(MAX_RETRIES + 1):
            try:
                return await self._call_once(method, params)
            except BinotelError as exc:
                m = TOO_FREQUENT_RE.search(str(exc))
                if not m or attempt == MAX_RETRIES:
                    raise
                await self._sleep(min(60, int(m.group(1)) + 1))
        raise BinotelError(f"Binotel {method}: не ответил")  # недостижимо

    async def _call_once(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        async with httpx.AsyncClient(timeout=self.timeout, transport=self._transport) as client:
            res = await client.post(f"{API_URL}/{method}.json", json={"key": self.key, "secret": self.secret, **params})
        try:
            data = res.json()
        except ValueError as exc:
            raise BinotelError(f"Binotel {method}: HTTP {res.status_code}") from exc
        if data.get("status") != "success":
            # секрет в ответе не повторяется, но на всякий случай текст ошибки укорачиваем
            raise BinotelError(f"Binotel {method}: {str(data.get('message') or data.get('code') or res.status_code)[:200]}")
        return data

    async def calls_for_day(self, day: date) -> list[dict[str, Any]]:
        """Входящие и исходящие за местный день (Киев)."""
        start = datetime(day.year, day.month, day.day, tzinfo=KYIV)
        a = int(start.timestamp())
        b = int((start + timedelta(days=1)).timestamp()) - 1
        out: list[dict[str, Any]] = []
        for method in ("stats/incoming-calls-for-period", "stats/outgoing-calls-for-period"):
            data = await self.call(method, {"startTime": a, "stopTime": b})
            details = data.get("callDetails") or {}
            out.extend(details.values() if isinstance(details, dict) else details)
        return out


def _int(v: Any) -> int:
    try:
        return max(0, int(v))
    except (TypeError, ValueError):
        return 0


def call_event(c: dict[str, Any]) -> dict[str, Any] | None:
    """Звонок Binotel → событие монитора (или None, если без времени)."""
    ts = _int(c.get("startTime"))
    if not ts:
        return None
    local = datetime.fromtimestamp(ts, KYIV)
    line = str(c.get("internalNumber") or "").strip()
    disposition = str(c.get("disposition") or "").strip().upper()
    outgoing = str(c.get("callType")) == "1"
    answered = disposition == "ANSWER"
    if outgoing:
        kind = "call_out"
    elif answered and line and line != GROUP_LINE:
        kind = "call_in"
    else:
        kind = "call_missed"
    pbx = c.get("pbxNumberData") if isinstance(c.get("pbxNumberData"), dict) else {}
    call_id = str(c.get("generalCallID") or c.get("callID") or "").strip()
    if not call_id:
        return None
    return {
        "key": f"bt{call_id}{'o' if outgoing else 'i'}",
        "source": "binotel",
        "order_id": None,
        "at": datetime.fromtimestamp(ts, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "day": local.date().isoformat(),
        "actor": line or GROUP_LINE,
        "kind": kind,
        "detail": disposition or None,
        "text": str(pbx.get("number") or "")[:20] or None,  # на какой городской номер звонили / с какого звонили
        "duration_sec": _int(c.get("billsec")),
        "wait_sec": _int(c.get("waitsec")),
        "phone": str(c.get("externalNumber") or "").strip()[:20] or None,
        "branch_id": None if kind == "call_missed" else LINES.get(line),
    }


def call_events(calls: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out = []
    for c in calls:
        e = call_event(c)
        if e:
            out.append(e)
    return out
