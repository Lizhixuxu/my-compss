"""Isolated PG17 acceptance; creates unique test databases and retains them for inspection."""

import os
import subprocess
import sys
import tempfile
from pathlib import Path
from uuid import uuid4

import psycopg
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo

ROOT = Path(__file__).resolve().parents[1]


def run_postgres_tool(tool, container, admin, args, *, input_data=None):
    if not container:
        return subprocess.run([tool, *args], input=input_data, check=True, capture_output=True)
    command = ["docker", "exec"]
    for key, value in {
        "PGHOST": "127.0.0.1",
        "PGPORT": "5432",
        "PGUSER": admin["user"],
        "PGPASSWORD": admin["password"],
    }.items():
        command.extend(["-e", f"{key}={value}"])
    if input_data is not None:
        command.append("-i")
    return subprocess.run(
        [*command, container, tool, *args],
        input=input_data,
        check=True,
        capture_output=True,
    )


def verify():
    admin = {
        k: str(v)
        for k, v in conninfo_to_dict(os.environ["AGENT_TEST_ADMIN_URL"]).items()
        if v is not None
    }
    if admin.get("host") not in {"localhost", "127.0.0.1"}:
        raise ValueError("Dedicated loopback test cluster required")
    container = os.getenv("AGENT_TEST_PG_CONTAINER")
    with psycopg.connect(make_conninfo(**admin), autocommit=True) as db:
        assert 170000 <= db.info.server_version < 180000

        def target():
            name = "compass_agent_test_" + uuid4().hex[:12]
            ident = sql.Identifier(name)
            db.execute(sql.SQL("CREATE DATABASE {}").format(ident))
            db.execute(sql.SQL("COMMENT ON DATABASE {} IS 'compass:agent/main'").format(ident))
            return make_conninfo(**{**admin, "dbname": name}), name

        def run(dsn, name, cmd, ok=True):
            from sqlalchemy import URL

            url = URL.create(
                "postgresql+psycopg",
                username=admin.get("user"),
                password=admin.get("password"),
                host=admin.get("host"),
                port=int(admin.get("port", "5432")),
                database=name,
            )
            result = subprocess.run(
                [sys.executable, "-m", *cmd],
                cwd=ROOT,
                env={
                    **os.environ,
                    "AGENT_MIGRATION_DATABASE_URL": dsn,
                    "DATABASE_URL": url.render_as_string(hide_password=False),
                },
                capture_output=True,
            )
            assert (result.returncode == 0) == ok, (name, cmd, result.stderr[-500:])

        delivery = ["compass_agent.db_delivery", "apply"]
        dumps = []
        for old in (False, True):
            for native in (False, True):
                dsn, name = target()
                if old:
                    run(dsn, name, ["alembic", "upgrade", "0001"])
                    with psycopg.connect(dsn) as c:
                        c.execute("INSERT INTO demo_daily_sales VALUES('2026-01-01',23,2)")
                    run(dsn, name, delivery, False)
                run(
                    dsn,
                    name,
                    ["alembic", "upgrade", "head"]
                    if native
                    else delivery + (["--from", "0001"] if old else []),
                )
                run(dsn, name, delivery)
                with psycopg.connect(dsn) as c:
                    assert c.execute("SELECT version_num FROM alembic_version").fetchone() == (
                        "0002_usage",
                    )
                    if old:
                        assert c.execute(
                            "SELECT revenue_minor FROM demo_daily_sales"
                        ).fetchone() == (23,)
                    dumps.append(
                        c.execute("""SELECT table_name,column_name,udt_name,is_nullable
                        FROM information_schema.columns WHERE table_schema='public'
                        ORDER BY table_name,ordinal_position""").fetchall()
                    )
        assert all(schema == dumps[0] for schema in dumps)
        pgenv = {**os.environ, **{"PG" + k.upper(): v for k, v in admin.items() if k != "dbname"}}
        with tempfile.TemporaryDirectory() as tmp:
            archive = str(Path(tmp) / "backup.dump")
            if container:
                dump = run_postgres_tool("pg_dump", container, admin, ["-Fc", name])
                Path(archive).write_bytes(dump.stdout)
            else:
                subprocess.run(["pg_dump", "-Fc", "-f", archive, name], env=pgenv, check=True)
            restored, new = target()
            if container:
                run_postgres_tool(
                    "pg_restore",
                    container,
                    admin,
                    ["--exit-on-error", "-d", new],
                    input_data=Path(archive).read_bytes(),
                )
            else:
                subprocess.run(
                    ["pg_restore", "--exit-on-error", "-d", new, archive], env=pgenv, check=True
                )
            run(restored, new, delivery)
            with psycopg.connect(restored) as c:
                assert c.execute("SELECT revenue_minor FROM demo_daily_sales").fetchone() == (23,)
    print("PG17: native/SQL empty, upgrade with old data, wrong start, rerun and restore passed")


if __name__ == "__main__":
    verify()
