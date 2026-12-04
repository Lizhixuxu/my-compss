"""Opt-in live model + PG17 acceptance. Run against disposable local test services only."""

import asyncio
import hashlib
import os
import secrets
import time
from urllib.parse import urlsplit
from uuid import uuid4

import httpx
import psycopg


async def verify():
    dsn = os.environ["AGENT_TEST_DATABASE_URL"]
    web = os.environ["WEB_TEST_MIGRATION_DATABASE_URL"]
    agent = os.environ["DEADLINE_TEST_AGENT_URL"]
    for url, prefix in ((dsn, "/compass_agent_test_"), (web, "/compass_web_test_")):
        if urlsplit(url).hostname != "127.0.0.1" or not urlsplit(url).path.startswith(prefix):
            raise ValueError("Dedicated loopback test databases required")
    if urlsplit(agent).hostname != "127.0.0.1":
        raise ValueError("Local test Agent required")
    model = os.environ["COMPASS_MODEL_ID"]
    tenant, app, cred_id = uuid4(), uuid4(), uuid4()
    credential = secrets.token_hex(32)
    async with (
        await psycopg.AsyncConnection.connect(web, autocommit=True) as fixtures,
        await psycopg.AsyncConnection.connect(dsn, autocommit=True) as db,
        httpx.AsyncClient(base_url=agent, timeout=45, trust_env=False) as client,
    ):
        await fixtures.execute("SET ROLE compass_web_owner")
        async with fixtures.transaction():
            await fixtures.execute(
                "INSERT INTO web.tenant(id,name,timezone) VALUES(%s,'deadline test','UTC')",
                (tenant,),
            )
            await fixtures.execute(
                "INSERT INTO web.application(id,tenant_id,name) VALUES(%s,%s,'deadline test')",
                (app, tenant),
            )
            await fixtures.execute(
                "INSERT INTO web.application_model_grant VALUES(%s,%s,%s)", (tenant, app, model)
            )
            await fixtures.execute(
                "INSERT INTO web.application_credential(id,tenant_id,application_id,secret_hash)"
                " VALUES(%s,%s,%s,%s)",
                (cred_id, tenant, app, hashlib.sha256(credential.encode()).digest()),
            )

        async def submit(title):
            return await client.post(
                "/v1/invocations",
                headers={"Authorization": "Bearer " + credential},
                json={"modelId": model, "title": title, "input": "Reply only with the word OK."},
            )

        async def rows():
            return await (
                await db.execute(
                    "SELECT title,outcome,raw_usage IS NOT NULL FROM usage_record "
                    "WHERE application_id=%s ORDER BY title",
                    (app,),
                )
            ).fetchall()

        try:
            normal = await submit("control")
            assert normal.status_code == 200 and normal.json()["text"].strip(), normal.status_code
            assert await rows() == [("control", "success", True)]
            print("live control: 200, success with upstream usage", flush=True)
            started = time.monotonic()
            async with asyncio.TaskGroup() as group:
                pending = group.create_task(submit("deadline"))
                async with db.transaction():
                    async with asyncio.timeout(8):
                        while True:
                            lock = await db.execute(
                                "SELECT id FROM usage_record WHERE application_id=%s "
                                "AND title='deadline' AND outcome='running' FOR UPDATE",
                                (app,),
                            )
                            if await lock.fetchone():
                                break
                            await asyncio.sleep(0.01)
                    # Check that the actual Agent attempted to finalize this locked row.
                    async with asyncio.timeout(32):
                        while True:
                            blocked = await (
                                await db.execute(
                                    "SELECT EXISTS(SELECT 1 FROM pg_stat_activity a "
                                    "WHERE pg_backend_pid()=ANY(pg_blocking_pids(a.pid)) "
                                    "AND a.query LIKE 'UPDATE usage_record SET outcome=%')"
                                )
                            ).fetchone()
                            if blocked and blocked[0]:
                                break
                            await db.execute("SELECT pg_stat_clear_snapshot()")
                            await asyncio.sleep(0.1)
                    assert (await pending).status_code == 503
                    elapsed = time.monotonic() - started
                    assert 34 <= elapsed <= 38, elapsed
            async with asyncio.timeout(15):
                while await rows() != [
                    ("control", "success", True),
                    ("deadline", "unknown", False),
                ]:
                    await asyncio.sleep(0.2)
            print(f"deadline: 503 after {elapsed:.2f}s; success preserved, unknown with NULL usage")
        finally:
            await fixtures.execute(
                "UPDATE web.application_credential SET revoked_at=now() WHERE id=%s", (cred_id,)
            )


if __name__ == "__main__":
    asyncio.run(verify())
