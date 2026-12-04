"""Application-scoped usage records for Feature 992."""

from alembic import op

revision = "0002_usage"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE usage_record (
            id uuid PRIMARY KEY, tenant_id uuid NOT NULL, application_id uuid NOT NULL,
            request_id uuid NOT NULL UNIQUE, model_id text NOT NULL, title text NOT NULL,
            outcome text NOT NULL CHECK(outcome IN ('running','success','failed','unknown')),
            raw_usage jsonb CHECK (jsonb_typeof(raw_usage)='object'),
            created_at timestamptz NOT NULL DEFAULT now()
        )
    """)
    op.create_index(
        "usage_application_records", "usage_record", ["tenant_id", "application_id", "id"]
    )


def downgrade() -> None:
    raise RuntimeError("Restore the verified database backup to a new database")
