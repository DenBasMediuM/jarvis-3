"""Снимки «Отзывы» / «Дебиторка» уходят в облако витрины (выдаются только по входу)."""

from __future__ import annotations

import asyncio
import json

import httpx

from core.snapshot_cloud import upload_snapshot
from modules.feedback.client import FeedbackClient


def _client(handler):
    return FeedbackClient("https://w.example/", "adm", transport=httpx.MockTransport(handler))


def test_upload_sends_file_as_is(tmp_path):
    snap = {"exported_at": "2026-12-27T10:00:00", "cards": [{"client_name": "Тест"}], "inbox": {"write_key": "k"}}
    f = tmp_path / "data.json"
    f.write_text(json.dumps(snap, ensure_ascii=False), encoding="utf-8")
    seen = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["method"], seen["path"] = req.method, req.url.path
        seen["auth"] = req.headers["Authorization"]
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, json={"ok": True, "size": 123, "updated_at": "x"})

    res = asyncio.run(upload_snapshot(lambda: _client(handler), "reviews", f))
    assert res == {"ok": True, "size": 123, "updated_at": "x"}
    assert seen["method"] == "PUT" and seen["path"] == "/admin/snapshot/reviews"
    assert seen["auth"] == "Bearer adm"
    assert seen["body"] == snap  # ключи вырезает само облако


def test_upload_never_raises(tmp_path):
    f = tmp_path / "data.json"
    f.write_text("{}", encoding="utf-8")
    assert asyncio.run(upload_snapshot(None, "reviews", f)) == {"ok": False, "skipped": "no_client"}
    assert asyncio.run(upload_snapshot(lambda: FeedbackClient("", ""), "reviews", f)) == {
        "ok": False,
        "skipped": "not_configured",
    }

    def fail(req: httpx.Request) -> httpx.Response:
        return httpx.Response(413, json={"ok": False, "error": "too_large", "message": "Снимок большой"})

    res = asyncio.run(upload_snapshot(lambda: _client(fail), "vyrobotka", f))
    assert res["ok"] is False and "413" in res["error"]

    def boom():
        raise RuntimeError("нет сети")

    assert asyncio.run(upload_snapshot(boom, "vyrobotka", f))["ok"] is False
    assert asyncio.run(upload_snapshot(lambda: _client(fail), "vyrobotka", tmp_path / "missing.json"))["ok"] is False


def test_private_snapshots_never_published_to_github():
    import pytest

    from core.pages_publish import publish_docs_files

    for p in ("docs/reviews/data.json", "docs/vyrobotka/data.json"):
        with pytest.raises(ValueError, match="личными данными"):
            publish_docs_files([p], message="x")


def test_cloud_publish_result():
    from core.snapshot_cloud import cloud_publish_result

    ok = cloud_publish_result({"ok": True, "size": 1})
    assert ok["ok"] is True and ok["reason"] == "cloud" and ok["pushed"] is False
    assert cloud_publish_result(None)["ok"] is False
