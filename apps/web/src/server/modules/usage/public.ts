import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { withTransaction } from "../../platform/db";
import { reject } from "../../platform/errors";
import { permitsUsage } from "./policy";

const base = { tenantId: z.uuid(), applicationId: z.uuid() };
export const targetSchema = z.discriminatedUnion("action", [
  z.strictObject({ ...base, action: z.literal("usage.read"), recordId: z.uuid() }),
  z.strictObject({ ...base, action: z.literal("usage.export") }),
]);
type Target = z.infer<typeof targetSchema>;
const credentialInput = z.strictObject({
  credential: z.string().min(1).max(512),
  modelId: z.string().min(1).max(128),
});
const queryInput = z.strictObject({ target: targetSchema, proof: z.string().max(2048) });
function keys() {
  const values = [
    process.env.COMPASS_WEB_TO_AGENT_TOKEN,
    process.env.COMPASS_AGENT_TO_WEB_TOKEN,
    process.env.COMPASS_USAGE_DELEGATION_KEY,
  ];
  if (values.some((v) => !v || v.length < 32) || new Set(values).size !== 3) reject("unavailable");
  return { out: values[0]!, incoming: values[1]!, sign: values[2]! };
}
function equal(a: string, b: string) {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}
export function requireAgent(header: string | null) {
  const { incoming, out, sign } = keys();
  const previous = process.env.COMPASS_AGENT_TO_WEB_TOKEN_PREVIOUS;
  const accepted = [incoming];
  if (previous) {
    if (previous.length < 32 || previous === out || previous === sign) reject("unavailable");
    accepted.push(previous);
  }
  if (!accepted.some((token) => equal(header ?? "", "Bearer " + token))) reject("forbidden");
}
function mac(payload: string) {
  return createHmac("sha256", keys().sign).update(payload).digest("base64url");
}
export function delegate(sessionId: string, target: Target) {
  const payload = Buffer.from(
    JSON.stringify({ sessionId, target, expires: Date.now() + 10000 }),
  ).toString("base64url");
  return payload + "." + mac(payload);
}
export async function authorizeApplication(body: unknown) {
  const { credential, modelId } = credentialInput.parse(body);
  const hash = createHash("sha256").update(credential).digest();
  return withTransaction("query", async (c) => {
    const result = await c.query(
      'SELECT a.tenant_id AS "tenantId", a.id AS "applicationId", g.model_id AS "modelId" FROM web.application a JOIN web.tenant t ON t.id=a.tenant_id JOIN web.application_credential k ON (k.tenant_id,k.application_id)=(a.tenant_id,a.id) JOIN web.application_model_grant g ON (g.tenant_id,g.application_id)=(a.tenant_id,a.id) WHERE k.secret_hash=$1 AND k.revoked_at IS NULL AND g.model_id=$2 AND a.status=$3 AND t.status=$3',
      [hash, modelId, "active"],
    );
    return result.rows[0] ?? reject("forbidden");
  });
}
export async function authorizeUsage(body: unknown) {
  const { proof, target } = queryInput.parse(body);
  const [payload, sig, ...rest] = proof.split(".");
  if (rest.length || !sig || !equal(sig, mac(payload))) reject("forbidden");
  const claim = z
    .strictObject({ sessionId: z.uuid(), expires: z.number(), target: targetSchema })
    .parse(JSON.parse(Buffer.from(payload, "base64url").toString()));
  if (claim.expires <= Date.now() || JSON.stringify(target) !== JSON.stringify(claim.target))
    reject("forbidden");
  return withTransaction("query", async (c) => {
    const result = await c.query(
      `SELECT m.role_key AS role,g.can_read,g.can_export FROM web.web_session s
      JOIN web.app_user u ON u.id=s.user_id JOIN web.tenant_member m ON m.user_id=u.id
      JOIN web.tenant t ON t.id=m.tenant_id JOIN web.application a ON a.tenant_id=t.id
      LEFT JOIN web.application_member_grant g ON (g.tenant_id,g.application_id,g.tenant_member_id)=(t.id,a.id,m.id)
      WHERE s.id=$1 AND s.revoked_at IS NULL AND s.expires_at>now() AND u.status='active' AND m.status='active'
      AND t.status='active' AND a.status='active' AND t.id=$2 AND a.id=$3`,
      [claim.sessionId, target.tenantId, target.applicationId],
    );
    if (!permitsUsage(result.rows[0], target.action)) reject("forbidden");
    return target;
  });
}
const rowSchema = z.strictObject({
  ...base,
  id: z.uuid(),
  title: z.string(),
  modelId: z.string(),
  rawUsage: z.record(z.string(), z.json()).nullable(),
});
export async function fetchUsage(target: Target, proof: string) {
  const url = new URL("/internal/v1/usage", process.env.AGENT_API_URL);
  if (url.protocol !== "https:" || url.username || url.password) reject("unavailable");
  const res = await fetch(url, {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(5000),
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + keys().out },
    body: JSON.stringify({ target, proof }),
  });
  if (res.status === 403 || res.status === 404) reject("forbidden");
  if (!res.ok) reject("unavailable");
  const rows = z.array(rowSchema).safeParse(await res.json());
  if (
    !rows.success ||
    rows.data.some(
      (r) =>
        r.tenantId !== target.tenantId ||
        r.applicationId !== target.applicationId ||
        (target.action === "usage.read" && r.id !== target.recordId),
    )
  )
    reject("unavailable");
  if (target.action === "usage.read" && rows.data.length !== 1) reject("not_found");
  return rows.data.map(({ rawUsage, ...r }) => ({ ...r, usage: rawUsage ?? "待核" }));
}
export function usageCsv(rows: Awaited<ReturnType<typeof fetchUsage>>) {
  function cell(value: string) {
    const safe = /^[\s]*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  return [
    "tenantId,applicationId,id,title,modelId,usage",
    ...rows.map((r) =>
      [
        r.tenantId,
        r.applicationId,
        r.id,
        r.title,
        r.modelId,
        typeof r.usage === "string" ? r.usage : JSON.stringify(r.usage),
      ]
        .map(cell)
        .join(","),
    ),
  ].join("\r\n");
}
