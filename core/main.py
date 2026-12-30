from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from core.config import ROOT, WEB_DIR, settings
from core.crypto import SecretBox
from core.db import Database
from core import system_status as system
from core.llm import LLMService
from core.vitrine_auth import (
    ACCESS_OPTIONS,
    export_users_payload,
    feedback_verifier,
    hash_password,
    normalize_access,
    public_user_row,
    write_users_json,
)
from modules import load_modules
from modules.base import BaseModule, ToolSpec
from modules.cash_journal.parser import is_parts_attach_line
from modules.gincore.module import GincoreModule
from core.telegram import send_telegram_message, send_telegram_messages, telegram_configured
from modules.gincore.quality import QualityService, compute_quality_metrics
from modules.gincore.quality_tg import format_quality_analysis_tg_blocks
from modules.gincore.branch_kpi import BranchKpiService
from modules.buffer_quality import BufferQualityService
from modules.clients import ClientsService
from modules.diag import DiagService
from modules.growth.service import GrowthService
from modules.tech import TechService
from modules.logistics import LogisticsService
from modules.monitor.binotel import BinotelClient
from modules.monitor.service import MonitorService
from modules.outsource import OutsourceService
from modules.salary import SalaryService
from modules.cash_auto import CashAutoService
from modules.manager_digest import ManagerDigestService
from modules.masters_kpi.service import MastersKpiService
from modules.vyrobotka.service import VyrobotkaService
from modules.reviews.service import ReviewsService
from modules.feedback.client import (
    STATUSES as FEEDBACK_STATUSES,
    TYPES as FEEDBACK_TYPES,
    FeedbackClient,
    FeedbackError,
    summarize as feedback_summarize,
    validate_update as feedback_validate_update,
)


db = Database(settings.resolved_db_path())
secrets = SecretBox(settings.resolved_secret_key_path())
modules: list[BaseModule] = []
gincore_module: GincoreModule | None = None
quality_service: QualityService | None = None
vyrobotka_service: VyrobotkaService | None = None
branch_kpi_service: BranchKpiService | None = None
buffer_quality_service: BufferQualityService | None = None
outsource_service: OutsourceService | None = None
clients_service: ClientsService | None = None
diag_service: DiagService | None = None
growth_service: GrowthService | None = None
logistics_service: LogisticsService | None = None
monitor_service: MonitorService | None = None
salary_service: SalaryService | None = None
cash_auto_service: CashAutoService | None = None
manager_digest_service: ManagerDigestService | None = None
tech_service: TechService | None = None
masters_kpi_service: MastersKpiService | None = None
reviews_service: ReviewsService | None = None


class ChatRequest(BaseModel):
    message: str = Field(min_length=1)
    conversation_id: int | None = None


class ModuleSettingsUpdate(BaseModel):
    values: dict[str, Any]


class AppSettingsUpdate(BaseModel):
    llm_base_url: str | None = None
    llm_api_key: str | None = None
    llm_model: str | None = None


class CashJournalImportPreview(BaseModel):
    amount: float
    action: str
    order_id: str | None = None
    line_id: str | None = None
    cashbox_id: str | None = None
    note: str | None = None
    parts_manual: bool = False
    refund: bool = False


class CashJournalImportAccept(BaseModel):
    amount: float
    cashbox_id: str | None = None
    kind: str = "client_order_cash_in"
    order_id: str | None = None
    currency_id: str = "3"
    form_act: str = "pay_for_repair_form"
    transaction_type: str = "2"
    order_kind: str = "repair"
    category_id: str | None = None
    contractor_id: str | None = None
    comment: str | None = None
    without_contractor: bool = False
    line_id: str | None = None
    note: str | None = None


def _module_settings_key(module_id: str) -> str:
    return f"module:{module_id}"


async def get_module_settings(module_id: str) -> dict[str, Any]:
    raw = await db.get_setting(_module_settings_key(module_id), {}) or {}
    module = next((m for m in modules if m.id == module_id), None)
    if not module:
        return raw
    out = dict(raw)
    for field in module.settings_schema():
        if field.secret and field.key in out and out[field.key]:
            try:
                out[field.key] = secrets.decrypt(out[field.key])
            except Exception:
                pass
        if field.key == "base_url" and not out.get(field.key):
            out[field.key] = settings.default_gincore_base_url
        if (
            module_id == "vyrobotka"
            and field.key == "spreadsheet_id"
            and not out.get(field.key)
        ):
            out[field.key] = "1ardPmT-a-eyFZmEk97J70aPiirlLDhoySCXlauZbT-c"
        if field.key == "enabled" and field.key not in out:
            out[field.key] = True
    return out


async def public_module_settings(module_id: str) -> dict[str, Any]:
    values = await get_module_settings(module_id)
    module = next((m for m in modules if m.id == module_id), None)
    if not module:
        return values
    public = dict(values)
    for field in module.settings_schema():
        if field.secret and public.get(field.key):
            public[field.key] = "********"
    return public


def collect_tools() -> list[ToolSpec]:
    tools: list[ToolSpec] = []
    for module in modules:
        tools.extend(module.tools())
    return tools


async def build_llm() -> LLMService:
    app_cfg = await db.get_setting("app", {}) or {}
    return LLMService(
        base_url=app_cfg.get("llm_base_url") or settings.llm_base_url,
        api_key=app_cfg.get("llm_api_key") or settings.llm_api_key,
        model=app_cfg.get("llm_model") or settings.llm_model,
        tools=collect_tools(),
    )


@asynccontextmanager
async def lifespan(_: FastAPI):
    global modules, gincore_module, quality_service, vyrobotka_service, branch_kpi_service
    global buffer_quality_service, masters_kpi_service, reviews_service, outsource_service, clients_service, diag_service
    global logistics_service, monitor_service, salary_service, cash_auto_service, manager_digest_service
    global tech_service, growth_service
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    await db.connect()
    modules = load_modules()
    gincore_module = next((m for m in modules if isinstance(m, GincoreModule)), None)
    if gincore_module is not None:
        mod = gincore_module
        mod.bind_settings_provider(lambda: getattr(mod, "_cached_settings", {}))

    async def _quality_client():
        client = await _gincore_client()
        await client.ensure_login()
        return client

    quality_service = QualityService(db, _quality_client)

    async def _vyrobotka_gincore():
        client = await _gincore_client()
        await client.ensure_login()
        return client

    vyrobotka_service = VyrobotkaService(
        db,
        lambda: get_module_settings("vyrobotka"),
        gincore_client_factory=_vyrobotka_gincore,
        feedback_client_factory=lambda: _feedback_client(),
    )

    async def _branch_kpi_gincore():
        client = await _gincore_client()
        await client.ensure_login()
        return client

    branch_kpi_service = BranchKpiService(db, gincore_client_factory=_branch_kpi_gincore)
    buffer_quality_service = BufferQualityService(db, quality_service=quality_service)
    masters_kpi_service = MastersKpiService(
        db, lambda: get_module_settings("vyrobotka")
    )

    async def _reviews_gincore():
        client = await _gincore_client()
        await client.ensure_login()
        return client

    reviews_service = ReviewsService(
        db, gincore_client_factory=_reviews_gincore, feedback_client_factory=lambda: _feedback_client()
    )

    async def _outsource_gincore():
        client = await _gincore_client()
        await client.ensure_login()
        return client

    outsource_service = OutsourceService(
        db,
        quality_service=quality_service,
        gincore_client_factory=_outsource_gincore,
        feedback_client_factory=_feedback_client,
    )
    clients_service = ClientsService(
        db,
        gincore_client_factory=_outsource_gincore,
        feedback_client_factory=_feedback_client,
    )
    diag_service = DiagService(
        db,
        quality_service=quality_service,
        gincore_client_factory=_outsource_gincore,
        feedback_client_factory=_feedback_client,
    )
    growth_service = GrowthService(
        db,
        gincore_client_factory=_outsource_gincore,
        feedback_client_factory=_feedback_client,
        snapshot_path=settings.data_dir / "growth_snapshot.json",
    )
    logistics_service = LogisticsService(db, gincore_client_factory=_outsource_gincore)
    monitor_service = MonitorService(
        db,
        gincore_client_factory=_outsource_gincore,
        feedback_client_factory=_feedback_client,
        binotel_client_factory=lambda: BinotelClient(settings.binotel_api_key, settings.binotel_api_secret),
    )
    async def _salary_send(text: str, *, chat_id: str, parse_mode: str | None = None):
        return await send_telegram_message(
            text, chat_id=chat_id, parse_mode=parse_mode, token=settings.telegram_bot_token_2 or None
        )

    salary_service = SalaryService(
        db,
        gincore_client_factory=_outsource_gincore,
        feedback_client_factory=_feedback_client,
        drive_settings_factory=lambda: get_module_settings("vyrobotka"),
        send_message=_salary_send,
    )
    cash_auto_service = CashAutoService(
        db,
        gincore_client_factory=_outsource_gincore,
        feedback_client_factory=_feedback_client,
        send_message=_salary_send,  # тот же бот рабочих чатов (он и собирает сообщения касс)
    )
    manager_digest_service = ManagerDigestService(
        db,
        feedback_client_factory=_feedback_client,
        send_message=_salary_send,  # бот рабочих чатов — он есть в группе статистики
    )
    tech_service = TechService(
        db,
        quality_service=quality_service,
        gincore_client_factory=_outsource_gincore,
        feedback_client_factory=_feedback_client,
    )
    # Подтянуть решения витрины из Cloudflare KV (если настроено)
    if vyrobotka_service is not None:
        try:
            await vyrobotka_service.ingest_debt_decisions()
        except Exception:  # noqa: BLE001
            pass
    if reviews_service is not None:
        try:
            await reviews_service.ingest_inbox()
        except Exception:  # noqa: BLE001
            pass
    # Актуальное описание продукта (PRODUCT.md) — для ИИ модуля «Улучшения»
    fb = _feedback_client()
    if fb.configured:
        for push in (fb.push_product, fb.push_rules):
            try:
                await push()
            except Exception:  # noqa: BLE001
                pass
    yield
    await db.close()


app = FastAPI(title="Jarvis", version="0.1.0", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=WEB_DIR / "static"), name="static")


@app.get("/")
async def index() -> FileResponse:
    return FileResponse(
        WEB_DIR / "index.html",
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
        },
    )


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {"ok": True, "modules": [m.id for m in modules]}


@app.get("/api/modules")
async def list_modules() -> dict[str, Any]:
    items = []
    for module in modules:
        items.append(
            {
                "id": module.id,
                "name": module.name,
                "description": module.description,
                "settings": [
                    {
                        "key": f.key,
                        "label": f.label,
                        "type": f.type,
                        "placeholder": f.placeholder,
                        "help": f.help,
                        "secret": f.secret,
                    }
                    for f in module.settings_schema()
                ],
                "values": await public_module_settings(module.id),
            }
        )
    return {"modules": items}


@app.put("/api/modules/{module_id}/settings")
async def update_module_settings(module_id: str, body: ModuleSettingsUpdate) -> dict[str, Any]:
    module = next((m for m in modules if m.id == module_id), None)
    if not module:
        raise HTTPException(404, "Module not found")

    current = await get_module_settings(module_id)
    schema = {f.key: f for f in module.settings_schema()}
    merged = dict(current)

    for key, value in body.values.items():
        field = schema.get(key)
        if not field:
            continue
        if field.secret and (value in (None, "", "********")):
            continue
        if field.type == "checkbox":
            merged[key] = bool(value)
        else:
            merged[key] = value

    stored = dict(merged)
    for field in module.settings_schema():
        if field.secret and stored.get(field.key):
            stored[field.key] = secrets.encrypt(str(stored[field.key]))

    await db.set_setting(_module_settings_key(module_id), stored)
    await module.on_settings_saved(merged)
    return {"ok": True, "values": await public_module_settings(module_id)}


@app.post("/api/modules/gincore/test")
async def test_gincore() -> dict[str, Any]:
    if not gincore_module:
        raise HTTPException(404, "Gincore module missing")
    cfg = await get_module_settings("gincore")
    gincore_module._cached_settings = cfg
    try:
        result = await gincore_module._test_connection({})
        return {"ok": True, "result": result}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)}


@app.post("/api/modules/vyrobotka/test")
async def test_vyrobotka() -> dict[str, Any]:
    """Проверить доступ service account к Google Таблице модуля «Выработка»."""
    from modules.vyrobotka.module import VyrobotkaModule
    from modules.vyrobotka.sheets import SheetsError

    module = next((m for m in modules if isinstance(m, VyrobotkaModule)), None)
    if not module:
        raise HTTPException(404, "Модуль «Выработка» не найден")
    cfg = await get_module_settings("vyrobotka")
    try:
        result = await module.test_connection(cfg)
        return result
    except SheetsError as exc:
        return {"ok": False, "error": str(exc)}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "error": str(exc)}


@app.get("/api/vyrobotka/stats")
async def vyrobotka_stats() -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    return await vyrobotka_service.get_stats()


@app.get("/api/vyrobotka/sync")
async def vyrobotka_sync_status() -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    return {"ok": True, "sync": await db.vyrobotka_get_sync_state()}


class VyrobotkaSyncBody(BaseModel):
    full: bool = False


@app.post("/api/vyrobotka/sync")
async def vyrobotka_sync_start(
    body: VyrobotkaSyncBody = Body(default_factory=VyrobotkaSyncBody),
) -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    try:
        return await vyrobotka_service.start_sync(full=body.full)
    except Exception as exc:  # noqa: BLE001
        from modules.vyrobotka.sheets import SheetsError

        if isinstance(exc, SheetsError):
            raise HTTPException(400, str(exc)) from exc
        raise HTTPException(500, str(exc)) from exc


@app.get("/api/vyrobotka/debt-verify")
async def vyrobotka_debt_verify_status() -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    return {"ok": True, "verify": await vyrobotka_service.get_debt_verify()}


class DebtVerifyStartBody(BaseModel):
    mode: str = Field(default="all", description="all | new")


@app.post("/api/vyrobotka/debt-verify")
async def vyrobotka_debt_verify_start(
    body: DebtVerifyStartBody = Body(default_factory=DebtVerifyStartBody),
) -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    mode = body.mode or "all"
    try:
        return await vyrobotka_service.start_debt_verify(mode=mode)
    except Exception as exc:  # noqa: BLE001
        from modules.vyrobotka.sheets import SheetsError

        if isinstance(exc, SheetsError):
            raise HTTPException(400, str(exc)) from exc
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/vyrobotka/debt-verify/cancel")
async def vyrobotka_debt_verify_cancel() -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    return {"ok": True, "verify": await vyrobotka_service.cancel_debt_verify()}


@app.get("/api/vyrobotka/debt-order/{ticket}")
async def vyrobotka_debt_order_preview(ticket: str) -> dict[str, Any]:
    """Модалка дебиторки: оплата + комментарии квитанции из Gincore."""
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    try:
        return await vyrobotka_service.get_debt_order_preview(ticket)
    except Exception as exc:  # noqa: BLE001
        from modules.vyrobotka.sheets import SheetsError

        if isinstance(exc, SheetsError):
            raise HTTPException(400, str(exc)) from exc
        raise HTTPException(500, str(exc)) from exc


class DebtDecisionBody(BaseModel):
    ticket: str
    decision_code: str
    decision_by: str | None = None


class DebtModerateBody(BaseModel):
    ticket: str
    action: str
    moderated_by: str | None = None


@app.post("/api/vyrobotka/debt-decision")
async def vyrobotka_debt_decision(body: DebtDecisionBody) -> dict[str, Any]:
    """Зафиксировать решение (админка / локально). Витрина обычно пишет в CF Worker."""
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    try:
        return await vyrobotka_service.set_debt_decision(
            body.ticket, body.decision_code, decision_by=body.decision_by
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/vyrobotka/debt-decision/moderate")
async def vyrobotka_debt_decision_moderate(body: DebtModerateBody) -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    try:
        return await vyrobotka_service.moderate_debt_decision(
            body.ticket, body.action, moderated_by=body.moderated_by
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/vyrobotka/debt-decision/pending")
async def vyrobotka_debt_decision_pending() -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    return await vyrobotka_service.list_debt_pending()


@app.get("/api/vyrobotka/debt-closed")
async def vyrobotka_debt_closed() -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    return await vyrobotka_service.list_debt_closed()


class DebtClosedTicketBody(BaseModel):
    ticket: str = Field(..., min_length=3, max_length=32)


@app.post("/api/vyrobotka/debt-closed/hide")
async def vyrobotka_debt_closed_hide(body: DebtClosedTicketBody) -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    try:
        return await vyrobotka_service.hide_debt_closed(body.ticket, hidden=True)
    except ValueError as exc:
        raise HTTPException(404, "Закрытая квитанция не найдена") from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/vyrobotka/debt-closed/unhide")
async def vyrobotka_debt_closed_unhide(body: DebtClosedTicketBody) -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    try:
        return await vyrobotka_service.hide_debt_closed(body.ticket, hidden=False)
    except ValueError as exc:
        raise HTTPException(404, "Закрытая квитанция не найдена") from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/vyrobotka/debt-closed/reopen")
async def vyrobotka_debt_closed_reopen(body: DebtClosedTicketBody) -> dict[str, Any]:
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    try:
        return await vyrobotka_service.reopen_debt_closed(body.ticket)
    except ValueError as exc:
        raise HTTPException(404, "Закрытая квитанция не найдена") from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/vyrobotka/debt-decision/ingest")
async def vyrobotka_debt_decision_ingest() -> dict[str, Any]:
    """Забрать решения из Cloudflare KV inbox."""
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    try:
        return await vyrobotka_service.ingest_debt_decisions()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/vyrobotka/upsell-who")
async def vyrobotka_upsell_who() -> dict[str, Any]:
    """Пересчитать «кто провёл досогласование» (лист dosoglasi + кэш Качества) и экспорт витрины."""
    from modules.vyrobotka.sheets import SheetsError

    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    try:
        res = await vyrobotka_service.sync_upsell_who()
        await vyrobotka_service.export_pages_snapshot()
    except SheetsError as exc:
        raise HTTPException(400, str(exc)) from exc
    return res


@app.post("/api/vyrobotka/export-pages")
async def vyrobotka_export_pages() -> dict[str, Any]:
    """Записать docs/vyrobotka/data.json и отправить в облако витрины (без git)."""
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    try:
        return await vyrobotka_service.export_pages_snapshot()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


class PagesPublishBody(BaseModel):
    paths: list[str]
    message: str | None = None


@app.post("/api/pages/publish")
async def pages_publish(body: PagesPublishBody) -> dict[str, Any]:
    """git add + commit + push перечисленных файлов docs/ (утренний rebuild.py). Снимки с телефонами клиентов — отказ."""
    import asyncio

    from core.pages_publish import publish_docs_files

    try:
        return await asyncio.to_thread(
            publish_docs_files,
            body.paths,
            message=(body.message or "chore(pages): обновить снимки витрины").strip()[:200],
        )
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(400, str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/vyrobotka/publish-pages")
async def vyrobotka_publish_pages() -> dict[str, Any]:
    """Экспорт docs/vyrobotka/data.json → облако витрины (на GitHub не публикуется: телефоны клиентов)."""
    if not vyrobotka_service:
        raise HTTPException(503, "Сервис Выработка не готов")
    try:
        return await vyrobotka_service.publish_pages_snapshot()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


class ReviewsBatchBody(BaseModel):
    force: bool = False


@app.get("/api/reviews/stats")
async def reviews_stats() -> dict[str, Any]:
    if not reviews_service:
        raise HTTPException(503, "Сервис сбора отзывов не готов")
    return await reviews_service.get_stats()


@app.post("/api/reviews/batch")
async def reviews_build_batch(body: ReviewsBatchBody | None = None) -> dict[str, Any]:
    if not reviews_service:
        raise HTTPException(503, "Сервис сбора отзывов не готов")
    try:
        return await reviews_service.build_batch(force=bool(body.force if body else False))
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/reviews/auto")
async def reviews_auto_pool() -> dict[str, Any]:
    """Утренний скрипт: свежие звонки с витрины; пул почти выработан (< окна витрины) или старше 7 дней — пересборка."""
    if not reviews_service:
        raise HTTPException(503, "Сервис сбора отзывов не готов")
    try:
        return await reviews_service.auto_pool()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.get("/api/reviews/card/{ticket}")
async def reviews_card(ticket: str) -> dict[str, Any]:
    if not reviews_service:
        raise HTTPException(503, "Сервис сбора отзывов не готов")
    try:
        return await reviews_service.get_card(ticket)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/reviews/ingest")
async def reviews_ingest() -> dict[str, Any]:
    if not reviews_service:
        raise HTTPException(503, "Сервис сбора отзывов не готов")
    try:
        return await reviews_service.ingest_inbox()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/reviews/export-pages")
async def reviews_export_pages() -> dict[str, Any]:
    if not reviews_service:
        raise HTTPException(503, "Сервис сбора отзывов не готов")
    try:
        return await reviews_service.export_pages_snapshot()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/reviews/publish-pages")
async def reviews_publish_pages() -> dict[str, Any]:
    if not reviews_service:
        raise HTTPException(503, "Сервис сбора отзывов не готов")
    try:
        return await reviews_service.publish_pages_snapshot()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.delete("/api/reviews/calls/{call_id}")
async def reviews_delete_call(call_id: int) -> dict[str, Any]:
    if not reviews_service:
        raise HTTPException(503, "Сервис сбора отзывов не готов")
    try:
        return await reviews_service.delete_call(int(call_id))
    except ValueError as exc:
        raise HTTPException(404, "Запись не найдена") from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.get("/api/branch-kpi/stats")
async def branch_kpi_stats() -> dict[str, Any]:
    if not branch_kpi_service:
        raise HTTPException(503, "Сервис КПД филиалов не готов")
    return await branch_kpi_service.get_stats()


@app.get("/api/branch-kpi/sync")
async def branch_kpi_sync_status() -> dict[str, Any]:
    if not branch_kpi_service:
        raise HTTPException(503, "Сервис КПД филиалов не готов")
    return {"ok": True, "sync": await branch_kpi_service.get_sync_state()}


@app.post("/api/branch-kpi/sync")
async def branch_kpi_sync_start() -> dict[str, Any]:
    if not branch_kpi_service:
        raise HTTPException(503, "Сервис КПД филиалов не готов")
    try:
        return await branch_kpi_service.start_sync()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/branch-kpi/export-pages")
async def branch_kpi_export_pages() -> dict[str, Any]:
    if not branch_kpi_service:
        raise HTTPException(503, "Сервис КПД филиалов не готов")
    try:
        return await branch_kpi_service.export_pages_snapshot()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.get("/api/buffer-quality/stats")
async def buffer_quality_stats() -> dict[str, Any]:
    if not buffer_quality_service:
        raise HTTPException(503, "Сервис буфера не готов")
    return await buffer_quality_service.get_stats()


@app.get("/api/buffer-quality/sync")
async def buffer_quality_sync_status() -> dict[str, Any]:
    if not buffer_quality_service:
        raise HTTPException(503, "Сервис буфера не готов")
    return {"ok": True, "sync": await buffer_quality_service.get_sync_state()}


@app.post("/api/buffer-quality/sync")
async def buffer_quality_sync_start() -> dict[str, Any]:
    if not buffer_quality_service:
        raise HTTPException(503, "Сервис буфера не готов")
    try:
        return await buffer_quality_service.sync()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/buffer-quality/export-pages")
async def buffer_quality_export_pages() -> dict[str, Any]:
    if not buffer_quality_service:
        raise HTTPException(503, "Сервис буфера не готов")
    try:
        return await buffer_quality_service.export_pages_snapshot()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.get("/api/tech/stats")
async def tech_stats() -> dict[str, Any]:
    if not tech_service:
        raise HTTPException(503, "Сервис «Техотдел» не готов")
    return await tech_service.get_stats()


@app.get("/api/tech/sync")
async def tech_sync_status() -> dict[str, Any]:
    if not tech_service:
        raise HTTPException(503, "Сервис «Техотдел» не готов")
    return {"ok": True, "sync": await tech_service.get_sync_state()}


@app.post("/api/tech/sync")
async def tech_sync_start() -> dict[str, Any]:
    if not tech_service:
        raise HTTPException(503, "Сервис «Техотдел» не готов")
    try:
        return await tech_service.sync()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/tech/backfill")
async def tech_backfill_start() -> dict[str, Any]:
    """Разово: скорость по уже закрытым заказам из карточек Gincore (только чтение)."""
    if not tech_service:
        raise HTTPException(503, "Сервис «Техотдел» не готов")
    try:
        return await tech_service.backfill()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/diag/stats")
async def diag_stats() -> dict[str, Any]:
    if not diag_service:
        raise HTTPException(503, "Сервис платной диагностики не готов")
    return await diag_service.get_stats()


@app.get("/api/diag/sync")
async def diag_sync_status() -> dict[str, Any]:
    if not diag_service:
        raise HTTPException(503, "Сервис платной диагностики не готов")
    return {"ok": True, "sync": await diag_service.get_sync_state()}


@app.post("/api/diag/sync")
async def diag_sync_start() -> dict[str, Any]:
    if not diag_service:
        raise HTTPException(503, "Сервис платной диагностики не готов")
    try:
        return await diag_service.sync()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


class GrowthImportBody(BaseModel):
    dir: str


def _growth() -> GrowthService:
    if not growth_service:
        raise HTTPException(503, "Сервис «Карта роста» не готов")
    return growth_service


@app.get("/api/growth/state")
async def growth_state() -> dict[str, Any]:
    """Карта роста: настройки, загруженные месяцы, последняя загрузка."""
    return await _growth().get_state()


@app.post("/api/growth/config")
async def growth_config(body: dict[str, Any]) -> dict[str, Any]:
    try:
        return {"ok": True, "config": await _growth().save_config(body)}
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/growth/sync")
async def growth_sync_status() -> dict[str, Any]:
    return {"ok": True, "sync": await _growth().get_sync_state()}


@app.post("/api/growth/sync")
async def growth_sync_start() -> dict[str, Any]:
    """Загрузка из Gincore (только текущий и незакрытые месяцы, 1 запрос/с) → расчёт → снимок в облако."""
    try:
        return await _growth().sync()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/growth/import")
async def growth_import(body: GrowthImportBody) -> dict[str, Any]:
    """Разово положить в кэш уже скачанные месяцы (файлы tx*.json, bycat*.json, orders_issued*.json в папке)."""
    folder = Path(body.dir).expanduser()
    files = {
        "main": sorted(folder.glob("tx*.json")),
        "bycat": sorted(folder.glob("bycat*.json")),
        "orders": sorted(folder.glob("orders_issued*.json")),
    }
    if not all(files.values()):
        raise HTTPException(400, f"В папке нужны tx*.json, bycat*.json и orders_issued*.json: {folder}")
    cash_main: dict[str, list] = {}
    by_cat: dict[str, dict[str, list]] = {}
    orders: dict[str, dict[str, Any]] = {}
    for f in files["main"]:
        cash_main.update(json.loads(f.read_text(encoding="utf-8")))
    for f in files["bycat"]:
        for key, rows in json.loads(f.read_text(encoding="utf-8")).items():
            month, cat_id = key.split("|", 1)
            by_cat.setdefault(month, {})[cat_id] = rows
    for f in files["orders"]:
        orders.update(json.loads(f.read_text(encoding="utf-8")))
    fetched_at = datetime.fromtimestamp(min(f.stat().st_mtime for v in files.values() for f in v), timezone.utc).isoformat()
    return await _growth().import_months(cash_main=cash_main, cash_by_category=by_cat, orders=orders,
                                         fetched_at=fetched_at, source="import")


@app.get("/api/monitor/sync")
async def monitor_sync_status() -> dict[str, Any]:
    if not monitor_service:
        raise HTTPException(503, "Монитор СЦ не готов")
    return {"ok": True, "sync": await monitor_service.get_sync_state()}


class MonitorSyncBody(BaseModel):
    include_old: bool | None = None


@app.post("/api/monitor/sync")
async def monitor_sync_start(body: MonitorSyncBody | None = None) -> dict[str, Any]:
    """Монитор СЦ: ленты квитанций Gincore → события в облако (старые квитанции — раз в неделю или include_old)."""
    if not monitor_service:
        raise HTTPException(503, "Монитор СЦ не готов")
    try:
        return await monitor_service.sync(include_old=body.include_old if body else None)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


# ---------- Зарплаты мастеров (Финансы) ----------


def _salary() -> SalaryService:
    if not salary_service:
        raise HTTPException(503, "Модуль «Зарплаты мастеров» не готов")
    return salary_service


async def _salary_call(coro: Any) -> dict[str, Any]:
    try:
        res = await coro
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    return res if isinstance(res, dict) and "ok" in res else {"ok": True, "result": res}


class SalarySettingsBody(BaseModel):
    chat_id: str | None = None
    category_id: str | None = None
    not_masters: list[str] | str | None = None


class SalaryMasterBody(BaseModel):
    id: str | None = None
    name: str
    aliases: list[str] | str | None = None
    contractor: str | None = None
    scheme: str | None = None
    rate: float | None = None
    rate_from: str | None = None
    opening: float | None = None
    drive_folder: str | None = None
    active: bool | None = None


class SalaryImportBody(BaseModel):
    text: str


class SalaryBaselineBody(BaseModel):
    at: str            # местное время таблицы, ГГГГ-ММ-ДДTЧЧ:ММ
    tx_from: str       # с какой даты считать выплаты, ГГГГ-ММ-ДД
    totals: dict[str, float]


@app.get("/api/salary/state")
async def salary_state() -> dict[str, Any]:
    return await _salary().get_state()


@app.post("/api/salary/settings")
async def salary_settings(body: SalarySettingsBody) -> dict[str, Any]:
    return await _salary_call(_salary().save_settings(chat_id=body.chat_id, category_id=body.category_id, not_masters=body.not_masters))


@app.post("/api/salary/masters")
async def salary_master_save(body: SalaryMasterBody) -> dict[str, Any]:
    return await _salary_call(_salary().save_master(body.model_dump(exclude_none=True)))


@app.delete("/api/salary/masters/{master_id}")
async def salary_master_delete(master_id: str) -> dict[str, Any]:
    return await _salary_call(_salary().delete_master(master_id))


@app.post("/api/salary/import")
async def salary_import(body: SalaryImportBody) -> dict[str, Any]:
    return await _salary_call(_salary().import_chat(body.text))


@app.post("/api/salary/baseline")
async def salary_baseline(body: SalaryBaselineBody) -> dict[str, Any]:
    try:
        return await _salary_call(_salary().create_baseline(body.at, body.tx_from, body.totals))
    except (TypeError, KeyError) as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/salary/recount")
async def salary_recount() -> dict[str, Any]:
    return await _salary_call(_salary().recount())


class SalaryPeriodBody(BaseModel):
    key: str                   # сообщение Али (tg98 / imp21)
    period: str | None = None  # ГГГГ-ММ-ДД начала периода; пусто — как в заголовке


@app.post("/api/salary/period")
async def salary_period(body: SalaryPeriodBody) -> dict[str, Any]:
    """Период для сообщения Али вручную (ошибка в заголовке «ЗВІТ …») и пересчёт."""
    return await _salary_call(_salary().set_period(body.key, body.period))


# ---------- Сведение касс (журналы из чатов касс без копирования) ----------
def _cash_auto() -> CashAutoService:
    if not cash_auto_service:
        raise HTTPException(503, "Модуль «Сведение касс» не готов")
    return cash_auto_service


class CashAutoChatBody(BaseModel):
    chat_id: str
    title: str | None = None
    enabled: bool | None = None
    cash_box: str | None = None
    card_box: str | None = None


class CashAutoUnmarkBody(BaseModel):
    chat_id: str
    key: str
    on: bool = True


class CashAutoBalancesBody(BaseModel):
    chat_id: str
    cash: float
    card: float


@app.get("/api/cash-auto/state")
async def cash_auto_state() -> dict[str, Any]:
    return await _cash_auto().get_state()


@app.post("/api/cash-auto/discover")
async def cash_auto_discover() -> dict[str, Any]:
    return await _salary_call(_cash_auto().discover())


@app.post("/api/cash-auto/chats")
async def cash_auto_chat(body: CashAutoChatBody) -> dict[str, Any]:
    return await _salary_call(_cash_auto().save_chat(
        body.chat_id, title=body.title, enabled=body.enabled, cash_box=body.cash_box, card_box=body.card_box
    ))


@app.post("/api/cash-auto/unmark")
async def cash_auto_unmark(body: CashAutoUnmarkBody) -> dict[str, Any]:
    return await _salary_call(_cash_auto().set_unmark(body.chat_id, body.key, body.on))


@app.post("/api/cash-auto/send-balances")
async def cash_auto_send_balances(body: CashAutoBalancesBody) -> dict[str, Any]:
    return await _salary_call(_cash_auto().send_balances(body.chat_id, body.cash, body.card))


@app.post("/api/cash-auto/sync")
async def cash_auto_sync() -> dict[str, Any]:
    """Собрать журналы касс из чатов (фоном); тот же адрес GET — статус (шаг «Кассы» в scripts/rebuild.py)."""
    return await _salary_call(_cash_auto().sync())


@app.get("/api/cash-auto/sync")
async def cash_auto_sync_state() -> dict[str, Any]:
    return {"sync": await _cash_auto().get_sync_state()}


# ---------- Сводка менеджеров в Telegram ----------
def _manager_digest() -> ManagerDigestService:
    if not manager_digest_service:
        raise HTTPException(503, "Сводка менеджеров не готова")
    return manager_digest_service


async def _digest_call(coro: Any) -> dict[str, Any]:
    try:
        res = await coro
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except (RuntimeError, FeedbackError) as exc:
        raise HTTPException(502, f"Сводка менеджеров: {exc}") from exc
    return {"ok": True, **res}


class ManagerDigestBody(BaseModel):
    day: str | None = None


@app.get("/api/manager-digest")
async def manager_digest_preview(day: str | None = None) -> dict[str, Any]:
    """Текст сводки менеджеров за день (по умолчанию — вчера), без отправки."""
    return await _digest_call(_manager_digest().build(day))


@app.post("/api/manager-digest/send")
async def manager_digest_send(body: ManagerDigestBody | None = None) -> dict[str, Any]:
    """Отправить сводку менеджеров в группу «СТАТИСТИКА ИТСА» (шаг scripts/rebuild.py и кнопка «Обновлений»)."""
    return await _digest_call(_manager_digest().send(body.day if body else None))


@app.post("/api/salary/auto")
async def salary_auto() -> dict[str, Any]:
    """Утренний автопересчёт: новый отчёт Али → пересчёт; чистый — фиксация и выкладка в чат."""
    return await _salary_call(_salary().auto())


@app.get("/api/salary/auto")
async def salary_auto_state() -> dict[str, Any]:
    return {"sync": await _salary().get_sync_state()}


@app.post("/api/salary/commit")
async def salary_commit() -> dict[str, Any]:
    return await _salary_call(_salary().commit_draft())


@app.delete("/api/salary/recounts/last")
async def salary_delete_last() -> dict[str, Any]:
    return await _salary_call(_salary().delete_last_recount())


@app.post("/api/salary/send")
async def salary_send() -> dict[str, Any]:
    try:
        return await _salary_call(_salary().send_to_chat())
    except RuntimeError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/monitor/gincore-authors/push")
async def monitor_push_gincore_authors() -> dict[str, Any]:
    """Монитор СЦ: авторы лент Gincore из кэша «Качества» → облако (выбор имени в карточке менеджера)."""
    from modules.monitor.authors import push_gincore_authors

    try:
        return await push_gincore_authors(db, _feedback_client())
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/logistics/stats")
async def logistics_stats() -> dict[str, Any]:
    if not logistics_service:
        raise HTTPException(503, "Сервис логистики не готов")
    return await logistics_service.get_stats()


@app.get("/api/logistics/sync")
async def logistics_sync_status() -> dict[str, Any]:
    if not logistics_service:
        raise HTTPException(503, "Сервис логистики не готов")
    return {"ok": True, "sync": await logistics_service.get_sync_state()}


@app.post("/api/logistics/sync")
async def logistics_sync_start() -> dict[str, Any]:
    if not logistics_service:
        raise HTTPException(503, "Сервис логистики не готов")
    try:
        return await logistics_service.start_sync()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/logistics/export-pages")
async def logistics_export_pages() -> dict[str, Any]:
    if not logistics_service:
        raise HTTPException(503, "Сервис логистики не готов")
    try:
        return await logistics_service.export_pages_snapshot()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.get("/api/clients/stats")
async def clients_stats() -> dict[str, Any]:
    if not clients_service:
        raise HTTPException(503, "Сервис постоянных клиентов не готов")
    return await clients_service.get_stats()


@app.get("/api/clients/sync")
async def clients_sync_status() -> dict[str, Any]:
    if not clients_service:
        raise HTTPException(503, "Сервис постоянных клиентов не готов")
    return {"ok": True, "sync": await clients_service.get_sync_state()}


@app.post("/api/clients/sync")
async def clients_sync_start() -> dict[str, Any]:
    if not clients_service:
        raise HTTPException(503, "Сервис постоянных клиентов не готов")
    try:
        return await clients_service.sync()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.get("/api/outsource/stats")
async def outsource_stats() -> dict[str, Any]:
    if not outsource_service:
        raise HTTPException(503, "Сервис аутсорса не готов")
    return await outsource_service.get_stats()


@app.get("/api/outsource/sync")
async def outsource_sync_status() -> dict[str, Any]:
    if not outsource_service:
        raise HTTPException(503, "Сервис аутсорса не готов")
    return {"ok": True, "sync": await outsource_service.get_sync_state()}


@app.post("/api/outsource/sync")
async def outsource_sync_start() -> dict[str, Any]:
    if not outsource_service:
        raise HTTPException(503, "Сервис аутсорса не готов")
    try:
        return await outsource_service.sync()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/outsource/export-pages")
async def outsource_export_pages() -> dict[str, Any]:
    if not outsource_service:
        raise HTTPException(503, "Сервис аутсорса не готов")
    try:
        return await outsource_service.export_pages_snapshot()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.get("/api/masters-kpi/stats")
async def masters_kpi_stats() -> dict[str, Any]:
    if not masters_kpi_service:
        raise HTTPException(503, "Сервис КПД мастеров не готов")
    return await masters_kpi_service.get_stats()


@app.get("/api/masters-kpi/sync")
async def masters_kpi_sync_status() -> dict[str, Any]:
    if not masters_kpi_service:
        raise HTTPException(503, "Сервис КПД мастеров не готов")
    return {"ok": True, "sync": await masters_kpi_service.get_sync_state()}


@app.post("/api/masters-kpi/sync")
async def masters_kpi_sync_start() -> dict[str, Any]:
    if not masters_kpi_service:
        raise HTTPException(503, "Сервис КПД мастеров не готов")
    try:
        return await masters_kpi_service.start_sync()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/masters-kpi/export-pages")
async def masters_kpi_export_pages() -> dict[str, Any]:
    if not masters_kpi_service:
        raise HTTPException(503, "Сервис КПД мастеров не готов")
    try:
        return await masters_kpi_service.export_pages_snapshot()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


async def _gincore_client():
    if not gincore_module:
        raise HTTPException(404, "Модуль Gincore не найден")
    cfg = await get_module_settings("gincore")
    gincore_module._cached_settings = cfg
    try:
        return gincore_module._client()
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


@app.post("/api/cash-journal/import/preview")
async def cash_journal_import_preview(body: CashJournalImportPreview) -> dict[str, Any]:
    """Preview CRM form for the next journal line (payment, expense, or parts attach)."""
    client = await _gincore_client()
    try:
        if body.action in ("cash_in", "card_in") and body.order_id:
            preview = await client.get_order_payment_preview(body.order_id)
            pay_form = await client.begin_client_order_payment(body.order_id, body.amount)
            boxes = await client.list_cashboxes()
            by_id = {str(b.get("id")): b for b in boxes if b.get("id")}
            cashboxes = []
            for cb in pay_form.get("cashboxes") or []:
                extra = by_id.get(str(cb["id"])) or {}
                cashboxes.append({**cb, "total_uah": extra.get("total_uah")})
            return {
                "ok": True,
                "kind": "client_order_cash_in",
                "branch": preview.get("branch"),
                "line_id": body.line_id,
                "amount": body.amount,
                "action": body.action,
                "order": preview,
                "payment_form": {**pay_form, "cashboxes": cashboxes},
            }

        if body.refund and body.action in ("cash_out", "card_out") and body.order_id:
            preview = await client.get_order_payment_preview(body.order_id)
            form = await client.begin_client_order_refund(body.order_id)
            boxes = await client.list_cashboxes()
            by_id = {str(b.get("id")): b for b in boxes if b.get("id")}
            form["cashboxes"] = [
                {**cb, "total_uah": (by_id.get(str(cb["id"])) or {}).get("total_uah")}
                for cb in form.get("cashboxes") or []
            ]
            return {
                "ok": True,
                "kind": "client_order_refund",
                "branch": preview.get("branch"),
                "line_id": body.line_id,
                "amount": body.amount,
                "action": body.action,
                "order": preview,
                "refund_form": form,
            }

        if body.action == "cash_out" and body.order_id:
            if not is_parts_attach_line(
                {
                    "action": body.action,
                    "order_id": body.order_id,
                    "raw": body.note or "",
                    "note": body.note or "",
                    "parts_manual": bool(body.parts_manual),
                }
            ):
                raise HTTPException(
                    400,
                    "Эта строка «из кассы» с номером — не привязка запчасти "
                    "(нужен вид «123956 -256 …» / «122361 акб 700» "
                    "или кнопка «запчасть» в журнале)",
                )
            preview = await client.preview_parts_attach(
                body.order_id,
                body.amount,
                note=body.note or "",
            )
            return {
                **preview,
                "line_id": body.line_id,
                "action": body.action,
            }

        if body.action == "cash_out" and not body.order_id:
            expense = await client.begin_cashbox_expense(body.cashbox_id)
            boxes = await client.list_cashboxes()
            by_id = {str(b.get("id")): b for b in boxes if b.get("id")}
            cashboxes = []
            for cb in expense.get("cashboxes") or []:
                extra = by_id.get(str(cb["id"])) or {}
                cashboxes.append({**cb, "total_uah": extra.get("total_uah")})
            preferred = body.cashbox_id or expense.get("selected_cashbox_id")
            if preferred and any(str(c["id"]) == str(preferred) for c in cashboxes):
                selected = str(preferred)
            else:
                selected = expense.get("selected_cashbox_id")
            return {
                "ok": True,
                "kind": "cashbox_expense",
                "line_id": body.line_id,
                "amount": body.amount,
                "note": body.note or "",
                "expense_form": {
                    **expense,
                    "cashboxes": cashboxes,
                    "selected_cashbox_id": selected,
                },
            }

        raise HTTPException(
            400,
            "Поддерживается: «в кассу»/«в карту» с квитанцией, "
            "«из кассы» без заказа (расход) или «из кассы» с номером "
            "(привязка запчасти)",
        )
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc
    finally:
        await client.aclose()


class CashJournalBranchCheck(BaseModel):
    order_ids: list[str]


_ORDER_BRANCH_CACHE: dict[str, tuple[float, dict[str, Any]]] = {}
_ORDER_BRANCH_TTL = 6 * 3600


@app.post("/api/cash-journal/orders-branch")
async def cash_journal_orders_branch(body: CashJournalBranchCheck) -> dict[str, Any]:
    """Где принята каждая квитанция журнала; foreign=True — чужой филиал (Сахарова)."""
    import time

    ids = sorted({str(x).strip() for x in body.order_ids if str(x).strip().isdigit()})[:80]
    now = time.time()
    items: dict[str, Any] = {}
    todo = []
    for oid in ids:
        hit = _ORDER_BRANCH_CACHE.get(oid)
        if hit and now - hit[0] < _ORDER_BRANCH_TTL:
            items[oid] = hit[1]
        else:
            todo.append(oid)
    if todo:
        client = await _gincore_client()
        sem = asyncio.Semaphore(4)

        async def one(oid: str) -> None:
            async with sem:
                try:
                    info = await client.order_branch(oid)
                    _ORDER_BRANCH_CACHE[oid] = (time.time(), info)
                    items[oid] = info
                except Exception as exc:  # noqa: BLE001
                    items[oid] = {"order_id": oid, "error": str(exc)[:200]}

        try:
            await asyncio.gather(*(one(o) for o in todo))
        finally:
            await client.aclose()
    return {"ok": True, "items": items}


@app.get("/api/cash-journal/import/contractors")
async def cash_journal_import_contractors(category_id: str) -> dict[str, Any]:
    client = await _gincore_client()
    try:
        items = await client.list_contractors_by_category(category_id)
        return {"ok": True, "category_id": category_id, "contractors": items}
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc
    finally:
        await client.aclose()


@app.post("/api/cash-journal/import/accept")
async def cash_journal_import_accept(body: CashJournalImportAccept) -> dict[str, Any]:
    """Accept payment, cash expense, or spare-parts attach into CRM."""
    client = await _gincore_client()
    try:
        if body.kind == "parts_attach":
            if not body.order_id:
                raise HTTPException(400, "Нужен order_id для привязки запчасти")
            result = await client.attach_spare_part(
                body.order_id,
                body.amount,
                note=body.note or body.comment or "",
            )
            return {**result, "line_id": body.line_id}

        if body.kind == "client_order_refund":
            if not body.order_id:
                raise HTTPException(400, "Нужен номер квитанции для возврата")
            if not body.cashbox_id:
                raise HTTPException(400, "Выберите кассу")
            result = await client.refund_client_order(
                body.order_id, cashbox_id=body.cashbox_id, amount=abs(float(body.amount))
            )
            return {**result, "line_id": body.line_id, "kind": "client_order_refund"}

        if body.kind == "cashbox_expense":
            if not body.cashbox_id:
                raise HTTPException(400, "Выберите кассу")
            if not body.category_id:
                raise HTTPException(400, "Выберите статью расхода")
            if not body.contractor_id and not body.without_contractor:
                raise HTTPException(400, "Выберите контрагента")
            result = await client.create_cashbox_expense(
                cashbox_id=body.cashbox_id,
                amount=body.amount,
                category_id=body.category_id,
                contractor_id=body.contractor_id,
                comment=body.comment or "",
                currency_id=body.currency_id,
                without_contractor=body.without_contractor,
            )
            return {**result, "line_id": body.line_id}

        if not body.order_id:
            raise HTTPException(400, "Нужен order_id для оплаты по квитанции")
        if not body.cashbox_id:
            raise HTTPException(400, "Выберите кассу")
        result = await client.accept_client_order_payment(
            body.order_id,
            cashbox_id=body.cashbox_id,
            amount=body.amount,
            currency_id=body.currency_id,
            order_kind=body.order_kind,
            form_act=body.form_act,
            transaction_type=body.transaction_type,
            issued=False,
        )
        return {**result, "line_id": body.line_id, "kind": "client_order_cash_in"}
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc
    finally:
        await client.aclose()


@app.get("/api/settings")
async def get_app_settings() -> dict[str, Any]:
    app_cfg = await db.get_setting("app", {}) or {}
    return {
        "llm_base_url": app_cfg.get("llm_base_url") or settings.llm_base_url,
        "llm_api_key": "********" if (app_cfg.get("llm_api_key") or settings.llm_api_key) else "",
        "llm_model": app_cfg.get("llm_model") or settings.llm_model,
        "has_api_key": bool(app_cfg.get("llm_api_key") or settings.llm_api_key),
    }


@app.put("/api/settings")
async def update_app_settings(body: AppSettingsUpdate) -> dict[str, Any]:
    app_cfg = await db.get_setting("app", {}) or {}
    if body.llm_base_url is not None:
        app_cfg["llm_base_url"] = body.llm_base_url.strip()
    if body.llm_model is not None:
        app_cfg["llm_model"] = body.llm_model.strip()
    if body.llm_api_key is not None and body.llm_api_key not in ("", "********"):
        app_cfg["llm_api_key"] = body.llm_api_key
    await db.set_setting("app", app_cfg)
    return await get_app_settings()


class QualitySyncRequest(BaseModel):
    force: bool = False


def _quality_base_url() -> str:
    base = settings.default_gincore_base_url
    return base.rstrip("/") if base else ""


async def _quality_order_url(order_id: str) -> str:
    base = _quality_base_url()
    if gincore_module is not None:
        cfg = await get_module_settings("gincore")
        base = (cfg.get("base_url") or base).rstrip("/")
    return f"{base}/orders/{order_id}"


@app.get("/api/quality/orders")
async def quality_orders() -> dict[str, Any]:
    if not quality_service:
        raise HTTPException(503, "Сервис качества не готов")
    data = await quality_service.list_rows()
    for row in data.get("orders") or []:
        oid = row.get("order_id")
        if oid:
            row["url"] = await _quality_order_url(str(oid))
    return data


@app.get("/api/quality/orders/{order_id}")
async def quality_order_detail(order_id: str) -> dict[str, Any]:
    """Cached order row + full live feed from local DB (no CRM call)."""
    if not quality_service:
        raise HTTPException(503, "Сервис качества не готов")
    row = await db.quality_get_order(str(order_id))
    if not row:
        raise HTTPException(404, f"Заказ {order_id} не найден в кэше")
    feed: list[Any] = []
    if row.get("feed_json"):
        try:
            feed = json.loads(row["feed_json"])
        except json.JSONDecodeError:
            feed = []
    metrics = compute_quality_metrics(
        accepted_at=row.get("accepted_at"),
        repair_cost=row.get("repair_cost"),
        feed=feed,
        engineer=row.get("engineer"),
        status=row.get("status"),
    )
    # Newest first for reading (stored chronological).
    feed_view = list(reversed(feed)) if feed else []
    return {
        "ok": True,
        "order": {
            "order_id": row["order_id"],
            "status": row.get("status"),
            "engineer": row.get("engineer"),
            "device": row.get("device"),
            "client": row.get("client"),
            "location": row.get("location"),
            "accepted_at": row.get("accepted_at"),
            "repair_cost": row.get("repair_cost"),
            "feed_synced_at": row.get("feed_synced_at"),
            "url": await _quality_order_url(str(row["order_id"])),
            "metrics": metrics,
            "feed": feed_view,
            "feed_count": len(feed_view),
        },
    }


@app.post("/api/quality/calc/{order_id}")
async def quality_calc(order_id: str) -> dict[str, Any]:
    """Подтянуть квитанцию из CRM и посчитать KPI (в т.ч. закрытые / вне кэша)."""
    if not quality_service:
        raise HTTPException(503, "Сервис качества не готов")
    try:
        data = await quality_service.calc_order(str(order_id))
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(502, str(exc)) from exc
    feed = data.get("feed") or []
    feed_view = list(reversed(feed)) if feed else []
    return {
        "ok": True,
        "source": "crm",
        "order": {
            "order_id": data.get("order_id"),
            "status": data.get("status"),
            "engineer": data.get("engineer"),
            "device": data.get("device"),
            "client": data.get("client"),
            "location": data.get("location"),
            "accepted_at": data.get("accepted_at"),
            "repair_cost": data.get("repair_cost"),
            "feed_synced_at": data.get("feed_synced_at"),
            "url": await _quality_order_url(str(data.get("order_id") or order_id)),
            "metrics": data.get("metrics") or {},
            "feed": feed_view,
            "feed_count": len(feed_view),
        },
    }


@app.get("/api/quality/daily-stats")
async def quality_daily_stats() -> dict[str, Any]:
    """История средних метрик по дням (точки только за дни с обновлением из CRM)."""
    if not quality_service:
        raise HTTPException(503, "Сервис качества не готов")
    rows = await quality_service.daily_stats(limit=730)
    return {"ok": True, "days": rows, "count": len(rows)}


@app.get("/api/quality/analysis")
async def quality_analysis() -> dict[str, Any]:
    """Последний сохранённый разбор (пересобирается после sync из CRM)."""
    if not quality_service:
        raise HTTPException(503, "Сервис качества не готов")
    data = await quality_service.get_analysis()
    if not data:
        # Есть кэш заказов, но анализ ещё не писали — собрать без CRM.
        listed = await quality_service.list_rows()
        if listed.get("orders"):
            data = await quality_service.rebuild_analysis()
        else:
            return {"ok": True, "analysis": None, "message": "Анализа ещё нет — обновите из CRM"}
    for item in data.get("urgent") or []:
        oid = item.get("order_id")
        if oid and not item.get("url"):
            item["url"] = await _quality_order_url(str(oid))
    return {"ok": True, "analysis": data}


@app.post("/api/quality/export-pages")
async def quality_export_pages() -> dict[str, Any]:
    """Записать docs/quality/data.json для GitHub Pages (без push)."""
    if not quality_service:
        raise HTTPException(503, "Сервис качества не готов")
    try:
        return await quality_service.export_pages_snapshot(
            order_base_url=_quality_base_url()
        )
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(500, str(exc)) from exc


@app.post("/api/quality/analysis/telegram")
async def quality_analysis_telegram() -> dict[str, Any]:
    """Отправить сокращённый текущий анализ в Telegram (блок = отдельное сообщение)."""
    if not quality_service:
        raise HTTPException(503, "Сервис качества не готов")
    if not telegram_configured():
        raise HTTPException(
            400,
            "Telegram не настроен. В файле .env в корне jarvis-3 укажите:\n"
            "JARVIS_TELEGRAM_BOT_TOKEN=токен_от_BotFather\n"
            "JARVIS_TELEGRAM_CHAT_ID=id_чата\n"
            "Затем перезапустите сервер.",
        )
    data = await quality_service.get_analysis()
    if not data:
        listed = await quality_service.list_rows()
        if listed.get("orders"):
            data = await quality_service.rebuild_analysis()
    if not data or not data.get("orders_count"):
        raise HTTPException(400, "Анализа ещё нет — сначала обновите из CRM")
    base = _quality_base_url()
    for item in data.get("urgent") or []:
        oid = item.get("order_id")
        if oid and not item.get("url"):
            item["url"] = await _quality_order_url(str(oid))
    blocks = format_quality_analysis_tg_blocks(data, order_base_url=base)
    try:
        sent = await send_telegram_messages(blocks)
    except RuntimeError as exc:
        raise HTTPException(502, str(exc)) from exc
    return {"ok": True, "sent": sent, "blocks": len(blocks)}


@app.get("/api/quality/sync")
async def quality_sync_status() -> dict[str, Any]:
    if not quality_service:
        raise HTTPException(503, "Сервис качества не готов")
    return {"ok": True, "sync": await db.quality_get_sync_state()}


@app.post("/api/quality/sync")
async def quality_sync_start(body: QualitySyncRequest | None = None) -> dict[str, Any]:
    if not quality_service:
        raise HTTPException(503, "Сервис качества не готов")
    force = bool(body.force) if body else False
    try:
        return await quality_service.start_sync(force=force)
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(400, str(exc)) from exc


def _feedback_client() -> FeedbackClient:
    return FeedbackClient(settings.feedback_url, settings.feedback_admin_key)


class FeedbackUpdateBody(BaseModel):
    status: str | None = None
    admin_comment: str | None = None
    priority: int | None = None


@app.get("/api/feedback/requests")
async def feedback_requests() -> dict[str, Any]:
    """Заявки «Улучшения» из Worker (D1) для дорожной карты."""
    fb = _feedback_client()
    if not fb.configured:
        return {"ok": True, "configured": False, "items": [], "counts": {}}
    try:
        items = await fb.list_requests()
    except FeedbackError as exc:
        raise HTTPException(502, str(exc)) from exc
    return {
        "ok": True,
        "configured": True,
        "items": items,
        "counts": feedback_summarize(items),
        "statuses": FEEDBACK_STATUSES,
        "types": FEEDBACK_TYPES,
    }


@app.patch("/api/feedback/requests/{request_id}")
async def feedback_update(request_id: int, body: FeedbackUpdateBody) -> dict[str, Any]:
    raw = body.model_dump(exclude_unset=True)
    try:
        payload = feedback_validate_update(raw)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    try:
        await _feedback_client().update_request(request_id, payload)
    except FeedbackError as exc:
        raise HTTPException(502, str(exc)) from exc
    return {"ok": True}


@app.get("/api/feedback/product")
async def feedback_product_status() -> dict[str, Any]:
    fb = _feedback_client()
    if not fb.configured:
        return {"ok": True, "configured": False}
    try:
        remote = await fb.product_status()
    except FeedbackError as exc:
        raise HTTPException(502, str(exc)) from exc
    local = ROOT / "PRODUCT.md"
    return {
        "ok": True,
        "configured": True,
        "remote_chars": remote.get("chars"),
        "remote_updated_at": remote.get("updated_at"),
        "local_chars": len(local.read_text(encoding="utf-8")) if local.exists() else 0,
    }


@app.post("/api/feedback/product-sync")
async def feedback_product_sync() -> dict[str, Any]:
    """Отправить в Worker PRODUCT.md и правила ИИ (workers/feedback/intake_rules.md)."""
    fb = _feedback_client()
    try:
        res = await fb.push_product()
        await fb.push_rules()
    except FileNotFoundError as exc:
        raise HTTPException(404, f"Нет файла: {exc.filename}") from exc
    except FeedbackError as exc:
        raise HTTPException(502, str(exc)) from exc
    return {"ok": True, "chars": res.get("chars")}


class FeedbackConfigBody(BaseModel):
    model: str = Field(min_length=3, max_length=60)


@app.get("/api/feedback/config")
async def feedback_config() -> dict[str, Any]:
    try:
        return await _feedback_client().get_config()
    except FeedbackError as exc:
        raise HTTPException(502, str(exc)) from exc


@app.put("/api/feedback/config")
async def feedback_config_update(body: FeedbackConfigBody) -> dict[str, Any]:
    """Сменить модель ИИ для приёма заявок (без передеплоя Worker)."""
    try:
        await _feedback_client().push_config(model=body.model.strip())
        return await _feedback_client().get_config()
    except FeedbackError as exc:
        raise HTTPException(502, str(exc)) from exc


class FeedbackSimulateBody(BaseModel):
    messages: list[dict[str, str]]
    context: dict[str, Any] | None = None
    rounds: int = 0
    model: str | None = None


@app.post("/api/feedback/simulate")
async def feedback_simulate(body: FeedbackSimulateBody) -> dict[str, Any]:
    """Прогон диалога через ИИ Worker'а без сохранения — для настройки промпта."""
    try:
        return await _feedback_client().simulate(
            body.messages, context=body.context, rounds=body.rounds, model=body.model
        )
    except FeedbackError as exc:
        raise HTTPException(502, str(exc)) from exc


@app.get("/api/conversations")
async def conversations() -> dict[str, Any]:
    return {"conversations": await db.list_conversations()}


@app.get("/api/conversations/{conversation_id}/messages")
async def conversation_messages(conversation_id: int) -> dict[str, Any]:
    return {"messages": await db.list_messages(conversation_id)}


@app.post("/api/chat")
async def chat(body: ChatRequest) -> dict[str, Any]:
    conversation_id = await db.ensure_conversation(body.conversation_id)
    await db.add_message(conversation_id, "user", body.message)

    if gincore_module is not None:
        gincore_module._cached_settings = await get_module_settings("gincore")

    history_rows = await db.list_messages(conversation_id)
    messages = [
        {"role": row["role"], "content": row["content"]}
        for row in history_rows
        if row["role"] in {"user", "assistant"}
    ]

    llm = await build_llm()
    try:
        result = await llm.chat(messages)
    except Exception as exc:  # noqa: BLE001
        err = f"Ошибка LLM: {exc}"
        await db.add_message(conversation_id, "assistant", err, meta={"error": True})
        raise HTTPException(502, err) from exc

    await db.add_message(
        conversation_id,
        "assistant",
        result["content"],
        meta={
            "tool_traces": result.get("tool_traces"),
            "charts": result.get("charts"),
            "tables": result.get("tables"),
            "cash_journals": result.get("cash_journals"),
        },
    )
    return {
        "conversation_id": conversation_id,
        "message": result["content"],
        "charts": result.get("charts") or [],
        "tables": result.get("tables") or [],
        "cash_journals": result.get("cash_journals") or [],
        "tool_traces": result.get("tool_traces") or [],
    }


class VitrineUserCreate(BaseModel):
    login: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=4, max_length=128)
    access: list[str] = Field(default_factory=list)
    enabled: bool = True


class VitrineUserUpdate(BaseModel):
    login: str | None = Field(default=None, min_length=2, max_length=64)
    password: str | None = Field(default=None, min_length=4, max_length=128)
    access: list[str] | None = None
    enabled: bool | None = None


async def _export_vitrine_users_file() -> dict[str, Any]:
    rows = await db.vitrine_list_users()
    payload = export_users_payload(rows)
    path = write_users_json(payload)
    return {
        "ok": True,
        "path": str(path),
        "users": len(payload["users"]),
        "exported_at": payload["exported_at"],
    }


def _read_pages_export_meta(rel: str) -> dict[str, Any]:
    path = ROOT / rel
    meta: dict[str, Any] = {
        "path": rel,
        "exists": path.is_file(),
        "exported_at": None,
        "mtime": None,
    }
    if not path.is_file():
        return meta
    try:
        meta["mtime"] = path.stat().st_mtime
    except OSError:
        pass
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        meta["exported_at"] = data.get("exported_at")
        if "counts" in data:
            meta["counts"] = data.get("counts")
        if "users" in data and isinstance(data["users"], list):
            meta["users_count"] = len(data["users"])
    except (OSError, json.JSONDecodeError):
        pass
    return meta


@app.get("/api/updates/status")
async def updates_status() -> dict[str, Any]:
    """Сводка: когда обновлялись модули и снимки витрины; у каждого блока — группа и состояние."""
    modules = system.annotate_updates(await _updates_modules())
    await system.add_errors(db, system.block_errors(modules))
    return {"ok": True, "modules": modules, "groups": system.GROUP_TITLES, "rebuild": _rebuild_state()}


async def _updates_modules() -> list[dict[str, Any]]:
    """Блоки страницы «Данные и обновления» (без признаков состояния — их добавляет system.annotate_updates)."""
    quality_sync = await db.quality_get_sync_state()
    vyrobotka_sync = await db.vyrobotka_get_sync_state()
    debt_verify = await db.vyrobotka_get_debt_verify_state()
    debt_daily = await db.vyrobotka_list_debt_daily(limit=1)
    last_daily = debt_daily[-1] if debt_daily else None
    branch_kpi_sync = await db.branch_kpi_get_sync_state()
    buffer_quality_sync = await db.buffer_quality_get_sync_state()
    outsource_sync_state = (
        await outsource_service.get_sync_state() if outsource_service else {"status": "idle"}
    )
    clients_sync_state = (
        await clients_service.get_sync_state() if clients_service else {"status": "idle"}
    )
    diag_sync_state = await diag_service.get_sync_state() if diag_service else {"status": "idle"}
    growth_sync_state = await growth_service.get_sync_state() if growth_service else {"status": "idle"}
    logistics_sync_state = await logistics_service.get_sync_state() if logistics_service else {"status": "idle"}
    tech_sync_state = await tech_service.get_sync_state() if tech_service else {"status": "idle"}
    monitor_sync_state = await monitor_service.get_sync_state() if monitor_service else {"status": "idle"}
    digest_state = (await manager_digest_service.get_state())["state"] if manager_digest_service else {}
    modules = [
        {
            "id": "quality",
            "block": "Качество",
            "title": "Качество (CRM)",
            "description": "Рабочие заказы, KPI, динамика и анализ из Gincore.",
            "status": quality_sync.get("status") or "idle",
            "message": quality_sync.get("message"),
            "started_at": quality_sync.get("started_at"),
            "finished_at": quality_sync.get("finished_at"),
            "actions": [
                {"id": "quality-sync", "label": "Обновить из CRM", "kind": "primary"},
                {"id": "quality-force", "label": "Полный пересбор лент", "kind": "muted"},
                {"id": "quality-tg", "label": "Отправить в ТГ", "kind": "muted"},
                {"id": "quality-export", "label": "Экспорт в Pages", "kind": "muted"},
            ],
            "pages": _read_pages_export_meta("docs/quality/data.json"),
        },
        {
            "id": "processes-upsell",
            "block": "Процессы",
            "title": "Досогласования (таблица)",
            "description": "Недельные листы Google Sheets → досогласования и отчёты мастеров.",
            "status": vyrobotka_sync.get("status") or "idle",
            "message": vyrobotka_sync.get("message"),
            "started_at": vyrobotka_sync.get("started_at"),
            "finished_at": vyrobotka_sync.get("finished_at"),
            "actions": [
                {"id": "vyrobotka-sync", "label": "Обновить из таблицы", "kind": "primary"},
                {"id": "vyrobotka-full", "label": "Перечитать все листы", "kind": "muted"},
                {"id": "vyrobotka-export", "label": "Экспорт в Pages", "kind": "muted"},
            ],
            "pages": _read_pages_export_meta("docs/vyrobotka/data.json"),
        },
        {
            "id": "processes-debt",
            "block": "Процессы",
            "title": "Дебиторка (сверка)",
            "description": "Сверка недоплат с Gincore и снимок общей дебиторки CRM / отчётов.",
            "status": debt_verify.get("status") or "idle",
            "message": debt_verify.get("message"),
            "started_at": debt_verify.get("started_at"),
            "finished_at": debt_verify.get("finished_at"),
            "progress": {
                "done": int(debt_verify.get("done") or 0),
                "total": int(debt_verify.get("total") or 0),
            },
            "snapshot": {
                "day": (last_daily or {}).get("day"),
                "crm_debt_sum": (last_daily or {}).get("crm_debt_sum"),
                "sheets_debt_sum": (last_daily or {}).get("sheets_debt_sum"),
                "updated_at": (last_daily or {}).get("updated_at"),
            }
            if last_daily
            else None,
            "actions": [
                {"id": "debt-verify-new", "label": "Сверить новые", "kind": "muted"},
                {"id": "debt-verify-all", "label": "Перепроверить все", "kind": "primary"},
                {"id": "vyrobotka-export", "label": "Экспорт в Pages", "kind": "muted"},
            ],
            "pages": _read_pages_export_meta("docs/vyrobotka/data.json"),
        },
        {
            "id": "processes-branch-kpi",
            "block": "Процессы",
            "title": "КПД филиалов",
            "description": "Приёмки, вал/чист. прибыль и коэффициент возврата по Каретному, Сегедской и Левитану.",
            "status": branch_kpi_sync.get("status") or "idle",
            "message": branch_kpi_sync.get("message"),
            "started_at": branch_kpi_sync.get("started_at"),
            "finished_at": branch_kpi_sync.get("finished_at"),
            "progress": {
                "done": int(branch_kpi_sync.get("done") or 0),
                "total": int(branch_kpi_sync.get("total") or 0),
            },
            "actions": [
                {"id": "branch-kpi-sync", "label": "Обновить из CRM", "kind": "primary"},
                {"id": "branch-kpi-export", "label": "Экспорт в Pages", "kind": "muted"},
            ],
            "pages": _read_pages_export_meta("docs/branch-kpi/data.json"),
        },
        {
            "id": "processes-logistics",
            "block": "Процессы",
            "title": "Логистика",
            "description": (
                "Расходы статьи «Почтовые расходы, логистика» по всем кассам за 12 месяцев: "
                "по неделям (с поправкой на занесение проводки на следующий рабочий день) и по месяцам, "
                "дни поездок против нормы — 2 в неделю."
            ),
            "status": logistics_sync_state.get("status") or "idle",
            "message": logistics_sync_state.get("message"),
            "started_at": logistics_sync_state.get("started_at"),
            "finished_at": logistics_sync_state.get("finished_at"),
            "progress": {
                "done": int(logistics_sync_state.get("done") or 0),
                "total": int(logistics_sync_state.get("total") or 0),
            },
            "actions": [
                {"id": "logistics-sync", "label": "Обновить из CRM", "kind": "primary"},
                {"id": "logistics-export", "label": "Экспорт в Pages", "kind": "muted"},
            ],
            "pages": _read_pages_export_meta("docs/logistics/data.json"),
        },
        {
            "id": "monitor",
            "block": "Монитор СЦ",
            "title": "Монитор СЦ: события Gincore и звонки",
            "description": (
                "Ленты квитанций (в работе, «Готов», выданные и переведённые в готовые вчера, ~450, 7–8 мин) и звонки "
                "Binotel → события менеджеров с точным временем в облако; раз в неделю — ещё старые отказы и курьер/склад. "
                "Видно только администратору."
            ),
            "status": monitor_sync_state.get("status") or "idle",
            "message": monitor_sync_state.get("message"),
            "started_at": monitor_sync_state.get("started_at"),
            "finished_at": monitor_sync_state.get("finished_at"),
            "progress": {"done": int(monitor_sync_state.get("done") or 0), "total": int(monitor_sync_state.get("total") or 0)},
            "actions": [
                {"id": "monitor-sync", "label": "Собрать события", "kind": "primary"},
                {"id": "monitor-sync-old", "label": "С учётом старых квитанций (~35 мин)", "kind": "muted"},
            ],
        },
        {
            "id": "manager-digest",
            "block": "Монитор СЦ",
            "title": "Сводка менеджеров в Telegram",
            "description": (
                "Работа каждого менеджера за вчера одним сообщением в группу «СТАТИСТИКА ИТСА»: время, звонки и минуты "
                "разговоров, действия в Gincore, отзывы, витрина, чаты; ↑↓ — отличие от обычного. Утром уходит сама "
                "после пересборки; запускать после «Монитора СЦ»."
            ),
            "status": "idle",
            "message": (
                f"Последняя: за {digest_state.get('day')} → «{digest_state.get('title')}»" if digest_state.get("day") else None
            ),
            "finished_at": digest_state.get("sent_at"),
            "actions": [{"id": "manager-digest-send", "label": "Отправить сводку", "kind": "primary"}],
        },
        {
            "id": "processes-diag",
            "block": "Процессы",
            "title": "Платная диагностика",
            "description": (
                "Кандидаты на платную диагностику (буфер и ещё не продиагностированные — из кэша Качества) "
                "и статусы квитанций из записей менеджера. Запускать после «Качества» и «Постоянных клиентов»."
            ),
            "status": diag_sync_state.get("status") or "idle",
            "message": diag_sync_state.get("message"),
            "started_at": diag_sync_state.get("started_at"),
            "finished_at": diag_sync_state.get("finished_at"),
            "progress": {"done": int(diag_sync_state.get("done") or 0), "total": int(diag_sync_state.get("total") or 0)},
            "actions": [{"id": "diag-sync", "label": "Обновить кандидатов", "kind": "primary"}],
        },
        {
            "id": "processes-growth",
            "block": "Процессы",
            "title": "Карта роста",
            "description": (
                "Прибыль по кассам и рычаги роста (отказы, пустые квитанции, платная диагностика, аутсорс) → "
                "снимок в облако для раздела «Финансы». Из Gincore — только текущий и незакрытые месяцы, "
                "1 запрос в секунду, при отказе CRM загрузка останавливается."
            ),
            "status": growth_sync_state.get("status") or "idle",
            "message": growth_sync_state.get("message"),
            "started_at": growth_sync_state.get("started_at"),
            "finished_at": growth_sync_state.get("finished_at"),
            "progress": {"done": int(growth_sync_state.get("done") or 0), "total": int(growth_sync_state.get("total") or 0)},
            "actions": [{"id": "growth-sync", "label": "Обновить", "kind": "primary"}],
        },
        {
            "id": "processes-tech",
            "block": "Процессы",
            "title": "Техотдел",
            "description": (
                "Снимок для технического консультанта: выработка месяца и прогноз (из листов выработки), "
                "скорость диагностики и ремонта, зависшие ремонты и свежие отказы (из Качества и истории). "
                "Запускать после «Качества», «Выработки» и «Постоянных клиентов»."
            ),
            "status": tech_sync_state.get("status") or "idle",
            "message": tech_sync_state.get("message"),
            "started_at": tech_sync_state.get("started_at"),
            "finished_at": tech_sync_state.get("finished_at"),
            "progress": {"done": int(tech_sync_state.get("done") or 0), "total": int(tech_sync_state.get("total") or 0)},
            "actions": [
                {"id": "tech-sync", "label": "Обновить снимок", "kind": "primary"},
                {"id": "tech-backfill", "label": "Дозагрузить скорость из Gincore (разово)", "kind": "muted"},
            ],
        },
        {
            "id": "processes-clients",
            "block": "Процессы",
            "title": "Постоянные клиенты",
            "description": (
                "История ремонтов за 12 месяцев по телефонам: метрики клиентов (частота, вал, «заснул», "
                "долг, техника в работе) и кандидаты в постоянные. Снимок уходит в облако, не в репозиторий."
            ),
            "status": clients_sync_state.get("status") or "idle",
            "message": clients_sync_state.get("message"),
            "started_at": clients_sync_state.get("started_at"),
            "finished_at": clients_sync_state.get("finished_at"),
            "progress": {
                "done": int(clients_sync_state.get("done") or 0),
                "total": int(clients_sync_state.get("total") or 0),
            },
            "actions": [{"id": "clients-sync", "label": "Обновить из CRM", "kind": "primary"}],
        },
        {
            "id": "processes-outsource",
            "block": "Процессы",
            "title": "Аутсорс мастера",
            "description": (
                "Устройства в работе у аутсорсеров, возвраты, вал, выплаты из кассы и статусы "
                "пробников (CRM за 4 месяца). Воронка менеджера — в облаке, видна сразу."
            ),
            "status": outsource_sync_state.get("status") or "idle",
            "message": outsource_sync_state.get("message"),
            "started_at": outsource_sync_state.get("started_at"),
            "finished_at": outsource_sync_state.get("finished_at"),
            "progress": {
                "done": int(outsource_sync_state.get("done") or 0),
                "total": int(outsource_sync_state.get("total") or 0),
            },
            "actions": [
                {"id": "outsource-sync", "label": "Обновить из CRM", "kind": "primary"},
                {"id": "outsource-export", "label": "Экспорт в Pages", "kind": "muted"},
            ],
            "pages": _read_pages_export_meta("docs/outsource/data.json"),
        },
        {
            "id": "processes-buffer-quality",
            "block": "Процессы",
            "title": "Качество обработки буфера",
            "description": (
                "Динамика буфера без мастера и ретроспектива раздачи: "
                "насколько правильно менеджер распределял технику по загрузке мастеров."
            ),
            "status": buffer_quality_sync.get("status") or "idle",
            "message": buffer_quality_sync.get("message"),
            "started_at": buffer_quality_sync.get("started_at"),
            "finished_at": buffer_quality_sync.get("finished_at"),
            "progress": {
                "done": int(buffer_quality_sync.get("done") or 0),
                "total": int(buffer_quality_sync.get("total") or 0),
            },
            "actions": [
                {
                    "id": "buffer-quality-sync",
                    "label": "Пересчитать снимок",
                    "kind": "primary",
                },
                {
                    "id": "buffer-quality-export",
                    "label": "Экспорт в Pages",
                    "kind": "muted",
                },
            ],
            "pages": _read_pages_export_meta("docs/buffer-quality/data.json"),
        },
        await _reviews_update_card(),
        {
            "id": "vitrine-users",
            "block": "Витрина",
            "title": "Пользователи витрины",
            "description": "Логины и доступы для GitHub Pages (docs/auth/users.json).",
            "status": "idle",
            "message": None,
            "started_at": None,
            "finished_at": _read_pages_export_meta("docs/auth/users.json").get("exported_at"),
            "actions": [
                {"id": "users-export", "label": "Экспорт в Pages", "kind": "primary"},
            ],
            "pages": _read_pages_export_meta("docs/auth/users.json"),
        },
    ]
    return modules


def _reviews_card_message(batch: dict[str, Any]) -> str | None:
    """Итог пула: сохранённое описание сборки, иначе — число квитанций в пуле."""
    if not batch.get("day"):
        return None
    if batch.get("message"):
        return str(batch["message"])
    try:
        count = len(json.loads(batch.get("tickets_json") or "[]"))
    except (TypeError, ValueError):
        count = 0
    return f"Пул {batch.get('day')}: {count} кандидатов"


async def _reviews_update_card() -> dict[str, Any]:
    batch = await db.reviews_get_batch() or {}
    return {
        "id": "processes-reviews",
        "block": "Процессы",
        "title": "Сбор отзывов",
        "description": (
            "Пул кандидатов на прозвон для витрины (только «Выдан» без долга). Утренний прогон пересобирает его сам, "
            "когда непрозвоненных меньше окна витрины или пулу 7 дней. Записи прозвона — в «Работа → Отзывы»."
        ),
        "status": "idle",
        "message": _reviews_card_message(batch),
        "started_at": None,
        "finished_at": batch.get("built_at"),
        "actions": [
            {"id": "reviews-batch", "label": "Собрать пул", "kind": "primary"},
            {"id": "reviews-export", "label": "Экспорт в Pages", "kind": "muted"},
            {"id": "reviews-publish", "label": "Опубликовать витрину отзывов", "kind": "muted"},
        ],
        "pages": _read_pages_export_meta("docs/reviews/data.json"),
    }


# ───────────────────────────── пульт системы ─────────────────────────────

_rebuild_proc: subprocess.Popen | None = None
_rebuild_started_at: str | None = None
REBUILD_LOG = settings.data_dir / "rebuild_last.log"


def _rebuild_state() -> dict[str, Any]:
    running = _rebuild_proc is not None and _rebuild_proc.poll() is None
    code = None if (_rebuild_proc is None or running) else _rebuild_proc.returncode
    return {"running": running, "started_at": _rebuild_started_at, "exit_code": code, "log": str(REBUILD_LOG)}


async def _connection_checks() -> list[tuple[str, str, Any]]:
    async def gincore() -> str:
        client = await _gincore_client()
        try:
            await client.ensure_login()
        finally:
            await client.aclose()
        return "вход выполнен"

    async def worker() -> str:
        fb = _feedback_client()
        if not fb.configured:
            raise RuntimeError("не настроено (.env)")
        await fb.get_config()
        return "отвечает"

    async def telegram() -> str:
        token = (settings.telegram_bot_token_2 or settings.telegram_bot_token or "").strip()
        if not token:
            raise RuntimeError("токен бота не задан (.env)")
        import httpx

        async with httpx.AsyncClient(timeout=10) as client:
            r = await client.get(f"https://api.telegram.org/bot{token}/getMe")
        data = r.json() if r.content else {}
        if not data.get("ok"):
            raise RuntimeError(f"Telegram ответил {r.status_code}")
        return f"бот @{(data.get('result') or {}).get('username') or '—'}"

    async def ai() -> str:
        app_cfg = await db.get_setting("app", {}) or {}
        base = (app_cfg.get("llm_base_url") or settings.llm_base_url or "").rstrip("/")
        key = app_cfg.get("llm_api_key") or settings.llm_api_key or ""
        if not base:
            raise RuntimeError("адрес не задан")
        import httpx

        async with httpx.AsyncClient(timeout=8) as client:
            r = await client.get(f"{base}/models", headers={"Authorization": f"Bearer {key}"} if key else {})
        if r.status_code >= 400:
            raise RuntimeError(f"ответил {r.status_code}")
        return "отвечает"

    return [
        ("gincore", "Gincore CRM", gincore),
        ("worker", "Облако (Worker)", worker),
        ("telegram", "Telegram-бот", telegram),
        ("ai", "ИИ", ai),
    ]


def _derived_connections(modules: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Источники, которые проверяются самой работой блоков: Google Таблицы, Binotel, GitHub Pages."""
    by_id = {m.get("id"): m for m in modules}

    def from_block(cid: str, title: str, block_id: str) -> dict[str, Any]:
        m = by_id.get(block_id) or {}
        ok = m.get("state") != "error"
        note = "последнее обновление с ошибкой" if not ok else (
            f"по блоку «{m.get('title')}»" if m.get("updated_at") else "ещё не обновлялось")
        return {"id": cid, "title": title, "ok": ok, "note": note, "at": m.get("updated_at"), "derived": True}

    pages_at = system.latest_export(modules)
    return [
        from_block("sheets", "Google Таблицы", "processes-upsell"),
        from_block("binotel", "Binotel", "monitor"),
        {"id": "pages", "title": "GitHub Pages", "ok": True, "note": "последний экспорт снимков", "at": pages_at,
         "derived": True},
    ]


async def _cash_attention() -> list[dict[str, Any]]:
    if not cash_auto_service:
        return []
    state = await cash_auto_service.get_state()
    out = []
    for j in state.get("journals") or []:
        notes = list(j.get("warnings") or [])
        mismatch = int((j.get("counts") or {}).get("mismatch") or 0)
        if mismatch:
            notes.append(f"сверка «Касса: …» не сошлась: {mismatch}")
        if notes:
            out.append({"title": j.get("title"), "warning": "; ".join(notes)})
    return out


@app.get("/api/system/status")
async def system_status_endpoint(refresh: bool = False) -> dict[str, Any]:
    """Главная админки: сводка блоков, «требует внимания», подключения, последние прогоны."""
    modules = system.annotate_updates(await _updates_modules())
    await system.add_errors(db, system.block_errors(modules))
    conns = await system.run_checks(await _connection_checks(), refresh=refresh)
    connections = conns["items"] + _derived_connections(modules)
    runs = await system.list_runs(db)
    debt_pending = 0
    if vyrobotka_service:
        try:
            debt_pending = int((await vyrobotka_service.list_debt_pending()).get("count") or 0)
        except Exception:  # noqa: BLE001
            debt_pending = 0
    feedback_new = None
    fb = _feedback_client()
    if fb.configured:
        try:
            items = await asyncio.wait_for(fb.list_requests(), 10)
            feedback_new = sum(1 for it in items if it.get("status") == "new")
        except Exception:  # noqa: BLE001
            feedback_new = None
    items = system.attention(
        modules,
        last_run=runs[0] if runs else None,
        connections=connections,
        cash=await _cash_attention(),
        debt_pending=debt_pending,
    )
    return {
        "ok": True,
        "blocks": system.blocks_summary(modules),
        "attention": items,
        "connections": connections,
        "connections_checked_at": conns["checked_at"],
        "runs": runs[:5],
        "pages_exported_at": system.latest_export(modules),
        "debt_pending": debt_pending,
        "feedback_new": feedback_new,
        "rebuild": _rebuild_state(),
    }


@app.get("/api/system/connections")
async def system_connections(refresh: bool = False) -> dict[str, Any]:
    """Проверка подключений (экран «Подключения»); без refresh — результат последних 5 минут."""
    modules = system.annotate_updates(await _updates_modules())
    conns = await system.run_checks(await _connection_checks(), refresh=refresh)
    return {"ok": True, "items": conns["items"] + _derived_connections(modules), "checked_at": conns["checked_at"]}


@app.get("/api/system/journal")
async def system_journal() -> dict[str, Any]:
    """Сбои и журнал: прогоны, ошибки шагов и блоков, текущие блоки в ошибке."""
    modules = system.annotate_updates(await _updates_modules())
    await system.add_errors(db, system.block_errors(modules))
    return {
        "ok": True,
        "runs": await system.list_runs(db),
        "errors": await system.list_errors(db),
        "failing": [m for m in modules if m.get("state") == "error"],
        "rebuild": _rebuild_state(),
    }


@app.post("/api/system/runs")
async def system_add_run(body: dict[str, Any] = Body(...)) -> dict[str, Any]:
    """Итог прогона scripts/rebuild.py (скрипт присылает его сам в конце)."""
    return {"ok": True, "run": await system.add_run(db, body)}


@app.post("/api/system/rebuild")
async def system_rebuild_start() -> dict[str, Any]:
    """Запустить scripts/rebuild.py -y в фоне (тот же полный прогон, что из терминала); вывод — в rebuild_last.log."""
    global _rebuild_proc, _rebuild_started_at
    if _rebuild_state()["running"]:
        return {"ok": True, "started": False, "rebuild": _rebuild_state()}
    REBUILD_LOG.parent.mkdir(parents=True, exist_ok=True)
    log = open(REBUILD_LOG, "w", encoding="utf-8")  # noqa: SIM115 — файл держит дочерний процесс
    _rebuild_proc = subprocess.Popen(
        [sys.executable, str(ROOT / "scripts" / "rebuild.py"), "-y", "--base", f"http://127.0.0.1:{settings.port}"],
        cwd=str(ROOT),
        stdout=log,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        env={**os.environ, "PYTHONUNBUFFERED": "1"},  # вывод в журнал по строке, а не пачками
    )
    log.close()
    _rebuild_started_at = system.now_iso()
    return {"ok": True, "started": True, "rebuild": _rebuild_state()}


@app.get("/api/system/rebuild")
async def system_rebuild_status(tail: int = 40) -> dict[str, Any]:
    lines: list[str] = []
    if REBUILD_LOG.is_file():
        try:
            lines = REBUILD_LOG.read_text(encoding="utf-8", errors="replace").splitlines()[-max(1, min(tail, 400)):]
        except OSError:
            lines = []
    return {"ok": True, "rebuild": _rebuild_state(), "tail": lines}


@app.get("/api/vitrine/access-options")
async def vitrine_access_options() -> dict[str, Any]:
    return {"ok": True, "options": ACCESS_OPTIONS}


@app.get("/api/vitrine/users")
async def vitrine_users_list() -> dict[str, Any]:
    rows = await db.vitrine_list_users()
    return {"ok": True, "users": [public_user_row(r) for r in rows]}


@app.post("/api/vitrine/users/export")
async def vitrine_users_export() -> dict[str, Any]:
    return await _export_vitrine_users_file()


@app.post("/api/vitrine/users")
async def vitrine_users_create(body: VitrineUserCreate) -> dict[str, Any]:
    login = body.login.strip()
    if not login:
        raise HTTPException(400, "Укажите логин")
    existing = await db.vitrine_get_user_by_login(login)
    if existing:
        raise HTTPException(400, f"Логин «{login}» уже занят")
    try:
        salt, pw_hash = hash_password(body.password)
        fb_salt, fb_verifier = feedback_verifier(body.password)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    access = normalize_access(body.access)
    row = await db.vitrine_create_user(
        {
            "login": login,
            "salt": salt,
            "password_hash": pw_hash,
            "fb_salt": fb_salt,
            "fb_verifier": fb_verifier,
            "access_json": json.dumps(access, ensure_ascii=False),
            "enabled": 1 if body.enabled else 0,
        }
    )
    exp = await _export_vitrine_users_file()
    return {"ok": True, "user": public_user_row(row), "export": exp}


@app.put("/api/vitrine/users/{user_id}")
async def vitrine_users_update(user_id: int, body: VitrineUserUpdate) -> dict[str, Any]:
    current = await db.vitrine_get_user(user_id)
    if not current:
        raise HTTPException(404, "Пользователь не найден")
    fields: dict[str, Any] = {}
    if body.login is not None:
        login = body.login.strip()
        if not login:
            raise HTTPException(400, "Укажите логин")
        other = await db.vitrine_get_user_by_login(login)
        if other and int(other["id"]) != int(user_id):
            raise HTTPException(400, f"Логин «{login}» уже занят")
        fields["login"] = login
    if body.password:
        try:
            salt, pw_hash = hash_password(body.password)
            fb_salt, fb_verifier = feedback_verifier(body.password)
        except ValueError as exc:
            raise HTTPException(400, str(exc)) from exc
        fields["salt"] = salt
        fields["password_hash"] = pw_hash
        fields["fb_salt"] = fb_salt
        fields["fb_verifier"] = fb_verifier
    if body.access is not None:
        fields["access_json"] = json.dumps(normalize_access(body.access), ensure_ascii=False)
    if body.enabled is not None:
        fields["enabled"] = 1 if body.enabled else 0
    row = await db.vitrine_update_user(user_id, fields)
    exp = await _export_vitrine_users_file()
    return {"ok": True, "user": public_user_row(row or current), "export": exp}


@app.delete("/api/vitrine/users/{user_id}")
async def vitrine_users_delete(user_id: int) -> dict[str, Any]:
    ok = await db.vitrine_delete_user(user_id)
    if not ok:
        raise HTTPException(404, "Пользователь не найден")
    exp = await _export_vitrine_users_file()
    return {"ok": True, "export": exp}


def create_app() -> FastAPI:
    return app
