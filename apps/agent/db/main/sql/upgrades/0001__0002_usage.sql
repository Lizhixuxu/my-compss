BEGIN;

-- Running upgrade 0001 -> 0002_usage

CREATE TABLE usage_record (
            id uuid PRIMARY KEY, tenant_id uuid NOT NULL, application_id uuid NOT NULL,
            request_id uuid NOT NULL UNIQUE, model_id text NOT NULL, title text NOT NULL,
            outcome text NOT NULL CHECK(outcome IN ('running','success','failed','unknown')),
            raw_usage jsonb CHECK (jsonb_typeof(raw_usage)='object'),
            created_at timestamptz NOT NULL DEFAULT now()
        );

CREATE INDEX usage_application_records ON usage_record (tenant_id, application_id, id);

UPDATE alembic_version SET version_num='0002_usage' WHERE alembic_version.version_num = '0001';

COMMIT;

