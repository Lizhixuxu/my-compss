-- Generated for web/main, Feature 992. PostgreSQL 17.
BEGIN;
SET LOCAL ROLE compass_web_owner;
SELECT pg_advisory_xact_lock(995001::bigint);
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_database WHERE datname=current_database() AND shobj_description(oid,'pg_database')='compass:web/main') OR
 (SELECT array_agg(name::text ORDER BY id) FROM web_meta.pgmigrations) IS DISTINCT FROM ARRAY['0001_web_foundation','0002_readable_routes']
 OR (SELECT count(*) FROM web_meta.migration_source) <> 2 OR NOT (EXISTS (SELECT 1 FROM web_meta.migration_source WHERE revision='0001_web_foundation' AND sha256 IN ('3d9c4e530c5416ceb3d89273ab32145912d379637f7b8b2076dab5163c25956f','421b8fd8e5d9640606714b12dbecb0edb9039690d96fe88e806b6cbce8cd012d')) AND EXISTS (SELECT 1 FROM web_meta.migration_source WHERE revision='0002_readable_routes' AND sha256 IN ('51566f95c5614a60cac4b24735928a7451b0aa98f7ace723d0503175407d4133','37da98db2cf6d9d0730d1aaac35e00c26f76cae441229a28cbec5dfc8e208dd7'))) THEN RAISE EXCEPTION 'Unexpected database or revision'; END IF;
END $$;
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
INSERT INTO web_meta.migration_source(revision,sha256) VALUES ('0003_application_access','125cb9520ce69c65c1fd3dc861417c82b923fbb007958c5d2edef6f57d685f98');
INSERT INTO web_meta.pgmigrations(name,run_on) VALUES ('0003_application_access',NOW());
COMMIT;
