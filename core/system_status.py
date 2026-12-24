"""Пульт системы: состояние блоков, подключения, история прогонов и журнал сбоев.

Данные — только в локальной базе Jarvis (settings):
- system_runs — последние прогоны scripts/rebuild.py (их присылает сам скрипт в конце);
- system_errors — журнал сбоев: шаги прогонов с ошибкой и блоки, которые завершились ошибкой.

Здесь только чистые функции и работа с settings; сбор данных из сервисов — в core/main.py.
"""

from __future__ import annotations

import asyncio
import time
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable

RUNS_KEY = "system_runs"
ERRORS_KEY = "system_errors"
RUNS_MAX = 30
ERRORS_MAX = 100
CONNECTIONS_TTL_S = 300
CHECK_TIMEOUT_S = 12.0

STALE_HOURS_DEFAULT = 36          # утренний прогон раз в сутки — блок старше полутора суток устарел
STALE_HOURS = {
    "vitrine-users": None,        # обновляется вручную, «устареть» не может
    "processes-reviews": 24 * 8,  # пул отзывов пересобирается, когда выработан или старше 7 дней
}
GROUPS = {"monitor": "monitor", "manager-digest": "monitor", "vitrine-users": "access"}
GROUP_TITLES = {"vitrine": "Для витрины", "monitor": "Монитор и сводки", "access": "Доступы витрины"}


def parse_iso(value: Any) -> datetime | None:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def annotate_updates(modules: list[dict[str, Any]], now: datetime | None = None) -> list[dict[str, Any]]:
    """Каждому блоку: группа, когда обновлён, возраст в часах и итоговое состояние ok / running / error / stale."""
    now = now or datetime.now(timezone.utc)
    for m in modules:
        mid = str(m.get("id") or "")
        m["group"] = GROUPS.get(mid, "vitrine")
        when = parse_iso(m.get("finished_at")) or parse_iso((m.get("pages") or {}).get("exported_at"))
        m["updated_at"] = when.isoformat() if when else None
        m["age_hours"] = round((now - when).total_seconds() / 3600, 1) if when else None
        limit = STALE_HOURS.get(mid, STALE_HOURS_DEFAULT)
        status = str(m.get("status") or "idle")
        if status == "running":
            state = "running"
        elif status == "error":
            state = "error"
        elif limit is not None and (when is None or (now - when).total_seconds() > limit * 3600):
            state = "stale"
        else:
            state = "ok"
        m["state"] = state
        primary = next((a for a in m.get("actions") or [] if a.get("kind") == "primary"), None)
        m["primary_action"] = (primary or (m.get("actions") or [{}])[0]).get("id")
    return modules


def blocks_summary(modules: list[dict[str, Any]]) -> dict[str, int]:
    out = {"total": len(modules), "ok": 0, "running": 0, "error": 0, "stale": 0}
    for m in modules:
        out[m.get("state") or "ok"] = out.get(m.get("state") or "ok", 0) + 1
    return out


def latest_export(modules: list[dict[str, Any]]) -> str | None:
    """Самый свежий экспорт снимков витрины (docs/*/data.json)."""
    best: datetime | None = None
    for m in modules:
        dt = parse_iso((m.get("pages") or {}).get("exported_at"))
        if dt and (best is None or dt > best):
            best = dt
    return best.isoformat() if best else None


# ───────────────────────────── журнал сбоев и прогоны ─────────────────────────────

async def list_errors(db: Any) -> list[dict[str, Any]]:
    return list(await db.get_setting(ERRORS_KEY, None) or [])


async def add_errors(db: Any, items: list[dict[str, Any]]) -> int:
    """Добавить сбои (новые сверху); повтор того же сбоя (key) не дублируется."""
    if not items:
        return 0
    log = await list_errors(db)
    seen = {e.get("key") for e in log}
    fresh = [e for e in items if e.get("key") not in seen]
    if fresh:
        await db.set_setting(ERRORS_KEY, (fresh + log)[:ERRORS_MAX])
    return len(fresh)


def block_errors(modules: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Блоки, завершившиеся ошибкой, — записи журнала (ключ: блок + время завершения)."""
    out = []
    for m in modules:
        if m.get("state") != "error":
            continue
        at = m.get("finished_at") or m.get("started_at") or now_iso()
        out.append({
            "key": f"block:{m.get('id')}:{at}",
            "at": at,
            "source": "block",
            "block_id": m.get("id"),
            "title": m.get("title"),
            "message": str(m.get("message") or "ошибка без описания")[:500],
            "action": m.get("primary_action"),
        })
    return out


def normalize_run(body: dict[str, Any]) -> dict[str, Any]:
    steps = []
    for s in body.get("steps") or []:
        steps.append({
            "key": str(s.get("key") or ""),
            "title": str(s.get("title") or s.get("key") or ""),
            "ok": bool(s.get("ok")),
            "sec": int(s.get("sec") or 0),
            "message": str(s.get("message") or "")[:500],
        })
    started = body.get("started_at") or now_iso()
    return {
        "id": str(body.get("id") or started),
        "started_at": started,
        "finished_at": body.get("finished_at") or now_iso(),
        "duration_sec": int(body.get("duration_sec") or 0),
        "mode": str(body.get("mode") or "full"),
        "steps": steps,
        "steps_ok": sum(1 for s in steps if s["ok"]),
        "steps_failed": sum(1 for s in steps if not s["ok"]),
        "exports_ok": int(body.get("exports_ok") or 0),
        "exports_total": int(body.get("exports_total") or 0),
        "published": str(body.get("published") or ""),
        "publish_error": str(body.get("publish_error") or "")[:500],
        "todo": [str(t)[:300] for t in (body.get("todo") or [])][:10],
    }


async def add_run(db: Any, body: dict[str, Any]) -> dict[str, Any]:
    run = normalize_run(body)
    runs = [r for r in await list_runs(db) if r.get("id") != run["id"]]
    await db.set_setting(RUNS_KEY, ([run] + runs)[:RUNS_MAX])
    errors = [
        {"key": f"run:{run['id']}:{s['key']}", "at": run["finished_at"], "source": "run", "block_id": s["key"],
         "title": s["title"], "message": s["message"] or "ошибка шага прогона", "action": None}
        for s in run["steps"] if not s["ok"]
    ]
    if run["publish_error"]:
        errors.append({"key": f"run:{run['id']}:publish", "at": run["finished_at"], "source": "run",
                       "block_id": "publish", "title": "Публикация витрины", "message": run["publish_error"],
                       "action": None})
    await add_errors(db, errors)
    return run


async def list_runs(db: Any) -> list[dict[str, Any]]:
    return list(await db.get_setting(RUNS_KEY, None) or [])


# ───────────────────────────── подключения ─────────────────────────────

Check = Callable[[], Awaitable[str]]
_cache: dict[str, Any] = {"at": 0.0, "items": None}


async def run_checks(checks: list[tuple[str, str, Check]], *, refresh: bool = False) -> dict[str, Any]:
    """Проверки «отвечает ли» (id, название, проверка → короткий текст); результат помнится 5 минут."""
    if not refresh and _cache["items"] is not None and time.time() - _cache["at"] < CONNECTIONS_TTL_S:
        return {"checked_at": _cache["checked_at"], "items": _cache["items"], "cached": True}

    async def one(cid: str, title: str, fn: Check) -> dict[str, Any]:
        t0 = time.time()
        try:
            note = await asyncio.wait_for(fn(), CHECK_TIMEOUT_S)
            ok = True
        except asyncio.TimeoutError:
            note, ok = f"не ответил за {int(CHECK_TIMEOUT_S)} с", False
        except Exception as exc:  # noqa: BLE001
            note, ok = str(exc)[:200] or type(exc).__name__, False
        return {"id": cid, "title": title, "ok": ok, "note": note, "ms": int((time.time() - t0) * 1000)}

    items = await asyncio.gather(*(one(*c) for c in checks))
    _cache.update(at=time.time(), items=list(items), checked_at=now_iso())
    return {"checked_at": _cache["checked_at"], "items": list(items), "cached": False}


def reset_checks_cache() -> None:
    _cache.update(at=0.0, items=None)


# ───────────────────────────── «требует внимания» ─────────────────────────────

def attention(
    modules: list[dict[str, Any]],
    *,
    last_run: dict[str, Any] | None = None,
    connections: list[dict[str, Any]] | None = None,
    cash: list[dict[str, Any]] | None = None,
    debt_pending: int = 0,
) -> list[dict[str, Any]]:
    """Только то, что требует действия: сбой, устаревший блок, упавшее подключение, касса без точки отсчёта, модерация."""
    items: list[dict[str, Any]] = []
    for m in modules:
        if m.get("state") == "error":
            items.append({"kind": "error", "title": m.get("title"), "text": str(m.get("message") or "ошибка")[:300],
                          "action": m.get("primary_action"), "action_label": "Повторить"})
    if last_run:
        for s in last_run.get("steps") or []:
            if not s.get("ok"):
                items.append({"kind": "error", "title": f"Прогон: {s.get('title')}",
                              "text": str(s.get("message") or "шаг завершился ошибкой")[:300],
                              "view": "journal", "action_label": "Журнал"})
        if last_run.get("publish_error"):
            items.append({"kind": "error", "title": "Публикация витрины", "text": last_run["publish_error"][:300],
                          "view": "journal", "action_label": "Журнал"})
    for c in connections or []:
        if not c.get("ok"):
            items.append({"kind": "error", "title": f"Подключение: {c.get('title')}", "text": c.get("note") or "",
                          "view": "modules", "action_label": "Настроить"})
    for m in modules:
        if m.get("state") == "stale":
            age = m.get("age_hours")
            text = f"не обновлялся {int(age // 24)} дн." if age and age >= 48 else (
                f"не обновлялся {int(age)} ч" if age else "ещё ни разу не обновлялся")
            items.append({"kind": "stale", "title": m.get("title"), "text": text,
                          "action": m.get("primary_action"), "action_label": "Обновить"})
    for j in cash or []:
        if j.get("warning"):
            items.append({"kind": "warn", "title": j.get("title") or "Касса", "text": j["warning"],
                          "view": "finance", "tab": "cash", "action_label": "Открыть"})
    if debt_pending:
        items.append({"kind": "warn", "title": "Дебиторка: решения на модерации",
                      "text": f"ждут проверки: {debt_pending}", "view": "debt", "action_label": "Модерировать"})
    return items
