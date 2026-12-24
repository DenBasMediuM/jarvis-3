import asyncio
import json
from datetime import date, timedelta

import core.main  # noqa: F401 — modules.reviews.service импортирует core.main (цикл), как в других тестах
from modules.reviews.service import QUEUE_SIZE, ReviewsService


class FakeDb:
    def __init__(self, day, tickets, called):
        cards = [{"ticket": t, "phone_norm": f"38050{t}"} for t in tickets]
        self.batch = {"day": day, "cards_json": json.dumps(cards), "tickets_json": json.dumps(tickets)}
        self.called = set(called)

    async def reviews_get_batch(self):
        return self.batch

    async def reviews_called_tickets(self):
        return self.called

    async def reviews_called_phones(self):
        return {"380509999"}            # звонок по телефону кандидата «9999» с другой квитанции


def run(db, rebuilt_count=30):
    svc = ReviewsService(db)
    calls = []

    async def ingest():
        return {"ok": True, "applied": 3}

    async def build(force=False):
        calls.append(force)
        return {"ok": True, "count": rebuilt_count}

    svc.ingest_inbox = ingest
    svc.build_batch = build
    return asyncio.run(svc.auto_pool()), calls


def test_pool_left_counts_tickets_and_phones():
    db = FakeDb(date.today().isoformat(), ["1", "2", "3", "9999"], called=["1"])
    assert asyncio.run(ReviewsService(db).pool_left()) == 2      # «1» по квитанции, «9999» по телефону


def test_auto_pool_keeps_fresh_pool():
    tickets = [str(i) for i in range(QUEUE_SIZE + 5)]
    res, calls = run(FakeDb((date.today() - timedelta(days=2)).isoformat(), tickets, called=[]))
    assert not res["rebuilt"] and not calls and "пересборка не нужна" in res["message"]
    assert "звонков с витрины 3" in res["message"]


def test_auto_pool_rebuilds_when_almost_done():
    tickets = [str(i) for i in range(20)]
    res, calls = run(FakeDb(date.today().isoformat(), tickets, called=tickets[:15]))   # осталось 5 < 10
    assert res["rebuilt"] and calls == [True] and "осталось 5 непрозвоненных → пул пересобран: 30" in res["message"]


def test_auto_pool_rebuilds_old_pool_and_warns_when_few():
    tickets = [str(i) for i in range(QUEUE_SIZE + 5)]
    res, calls = run(FakeDb((date.today() - timedelta(days=7)).isoformat(), tickets, called=[]), rebuilt_count=4)
    assert res["rebuilt"] and "пулу 7 дн." in res["message"] and "мало кандидатов" in res["message"]


def test_update_card_message_uses_saved_pool_description():
    from core.main import _reviews_card_message

    assert _reviews_card_message({}) is None
    saved = {"day": "2026-12-25", "message": "Пул 2026-12-25: 27 кандидатов (…)", "tickets_json": "[]"}
    assert _reviews_card_message(saved) == "Пул 2026-12-25: 27 кандидатов (…)"
    no_msg = {"day": "2026-12-25", "message": None, "tickets_json": json.dumps(["1", "2", "3"])}
    assert _reviews_card_message(no_msg) == "Пул 2026-12-25: 3 кандидатов"


class FakeClient:
    async def repair_orders(self, **_kw):
        orders = [
            {"id": "101", "status": "Выдан", "location": "Каретный", "phone": "0501110001"},  # уже звонили по квитанции
            {"id": "102", "status": "Выдан", "location": "Каретный", "phone": "0501110002"},  # уже звонили по телефону
            {"id": "103", "status": "Выдан", "location": "Сахарова", "phone": "0501110003"},
            {"id": "104", "status": "Выдан", "location": "Каретный", "phone": "0501110004"},
        ]
        return {"orders": orders}


class BuildDb:
    def __init__(self):
        self.saved = None

    async def reviews_get_batch(self):
        return None

    async def reviews_called_tickets(self):
        return {"101"}

    async def reviews_called_phones(self):
        from modules.reviews.service import normalize_phone

        return {normalize_phone("0501110002")}

    async def reviews_set_batch(self, **kw):
        self.saved = kw


def test_build_batch_counts_already_called():
    db = BuildDb()

    async def factory():
        return FakeClient()

    svc = ReviewsService(db, gincore_client_factory=factory)

    async def enrich(_client, cand):
        return {**cand, "crm_debt": 0}

    async def export():
        return None

    svc._enrich_card = enrich
    svc._safe_export = export
    res = asyncio.run(svc.build_batch(force=True))
    assert res["count"] == 1
    assert "уже звонили 2" in db.saved["message"]
    assert "Сахарова 1" in db.saved["message"]
