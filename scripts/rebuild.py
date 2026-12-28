#!/usr/bin/env python3
"""
Пересборка данных Jarvis + публикация витрины + сводка в терминал.

Делает то же, что ежедневный прогон в чате с Claude:
  1) синхронизации блоков (Качество → Досогласования → Дебиторка → КПД → Буфер →
     Аутсорс → Постоянные клиенты → Платная диагностика → Логистика → Техотдел);
  2) экспорт снимков в docs/*/data.json;
  3) git add изменённых data-файлов + POST /api/pages/publish (commit + push); снимки «Дебиторка» и
     «Отзывы» (телефоны клиентов) экспорт сам кладёт в облако витрины — на GitHub их нет;
  4) обновление Google Таблицы «Jarvis — статистика» через воркер;
  5) чтение статистики работы менеджеров и итоговая сводка.

Запуск (из корня репозитория, Jarvis должен быть запущен: python run.py):
    python3 scripts/rebuild.py                # полный прогон
    python3 scripts/rebuild.py --debt new     # сверять только новые долги (быстрее)
    python3 scripts/rebuild.py --report-only  # только сводка «работа менеджеров / что сделать»
    python3 scripts/rebuild.py --help

Только стандартная библиотека Python 3.9+. Инструкция для доработки: scripts/REBUILD.md
"""
from __future__ import annotations

import argparse
import json
import re
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

# ───────────────────────────── настройки ─────────────────────────────

BASE_URL = "http://127.0.0.1:8787"
REPO_DIR = Path(__file__).resolve().parent.parent
SHEETS_URL = "https://jarvis-stats-mcp.isaev-denis-igorevih.workers.dev/sheets/refresh"

POLL_SEC = 5                 # как часто опрашивать статус асинхронной задачи
PROGRESS_EVERY_SEC = 30      # как часто печатать прогресс долгой задачи
STEP_TIMEOUT_SEC = 60 * 60   # предохранитель: одна задача не дольше часа

# Логины, которые НЕ считаются менеджерами (тесты / сам Денис).
NON_MANAGERS = {"demo", "admin"}

# Шаги синхронизации — ПО ПОРЯДКУ (порядок важен: Аутсорс и Диагностика берут данные из Качества,
# Диагностика ещё и из Постоянных клиентов; Техотдел — из Качества, Досогласований и Постоянных клиентов).
#   key    — короткий ключ (используется в сводке и --only/--skip)
#   title  — название блока для человека
#   url    — эндпоинт; POST запускает, GET (для async) отдаёт статус
#   body   — JSON-тело POST (None → {})
#   field  — поле в ответе GET со статусом {status, done, total, message}; None → шаг синхронный
#   sync_message — для синхронного шага: функция, достающая message из ответа POST
#   poll   — (необязательно) свой интервал опроса, сек; для шагов с огромным ответом GET
STEPS: List[Dict[str, Any]] = [
    # первым: короткий (~1,5 мин), таблица зарплат уходит в чат с утра. Ничего не делает, если нового
    # отчёта Али нет; расчёт с проблемами остаётся черновиком (в сводке — «нужна проверка»).
    {"key": "salary", "title": "Зарплаты мастеров", "url": "/api/salary/auto",
     "body": None, "field": "sync"},
    # журналы касс из чатов касс (без копирования): ничего не вносит в Gincore, только готовит и считает
    {"key": "cash", "title": "Кассы", "url": "/api/cash-auto/sync",
     "body": None, "field": "sync"},
    # синхронный: свежие звонки с витрины; пул почти выработан (< 10) или старше 7 дней — пересборка
    # (экспорт ниже выкладывает новый пул на витрину в этом же прогоне)
    {"key": "reviews_pool", "title": "Пул отзывов", "url": "/api/reviews/auto",
     "body": None, "field": None, "sync_message": lambda j: (j or {}).get("message") or str(j)[:300]},
    {"key": "quality", "title": "Качество", "url": "/api/quality/sync",
     "body": {"force": False}, "field": "sync"},
    # full=true обязательно: перечитывает ВСЕ недельные листы (иначе пропускаются недели,
    # заполненные задним числом).
    {"key": "vyrobotka", "title": "Досогласования", "url": "/api/vyrobotka/sync",
     "body": {"full": True}, "field": "sync"},
    # body подставляется из --debt (all|new). Режим all ≈ 15–20 мин.
    {"key": "debt", "title": "Дебиторка", "url": "/api/vyrobotka/debt-verify",
     "body": {"mode": "all"}, "field": "verify", "poll": 15},
    {"key": "kpi", "title": "КПД филиалов", "url": "/api/branch-kpi/sync",
     "body": None, "field": "sync"},
    {"key": "buffer", "title": "Буфер", "url": "/api/buffer-quality/sync",
     "body": None, "field": None,
     "sync_message": lambda j: _buffer_message(j)},
    {"key": "outsource", "title": "Аутсорс", "url": "/api/outsource/sync",
     "body": None, "field": "sync"},
    {"key": "clients", "title": "Постоянные клиенты", "url": "/api/clients/sync",
     "body": None, "field": "sync"},
    {"key": "diag", "title": "Платная диагностика", "url": "/api/diag/sync",
     "body": None, "field": "sync"},
    # после «Аутсорса» и «Платной диагностики» (берёт их данные). Из Gincore — только текущий и незакрытые
    # месяцы, 1 запрос/с (~10–50 запросов, до 3 мин); снимок — в облако (право «Финансы»).
    {"key": "growth", "title": "Карта роста", "url": "/api/growth/sync",
     "body": None, "field": "sync"},
    {"key": "logistics", "title": "Логистика", "url": "/api/logistics/sync",
     "body": None, "field": "sync"},
    # Снимок «Техотдела» (выработка по «В отчете», прогноз, скорость, зависшие, отказы) уходит в облако.
    # /api/tech/backfill здесь НЕ вызывать: это разовая дозагрузка скорости (~10 мин).
    {"key": "tech", "title": "Техотдел", "url": "/api/tech/sync",
     "body": None, "field": "sync"},
    # Монитор СЦ: ленты ~450 квитанций Gincore → события менеджеров в облако (7–8 мин).
    # Раз в 7 дней сам добавляет старые квитанции (отказы, курьер/склад) — тогда ~35–40 мин.
    {"key": "monitor", "title": "Монитор СЦ", "url": "/api/monitor/sync",
     "body": None, "field": "sync"},
    # синхронный, строго после «Монитора СЦ» (нужны свежие события): работа менеджеров за вчера
    # одним сообщением в группу «СТАТИСТИКА ИТСА»
    {"key": "digest", "title": "Сводка менеджеров", "url": "/api/manager-digest/send",
     "body": None, "field": None, "sync_message": lambda j: (j or {}).get("message") or str(j)[:300]},
]

# Экспорт снимков витрины (каждый пишет свой docs/*/data.json).
EXPORTS: List[str] = [
    "/api/quality/export-pages",
    "/api/vyrobotka/export-pages",
    "/api/branch-kpi/export-pages",
    "/api/buffer-quality/export-pages",
    "/api/outsource/export-pages",
    "/api/reviews/export-pages",
    "/api/logistics/export-pages",
    "/api/vitrine/users/export",
]

# Файлы данных, которые разрешено стейджить и публиковать. Всё остальное скрипт не трогает.
# docs/vyrobotka/data.json и docs/reviews/data.json (телефоны клиентов) — только в облаке витрины, их тут нет.
DATA_FILES: List[str] = [
    "docs/quality/data.json",
    "docs/branch-kpi/data.json",
    "docs/buffer-quality/data.json",
    "docs/outsource/data.json",
    "docs/logistics/data.json",
    "docs/auth/users.json",
]

# ───────────────────────────── вывод ─────────────────────────────

USE_COLOR = sys.stdout.isatty()


def c(text: str, code: str) -> str:
    return f"\033[{code}m{text}\033[0m" if USE_COLOR else text


def ok(msg: str) -> None:
    print(c("✅ ", "32") + msg, flush=True)


def info(msg: str) -> None:
    print(c("⏳ ", "36") + msg, flush=True)


def warn(msg: str) -> None:
    print(c("⚠️  ", "33") + msg, flush=True)


def err(msg: str) -> None:
    print(c("❌ ", "31") + msg, flush=True)


def head(msg: str) -> None:
    print("\n" + c(msg, "1"), flush=True)


def notify(text: str) -> None:
    """Уведомление macOS (если включено --notify). Ошибки игнорируются."""
    if not ARGS or not ARGS.notify:
        return
    try:
        safe = text.replace('"', "'")[:200]
        subprocess.run(["osascript", "-e", f'display notification "{safe}" with title "Jarvis"'],
                       capture_output=True, timeout=5)
    except Exception:
        pass


# ───────────────────────────── HTTP ─────────────────────────────

def http(method: str, url: str, body: Any = None, timeout: int = 600) -> tuple[int, Any]:
    """Возвращает (http_status, json|text|None). Сетевые ошибки → (0, 'текст ошибки')."""
    full = url if url.startswith("http") else BASE_URL + url
    data = None
    headers = {"Accept": "application/json", "User-Agent": "Jarvis rebuild.py/1.0"}
    if method == "POST":
        data = json.dumps(body if body is not None else {}).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(full, data=data, method=method, headers=headers)
    ssl_context = None
    if full.startswith("https://"):
        try:
            import certifi
            ssl_context = ssl.create_default_context(cafile=certifi.where())
        except ImportError:
            for ca_file in ("/etc/ssl/cert.pem", "/etc/ssl/certs/ca-certificates.crt"):
                if Path(ca_file).exists():
                    ssl_context = ssl.create_default_context(cafile=ca_file)
                    break
            if ssl_context is None:
                ssl_context = ssl.create_default_context()
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ssl_context) as r:
            raw = r.read().decode("utf-8", "replace")
            status = r.status
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        status = e.code
    except Exception as e:  # URLError, timeout, ConnectionRefused…
        return 0, str(e)
    try:
        return status, json.loads(raw)
    except ValueError:
        return status, raw


def get(url: str) -> Any:
    st, j = http("GET", url)
    if st != 200:
        raise RuntimeError(f"GET {url} → {st} {str(j)[:200]}")
    return j


# ───────────────────────────── шаги ─────────────────────────────

def _buffer_message(j: Any) -> str:
    sync = (j or {}).get("sync") or {}
    msg = sync.get("message") or ""
    d = (j or {}).get("daily") or {}
    if d:
        msg += (f" | >3 дней: {d.get('buffer_over_3d')}, роздано перегруженным "
                f"{d.get('assign_to_high')}, нормальным {d.get('assign_to_ok')}, "
                f"недогруженным {d.get('assign_to_low')}")
    return msg


def run_async_step(step: Dict[str, Any]) -> Dict[str, Any]:
    st, j = http("POST", step["url"], step["body"])
    if st == 0 or st >= 400:
        return {"status": "error", "message": f"POST {st}: {str(j)[:300]}"}
    time.sleep(3)
    started = time.time()
    last_print = 0.0
    while True:
        st, g = http("GET", step["url"])
        s = (g or {}).get(step["field"]) if isinstance(g, dict) else None
        if not isinstance(s, dict):
            return {"status": "error", "message": f"GET {st}: нет поля {step['field']}: {str(g)[:200]}"}
        if s.get("status") != "running":
            return {k: s.get(k) for k in ("status", "done", "total", "message", "error")}
        if time.time() - last_print >= PROGRESS_EVERY_SEC:
            info(f"{step['title']}: {s.get('done')}/{s.get('total')} · {s.get('message') or ''}")
            last_print = time.time()
        if time.time() - started > STEP_TIMEOUT_SEC:
            return {"status": "error", "message": "превышен таймаут ожидания"}
        time.sleep(step.get("poll") or POLL_SEC)


def run_sync_step(step: Dict[str, Any]) -> Dict[str, Any]:
    st, j = http("POST", step["url"], step["body"])
    if st == 0 or st >= 400:
        return {"status": "error", "message": f"POST {st}: {str(j)[:300]}"}
    msg = step["sync_message"](j) if step.get("sync_message") else str(j)[:300]
    status = ((j or {}).get("sync") or {}).get("status", "idle") if isinstance(j, dict) else "idle"
    return {"status": status, "message": msg, "raw": j}


def run_steps(results: Dict[str, Dict[str, Any]]) -> None:
    for step in STEPS:
        if ARGS.only and step["key"] not in ARGS.only:
            continue
        if step["key"] in (ARGS.skip or []):
            continue
        info(f"{step['title']}: запуск…")
        t0 = time.time()
        try:
            res = run_async_step(step) if step["field"] else run_sync_step(step)
        except Exception as e:
            res = {"status": "error", "message": str(e)}
        res["sec"] = int(time.time() - t0)
        res["title"] = step["title"]
        results[step["key"]] = res
        if res.get("status") == "error" or res.get("error"):
            err(f"{step['title']}: ОШИБКА — {res.get('message') or res.get('error')}")
            notify(f"Ошибка: {step['title']}")
        else:
            ok(f"{step['title']} ({res['sec']} с): {res.get('message')}")
            notify(f"{step['title']}: готово")


def run_exports() -> Dict[str, Any]:
    out = {}
    for u in EXPORTS:
        st, j = http("POST", u)
        out[u] = {"http": st, "body": j}
        if st != 200:
            err(f"Экспорт {u} → {st} {str(j)[:200]}")
    good = sum(1 for v in out.values() if v["http"] == 200)
    (ok if good == len(EXPORTS) else warn)(f"Экспорт: {good}/{len(EXPORTS)} ок")
    return out


# ───────────────────────────── git / публикация ─────────────────────────────

def git(*args: str) -> str:
    r = subprocess.run(["git", *args], cwd=REPO_DIR, capture_output=True, text=True)
    if r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)}: {(r.stderr or r.stdout).strip()}")
    return r.stdout


def publish() -> Dict[str, Any]:
    """Стейджит только изменённые DATA_FILES и вызывает /api/pages/publish. Чужие изменения не трогает."""
    res: Dict[str, Any] = {"ok": False}
    status_lines = [l for l in git("status", "--porcelain").splitlines() if l.strip()]
    changed, other = [], []
    for line in status_lines:
        path = line[3:].strip().strip('"')
        (changed if path in DATA_FILES else other).append(line)
    staged_other = [l for l in other if l[0] not in (" ", "?")]
    if staged_other:
        res["error"] = "в индексе есть посторонние изменения — публикация отменена: " + \
                       ", ".join(l[3:] for l in staged_other)
        return res
    if other:
        warn("В рабочем дереве есть другие изменения (их НЕ коммитим): " +
             ", ".join(l[3:] for l in other))
        if not ARGS.yes and sys.stdin.isatty():
            if input("Продолжить публикацию только data-файлов? [y/N] ").strip().lower() not in ("y", "д", "yes", "да"):
                res["error"] = "отменено пользователем"
                return res
    if not changed:
        res.update(ok=True, skipped=True, message="нет изменённых data-файлов")
        return res
    files = [l[3:].strip() for l in changed]
    git("add", "--", *files)
    st, j = http("POST", "/api/pages/publish",
                 {"paths": files, "message": "chore(pages): обновить снимки витрины"}, timeout=300)
    if st != 200 or not isinstance(j, dict) or not j.get("ok"):
        res["error"] = f"pages/publish → {st}: {str(j)[:400]}"
        return res
    pub = j
    if pub.get("skipped") or not pub.get("pushed"):
        # застейдженные файлы не закоммичены и не опубликованы — сообщаем как ошибку
        res["error"] = f"pages/publish ничего не запушил ({pub.get('reason') or 'pushed=false'}); застейджено: {', '.join(files)}"
        return res
    head_sha = git("rev-parse", "HEAD").strip()
    # сверяем с веткой, в которую реально пушим (origin/<текущая ветка>), а не с origin HEAD
    branch = git("rev-parse", "--abbrev-ref", "HEAD").strip()
    remote_out = git("ls-remote", "origin", f"refs/heads/{branch}").split()
    remote = remote_out[0] if remote_out else ""
    sb = git("status", "-sb").splitlines()[0]
    in_sync = head_sha == remote and "ahead" not in sb
    left = [l[3:].strip() for l in git("status", "--porcelain", "--", *files).splitlines() if l.strip()]
    res.update(ok=True, files=files, commit=head_sha[:7], pushed=pub.get("pushed"),
               in_sync=in_sync, branch_line=sb, log=pub.get("log"))
    if not in_sync or left:
        res["error"] = (f"после push локальный HEAD {head_sha[:7]} не совпадает с origin ({remote[:7]})"
                        if not in_sync else f"остались незакоммиченными: {', '.join(left)}")
    return res


def refresh_sheets() -> Dict[str, Any]:
    info("Жду ~3 мин, пока GitHub Pages обновится…")
    time.sleep(170)
    skipped_tries = 0
    throttled_tries = 0
    while True:
        st, j = http("POST", SHEETS_URL, timeout=180)
        if st == 429 and throttled_tries < 3:
            throttled_tries += 1
            info("Таблица: throttled (429), жду 2 мин…")
            time.sleep(120)
            continue
        if st != 200 or not isinstance(j, dict):
            return {"ok": False, "error": f"HTTP {st}: {str(j)[:300]}"}
        if j.get("skipped"):
            if skipped_tries < 3:
                skipped_tries += 1
                info("Таблица: снимки на Pages ещё старые, жду 2,5 мин…")
                time.sleep(150)
                continue
            return {"ok": True, "skipped": True}
        rs = j.get("results") or []
        bad = [r for r in rs if r.get("status") != "ок"]
        return {"ok": True, "results": rs, "bad": bad}


# ───────────────────────────── работа менеджеров ─────────────────────────────

def parse_ts(v: Any) -> Optional[datetime]:
    if not v:
        return None
    s = str(v).strip().replace("Z", "+00:00")
    if len(s) == 10:  # только дата
        s += "T00:00:00+00:00"
    try:
        d = datetime.fromisoformat(s)
    except ValueError:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def fmt_dt(d: Optional[datetime]) -> str:
    return d.astimezone().strftime("%d.%m %H:%M") if d else "—"


def collect_report() -> Dict[str, Any]:
    """Только GET-запросы. Возвращает структуру для сводки; ошибки по модулю — в поле error."""
    now = datetime.now(timezone.utc)
    day_ago = now - timedelta(hours=24)
    rep: Dict[str, Any] = {"now": now}

    def safe(name: str, fn: Callable[[], Dict[str, Any]]) -> None:
        try:
            rep[name] = fn()
        except Exception as e:
            rep[name] = {"error": str(e)}

    def debt() -> Dict[str, Any]:
        j = get("/api/vyrobotka/debt-decision/pending")
        rows = j.get("rows") or []
        return {"count": j.get("count", len(rows)), "rows": [
            {"ticket": r.get("ticket"), "flag": r.get("flag"), "debt": r.get("sheet_debt"),
             "code": r.get("decision_code"), "by": r.get("decision_by"),
             "at": parse_ts(r.get("decision_at"))} for r in rows]}

    def reviews() -> Dict[str, Any]:
        j = get("/api/reviews/stats")
        by_mgr = ((j.get("calls_series") or {}).get("by_manager")) or {}
        recent: Dict[str, int] = {}
        last_day: Dict[str, str] = {}
        y = (now - timedelta(days=1)).date().isoformat()
        for login, series in by_mgr.items():
            if login in NON_MANAGERS:
                continue
            for p in series or []:
                if (p.get("count") or 0) > 0:
                    last_day[login] = max(last_day.get(login, ""), p.get("day", ""))
                    if p.get("day", "") >= y:
                        recent[login] = recent.get(login, 0) + p["count"]
        calls = j.get("calls") or []
        last_call = max((parse_ts(x.get("called_at")) for x in calls if x.get("called_at")),
                        default=None)
        batch = j.get("batch") or {}
        bday = parse_ts(batch.get("day"))
        return {"total": j.get("calls_total"), "outcomes": j.get("outcome_counts") or {},
                "recent": recent, "last_day": last_day, "last_call": last_call,
                "google": [{"branch": g.get("branch_id"), "rating": g.get("rating"),
                            "day": g.get("day"), "by": g.get("noted_by")}
                           for g in (j.get("google_latest") or [])],
                "batch_day": batch.get("day"), "batch_count": batch.get("count"),
                "batch_age_days": (now - bday).days if bday else None}

    def clients() -> Dict[str, Any]:
        live = (get("/api/clients/stats").get("live")) or {}
        cl = live.get("clients") or []
        last = live.get("last_action") or {}
        dates = [parse_ts(x.get("stage_at")) for x in cl] + [parse_ts(last.get("at"))]
        dates = [d for d in dates if d]
        return {"clients": len(cl), "contracts": len(live.get("contracts") or []),
                "log_total": live.get("log_total"), "last_action": last,
                "last_at": max(dates) if dates else None, "plan": live.get("plan")}

    def diag() -> Dict[str, Any]:
        live = (get("/api/diag/stats").get("live")) or {}
        cases = live.get("cases") or []
        evs = [(parse_ts(x.get("status_at")), x.get("created_by"), x.get("status")) for x in cases]
        evs = [e for e in evs if e[0]]
        recent = [e for e in evs if e[0] >= day_ago and e[1] not in NON_MANAGERS]
        last = max(evs, key=lambda e: e[0]) if evs else None
        return {"cases": len(cases), "recent": recent, "last": last, "plan": live.get("plan"),
                "last_action": live.get("last_action")}

    def outsource() -> Dict[str, Any]:
        live = (get("/api/outsource/stats").get("live")) or {}
        last = live.get("last_action") or {}
        return {"last_at": parse_ts(last.get("at")), "last_login": last.get("login"),
                "last_text": last.get("text"), "log_total": live.get("log_total"),
                "candidates": len(live.get("candidates") or [])}

    def tech() -> Dict[str, Any]:
        j = get("/api/tech/stats")
        return {k: j.get(k) for k in ("month", "month_total", "forecast", "speed_last4", "hung",
                                      "refusals", "warnings", "updated_at")}

    def feedback() -> Dict[str, Any]:
        return {"counts": get("/api/feedback/requests").get("counts") or {}}

    safe("debt", debt)
    safe("reviews", reviews)
    safe("clients", clients)
    safe("diag", diag)
    safe("outsource", outsource)
    safe("tech", tech)
    safe("feedback", feedback)
    return rep


# ───────────────────────────── сводка ─────────────────────────────

def anomalies_from_results(results: Dict[str, Dict[str, Any]]) -> List[str]:
    """Аномалии и предупреждения, которые видны из message/ответов блоков."""
    out: List[str] = []
    lg = (results.get("logistics") or {}).get("message") or ""
    m = re.search(r"(\d+(?:[.,]\d+)?)\s*дн\.\s*поездок при норме\s*(\d+(?:[.,]\d+)?)", lg)
    if m:
        days, norm = float(m.group(1).replace(",", ".")), float(m.group(2).replace(",", "."))
        if days > norm:
            out.append(f"Логистика: {m.group(1)} дн. поездок в неделю при норме {m.group(2)}")
    buf = (results.get("buffer") or {}).get("raw") or {}
    d = (buf.get("daily") or {}) if isinstance(buf, dict) else {}
    if d and (d.get("buffer_over_3d") or 0) > 0 and (d.get("assigned_from_buffer") or 0) <= 2:
        out.append(f"Буфер: роздано всего {d.get('assigned_from_buffer')}, "
                   f"а дольше 3 дней лежат {d.get('buffer_over_3d')}")
    os_msg = (results.get("outsource") or {}).get("message") or ""
    m = re.search(r"предупреждени\w*\s*\d+:\s*(.+)$", os_msg)
    if m:
        out.append(f"Аутсорс: {m.group(1).strip()}")
    return out


def print_summary(results, exports, pub, sheets, rep) -> List[str]:
    """Печатает сводку. Возвращает список «что нужно сделать» (для уведомления)."""
    todo: List[str] = []
    print("\n" + "═" * 70)
    head("ИТОГ ПЕРЕСБОРКИ JARVIS")

    if results:
        head("Блоки")
        for key, r in results.items():
            mark = "❌" if (r.get("status") == "error" or r.get("error")) else "•"
            print(f"  {mark} {r.get('title', key)}: {r.get('message') or r.get('error')}")

    if exports is not None:
        bad = [u for u, v in exports.items() if v["http"] != 200]
        print(f"  • Экспорт: {len(exports) - len(bad)}/{len(exports)} ок" +
              (f" (ошибки: {', '.join(bad)})" if bad else ""))

    if pub is not None:
        head("Публикация")
        if pub.get("error"):
            print(f"  ❌ {pub['error']}")
        elif pub.get("skipped"):
            print(f"  • Пропущено: {pub.get('message')}")
        else:
            sync = "HEAD = origin" if pub.get("in_sync") else f"НЕ синхронизировано ({pub.get('branch_line')})"
            print(f"  • Коммит {pub.get('commit')} ({len(pub.get('files') or [])} файлов), "
                  f"{sync}. Витрина обновится через 1–2 минуты.")

    if sheets is not None:
        head("Google Таблица")
        if sheets.get("not_run"):
            print(f"  • Пропущено: {sheets['not_run']}")
        elif not sheets.get("ok"):
            print(f"  ❌ {sheets.get('error')} (выгрузка повторится сама по расписанию)")
        elif sheets.get("skipped"):
            print("  • Снимки на Pages ещё старые — таблица обновится сама по расписанию в течение 20 минут")
        else:
            rs = sheets.get("results") or []
            bad = sheets.get("bad") or []
            print(f"  • Обновлена: {len(rs) - len(bad)}/{len(rs)} вкладок ок" +
                  (f"; с ошибкой: {', '.join(b.get('tab', '?') for b in bad)}" if bad else ""))

    # ── работа менеджеров
    head("Работа менеджеров (за ~24 ч)")
    now = rep["now"]

    def since(d: Optional[datetime]) -> str:
        if not d:
            return "нет данных"
        days = (now - d).days
        return f"нет активности с {fmt_dt(d)}" if days > 3 else f"последнее действие {fmt_dt(d)}"

    dbt = rep.get("debt", {})
    if dbt.get("error"):
        print(f"  ❌ Дебиторка: {dbt['error']}")
    else:
        rows = dbt.get("rows") or []
        recent = [r for r in rows if r["at"] and r["at"] >= now - timedelta(hours=24)
                  and r["by"] not in NON_MANAGERS]
        by: Dict[str, int] = {}
        for r in recent:
            by[r["by"]] = by.get(r["by"], 0) + 1
        who = ", ".join(f"{k} — {v}" for k, v in by.items()) or "новых решений нет"
        print(f"  • Дебиторка: {who}; на модерации всего {dbt.get('count')}")
        if dbt.get("count"):
            lst = ", ".join(f"{r['ticket']}" + (f" ({r['debt']})" if r['debt'] else "") for r in rows)
            todo.append(f"Промодерировать {dbt['count']} решений по дебиторке (вкладка Дебиторка): {lst}")

    rv = rep.get("reviews", {})
    if rv.get("error"):
        print(f"  ❌ Отзывы: {rv['error']}")
    else:
        rec = ", ".join(f"{k} — {v} зв." for k, v in rv.get("recent", {}).items()) or "звонков не было"
        oc = rv.get("outcomes") or {}
        print(f"  • Отзывы: {rec} (за вчера и сегодня); последний звонок {fmt_dt(rv.get('last_call'))}; "
              f"всего {rv.get('total')}, обещали {oc.get('will_review')}, не ответили {oc.get('no_answer')}, "
              f"отказ {oc.get('wont_review')}, недовольны {oc.get('unhappy')}")
        if rv.get("google"):
            g = "; ".join(f"{x['branch']} {x['rating']}" for x in rv["google"])
            print(f"    рейтинги Google ({rv['google'][0].get('day')}, {rv['google'][0].get('by')}): {g}")
        age = rv.get("batch_age_days")
        if age is not None and age > 7:
            todo.append(f"Пересобрать пачку отзывов (собрана {rv.get('batch_day')}, {age} дн. назад)")

    cl = rep.get("clients", {})
    if cl.get("error"):
        print(f"  ❌ Постоянные клиенты: {cl['error']}")
    else:
        print(f"  • Постоянные клиенты: клиентов в работе {cl.get('clients')}, договоров "
              f"{cl.get('contracts')}; {since(cl.get('last_at'))}")

    dg = rep.get("diag", {})
    if dg.get("error"):
        print(f"  ❌ Платная диагностика: {dg['error']}")
    else:
        rec = dg.get("recent") or []
        if rec:
            by = {}
            for e in rec:
                by[e[1]] = by.get(e[1], 0) + 1
            print(f"  • Платная диагностика: {', '.join(f'{k} — {v}' for k, v in by.items())}")
        else:
            last = dg.get("last")
            who = f" ({last[1]})" if last else ""
            print(f"  • Платная диагностика: за сутки действий нет; {since(last[0] if last else None)}{who}")

    os_ = rep.get("outsource", {})
    if os_.get("error"):
        print(f"  ❌ Аутсорс: {os_['error']}")
    else:
        tag = " — тестовый логин" if os_.get("last_login") in NON_MANAGERS else ""
        print(f"  • Аутсорс: {since(os_.get('last_at'))} ({os_.get('last_login')}{tag}: {os_.get('last_text')})")

    th = rep.get("tech", {})
    if th.get("error"):
        print(f"  ❌ Техотдел: {th['error']}")
    elif th.get("month"):
        sp = th.get("speed_last4") or {}
        def dd(v: Any) -> str:
            return "—" if v is None else f"{v:g}"
        def money(v: Any) -> str:
            return f"{round(v or 0):,}".replace(",", " ")
        print(f"  • Техотдел: выработка {th.get('month')} {money(th.get('month_total'))} грн, прогноз "
              f"{money(th.get('forecast'))}; скорость диаг/ремонт/путь {dd(sp.get('diag'))}/"
              f"{dd(sp.get('repair'))}/{dd(sp.get('cycle'))} дн.; зависших к спасению "
              f"{th.get('hung')}, отказов {th.get('refusals')}")
        for w in th.get("warnings") or []:
            print(f"    ⚠️  {w}")

    fb = rep.get("feedback", {})
    if fb.get("error"):
        print(f"  ❌ Заявки на улучшения: {fb['error']}")
    else:
        n_new = (fb.get("counts") or {}).get("new") or 0
        if n_new:
            todo.append(f"Рассмотреть {n_new} заявок на улучшения («На рассмотрении»)")

    # ── зарплаты мастеров: черновик с проблемами или не ушло в чат — проверить вручную
    sal_msg = ((results or {}).get("salary") or {}).get("message") or ""
    if "нужна проверка" in sal_msg or "не отправлено" in sal_msg:
        todo.append(f"Зарплаты мастеров (Финансы): {sal_msg}")

    # ── пул отзывов: после пересборки всё равно мало кандидатов
    pool_msg = ((results or {}).get("reviews_pool") or {}).get("message") or ""
    if "мало кандидатов" in pool_msg or "не получены" in pool_msg:
        todo.append(f"Сбор отзывов: {pool_msg}")

    # ── кассы: есть что внести, непонятные строки, сверка не сошлась, нет точки отсчёта
    cash_msg = ((results or {}).get("cash") or {}).get("message") or ""
    if re.search(r"к внесению [1-9]|непонятных [1-9]|не сошлась [1-9]|нет точки отсчёта", cash_msg):
        todo.append(f"Свести кассы (Финансы → Сведение касс): {cash_msg}")

    # ── аномалии
    anomalies = anomalies_from_results(results or {})
    for a in anomalies:
        if a.startswith("Аутсорс:"):
            todo.append(f"Проверить: {a[len('Аутсорс: '):]}")

    errors = [f"{r.get('title', k)}: {r.get('message') or r.get('error')}"
              for k, r in (results or {}).items() if r.get("status") == "error" or r.get("error")]
    if pub and pub.get("error"):
        errors.append(f"Публикация: {pub['error']}")

    head("Что нужно сделать тебе")
    if todo:
        for i, t in enumerate(todo, 1):
            print(f"  {i}. {t}")
    else:
        print("  От тебя ничего не требуется.")

    if anomalies or errors:
        head("Ошибки и аномалии")
        for e in errors:
            print(f"  ❌ {e}")
        for a in anomalies:
            print(f"  ⚠️  {a}")
    print("═" * 70)
    return todo


# ───────────────────────────── main ─────────────────────────────

ARGS: Optional[argparse.Namespace] = None


def report_run(results, exports, pub, todo, started: float) -> None:
    """Итог прогона → Jarvis (экраны «Состояние» и «Сбои и журнал»). Ошибка отправки прогон не ломает."""
    iso = lambda t: datetime.fromtimestamp(t, timezone.utc).isoformat()  # noqa: E731
    body = {
        "started_at": iso(started),
        "finished_at": iso(time.time()),
        "duration_sec": int(time.time() - started),
        "mode": "only " + " ".join(ARGS.only) if ARGS.only else ("debt-new" if ARGS.debt == "new" else "full"),
        "steps": [
            {"key": k, "title": r.get("title") or k, "ok": not (r.get("status") == "error" or r.get("error")),
             "sec": r.get("sec") or 0, "message": str(r.get("message") or r.get("error") or "")[:500]}
            for k, r in results.items()
        ],
        "exports_ok": sum(1 for v in (exports or {}).values() if v.get("http") == 200),
        "exports_total": len(exports or {}),
        "published": (pub or {}).get("commit") or ("пропущено" if (pub or {}).get("skipped") else ""),
        "publish_error": (pub or {}).get("error") or "",
        "todo": todo or [],
    }
    st, j = http("POST", "/api/system/runs", body, timeout=30)
    if st != 200:
        warn(f"Итог прогона в Jarvis не записан: {st} {str(j)[:200]}")


def main() -> int:
    global ARGS, BASE_URL
    p = argparse.ArgumentParser(description="Пересборка данных Jarvis и сводка")
    p.add_argument("--debt", choices=["all", "new"], default="all",
                   help="режим сверки дебиторки: all (~15–20 мин) или new (только новые долги)")
    p.add_argument("--only", nargs="+", metavar="KEY",
                   help="выполнить только эти блоки: " + " ".join(s["key"] for s in STEPS))
    p.add_argument("--skip", nargs="+", metavar="KEY", help="пропустить блоки")
    p.add_argument("--no-publish", action="store_true", help="не публиковать на GitHub Pages")
    p.add_argument("--no-sheets", action="store_true", help="не обновлять Google Таблицу")
    p.add_argument("--report-only", action="store_true",
                   help="ничего не пересобирать — только сводка по менеджерам")
    p.add_argument("--yes", "-y", action="store_true", help="не задавать вопросов")
    p.add_argument("--notify", action="store_true", help="уведомления macOS по ходу прогона")
    p.add_argument("--base", default=BASE_URL, help=f"адрес Jarvis (по умолчанию {BASE_URL})")
    ARGS = p.parse_args()
    BASE_URL = ARGS.base.rstrip("/")

    for s in STEPS:
        if s["key"] == "debt":
            s["body"] = {"mode": ARGS.debt}

    head(f"Jarvis: {BASE_URL}")
    st, j = http("GET", "/api/health", timeout=10)
    if st != 200:
        err(f"Jarvis недоступен ({st}: {str(j)[:200]}). Запусти: python run.py")
        return 2
    ok(f"Jarvis доступен: {j}")

    results: Dict[str, Dict[str, Any]] = {}
    exports = pub = sheets = None
    t0 = time.time()

    if not ARGS.report_only:
        if not ARGS.yes and sys.stdin.isatty():
            mode = "только новые долги" if ARGS.debt == "new" else "полная сверка дебиторки, ~20 мин"
            if input(f"Запустить пересборку ({mode})? [Y/n] ").strip().lower() in ("n", "н", "no", "нет"):
                print("Отменено.")
                return 0
        notify("Пересборка запущена")
        run_steps(results)
        head("Экспорт")
        exports = run_exports()

        if ARGS.no_publish:
            pub = {"skipped": True, "message": "--no-publish"}
        else:
            head("Публикация")
            try:
                pub = publish()
            except Exception as e:
                pub = {"error": str(e)}
            if pub.get("error"):
                err(f"Публикация: {pub['error']}")
            elif pub.get("skipped"):
                warn(f"Публикация пропущена: {pub.get('message')}")
            else:
                ok(f"Коммит {pub['commit']} запушен; синхронизировано с origin: {pub['in_sync']}")
                notify(f"Опубликовано: {pub['commit']}")

        if ARGS.no_sheets:
            sheets = {"not_run": "--no-sheets"}
        elif not pub or pub.get("error") or pub.get("skipped"):
            sheets = {"not_run": "публикации не было"}
        else:
            head("Google Таблица")
            sheets = refresh_sheets()

    head("Статистика менеджеров (только чтение)")
    rep = collect_report()
    todo = print_summary(results, exports, pub, sheets, rep)
    print(f"Время прогона: {int(time.time() - t0) // 60} мин {int(time.time() - t0) % 60} с")
    if not ARGS.report_only:
        report_run(results, exports, pub, todo, t0)
    notify(todo[0] if todo else "Пересборка готова, от тебя ничего не требуется")

    has_err = (any(r.get("status") == "error" or r.get("error") for r in results.values())
               or bool(pub and pub.get("error"))
               or bool(exports and any(v["http"] != 200 for v in exports.values())))
    return 1 if has_err else 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("\nПрервано. Уже запущенные на сервере задачи Jarvis продолжат выполняться.")
        sys.exit(130)
