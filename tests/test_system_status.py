import asyncio
from datetime import datetime, timedelta, timezone

from core import system_status as system

NOW = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)


def _ago(hours: float) -> str:
    return (NOW - timedelta(hours=hours)).isoformat()


class FakeDb:
    def __init__(self):
        self.data = {}

    async def get_setting(self, key, default=None):
        return self.data.get(key, default)

    async def set_setting(self, key, value):
        self.data[key] = value


def test_annotate_updates_states_and_groups():
    mods = [
        {"id": "quality", "status": "idle", "finished_at": _ago(2), "actions": [{"id": "a"}, {"id": "b", "kind": "primary"}]},
        {"id": "tech", "status": "idle", "finished_at": _ago(40), "actions": [{"id": "t"}]},
        {"id": "monitor", "status": "error", "finished_at": _ago(1), "message": "нет ответа"},
        {"id": "logistics", "status": "running", "finished_at": None},
        {"id": "vitrine-users", "status": "idle"},  # без срока свежести — не устаревает
        {"id": "processes-reviews", "status": "idle", "finished_at": _ago(150)},  # порог 192 ч
        {"id": "clients", "status": "idle", "pages": {"exported_at": _ago(5)}},  # время по снимку витрины
    ]
    out = {m["id"]: m for m in system.annotate_updates(mods, now=NOW)}
    assert out["quality"]["state"] == "ok"
    assert out["quality"]["primary_action"] == "b"
    assert out["quality"]["age_hours"] == 2.0
    assert out["tech"]["state"] == "stale"
    assert out["tech"]["primary_action"] == "t"
    assert out["monitor"]["state"] == "error"
    assert out["monitor"]["group"] == "monitor"
    assert out["logistics"]["state"] == "running"
    assert out["vitrine-users"]["state"] == "ok"
    assert out["vitrine-users"]["group"] == "access"
    assert out["processes-reviews"]["state"] == "ok"
    assert out["clients"]["state"] == "ok"
    assert out["clients"]["group"] == "vitrine"
    assert system.blocks_summary(list(out.values())) == {"total": 7, "ok": 4, "running": 1, "error": 1, "stale": 1}
    assert system.latest_export(list(out.values())) == _ago(5)


def test_block_errors_are_not_duplicated():
    db = FakeDb()
    mods = system.annotate_updates(
        [{"id": "monitor", "title": "Монитор", "status": "error", "finished_at": _ago(1), "message": "сбой"}], now=NOW
    )
    errs = system.block_errors(mods)
    assert len(errs) == 1 and errs[0]["message"] == "сбой"
    assert asyncio.run(system.add_errors(db, errs)) == 1
    assert asyncio.run(system.add_errors(db, errs)) == 0
    assert len(asyncio.run(system.list_errors(db))) == 1


def test_add_run_records_failed_steps_and_publish_error():
    db = FakeDb()
    body = {
        "id": "r1",
        "started_at": _ago(1),
        "duration_sec": 600,
        "steps": [
            {"key": "quality", "title": "Качество", "ok": True, "sec": 100},
            {"key": "tech", "title": "Техотдел", "ok": False, "sec": 5, "message": "таймаут"},
        ],
        "published": "",
        "publish_error": "push отклонён",
        "todo": ["проверить токен"],
    }
    run = asyncio.run(system.add_run(db, body))
    assert run["steps_ok"] == 1 and run["steps_failed"] == 1
    # повтор того же прогона не плодит записи
    asyncio.run(system.add_run(db, body))
    assert len(asyncio.run(system.list_runs(db))) == 1
    errs = asyncio.run(system.list_errors(db))
    assert {e["block_id"] for e in errs} == {"tech", "publish"}

    items = system.attention([], last_run=run)
    assert [i["kind"] for i in items] == ["error", "error"]
    assert all(i["view"] == "journal" for i in items)


def test_attention_order_and_targets():
    mods = system.annotate_updates(
        [
            {"id": "tech", "title": "Техотдел", "status": "idle", "finished_at": _ago(80), "actions": [{"id": "tech-run"}]},
            {"id": "quality", "title": "Качество", "status": "error", "message": "упал", "actions": [{"id": "q-run"}]},
        ],
        now=NOW,
    )
    items = system.attention(
        mods,
        connections=[{"title": "Облако", "ok": False, "note": "нет ответа"}, {"title": "ИИ", "ok": True}],
        cash=[{"title": "Касса 1", "warning": "не сошлось: 2"}, {"title": "Касса 2"}],
        debt_pending=3,
    )
    assert [(i["kind"], i["title"]) for i in items] == [
        ("error", "Качество"),
        ("error", "Подключение: Облако"),
        ("stale", "Техотдел"),
        ("warn", "Касса 1"),
        ("warn", "Дебиторка: решения на модерации"),
    ]
    assert items[0]["action"] == "q-run"
    assert items[2]["text"] == "не обновлялся 3 дн."
    assert items[3]["view"] == "finance" and items[3]["tab"] == "cash"
    assert items[4]["view"] == "debt"
    assert system.attention([]) == []


def test_run_checks_cache_and_failures():
    system.reset_checks_cache()
    calls = {"n": 0}

    async def good():
        calls["n"] += 1
        return "отвечает"

    async def bad():
        raise RuntimeError("отказ")

    checks = [("a", "Сервис A", good), ("b", "Сервис B", bad)]
    first = asyncio.run(system.run_checks(checks))
    assert first["cached"] is False
    by_id = {i["id"]: i for i in first["items"]}
    assert by_id["a"]["ok"] is True and by_id["a"]["note"] == "отвечает"
    assert by_id["b"]["ok"] is False and by_id["b"]["note"] == "отказ"

    again = asyncio.run(system.run_checks(checks))
    assert again["cached"] is True and calls["n"] == 1

    asyncio.run(system.run_checks(checks, refresh=True))
    assert calls["n"] == 2
    system.reset_checks_cache()
