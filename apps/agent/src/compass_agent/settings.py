from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(extra="ignore")
    database_url: str = "postgresql+psycopg://compass:compass_local_only@127.0.0.1:55432/compass"
    compass_demo_enabled: bool = False
    compass_web_auth_url: str = ""
    compass_web_to_agent_token: str = ""
    compass_web_to_agent_token_previous: str = ""
    compass_agent_to_web_token: str = ""
    compass_model_id: str = ""
    compass_upstream_model: str = ""
    compass_model_endpoint: str = ""
    compass_model_api_key: str = ""


@lru_cache
def get_settings() -> Settings:
    return Settings()
