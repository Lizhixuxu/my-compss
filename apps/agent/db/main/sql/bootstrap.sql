BEGIN;

CREATE TABLE alembic_version (
    version_num VARCHAR(32) NOT NULL, 
    CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num)
);

-- Running upgrade  -> 0001

CREATE TABLE demo_daily_sales (
    day DATE NOT NULL, 
    revenue_minor INTEGER NOT NULL, 
    orders INTEGER NOT NULL, 
    PRIMARY KEY (day), 
    CONSTRAINT ck_demo_revenue_nonnegative CHECK (revenue_minor >= 0), 
    CONSTRAINT ck_demo_orders_nonnegative CHECK (orders >= 0)
);

INSERT INTO alembic_version (version_num) VALUES ('0001') RETURNING alembic_version.version_num;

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

