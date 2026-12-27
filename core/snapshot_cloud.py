"""Снимки витрины с личными данными клиентов — в облако jarvis-feedback (а не только в открытый docs/…/data.json).

Отправка не обязательна для обновления: ошибка облака пишется в лог и в ответ, снимок на диске уже готов.
"""

from __future__ import annotations

import json
import logging
from pathlib import Path
from typing import Any, Callable

log = logging.getLogger(__name__)


async def upload_snapshot(factory: Callable[[], Any] | None, name: str, path: Path) -> dict[str, Any]:
    """Отправить уже записанный снимок (файл path) в облако под именем name. Ничего не бросает."""
    if factory is None:
        return {"ok": False, "skipped": "no_client"}
    try:
        fb = factory()
        if not getattr(fb, "configured", False):
            return {"ok": False, "skipped": "not_configured"}
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        res = await fb.put_snapshot(name, data)
        return {"ok": True, "size": res.get("size"), "updated_at": res.get("updated_at")}
    except Exception as exc:  # noqa: BLE001 — облако не должно ломать обновление снимка
        log.warning("snapshot %s → cloud failed: %s", name, exc)
        return {"ok": False, "error": str(exc)[:300]}


def cloud_publish_result(cloud: dict[str, Any] | None) -> dict[str, Any]:
    """Ответ «публикации» для снимков, которые живут только в облаке (вместо git push)."""
    cloud = cloud or {}
    return {
        "ok": bool(cloud.get("ok")),
        "skipped": True,
        "reason": "cloud",
        "pushed": False,
        "committed": False,
        "cloud": cloud,
    }
