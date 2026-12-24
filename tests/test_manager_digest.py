import asyncio
from datetime import date, timedelta

from modules.manager_digest.digest import build_text, call_norms, gincore_norms, with_norm
from modules.manager_digest.service import ManagerDigestService

DAY = "2027-01-20"


def _hist_days(n):
    d = date.fromisoformat(DAY)
    return [(d - timedelta(days=k)).isoformat() for k in range(1, n + 1)]


def _daily():
    rows = []
    for day in _hist_days(10):
        rows.append({"source": "gincore", "actor": "Автор А", "day": day, "kind": "accepted", "n": 8, "duration_sec": 0})
        rows.append({"source": "gincore", "actor": "Автор А", "day": day, "kind": "status", "n": 20, "duration_sec": 0})
        rows.append({"source": "binotel", "actor": "902", "day": day, "kind": "call_in", "n": 30, "duration_sec": 1800})
        rows.append({"source": "binotel", "actor": "902", "day": day, "kind": "call_out", "n": 40, "duration_sec": 2400})
    return rows


def _ev(kind, at, source="gincore", **extra):
    return {"kind": kind, "at": at, "source": source, **extra}


DAY_DATA = {
    "managers": [
        {
            "id": 1, "name": "Менеджер А", "login": "mgr_a", "gincore_name": "Автор А",
            "shifts": [{"branch_id": "karetny", "branch_name": "Каретный"}],
            "events": [
                _ev("call_in", f"{DAY}T08:00:00.000Z", "binotel", duration_sec=600),
                _ev("call_out", f"{DAY}T09:00:00.000Z", "binotel", duration_sec=300),
                _ev("accepted", f"{DAY}T10:00:00.000Z"),
                _ev("status", f"{DAY}T11:00:00.000Z"),
                _ev("comment_private", f"{DAY}T12:00:00.000Z"),
                _ev("tg_message", f"{DAY}T13:00:00.000Z", "telegram", chat="касса"),
                _ev("vitrine_action", f"{DAY}T14:00:00.000Z", "vitrine", detail="Платная диагностика: статус"),
            ],
        },
        {"id": 2, "name": "Менеджер Б", "login": "mgr_b", "shifts": [], "events": []},
    ],
    "calls": {
        "missed": [
            {"at": f"{DAY}T08:00:00.000Z", "callback_at": f"{DAY}T08:06:00.000Z"},
            {"at": f"{DAY}T09:00:00.000Z", "callback_at": None},
        ],
        "unassigned": {"segedska": 2},
    },
}


def test_with_norm_threshold():
    assert with_norm(10, 10) == "10"
    assert with_norm(12, 10) == "12"
    assert with_norm(5, 10) == "5 ↓ (обычно 10)"
    assert with_norm(20, 10) == "20 ↑ (обычно 10)"
    assert with_norm(3, None) == "3"


def test_norms_need_enough_days_and_gincore_cutoff(monkeypatch):
    import modules.manager_digest.digest as dg

    monkeypatch.setattr(dg, "GINCORE_NORM_FROM", "2000-01-01")
    n = gincore_norms("Автор А", DAY, _daily())
    assert n["accepted"] == 8 and n["status"] == 20 and n["issued"] == 0
    monkeypatch.setattr(dg, "GINCORE_NORM_FROM", _hist_days(3)[-1])  # только 3 дня истории — мало
    assert gincore_norms("Автор А", DAY, _daily()) is None
    c = call_norms(1, "karetny", DAY, _daily(), [])
    assert c == {"in": 30, "out": 40, "min": 70}
    assert call_norms(1, "segedska", DAY, _daily(), []) is None


def test_build_text(monkeypatch):
    import modules.manager_digest.digest as dg

    monkeypatch.setattr(dg, "GINCORE_NORM_FROM", "2000-01-01")
    local = {"mgr_a": {"reviews_any": True, "reviews_day": 0, "reviews_last": "2027-01-15T10:00:00Z", "debt": 3}}
    text = build_text(DAY, DAY_DATA, _daily(), [], local)
    lines = text.splitlines()
    assert lines[0] == "👥 Менеджеры · ср 20.01"
    assert "👤 Менеджер А — Каретный (смена)" in lines
    assert "⏱ 10:00 → 16:00" in lines
    assert "📞 вх. 1 ↓ (обычно 30) · исх. 1 ↓ (обычно 40) · 15 мин ↓ (обычно 70)" in lines
    assert "🧾 приёмок 1 ↓ (обычно 8) · статусов 1 ↓ (обычно 20) · комм. 1" in lines
    assert "⭐ отзывы: 0 звонков (последний 15.01)" in lines
    assert "🖥 дебиторка 3 · диагностика 1" in lines
    assert "💬 касса 1" in lines
    assert "👤 Менеджер Б — нет активности" in lines
    local["mgr_a"]["reviews_last"] = "2026-12-01T10:00:00Z"  # давно не обзванивает — строку не показываем
    assert "⭐" not in build_text(DAY, DAY_DATA, _daily(), [], local)
    assert "📞 Пропущено 2: перезвонили 1 (обычно за ~6 мин), без перезвона 1" in lines
    assert "📞 Отвечено без менеджера в смене: Сегедская 2" in lines


class FakeDb:
    def __init__(self):
        self.settings = {}

    async def reviews_list_calls(self, limit=500):
        return [
            {"manager": "mgr_a", "called_at": "2027-01-20T09:00:00.000Z", "outcome": "will_review"},
            {"manager": "mgr_a", "called_at": "2027-01-20T23:30:00.000Z", "outcome": "no_answer"},  # 21.01 по Киеву
            {"manager": "mgr_a", "called_at": "2027-01-10T09:00:00.000Z", "outcome": "no_answer"},
        ]

    async def reviews_list_google_stats(self, limit=500):
        return [{"noted_by": "mgr_a", "noted_at": "2027-01-20T13:16:00.000Z"}]

    async def vyrobotka_debt_decisions_made(self):
        return [{"decision_by": "mgr_b", "decision_at": "2027-01-20T07:00:00.000Z"}, {"decision_by": "mgr_b", "decision_at": "2027-01-19T07:00:00.000Z"}]

    async def get_setting(self, key, default=None):
        return self.settings.get(key, default)

    async def set_setting(self, key, value):
        self.settings[key] = value


class FakeFb:
    configured = True

    async def get_monitor_day(self, day):
        return DAY_DATA

    async def get_monitor_daily(self, a, b):
        return []

    async def get_schedule(self, a, b, include_draft=False):
        return []

    async def _request(self, method, path):
        return {"chats": [{"chat_id": -100, "title": "Касса"}, {"chat_id": -555, "title": "СТАТИСТИКА ИТСА"}]}


def test_local_data_by_kyiv_day():
    svc = ManagerDigestService(FakeDb(), feedback_client_factory=FakeFb)
    loc = asyncio.run(svc.local_data(DAY))
    assert loc["mgr_a"]["reviews_day"] == 1 and loc["mgr_a"]["reviews_will"] == 1
    assert loc["mgr_a"]["reviews_last"] == "2027-01-20T09:00:00.000Z"
    assert loc["mgr_a"]["google_at"] == "2027-01-20T13:16:00.000Z"
    assert loc["mgr_b"]["debt"] == 1


def test_send_finds_group_and_remembers_it():
    db = FakeDb()
    sent = []

    async def send(text, *, chat_id, parse_mode=None):
        sent.append((chat_id, text))

    svc = ManagerDigestService(db, feedback_client_factory=FakeFb, send_message=send)
    res = asyncio.run(svc.send(DAY))
    assert sent[0][0] == "-555" and sent[0][1].startswith("👥 Менеджеры")
    assert res["message"] == "сводка за 20.01 отправлена в «СТАТИСТИКА ИТСА»"
    assert db.settings["manager_digest_config"] == {"chat_id": "-555", "title": "СТАТИСТИКА ИТСА"}
    assert db.settings["manager_digest_state"]["day"] == DAY
