import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const entry = resolve(__dirname, "../../build/index.js");
const built = existsSync(entry);

function initialize(path: string): Promise<string> {
  return new Promise((resolveP, reject) => {
    const child = spawn(process.execPath, [path], {
      env: { ...process.env, HARNESS_API_KEY: "pat.acct.tok.secret" },
      stdio: ["pipe", "pipe", "ignore"],
    });
    let out = "";
    const timer = setTimeout(() => { child.kill(); reject(new Error(`no response, stdout=${out}`)); }, 15000);
    child.stdout.on("data", (d) => {
      out += d;
      if (out.includes("\n")) { clearTimeout(timer); child.kill(); resolveP(out); }
    });
    child.on("exit", () => { clearTimeout(timer); if (!out) reject(new Error("exited without responding")); });
    child.stdin.write(JSON.stringify({
      jsonrpc: "2.0", id: 1, method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } },
    }) + "\n");
  });
}

// Regression: npx / npm bin shims launch build/index.js through a symlink; the
// entrypoint guard must still start the server (3.2.43 exited silently).
describe.skipIf(!built)("stdio entrypoint", () => {
  let dir: string;
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "harness-bin-")); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("starts when run directly", async () => {
    expect(await initialize(entry)).toContain('"protocolVersion"');
  }, 20000);

  it("starts when launched through a symlink", async () => {
    const link = join(dir, "harness-mcp-v2");
    symlinkSync(entry, link);
    expect(await initialize(link)).toContain('"protocolVersion"');
  }, 20000);
});
