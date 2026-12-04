import type pg from "pg";
import { createHash, randomBytes, randomUUID } from "node:crypto";

export async function provisionSamples(db: pg.Client) {
  const name = (await db.query("SELECT current_database() AS name")).rows[0].name;
  if (!/^compass_web_test_[a-z0-9_]+$/.test(name))
    throw Error("Dedicated Web test database required");
  const tenantA = randomUUID(),
    tenantB = randomUUID(),
    appA = randomUUID(),
    appB = randomUUID(),
    control = randomUUID();
  await db.query("INSERT INTO web.tenant(id,name,timezone) VALUES($1,'A','UTC'),($2,'B','UTC')", [
    tenantA,
    tenantB,
  ]);
  const credential = randomBytes(32).toString("base64url");
  for (const [tenant, app, title] of [
    [tenantA, appA, "知识助手"],
    [tenantB, appB, "批审应用"],
    [tenantB, control, "对照应用"],
  ]) {
    await db.query("INSERT INTO web.application(id,tenant_id,name) VALUES($1,$2,$3)", [
      app,
      tenant,
      title,
    ]);
    await db.query("INSERT INTO web.application_model_grant VALUES($1,$2,'test-model')", [
      tenant,
      app,
    ]);
    const secret = app === appB ? credential : randomBytes(32).toString("base64url");
    await db.query(
      "INSERT INTO web.application_credential(id,tenant_id,application_id,secret_hash) VALUES($1,$2,$3,$4)",
      [randomUUID(), tenant, app, createHash("sha256").update(secret).digest()],
    );
  }
  async function person(tenant: string, role: string, read: boolean, exp: boolean) {
    const user = randomUUID(),
      member = randomUUID(),
      session = randomUUID(),
      token = randomBytes(32).toString("base64url");
    await db.query(
      "INSERT INTO web.app_user(id,login_name,password_hash,display_name) VALUES($1,$2,'disabled-fixture-login','Sample')",
      [user, "sample." + user],
    );
    await db.query(
      "INSERT INTO web.tenant_member(id,tenant_id,user_id,role_key) VALUES($1,$2,$3,$4)",
      [member, tenant, user, role],
    );
    await db.query(
      "INSERT INTO web.web_session(id,user_id,token_hash,device_label,expires_at) VALUES($1,$2,$3,'sample',now()+interval '1 hour')",
      [session, user, createHash("sha256").update(token).digest()],
    );
    if (read || exp)
      await db.query(
        "INSERT INTO web.application_member_grant(tenant_id,application_id,tenant_member_id,can_read,can_export) VALUES($1,$2,$3,$4,$5)",
        [tenant, tenant === tenantA ? appA : appB, member, read, exp],
      );
    return { token, member };
  }
  const accountant = await person(tenantB, "member", true, true);
  async function revoke(action: "export" | "read") {
    await db.query("BEGIN");
    try {
      const field = action === "export" ? "can_export" : "can_read";
      const r = await db.query(
        "UPDATE web.application_member_grant SET " +
          field +
          "=false,version=version+1 WHERE tenant_id=$1 AND application_id=$2 AND tenant_member_id=$3 AND " +
          field,
        [tenantB, appB, accountant.member],
      );
      if (r.rowCount !== 1) throw Error("Fixture grant mismatch");
      await db.query("UPDATE web.tenant SET authz_version=authz_version+1 WHERE id=$1", [tenantB]);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
  }
  return {
    tenantA,
    tenantB,
    appA,
    appB,
    control,
    credential,
    accountant,
    revoke,
    owner: await person(tenantB, "member", true, false),
    admin: await person(tenantB, "admin", false, false),
    other: await person(tenantA, "admin", false, false),
    ordinary: await person(tenantB, "member", false, false),
  };
}
