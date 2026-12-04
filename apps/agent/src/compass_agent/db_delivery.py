"""Generate deterministic Alembic SQL, check drift and apply to a registered agent/main."""

import argparse
import hashlib
import io
import json
import os
from pathlib import Path

import psycopg
from alembic import command
from alembic.config import Config

ROOT = Path(__file__).resolve().parents[2]
SQL = ROOT / "db/main/sql"
HEAD = "0002_usage"


def artifacts():
    files = {}
    for start, name in [("base", "bootstrap.sql"), ("0001", f"upgrades/0001__{HEAD}.sql")]:
        output = io.StringIO()
        cfg = Config(str(ROOT / "alembic.ini"), output_buffer=output)
        command.upgrade(cfg, f"{start}:{HEAD}", sql=True)
        files[name] = output.getvalue().replace("\r\n", "\n")
    digest = lambda data: hashlib.sha256(data).hexdigest()  # noqa: E731
    sources = {
        p.name: digest(p.read_bytes().replace(b"\r\n", b"\n"))
        for p in sorted((ROOT / "migrations/versions").glob("*.py"))
    }
    files["manifest.json"] = (
        json.dumps(
            {
                "owner": "agent/main",
                "feature": 992,
                "to": HEAD,
                "engine": "PostgreSQL 17",
                "sources": sources,
                "sha256": {n: digest(v.encode()) for n, v in files.items()},
            },
            sort_keys=True,
            indent=2,
        )
        + "\n"
    )
    return files


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["generate", "check", "apply"])
    parser.add_argument("--from", dest="start", choices=["empty", "0001"], default="empty")
    args = parser.parse_args()
    files = artifacts()
    for name, content in files.items():
        path = SQL / name
        if args.action == "generate":
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(content.encode())
        elif path.read_text(encoding="utf8") != content:
            raise SystemExit(f"SQL drift: {name}")
    if args.action != "apply":
        return
    with psycopg.connect(os.environ["AGENT_MIGRATION_DATABASE_URL"]) as conn:
        conn.execute("SELECT pg_advisory_xact_lock(992002)")
        marker = conn.execute("""SELECT shobj_description(oid,'pg_database') FROM pg_database
                               WHERE datname=current_database()""").fetchone()
        if marker != ("compass:agent/main",):
            raise SystemExit("Unregistered agent/main database")
        tables = {
            r[0]
            for r in conn.execute("""
            SELECT tablename FROM pg_tables WHERE schemaname='public'""")
        }
        current = "empty"
        if "alembic_version" in tables:
            ledger = conn.execute("SELECT version_num FROM public.alembic_version").fetchall()
            if len(ledger) != 1:
                raise SystemExit("Unexpected migration history")
            current = ledger[0][0]
        expected = {
            "empty": set(),
            "0001": {"alembic_version", "demo_daily_sales"},
            HEAD: {"alembic_version", "demo_daily_sales", "usage_record"},
        }
        if expected.get(current) != tables:
            raise SystemExit("Unexpected agent/main schema")
        if current == HEAD:
            print("already_applied")
            return
        if current != args.start:
            raise SystemExit("Unexpected starting revision")
        sql = files["bootstrap.sql" if current == "empty" else f"upgrades/0001__{HEAD}.sql"]
        conn.execute("SET LOCAL search_path=public,pg_catalog")
        conn.execute(sql.strip().removeprefix("BEGIN;").removesuffix("COMMIT;"))
        print("applied")


if __name__ == "__main__":
    main()
