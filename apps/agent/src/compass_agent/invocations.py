"""Agent-owned execution, bounded by current Web authorization."""

import asyncio
import logging
import secrets
import ssl
from typing import Annotated, Any
from urllib.parse import urlsplit
from uuid import UUID, uuid4

import httpx
import psycopg
from fastapi import APIRouter, Header, HTTPException
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from compass_agent.schemas import Invocation, InvocationResult, UsageQuery, UsageRow
from compass_agent.settings import get_settings

router = APIRouter()
Auth = Annotated[str | None, Header()]
INVOCATION_TIMEOUT = 35


async def reconcile_expired():
    """Only retire durable intents older than the maximum request lifetime."""
    async with asyncio.timeout(4), await connection() as db:
        await db.execute(
            """WITH expired AS (
                SELECT id FROM usage_record WHERE outcome='running'
                  AND created_at < statement_timestamp() - %s * interval '1 second'
                ORDER BY created_at, id LIMIT 128 FOR UPDATE SKIP LOCKED
            ) UPDATE usage_record u SET outcome='unknown'
              FROM expired WHERE u.id=expired.id AND u.outcome='running'""",
            (INVOCATION_TIMEOUT + 1,),
        )


async def reconcile_loop():
    while True:
        try:
            await reconcile_expired()
        except (OSError, TimeoutError, psycopg.Error):
            logging.getLogger(__name__).warning("Invocation reconciliation unavailable")
        await asyncio.sleep(5)


def deny(status: int = 503) -> HTTPException:
    return HTTPException(status, "Request unavailable", headers={"Cache-Control": "no-store"})


def endpoint(url: str) -> str:
    value = urlsplit(url)
    if (
        value.scheme != "https"
        or not value.hostname
        or value.username
        or value.password
        or value.fragment
        or value.query
    ):
        raise deny()
    return url


def tokens() -> tuple[str, str]:
    settings = get_settings()
    incoming, outgoing = settings.compass_web_to_agent_token, settings.compass_agent_to_web_token
    if min(len(incoming), len(outgoing)) < 32 or incoming == outgoing:
        raise deny()
    return incoming, outgoing


async def authorize(operation: str, body: dict[str, Any]) -> dict:
    _, token = tokens()
    url = endpoint(get_settings().compass_web_auth_url).rstrip("/") + "/internal/v1/" + operation
    try:
        async with (
            asyncio.timeout(2),
            httpx.AsyncClient(trust_env=False, verify=ssl.create_default_context()) as client,
        ):
            response = await client.post(
                url, json=body, headers={"Authorization": "Bearer " + token}
            )
            if response.status_code in (401, 403, 404):
                raise deny(403)
            response.raise_for_status()
            result = response.json()
            if not isinstance(result, dict):
                raise deny()
            return result
    except (ValueError, TimeoutError, httpx.HTTPError):
        raise deny() from None


async def connection():
    dsn = get_settings().database_url.replace("postgresql+psycopg://", "postgresql://", 1)
    return await psycopg.AsyncConnection[dict[str, Any]].connect(
        dsn, connect_timeout=3, row_factory=dict_row
    )


async def finish(request_id: UUID, status: str, usage: dict | None = None):
    async with await connection() as db:
        result = await db.execute(
            "UPDATE usage_record SET outcome=%s,raw_usage=%s "
            "WHERE request_id=%s AND outcome='running'",
            (status, Jsonb(usage) if usage is not None else None, request_id),
        )
        if result.rowcount != 1:
            raise deny()


async def execute(body: Invocation, credential: str, request_id: UUID) -> InvocationResult:
    grant = await authorize(
        "application-authorizations", {"credential": credential, "modelId": body.modelId}
    )
    if grant.get("modelId") != body.modelId:
        raise deny()
    tenant, app = UUID(grant["tenantId"]), UUID(grant["applicationId"])
    settings = get_settings()
    if (
        body.modelId != settings.compass_model_id
        or not settings.compass_upstream_model
        or not settings.compass_model_api_key
    ):
        raise deny()
    url = endpoint(settings.compass_model_endpoint)
    async with await connection() as db:
        await db.execute(
            """
            INSERT INTO usage_record(id,request_id,tenant_id,application_id,model_id,title,outcome)
            VALUES (%s,%s,%s,%s,%s,%s,'running')""",
            (request_id, request_id, tenant, app, body.modelId, body.title),
        )
    status = "unknown"
    try:
        async with (
            asyncio.timeout(30),
            httpx.AsyncClient(timeout=httpx.Timeout(30, connect=3), trust_env=False) as client,
        ):
            response = await client.post(
                url,
                headers={"Authorization": "Bearer " + settings.compass_model_api_key},
                json={
                    "model": settings.compass_upstream_model,
                    "messages": [{"role": "user", "content": body.input}],
                    "stream": False,
                },
            )
            if response.is_error:
                status = "failed"
            response.raise_for_status()
            value = response.json()
            if "error" in value:
                status = "failed"
                raise ValueError()
            reply = value["choices"][0]["message"]["content"]
            usage = value.get("usage")
            if (
                not isinstance(reply, str)
                or not reply.strip()
                or (usage is not None and not isinstance(usage, dict))
            ):
                raise ValueError()
    except (TimeoutError, httpx.HTTPError, ValueError, KeyError, TypeError, IndexError):
        await finish(request_id, status)
        raise deny() from None
    await finish(request_id, "success", usage)
    return InvocationResult(requestId=request_id, modelId=body.modelId, text=reply)


@router.post("/v1/invocations", operation_id="invoke_application")
async def invoke(body: Invocation, authorization: Auth = None) -> InvocationResult:
    if not authorization or not authorization.startswith("Bearer ") or len(authorization) > 519:
        raise deny(401)
    request_id = uuid4()
    try:
        async with asyncio.timeout(INVOCATION_TIMEOUT):
            return await execute(body, authorization[7:], request_id)
    except (TimeoutError, psycopg.Error, ValueError, KeyError, TypeError):
        raise deny() from None


@router.post("/internal/v1/usage", operation_id="query_usage")
async def query_usage(body: UsageQuery, authorization: Auth = None) -> list[UsageRow]:
    incoming, outgoing = tokens()
    accepted = [incoming]
    previous = get_settings().compass_web_to_agent_token_previous
    if previous:
        if len(previous) < 32 or previous == outgoing:
            raise deny()
        accepted.append(previous)
    if not any(
        secrets.compare_digest((authorization or "").encode(), ("Bearer " + t).encode())
        for t in accepted
    ):
        raise deny(403)
    target = body.target.model_dump(mode="json")
    grant = await authorize("usage-authorizations", {"proof": body.proof, "target": target})
    if grant != target:
        raise deny(403)
    sql = (
        'SELECT id,tenant_id AS "tenantId",application_id AS "applicationId",'
        'model_id AS "modelId",title,raw_usage AS "rawUsage" FROM usage_record '
        "WHERE tenant_id=%s AND application_id=%s"
    )
    args = [grant["tenantId"], grant["applicationId"]]
    if grant["action"] == "usage.read":
        sql += " AND id=%s"
        args.append(grant["recordId"])
    try:
        async with await connection() as db:
            result = await db.execute(sql + " ORDER BY id", args)
            rows = await result.fetchall()
            if grant["action"] == "usage.read" and not rows:
                raise deny(404)
            return [UsageRow.model_validate(row) for row in rows]
    except psycopg.Error:
        raise deny() from None
