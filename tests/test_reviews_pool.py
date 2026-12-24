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
