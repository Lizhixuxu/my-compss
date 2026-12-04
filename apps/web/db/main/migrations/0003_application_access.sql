-- Up Migration
CREATE TABLE web.application (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES web.tenant(id),
  name text NOT NULL CHECK (length(trim(name)) > 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE (tenant_id,id)
);
CREATE TABLE web.application_credential (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  application_id uuid NOT NULL,
  secret_hash bytea NOT NULL UNIQUE CHECK (octet_length(secret_hash)=32),
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id,application_id) REFERENCES web.application(tenant_id,id)
);
CREATE TABLE web.application_model_grant (
  tenant_id uuid NOT NULL,
  application_id uuid NOT NULL,
  model_id text NOT NULL,
  PRIMARY KEY (tenant_id,application_id,model_id),
  FOREIGN KEY (tenant_id,application_id) REFERENCES web.application(tenant_id,id)
);
CREATE TABLE web.application_member_grant (
  tenant_id uuid NOT NULL,
  application_id uuid NOT NULL,
  tenant_member_id uuid NOT NULL,
  can_read boolean NOT NULL DEFAULT false,
  can_export boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  PRIMARY KEY (tenant_id,application_id,tenant_member_id),
  FOREIGN KEY (tenant_id,application_id) REFERENCES web.application(tenant_id,id),
  FOREIGN KEY (tenant_id,tenant_member_id) REFERENCES web.tenant_member(tenant_id,id)
);
GRANT SELECT ON web.application,web.application_credential,web.application_model_grant,web.application_member_grant TO compass_web_runtime;
-- Down Migration
DO $$ BEGIN RAISE EXCEPTION 'Restore a verified backup to recover'; END $$;
