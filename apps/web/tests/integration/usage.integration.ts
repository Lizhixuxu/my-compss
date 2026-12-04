import { expect, it, vi } from "vitest";
import pg from "pg";
import { randomUUID, randomBytes } from "node:crypto";
import { createServer as createHttpsServer } from "node:https";
import { createServer as createTcpServer } from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { provisionSamples } from "./fixtures/application-grants";
vi.mock("server-only", () => ({}));
import { handleWebRequest } from "../../src/server/http/handler";
import { internalUsage } from "../../src/server/http/internal-usage";
import { csrfToken } from "../../src/server/http/security";
import { closeDatabase } from "../../src/server/platform/db";

async function freePort() {
  const server = createTcpServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as import("node:net").AddressInfo).port;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

async function startUsageAuth(cert: string, key: string) {
  const server = createHttpsServer(
    { cert: readFileSync(cert), key: readFileSync(key) },
    (req, res) => {
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const mode = req.url?.endsWith("application-authorizations") ? "application" : "usage";
        const response = await internalUsage(
          new Request(`https://localhost${req.url}`, {
            method: "POST",
            headers: {
              authorization: req.headers.authorization ?? "",
              "content-type": "application/json",
            },
            body: Buffer.concat(chunks).toString("utf8"),
          }),
          mode,
        );
        response.headers.forEach((value, name) => res.setHeader(name, value));
        res.writeHead(response.status).end(await response.text());
      })().catch(() => res.writeHead(500).end());
    },
  );
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as import("node:net").AddressInfo).port;
  return { server, url: `https://127.0.0.1:${port}` };
}

async function startAgent(cert: string, key: string, authUrl: string) {
  const port = await freePort();
  const root = fileURLToPath(new URL("../../../../apps/agent/", import.meta.url));
  const child = spawn(
    "uv",
    [
      "run",
      "--locked",
      "python",
      "-m",
      "uvicorn",
      "compass_agent.main:app",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--loop",
      process.platform === "win32" ? "asyncio:SelectorEventLoop" : "auto",
      "--ssl-certfile",
      cert,
      "--ssl-keyfile",
      key,
    ],
    {
      cwd: root,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        DATABASE_URL: process.env.AGENT_TEST_DATABASE_URL,
        COMPASS_WEB_AUTH_URL: authUrl,
        SSL_CERT_FILE: cert,
      },
    },
  );
  let stderr = "";
  let stdout = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout = (stdout + chunk.toString()).slice(-4000);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-4000);
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Test Agent exited early: ${stderr}`);
    try {
      const response = await fetch(`https://127.0.0.1:${port}/readyz`);
      if (response.ok)
        return { child, url: `https://127.0.0.1:${port}`, getLogs: () => `${stdout}\n${stderr}` };
    } catch {
      await delay(250);
    }
  }
  if (process.platform === "win32" && child.pid) {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
  } else {
    child.kill("SIGTERM");
  }
  throw new Error(`Test Agent did not become ready: ${stdout}\n${stderr}`);
}

async function stopAgent(child: ReturnType<typeof spawn>) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true });
  } else {
    child.kill("SIGTERM");
  }
  await Promise.race([
    new Promise<void>((resolve) => child.once("exit", () => resolve())),
    delay(3000),
  ]);
}

// A running TLS Agent uses its real database and calls the Web authorization handler.
it("checks actual detail and CSV responses before and after each grant transaction", async () => {
  const cert = process.env.AGENT_TEST_TLS_CERT;
  const key = process.env.AGENT_TEST_TLS_KEY;
  if (!cert || !key)
    throw new Error("Dedicated local TLS certificate required for integration test");
  const db = new pg.Client({ connectionString: process.env.WEB_TEST_MIGRATION_DATABASE_URL });
  const agentDb = new pg.Client({ connectionString: process.env.AGENT_TEST_DATABASE_URL });
  expect(new URL(process.env.AGENT_TEST_DATABASE_URL!).pathname).toMatch(/^\/compass_agent_test_/);
  await db.connect();
  await agentDb.connect();
  const auth = await startUsageAuth(cert, key);
  let agent: Awaited<ReturnType<typeof startAgent>> | undefined;
  try {
    agent = await startAgent(cert, key, auth.url);
    const tlsProbe = await fetch(`${agent.url}/healthz`);
    expect(tlsProbe.status).toBe(200);
    process.env.WEB_DATABASE_URL = process.env.WEB_TEST_DATABASE_URL;
    process.env.WEB_PUBLIC_ORIGIN = "http://127.0.0.1:3000";
    process.env.WEB_AUTH_ALLOW_LOCAL_HTTP = "true";
    process.env.AGENT_API_URL = agent.url;
    await db.query("SET ROLE compass_web_owner");
    const s = await provisionSamples(db);
    const rec = randomUUID(),
      pending = randomUUID(),
      c = randomUUID(),
      a = randomUUID();
    for (const [id, tenant, app, usage] of [
      [rec, s.tenantB, s.appB, { tokens: 0 }],
      [pending, s.tenantB, s.appB, null],
      [c, s.tenantB, s.control, null],
      [a, s.tenantA, s.appA, null],
    ]) {
      await agentDb.query(
        "INSERT INTO usage_record(id,request_id,tenant_id,application_id,model_id,title,outcome,raw_usage) VALUES($1,$1,$2,$3,'test-model',$4,'success',$5)",
        [id, tenant, app, "sample-" + id, usage],
      );
    }
    const base = "http://127.0.0.1:3000";
    async function request(token: string, tenant: string, app: string, id: string) {
      const exp = id === "export";
      return handleWebRequest(
        new Request(
          base + "/api/web/v1/tenants/" + tenant + "/applications/" + app + "/usage/" + id,
          {
            method: exp ? "POST" : "GET",
            headers: {
              cookie: "compass-dev-session=" + token,
              origin: base,
              "content-type": "application/json",
              "x-csrf-token": csrfToken(token),
            },
            body: exp ? "{}" : undefined,
          },
        ),
      );
    }
    const read = (token: string, id: string = rec) => request(token, s.tenantB, s.appB, id);
    const exp = (token: string) => read(token, "export");
    const ownerResponse = await read(s.owner.token);
    const ownerBody = await ownerResponse.json();
    expect(ownerResponse.status, `${JSON.stringify(ownerBody)}\n${agent.getLogs()}`).toBe(200);
    expect(ownerBody.usage).toEqual({ tokens: 0 });
    expect((await (await read(s.owner.token, pending)).json()).usage).toBe("待核");
    expect((await exp(s.owner.token)).status).toBe(403);
    for (const token of [s.ordinary.token, s.other.token]) {
      const res = await read(token);
      expect(res.status).toBe(403);
      expect(await res.text()).not.toContain("sample-");
    }
    expect((await request(s.admin.token, s.tenantB, s.control, c)).status).toBe(200);
    expect((await request(s.admin.token, s.tenantA, s.appA, a)).status).toBe(403);
    expect((await request(s.admin.token, s.tenantB, s.appB, c)).status).toBe(403);
    expect((await read(s.credential)).status).toBe(401);
    expect((await exp(s.credential)).status).toBe(401);
    const token = s.accountant.token;
    const adminCsv = await request(s.admin.token, s.tenantB, s.control, "export");
    expect(adminCsv.status).toBe(200);
    expect(await adminCsv.text()).toContain(c);
    for (const [user, tenant, application] of [
      [s.admin.token, s.tenantA, s.appA],
      [token, s.tenantA, s.appA],
      [token, s.tenantB, s.control],
    ]) {
      const denied = await request(user, tenant, application, "export");
      expect(denied.status).toBe(403);
      expect(await denied.text()).not.toContain("sample-");
    }
    const csv = await exp(token);
    expect(csv.status).toBe(200);
    const content = await csv.text();
    expect(content).toContain(rec);
    expect(content).toContain("待核");
    expect(content).not.toContain(c);
    expect(content).not.toContain(a);
    expect(content).not.toContain("amount");
    await s.revoke("export");
    expect((await exp(token)).status).toBe(403);
    expect((await read(token)).status).toBe(200);
    await s.revoke("read");
    for (let i = 0; i < 2; i++) {
      const res = await read(token);
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toContain("no-store");
      expect(await res.text()).not.toContain("sample-");
    }
    for (const modelId of ["test-model", "not-granted"]) {
      const req = new Request("https://web/internal/v1/application-authorizations", {
        method: "POST",
        headers: { authorization: "Bearer " + process.env.COMPASS_AGENT_TO_WEB_TOKEN },
        body: JSON.stringify({ credential: s.credential, modelId }),
      });
      expect((await internalUsage(req, "application")).status).toBe(
        modelId === "test-model" ? 200 : 403,
      );
    }
    const req = new Request("https://web/internal/v1/application-authorizations", {
      method: "POST",
      headers: { authorization: "Bearer " + randomBytes(32).toString("hex") },
    });
    expect((await internalUsage(req, "application")).status).toBe(403);
    // An application credential is not a service identity: presenting it on
    // either internal entry point must be rejected, and a request with no
    // service credential at all must be rejected too.
    for (const mode of ["application", "usage"] as const) {
      const path =
        "https://web/internal/v1/" +
        (mode === "application" ? "application" : "usage") +
        "-authorizations";
      const forged = new Request(path, {
        method: "POST",
        headers: { authorization: "Bearer " + s.credential, "content-type": "application/json" },
        body: JSON.stringify({ credential: s.credential, modelId: "test-model" }),
      });
      const rejected = await internalUsage(forged, mode);
      expect(rejected.status).toBe(403);
      expect(await rejected.text()).not.toContain("sample-");
      const anonymous = new Request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ credential: s.credential, modelId: "test-model" }),
      });
      expect((await internalUsage(anonymous, mode)).status).toBe(403);
    }
  } finally {
    await db.end();
    await agentDb.end();
    await closeDatabase();
    if (agent) await stopAgent(agent.child);
    await new Promise<void>((resolve) => auth.server.close(() => resolve()));
  }
}, 30000);
