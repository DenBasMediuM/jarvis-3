from __future__ import annotations

from pathlib import Path

from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict


ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = ROOT / "data"
WEB_DIR = ROOT / "web"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_prefix="JARVIS_", extra="ignore")

    host: str = "127.0.0.1"
    port: int = 8787
    data_dir: Path = DATA_DIR
    db_path: Path | None = None
    secret_key_path: Path | None = None

    # Default OpenAI-compatible endpoint (Ollama). Override in UI/settings.
    llm_base_url: str = "http://127.0.0.1:11434/v1"
    llm_api_key: str = "ollama"
    llm_model: str = "llama3.2"

    default_gincore_base_url: str = "https://itserviceoutsourcing.gincore.net"

    # Telegram: токен бота от @BotFather и id чата (куда слать анализ).
    # Файл .env в корне проекта:
    #   JARVIS_TELEGRAM_BOT_TOKEN=123456:ABC...
    #   JARVIS_TELEGRAM_CHAT_ID=-1001234567890
    telegram_bot_token: str = ""
    telegram_chat_id: str = ""
    # бот рабочих чатов (монитор СЦ, зарплаты мастеров) — JARVIS_TELEGRAM_BOT_TOKEN_2
    telegram_bot_token_2: str = ""

    # Cloudflare Worker inbox решений дебиторки (витрина → KV → Jarvis)
    debt_inbox_url: str = ""
    debt_inbox_write_key: str = ""
    debt_inbox_read_key: str = ""

    # Cloudflare Worker inbox сбора отзывов
    reviews_inbox_url: str = ""
    reviews_inbox_write_key: str = ""
    reviews_inbox_read_key: str = ""

    # Cloudflare Worker модуля «Улучшения» (заявки пользователей витрины + ИИ)
    feedback_url: str = ""
    feedback_admin_key: str = ""

    # Binotel (звонки для «Монитора СЦ»): ключ и секрет REST API из письма поддержки Binotel.
    # В .env — BINOTEL_API_KEY / BINOTEL_API_SECRET (или с префиксом JARVIS_).
    binotel_api_key: str = Field("", validation_alias=AliasChoices("JARVIS_BINOTEL_API_KEY", "BINOTEL_API_KEY"))
    binotel_api_secret: str = Field("", validation_alias=AliasChoices("JARVIS_BINOTEL_API_SECRET", "BINOTEL_API_SECRET"))

    def resolved_db_path(self) -> Path:
        return self.db_path or (self.data_dir / "jarvis.db")

    def resolved_secret_key_path(self) -> Path:
        return self.secret_key_path or (self.data_dir / "secret.key")


settings = Settings()
