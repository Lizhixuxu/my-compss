import { expect, it, vi } from "vitest";
import pg from "pg";
import { createHash, randomUUID } from "node:crypto";
import { provisionSamples } from "./fixtures/application-grants";
vi.mock("server-only", () => ({}));
import {
  authorizeApplication,
  authorizeUsage,
  delegate,
  targetSchema,
} from "../../src/server/modules/usage/public";
import { closeDatabase } from "../../src/server/platform/db";

it("rechecks the same delegated target after each committed withdrawal", async () => {
  const db = new pg.Client({ connectionString: process.env.WEB_TEST_MIGRATION_DATABASE_URL });
  process.env.WEB_DATABASE_URL = process.env.WEB_TEST_DATABASE_URL;
  vi.stubEnv("COMPASS_WEB_TO_AGENT_TOKEN", "w".repeat(32));
  vi.stubEnv("COMPASS_AGENT_TO_WEB_TOKEN", "a".repeat(32));
  vi.stubEnv("COMPASS_USAGE_DELEGATION_KEY", "k".repeat(32));
  await db.connect();
  try {
    await db.query("SET ROLE compass_web_owner");
    const s = await provisionSamples(db);
    const recordId = randomUUID();
    async function proof(
      token: string,
      tenant: string,
      app: string,
      action: "usage.read" | "usage.export",
    ) {
      const sid = (
        await db.query("SELECT id FROM web.web_session WHERE token_hash=$1", [
          createHash("sha256").update(token).digest(),
        ])
      ).rows[0].id;
      const target = targetSchema.parse({
        tenantId: tenant,
        applicationId: app,
        action,
        ...(action === "usage.read" ? { recordId } : {}),
      });
      return { proof: delegate(sid, target), target };
    }
    const model = { credential: s.credential, modelId: "test-model" };
    expect(await authorizeApplication(model)).toEqual({
      tenantId: s.tenantB,
      applicationId: s.appB,
      modelId: "test-model",
    });
    await expect(authorizeApplication({ ...model, modelId: "unlisted" })).rejects.toMatchObject({
      code: "forbidden",
    });
    const read = await proof(s.accountant.token, s.tenantB, s.appB, "usage.read");
    const exp = await proof(s.accountant.token, s.tenantB, s.appB, "usage.export");
    expect(await authorizeUsage(read)).toEqual(read.target);
    expect(await authorizeUsage(exp)).toEqual(exp.target);
    await expect(authorizeUsage({ ...exp, proof: read.proof })).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      authorizeUsage(await proof(s.owner.token, s.tenantB, s.appB, "usage.export")),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      authorizeUsage(await proof(s.admin.token, s.tenantA, s.appA, "usage.read")),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      authorizeUsage(await proof(s.ordinary.token, s.tenantB, s.appB, "usage.read")),
    ).rejects.toMatchObject({ code: "forbidden" });
    await s.revoke("export");
    await expect(authorizeUsage(exp)).rejects.toMatchObject({ code: "forbidden" });
    expect(await authorizeUsage(read)).toEqual(read.target);
    await s.revoke("read");
    await expect(authorizeUsage(read)).rejects.toMatchObject({ code: "forbidden" });
  } finally {
    await db.end();
    await closeDatabase();
    vi.unstubAllEnvs();
  }
});
