/**
 * 集成测试用的本地 TLS 证书。
 *
 * 为什么需要：集成测试起的测试 Agent 走 HTTPS（`usage.integration.ts` 的
 * startAgent 传 --ssl-certfile/--ssl-keyfile），Web 侧的内部入口也要能被
 * HTTPS 访问；而 `COMPASS_WEB_AUTH_URL` 只接受 https。证书由本模块在
 * `pnpm test:setup` 时生成，30 天有效，覆盖 127.0.0.1 与 localhost。
 *
 * 生成物放在 `work/test-tls/`（`work/` 不入 Git），可通过环境变量覆盖：
 *   AGENT_TEST_TLS_CERT   证书路径
 *   AGENT_TEST_TLS_KEY    私钥路径
 *
 * 已有的证书若在 7 天内到期会被重新生成；未到期则原样保留，避免每次
 * setup 都换证书导致已导出的 NODE_EXTRA_CA_CERTS 失效。
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const DEFAULT_CERT = resolve(ROOT, "work/test-tls/localhost.crt");
export const DEFAULT_KEY = resolve(ROOT, "work/test-tls/localhost.key");
export const DEFAULT_CERT_DIR = resolve(ROOT, "work/test-tls");

/**
 * 找到可用的 openssl。Windows 上通常只有 Git for Windows 自带一份，它不在
 * PATH 里；因此按 PATH → 常见安装位置 的顺序探测。
 * @returns 可执行文件路径，找不到返回 undefined。
 */
function findOpenssl() {
  const candidates =
    process.platform === "win32"
      ? [
          "openssl.exe",
          "C:\\Program Files\\Git\\usr\\bin\\openssl.exe",
          "C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",
          "C:\\Program Files (x86)\\Git\\usr\\bin\\openssl.exe",
          "C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe",
        ]
      : ["openssl", "/usr/bin/openssl", "/usr/local/bin/openssl"];
  for (const candidate of candidates) {
    if (!candidate.includes("\\") && !candidate.includes("/")) {
      try {
        execFileSync(candidate, ["version"], { stdio: "ignore" });
        return candidate;
      } catch {
        continue;
      }
    }
    if (existsSync(candidate)) {
      try {
        execFileSync(candidate, ["version"], { stdio: "ignore" });
        return candidate;
      } catch {
        continue;
      }
    }
  }
  return undefined;
}

/** 证书剩余有效期（天）；无法解析或文件缺失返回 null。 */
function daysLeft(certPath, openssl) {
  if (!existsSync(certPath) || openssl === undefined) return null;
  try {
    const end = execFileSync(openssl, ["x509", "-enddate", "-noout", "-in", certPath], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const match = /notAfter=(.+)/.exec(end);
    if (!match) return null;
    return (new Date(match[1]).getTime() - Date.now()) / 86_400_000;
  } catch {
    return null;
  }
}

/**
 * 确保测试证书存在且未临近过期。
 *
 * @returns {{ cert: string, key: string, created: boolean }}
 */
export function ensureTestTls() {
  const cert = process.env.AGENT_TEST_TLS_CERT
    ? resolve(process.env.AGENT_TEST_TLS_CERT)
    : DEFAULT_CERT;
  const key = process.env.AGENT_TEST_TLS_KEY
    ? resolve(process.env.AGENT_TEST_TLS_KEY)
    : DEFAULT_KEY;
  const openssl = findOpenssl();
  // 已有证书对：能解析出剩余天数且大于 7 天就沿用，避免每次 setup 换证书让
  // 已导出的 NODE_EXTRA_CA_CERTS 失效。找不到 openssl 时信任现有文件。
  if (existsSync(cert) && existsSync(key)) {
    const left = daysLeft(cert, openssl);
    if (openssl === undefined || (left !== null && left > 7)) {
      return { cert, key, created: false };
    }
  }
  if (openssl === undefined) {
    throw new Error(
      "无法生成测试 TLS 证书：找不到 openssl。请安装 Git for Windows（自带 openssl），" +
        "或用 AGENT_TEST_TLS_CERT / AGENT_TEST_TLS_KEY 指向已有的证书对。",
    );
  }
  mkdirSync(dirname(cert), { recursive: true });
  mkdirSync(dirname(key), { recursive: true });
  const config = [
    "[req]",
    "distinguished_name = dn",
    "x509_extensions = ext",
    "prompt = no",
    "[dn]",
    "CN = localhost",
    "[ext]",
    "basicConstraints = critical,CA:TRUE",
    "keyUsage = critical,digitalSignature,keyCertSign",
    "extendedKeyUsage = serverAuth",
    "subjectAltName = DNS:localhost,IP:127.0.0.1",
  ].join("\n");
  mkdirSync(DEFAULT_CERT_DIR, { recursive: true });
  const configPath = resolve(DEFAULT_CERT_DIR, "openssl.cnf");
  writeFileSync(configPath, config);
  try {
    execFileSync(
      openssl,
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "30",
        "-keyout",
        key,
        "-out",
        cert,
        "-config",
        configPath,
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
  } catch (error) {
    throw new Error(
      "生成测试 TLS 证书失败：" + (error instanceof Error ? error.message : String(error)),
    );
  } finally {
    rmSync(configPath, { force: true });
  }
  if (daysLeft(cert, openssl) === null) throw new Error("生成的证书无法解析有效期");
  return { cert, key, created: true };
}
