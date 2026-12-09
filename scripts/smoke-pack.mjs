#!/usr/bin/env node

/**
 * Packaged-install smoke test.
 *
 * Packs the repo (`npm pack`), installs the tarball into an empty project, and
 * starts the server the way users do: through the npm bin shim
 * (`npx --no-install harness-mcp-v2`). The shim is a symlink, which is exactly
 * where an entrypoint guard that compares unresolved paths silently exits.
 *
 * Checks, with a fake API key and no network access to Harness:
 *   1. stdio: `initialize` is answered within the timeout.
 *   2. http:  `GET /health` is 200 and `POST /mcp` `initialize` is answered.
 *
 * Requires a prior `pnpm build`. Exit 0 = pass, exit 1 = failure.
 */

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TIMEOUT_MS = Number(process.env.SMOKE_PACK_TIMEOUT_MS ?? 60_000);

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "smoke-pack", version: "1.0.0" },
  },
};

const results = [];
function record(name, ok, detail = "") {
  results.push({ name, ok });
  console.error(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} failed (${r.status}):\n${r.stdout}\n${r.stderr}`);
  }
  return r.stdout;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function launch(projectDir, args, env) {
  const child = spawn("npx", ["--no-install", "harness-mcp-v2", ...args], {
    cwd: projectDir,
    env: {
      ...process.env,
      HARNESS_API_KEY: "pat.smoke.test.token",
      HARNESS_BASE_URL: "https://app.harness.io",
      LOG_LEVEL: "error",
      ...env,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const output = { stdout: "", stderr: "", exit: undefined };
  child.stdout.on("data", (d) => (output.stdout += d));
  child.stderr.on("data", (d) => (output.stderr += d));
  child.on("exit", (code, signal) => (output.exit = { code, signal }));
  return { child, output };
}

const tail = (s) => s.trim().split("\n").slice(-5).join(" | ").slice(0, 600);

function describeExit(output) {
  return output.exit
    ? `process exited early (code=${output.exit.code}, signal=${output.exit.signal}); stderr: ${tail(output.stderr)}`
    : `no response within ${TIMEOUT_MS}ms; stderr: ${tail(output.stderr)}`;
}

async function checkStdio(projectDir) {
  const { child, output } = launch(projectDir, [], {});
  try {
    child.stdin.write(`${JSON.stringify(INITIALIZE)}\n`);
    const deadline = Date.now() + TIMEOUT_MS;
    while (Date.now() < deadline && !output.exit) {
      for (const line of output.stdout.split("\n")) {
        try {
          const msg = JSON.parse(line);
          if (msg.id === 1 && msg.result?.serverInfo) {
            return record("stdio: initialize via npx shim", true, `${msg.result.serverInfo.name} ${msg.result.serverInfo.version}`);
          }
        } catch { /* not a complete JSON line yet */ }
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    record("stdio: initialize via npx shim", false, describeExit(output));
  } finally {
    child.kill();
  }
}

async function checkHttp(projectDir) {
  const port = await freePort();
  const { child, output } = launch(projectDir, ["http", "--port", String(port)], {
    HARNESS_MCP_ALLOW_UNAUTHENTICATED_HTTP: "true",
    HOST: "127.0.0.1",
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    const deadline = Date.now() + TIMEOUT_MS;
    let healthy = false;
    while (Date.now() < deadline && !output.exit && !healthy) {
      try {
        healthy = (await fetch(`${base}/health`)).ok;
      } catch { /* not listening yet */ }
      if (!healthy) await new Promise((r) => setTimeout(r, 250));
    }
    if (!healthy) return record("http: /health via npx shim", false, describeExit(output));
    record("http: /health via npx shim", true);

    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify(INITIALIZE),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await res.text();
    const ok = res.status === 200 && text.includes("serverInfo");
    record("http: initialize via npx shim", ok, ok ? "" : `status=${res.status} body=${text.slice(0, 300)}`);
  } finally {
    child.kill();
  }
}

async function main() {
  const work = mkdtempSync(join(tmpdir(), "harness-smoke-pack-"));
  try {
    const packDir = join(work, "pack");
    const projectDir = join(work, "project");
    run("mkdir", ["-p", packDir, projectDir], work);

    run("npm", ["pack", "--pack-destination", packDir, "--ignore-scripts"], ROOT);
    const tgz = readdirSync(packDir).find((f) => f.endsWith(".tgz"));
    if (!tgz) throw new Error("npm pack produced no tarball");

    writeFileSync(join(projectDir, "package.json"), JSON.stringify({ name: "smoke-pack", private: true }));
    run("npm", ["install", "--no-audit", "--no-fund", join(packDir, tgz)], projectDir);
    console.error(`Installed ${tgz} into a clean project`);

    await checkStdio(projectDir);
    await checkHttp(projectDir);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  process.exit(results.length > 0 && results.every((r) => r.ok) ? 0 : 1);
}

main().catch((err) => {
  console.error(`FAIL  smoke-pack crashed: ${err.message}`);
  process.exit(1);
});
