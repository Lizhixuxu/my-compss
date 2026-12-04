from datetime import date
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, JsonValue


class Health(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["ok"] = "ok"
    service: Literal["compass-agent"] = "compass-agent"


class DemoOverview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    schema_version: Literal["1"] = "1"
    source: Literal["synthetic-fixture"] = "synthetic-fixture"
    currency: Literal["CNY"] = "CNY"
    start_date: date
    end_date: date
    revenue_minor: int = Field(ge=0)
    orders: int = Field(ge=0)
    days: int = Field(ge=1)


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Invocation(Strict):
    modelId: str = Field(min_length=1, max_length=128)
    title: str = Field(min_length=1, max_length=256)
    input: str = Field(min_length=1, max_length=32768)


class InvocationResult(Strict):
    requestId: UUID
    modelId: str
    text: str


class Scope(Strict):
    tenantId: UUID
    applicationId: UUID


class ReadTarget(Scope):
    action: Literal["usage.read"]
    recordId: UUID


class ExportTarget(Scope):
    action: Literal["usage.export"]


class UsageQuery(Strict):
    target: ReadTarget | ExportTarget
    proof: str = Field(min_length=1, max_length=2048)


class UsageRow(Scope):
    id: UUID
    modelId: str
    title: str
    rawUsage: dict[str, JsonValue] | None
