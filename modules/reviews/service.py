"""Сервис сбора отзывов: батч кандидатов, ingest CF, экспорт витрины."""

from __future__ import annotations

import json
import logging
import re
from datetime import date, datetime, timedelta, timezone
from typing import Any, Awaitable, Callable

from core.config import settings as app_settings
from core.snapshot_cloud import upload_snapshot
from modules.reviews.branches import (
    CALL_OUTCOMES,
    DEFAULT_CALL_SCRIPT,
    branch_by_id,
    branches_public,
    guess_branch_id,
    outcome_label,
)
from modules.reviews.export import build_reviews_pages_payload, write_reviews_pages
from modules.reviews.inbox import (
    ReviewsInboxClient,
    normalize_phone,
    validate_call_payload,
    validate_google_stats_payload,
)

log = logging.getLogger(__name__)

GincoreFactory = Callable[[], Awaitable[Any]]

MAX_REPAIR_DAYS = 10
# Прозваниваем только успешно закрытые: статус «Выдан» (не «Выдан без ремонта» и т.п.),
# без долга, все филиалы кроме Сахарова.
POOL_STATUS_ID = "40"  # «Выдан»
EXCLUDED_BRANCH_MARKERS = ("сахаров",)


def _excluded_branch(text: str | None) -> bool:
    t = (text or "").casefold()
    return any(m in t for m in EXCLUDED_BRANCH_MARKERS)
LOOKBACK_DAYS = 21
# Пул кандидатов в снимке; витрина сама держит «окно» из QUEUE_SIZE и доливает при обработке.
POOL_SIZE = 50
QUEUE_SIZE = 10
POOL_MAX_AGE_DAYS = 7  # утренний скрипт пересобирает пул не реже раза в неделю


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _today() -> str:
    return date.today().isoformat()


_ISSUED_RE = re.compile(r"статус на выдан(?!\s+без)", re.I)


def _feed_day(raw: str | None, *, today: date | None = None) -> date | None:
    """Дата из живой ленты CRM: «16 Ноя.», «0:55» (сегодня), ISO/«dd.mm.yyyy»."""
    from modules.gincore.client import parse_gincore_date

    today = today or date.today()
    s = str(raw or "").strip()
    if not s:
        return None
    d = _parse_day(s)
    if d:
        return d
    if re.fullmatch(r"\d{1,2}:\d{2}", s):
        return today
    d = parse_gincore_date(s, default_year=today.year)
    if d and d > today:  # «28 Дек.» в январе — это прошлый год
        try:
            d = d.replace(year=d.year - 1)
        except ValueError:
            return None
    return d


def _parse_day(raw: str | None) -> date | None:
    if not raw:
        return None
    m = re.search(r"(\d{4})-(\d{2})-(\d{2})", str(raw))
    if m:
        try:
            return date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            return None
    m = re.search(r"(\d{2})[./](\d{2})[./](\d{4})", str(raw))
    if m:
        try:
            return date(int(m.group(3)), int(m.group(2)), int(m.group(1)))
        except ValueError:
            return None
    return None


class ReviewsService:
    def __init__(
        self,
        db: Any,
        gincore_client_factory: GincoreFactory | None = None,
        feedback_client_factory: Callable[[], Any] | None = None,
    ) -> None:
        self.db = db
        self._gincore_factory = gincore_client_factory
        # облако витрины: снимок с телефонами клиентов выдаётся только по входу (core/snapshot_cloud.py)
        self._feedback_factory = feedback_client_factory

    def inbox_client(self) -> ReviewsInboxClient:
        return ReviewsInboxClient(
            app_settings.reviews_inbox_url or "",
            write_key=app_settings.reviews_inbox_write_key or "",
            read_key=app_settings.reviews_inbox_read_key or "",
        )

    async def get_stats(self) -> dict[str, Any]:
        calls = await self.db.reviews_list_calls(limit=1000)
        by_outcome: dict[str, int] = {k: 0 for k in CALL_OUTCOMES}
        by_manager: dict[str, dict[str, Any]] = {}
        for c in calls:
            oc = str(c.get("outcome") or "")
            if oc in by_outcome:
                by_outcome[oc] += 1
            mgr = str(c.get("manager") or "—")
            bucket = by_manager.setdefault(
                mgr,
                {"manager": mgr, "total": 0, "will_review": 0, "no_answer": 0, "wont_review": 0, "unhappy": 0},
            )
            bucket["total"] += 1
            if oc in bucket:
                bucket[oc] += 1
        for b in by_manager.values():
            t = b["total"] or 1
            b["will_review_rate"] = round(b["will_review"] / t, 3)
        batch = await self.db.reviews_get_batch()
        batch_out = None
        if batch:
            try:
                tickets = json.loads(batch.get("tickets_json") or "[]")
            except json.JSONDecodeError:
                tickets = []
            batch_out = {
                "day": batch.get("day"),
                "built_at": batch.get("built_at"),
                "message": batch.get("message"),
                "count": len(tickets) if isinstance(tickets, list) else 0,
                "left": await self.pool_left(batch),
            }
        google = await self.db.reviews_list_google_stats(limit=1000)
        latest = await self.db.reviews_latest_google_stats()
        will = by_outcome.get("will_review") or 0
        total = len(calls) or 0
        managers = sorted(
            by_manager.values(),
            key=lambda x: (-x["will_review"], -x["total"], x["manager"]),
        )
        return {
            "ok": True,
            "outcomes": CALL_OUTCOMES,
            "outcome_counts": by_outcome,
            "will_review_rate": round(will / total, 3) if total else 0,
            "managers": managers,
            "calls_total": total,
            "calls": calls[:500],
            "batch": batch_out,
            "google_stats": google,
            "google_latest": latest,
            "google_series": self._google_series(google),
            "calls_series": self._calls_series(calls),
            "branches": branches_public(),
            "inbox_configured": self.inbox_client().configured,
            "queue_size": QUEUE_SIZE,
            "pool_size": POOL_SIZE,
        }

    @staticmethod
    def _google_series(rows: list[dict[str, Any]]) -> dict[str, Any]:
        """Одна точка на день на филиал (в БД UNIQUE day+branch — уже последний снимок дня)."""
        by_branch: dict[str, list[dict[str, Any]]] = {}
        days: set[str] = set()
        for r in rows:
            bid = str(r.get("branch_id") or "")
            day = str(r.get("day") or "")[:10]
            if not bid or len(day) < 8:
                continue
            days.add(day)
            by_branch.setdefault(bid, []).append(
                {
                    "day": day,
                    "rating": float(r.get("rating") or 0),
                    "review_count": int(r.get("review_count") or 0),
                    "noted_at": r.get("noted_at"),
                }
            )
        for bid, series in by_branch.items():
            best: dict[str, dict[str, Any]] = {}
            for p in series:
                prev = best.get(p["day"])
                if not prev or str(p.get("noted_at") or "") >= str(prev.get("noted_at") or ""):
                    best[p["day"]] = p
            by_branch[bid] = [best[d] for d in sorted(best.keys())]
        return {
            "days": sorted(days),
            "by_branch": by_branch,
        }

    @staticmethod
    def _calls_series(calls: list[dict[str, Any]]) -> dict[str, Any]:
        """Сколько квитанций обработано по дням и менеджерам."""
        by_manager: dict[str, dict[str, int]] = {}
        totals: dict[str, int] = {}
        days: set[str] = set()
        for c in calls:
            day = str(c.get("called_at") or "")[:10]
            if len(day) < 8:
                continue
            mgr = str(c.get("manager") or "—").strip() or "—"
            days.add(day)
            totals[day] = totals.get(day, 0) + 1
            bucket = by_manager.setdefault(mgr, {})
            bucket[day] = bucket.get(day, 0) + 1
        day_list = sorted(days)
        return {
            "days": day_list,
            "total": [{"day": d, "count": totals.get(d, 0)} for d in day_list],
            "by_manager": {
                mgr: [{"day": d, "count": int(days_map.get(d, 0))} for d in day_list]
                for mgr, days_map in sorted(by_manager.items(), key=lambda x: x[0].casefold())
            },
        }

    async def delete_call(self, call_id: int) -> dict[str, Any]:
        row = await self.db.reviews_get_call(call_id)
        if not row:
            raise ValueError("not_found")
        ok = await self.db.reviews_delete_call(call_id)
        if not ok:
            raise ValueError("not_found")
        return {"ok": True, "deleted_id": int(call_id), "ticket": row.get("ticket")}

    async def ingest_inbox(self) -> dict[str, Any]:
        client = self.inbox_client()
        if not client.configured:
            return {"ok": True, "skipped": True, "applied": 0}
        items = await client.fetch_inbox()
        applied = 0
        errors: list[str] = []
        ack_ids: list[str] = []
        for item in items:
            if not isinstance(item, dict):
                continue
            iid = str(item.get("id") or "")
            kind = str(item.get("type") or item.get("kind") or "call")
            try:
                if kind in {"google_stats", "google"}:
                    payload = validate_google_stats_payload(item)
                    noted_at = str(item.get("at") or _now())
                    rows = [
                        {
                            "day": payload["day"],
                            "branch_id": b["id"],
                            "rating": b["rating"],
                            "review_count": b["review_count"],
                            "noted_by": payload.get("manager"),
                            "noted_at": noted_at,
                        }
                        for b in payload["branches"]
                    ]
                    await self.db.reviews_upsert_google_stats(rows)
                else:
                    payload = validate_call_payload(item)
                    phone_norm = payload.get("phone") or normalize_phone(payload.get("phone"))
                    await self.db.reviews_insert_call(
                        {
                            **payload,
                            "phone_norm": phone_norm,
                            "called_at": str(item.get("at") or _now()),
                            "source": "cf",
                        }
                    )
                applied += 1
                if iid:
                    ack_ids.append(iid)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{iid or kind}: {exc}")
                if iid and ("bad_" in str(exc) or "need_" in str(exc)):
                    ack_ids.append(iid)
        if ack_ids:
            await client.ack(ack_ids)
        if applied:
            await self._safe_export()
        return {
            "ok": True,
            "fetched": len(items),
            "applied": applied,
            "acked": len(ack_ids),
            "errors": errors[:20],
        }

    async def pool_left(self, batch: dict[str, Any] | None = None) -> int:
        """Сколько кандидатов пула ещё не прозвонено (нет звонка ни по квитанции, ни по телефону)."""
        batch = batch if batch is not None else await self.db.reviews_get_batch()
        if not batch:
            return 0
        try:
            cards = json.loads(batch.get("cards_json") or "[]")
        except json.JSONDecodeError:
            return 0
        tickets = await self.db.reviews_called_tickets()
        phones = await self.db.reviews_called_phones()
        return sum(
            1 for c in cards if isinstance(c, dict)
            and str(c.get("ticket") or "") not in tickets
            and not (c.get("phone_norm") and c["phone_norm"] in phones)
        )

    async def auto_pool(self) -> dict[str, Any]:
        """Утренний скрипт: свежие звонки с витрины, затем пересборка пула, если он почти выработан или старый.

        Пересборка — если непрозвоненных меньше окна витрины (QUEUE_SIZE) или пулу POOL_MAX_AGE_DAYS и больше.
        Непрозвоненные кандидаты прошлого пула build_batch переносит в новый — ничего не теряется.
        """
        try:
            ingest = await self.ingest_inbox()
        except Exception as exc:  # noqa: BLE001
            ingest = {"error": str(exc)}
        batch = await self.db.reviews_get_batch()
        left = await self.pool_left(batch)
        day = (batch or {}).get("day")
        age = (date.today() - date.fromisoformat(day)).days if day else None
        calls = f"звонков с витрины {ingest.get('applied', 0)}" if "error" not in ingest else f"звонки с витрины не получены: {ingest['error']}"
        if batch and left >= QUEUE_SIZE and age is not None and age < POOL_MAX_AGE_DAYS:
            return {"ok": True, "rebuilt": False, "left": left, "message": f"{calls}; пул от {day}: осталось {left} непрозвоненных — пересборка не нужна"}
        why = "пула нет" if not batch else (f"осталось {left} непрозвоненных" if left < QUEUE_SIZE else f"пулу {age} дн.")
        res = await self.build_batch(force=True)
        count = int(res.get("count") or 0)
        msg = f"{calls}; {why} → пул пересобран: {count} кандидатов"
        if count < QUEUE_SIZE:
            msg += f" — мало кандидатов (меньше окна витрины {QUEUE_SIZE})"
        return {"ok": True, "rebuilt": True, "left_before": left, "count": count, "message": msg}

    async def build_batch(self, *, force: bool = False) -> dict[str, Any]:
        today = _today()
        existing = await self.db.reviews_get_batch()
        if existing and not force and existing.get("day") == today:
            try:
                cards = json.loads(existing.get("cards_json") or "[]")
            except json.JSONDecodeError:
                cards = []
            if isinstance(cards, list) and cards:
                return {
                    "ok": True,
                    "skipped": True,
                    "day": today,
                    "count": len(cards),
                    "message": existing.get("message"),
                }

        if not self._gincore_factory:
            raise RuntimeError("Gincore не настроен")
        client = await self._gincore_factory()
        date_to = date.today()
        date_from = date_to - timedelta(days=LOOKBACK_DAYS)
        result = await client.repair_orders(
            date_from=date_from.isoformat(),
            date_to=date_to.isoformat(),
            filters={"date_type": "issued", "status": POOL_STATUS_ID},
            group_by="list",
            max_sample=400,
        )
        orders = list(result.get("orders") or result.get("sample") or [])
        if not orders and isinstance(result.get("groups"), list):
            for g in result["groups"]:
                if isinstance(g, dict):
                    orders.extend(g.get("orders") or [])

        called_phones = await self.db.reviews_called_phones()
        called_tickets = await self.db.reviews_called_tickets()
        candidates: list[dict[str, Any]] = []
        seen_phones: set[str] = set()

        skipped = {"status": 0, "branch": 0, "debt": 0, "long": 0, "called": 0}
        for o in orders:
            ticket = str(o.get("id") or o.get("ticket") or "").strip()
            if not ticket.isdigit():
                continue
            if ticket in called_tickets:
                skipped["called"] += 1
                continue
            status = str(o.get("status") or "").strip()
            if status and status.casefold() != "выдан":
                skipped["status"] += 1
                continue
            if _excluded_branch(str(o.get("location") or "")):
                skipped["branch"] += 1
                continue
            # accepted_at в списке CRM — это имя приёмщика, не дата; срок ремонта считаем после enrich
            phone_raw = str(o.get("phone") or o.get("client_phone") or "")
            phone_norm = normalize_phone(phone_raw) if phone_raw else ""
            if phone_norm and phone_norm in called_phones:
                skipped["called"] += 1
                continue
            if phone_norm and phone_norm in seen_phones:
                continue
            if phone_norm:
                seen_phones.add(phone_norm)
            branch_id = guess_branch_id(str(o.get("location") or ""))
            candidates.append(
                {
                    "ticket": ticket,
                    "client_name": str(o.get("client") or "")[:120] or None,
                    "device": str(o.get("device") or "")[:120] or None,
                    "status": str(o.get("status") or "")[:80] or None,
                    "location": str(o.get("location") or "")[:80] or None,
                    "branch_id": branch_id,
                    "phone": phone_raw or None,
                    "phone_norm": phone_norm or None,
                }
            )
            if len(candidates) >= POOL_SIZE * 2:
                break

        # Обогатить пул (телефон, лента, срок ремонта ≤ MAX_REPAIR_DAYS).
        # Уже прозвоненные ticket/phone из reviews_calls не попадают в пул.
        cards: list[dict[str, Any]] = []
        for cand in candidates:
            if len(cards) >= POOL_SIZE:
                break
            try:
                card = await self._enrich_card(client, cand)
            except Exception as exc:  # noqa: BLE001
                log.warning("reviews enrich %s: %s", cand.get("ticket"), exc)
                continue
            if card is None:
                skipped["long"] += 1
                continue
            if card.get("excluded_branch"):
                skipped["branch"] += 1
                continue
            if float(card.get("crm_debt") or 0) > 0.5:
                skipped["debt"] += 1  # не оплачен полностью — это дебиторка, а не «успешно закрыт»
                continue
            pn = card.get("phone_norm") or normalize_phone(card.get("phone"))
            if pn and pn in called_phones:
                skipped["called"] += 1
                continue
            if pn and any(c.get("phone_norm") == pn for c in cards):
                continue
            if not pn and not card.get("phone"):
                continue
            if pn:
                card["phone_norm"] = pn
            cards.append(card)

        # Не потерять необработанные (в т.ч. отложенные) квитанции прошлого пула:
        # результаты звонков уже в reviews_calls, всё остальное переносим в конец нового пула.
        carried = 0
        try:
            prev_cards = json.loads((existing or {}).get("cards_json") or "[]")
        except json.JSONDecodeError:
            prev_cards = []
        have = {str(c.get("ticket")) for c in cards}
        for pc in prev_cards if isinstance(prev_cards, list) else []:
            t = str(pc.get("ticket") or "")
            pn = pc.get("phone_norm") or normalize_phone(pc.get("phone"))
            if not t or t in have or t in called_tickets or (pn and pn in called_phones):
                continue
            if _excluded_branch(pc.get("location")) or pc.get("excluded_branch"):
                continue
            if float(pc.get("crm_debt") or 0) > 0.5:
                continue
            if "accepted_where" not in pc:
                # карточка из старого пула — филиал там угадан по складу; уточняем по карточке CRM
                try:
                    fresh = await self._enrich_card(client, {k: pc.get(k) for k in (
                        "ticket", "client_name", "device", "status", "location", "phone", "phone_norm")})
                except Exception as exc:  # noqa: BLE001
                    log.warning("reviews re-enrich %s: %s", t, exc)
                    fresh = None
                if fresh is not None:
                    if fresh.get("excluded_branch"):
                        skipped["branch"] += 1
                        continue
                    pc = {**pc, **{k: fresh.get(k) for k in (
                        "accepted_where", "branch_id", "branch_name", "review_url", "excluded_branch")}}
            cards.append(pc)
            have.add(t)
            carried += 1

        tickets = [str(c["ticket"]) for c in cards]
        msg = (
            f"Пул {today}: {len(cards)} кандидатов "
            f"(витрина держит {QUEUE_SIZE} в очереди; окно {LOOKBACK_DAYS}д, ремонт ≤{MAX_REPAIR_DAYS}д; "
            f"только «Выдан» без долга, без Сахарова; отсеяно: уже звонили {skipped['called']}, Сахарова {skipped['branch']}, "
            f"с долгом {skipped['debt']}, другой статус {skipped['status']}, долгий ремонт {skipped['long']}; "
            f"перенесено из прошлого пула {carried})"
        )
        await self.db.reviews_set_batch(day=today, tickets=tickets, cards=cards, message=msg)
        await self._safe_export()
        return {
            "ok": True,
            "day": today,
            "count": len(cards),
            "queue_size": QUEUE_SIZE,
            "message": msg,
            "tickets": tickets,
        }

    async def _enrich_card(self, client: Any, cand: dict[str, Any]) -> dict[str, Any] | None:
        from modules.gincore.quality import parse_order_page_meta

        ticket = str(cand["ticket"])
        html = await client.fetch_order_html(ticket)
        feed: list[dict[str, Any]] = []
        try:
            feed = client.parse_order_live_feed(html) or []
        except Exception:  # noqa: BLE001
            feed = []
        pay: dict[str, Any] = {}
        try:
            pay = client.parse_order_payment(html) or {}
        except Exception:  # noqa: BLE001
            pay = {}
        meta = parse_order_page_meta(html)
        accepted = _parse_day(meta.get("accepted_at"))
        issued = None
        # Лента — от новых к старым: первое «Изменил статус на Выдан» = дата выдачи
        for ev in feed if isinstance(feed, list) else []:
            blob = f"{ev.get('text') or ''} {ev.get('status') or ''}"
            if _ISSUED_RE.search(blob):
                issued = _feed_day(ev.get("date"))
                if issued:
                    break
        if not issued:
            issued = date.today()
        repair_days = None
        if accepted:
            repair_days = (issued - accepted).days
            if repair_days < 0:
                repair_days = None
            elif repair_days > MAX_REPAIR_DAYS:
                return None
        phone = cand.get("phone")
        client_name = cand.get("client_name")
        if not phone:
            m = re.search(r"(?:\+?38)?0\d{9}", html)
            if m:
                phone = m.group(0)
        if not client_name:
            m = re.search(
                r"(?:Клиент|Заказчик)\s*[:：]\s*([^\n<]{2,80})",
                html,
                re.I,
            )
            if m:
                client_name = m.group(1).strip()[:120]
        base = getattr(client, "base_url", "") or app_settings.default_gincore_base_url
        crm_url = f"{base.rstrip('/')}/orders#edit_order_form?id={ticket}&kind=repair"
        # Колонка «location» в списке — склад после выдачи (у всех «Каретный Клиент»),
        # реальный филиал приёма — в карточке: «Был принят: 6 Окт. Левитан Центральный».
        m_acc = re.search(r"Был принят:(.{0,400})", html, re.S)
        acc_text = ""
        if m_acc:
            acc_text = re.sub(r"<[^>]+>", " ", m_acc.group(1)).replace("&nbsp;", " ")
            acc_text = re.sub(r"\s+", " ", acc_text).strip()[:120]
        excluded = _excluded_branch(acc_text)
        branch_id = guess_branch_id(acc_text) if acc_text else None
        if not branch_id:
            branch_id = cand.get("branch_id") or guess_branch_id(cand.get("location"))
        return {
            "excluded_branch": excluded,
            **cand,
            "accepted_where": acc_text or None,
            "phone": phone,
            "phone_norm": normalize_phone(phone),
            "client_name": client_name,
            "accepted_at": accepted.isoformat() if accepted else None,
            "issued_at": issued.isoformat() if issued else None,
            "repair_days": repair_days,
            "live_feed": feed[:40] if isinstance(feed, list) else [],
            "crm_total": pay.get("repair_cost") or pay.get("total_with_discount"),
            "crm_paid": pay.get("paid"),
            "crm_debt": pay.get("due"),
            "crm_url": crm_url,
            "branch_id": branch_id,
            "branch_name": (branch_by_id(branch_id) or {}).get("name") if branch_id else None,
            "review_url": (branch_by_id(branch_id) or {}).get("review_url") if branch_id else None,
        }

    async def get_card(self, ticket: str) -> dict[str, Any]:
        batch = await self.db.reviews_get_batch()
        if batch:
            try:
                cards = json.loads(batch.get("cards_json") or "[]")
            except json.JSONDecodeError:
                cards = []
            for c in cards if isinstance(cards, list) else []:
                if str(c.get("ticket")) == str(ticket):
                    return {"ok": True, "card": c}
        if not self._gincore_factory:
            raise ValueError("Нет карточки и Gincore недоступен")
        client = await self._gincore_factory()
        card = await self._enrich_card(client, {"ticket": str(ticket)})
        return {"ok": True, "card": card}

    async def export_pages_snapshot(self, path: str | None = None) -> dict[str, Any]:
        batch_row = await self.db.reviews_get_batch()
        day = None
        tickets: list[str] = []
        cards: list[dict[str, Any]] = []
        if batch_row:
            day = batch_row.get("day")
            try:
                tickets = json.loads(batch_row.get("tickets_json") or "[]")
                cards = json.loads(batch_row.get("cards_json") or "[]")
            except json.JSONDecodeError:
                tickets, cards = [], []
        inbox = self.inbox_client()
        stats = await self.get_stats()
        payload = build_reviews_pages_payload(
            batch={"day": day, "tickets": tickets, "built_at": (batch_row or {}).get("built_at")},
            cards=cards if isinstance(cards, list) else [],
            inbox={
                "url": inbox.base_url or None,
                "write_key": app_settings.reviews_inbox_write_key or None,
            },
            google_latest=stats.get("google_latest") or [],
            google_series=stats.get("google_series"),
            calls_series=stats.get("calls_series"),
            outcome_counts=stats.get("outcome_counts"),
            managers=stats.get("managers"),
            calls_total=int(stats.get("calls_total") or 0),
            will_review_rate=float(stats.get("will_review_rate") or 0),
            queue_size=QUEUE_SIZE,
        )
        # call_script уже в builder
        out = write_reviews_pages(payload, path=path)  # type: ignore[arg-type]
        # свой путь (тесты, ручная выгрузка) — только файл; обычная выгрузка — ещё и в облако
        cloud = await upload_snapshot(self._feedback_factory, "reviews", out) if path is None else None
        return {
            "ok": True,
            "path": str(out),
            "batch": len(cards) if isinstance(cards, list) else 0,
            "exported_at": payload["exported_at"],
            "cloud": cloud,
        }

    async def publish_pages_snapshot(self) -> dict[str, Any]:
        import asyncio

        from core.pages_publish import publish_docs_files

        exported = await self.export_pages_snapshot()
        published = await asyncio.to_thread(
            publish_docs_files,
            [
                "docs/reviews/data.json",
                "docs/reviews/index.html",
                "docs/reviews/app.js",
                "docs/reviews/styles.css",
            ],
            message="chore(reviews): обновить снимок витрины сбора отзывов",
        )
        return {"ok": True, "export": exported, "publish": published}

    async def _safe_export(self) -> None:
        try:
            await self.export_pages_snapshot()
        except Exception:  # noqa: BLE001
            log.exception("reviews export failed")
