#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["anthropic==0.125.0", "mcp==1.30.0", "pydantic==2.14.4", "pyyaml==6.0.4", "jsonschema==4.26.0"]
# ///
"""Model-in-the-loop eval: can an agent author a valid Harness (v0 or v1) pipeline using harness_schema?

Starts the built MCP server over stdio (stub API), exposes only the schema/describe tools, lets the model
drill into the schema, then validates the YAML it returns: parse -> JSON Schema -> semantics -> expected types.

  python run_eval.py --version v1 --model claude-haiku-5-5 --mode compact --tag baseline
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from anthropic import AsyncAnthropic, DefaultAsyncHttpxClient
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from pydantic import AnyUrl, BaseModel

from validate import DEFAULT_BUILD, bundled_schema, evaluate

HERE = Path(__file__).resolve().parent
TOOLS = {"harness_schema", "harness_describe"}
MAX_TURNS = 12
SYSTEM = {
    "v0": "You author Harness pipeline YAML. Use harness_schema to look up the pipeline schema as needed. ",
    "v1": "You author Harness v1 (simplified) pipeline YAML. Use harness_schema with resource_type=pipeline_v1 to look up the schema as needed. ",
}
SYSTEM_TAIL = "When done, reply with the complete pipeline YAML in a single ```yaml block and nothing else."


class _Stub(BaseHTTPRequestHandler):
    def _reply(self) -> None:
        body = json.dumps({"status": "SUCCESS", "data": {"content": [], "totalElements": 0}}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = _reply

    def log_message(self, *_: object) -> None:
        pass


class _SkillsListRequest(BaseModel):
    method: str = "skills/list"
    params: dict = {}


class _SkillsListResult(BaseModel):
    skills: list[dict] = []


OPEN_SKILL_FILE_TOOL = {
    "name": "open_skill_file",
    "description": "Read a skill's SKILL.md or one of its manifest supporting files (e.g. skill://<name>/SKILL.md or skill://<name>/modules/v1.md).",
    "input_schema": {
        "type": "object",
        "properties": {"uri": {"type": "string", "description": "skill:// URI from the available skills catalog or active skill manifest"}},
        "required": ["uri"],
    },
}


async def fetch_skills_catalog(session: ClientSession) -> list[dict]:
    res = await session.send_request(_SkillsListRequest(), _SkillsListResult)
    return res.skills


async def run_case(client, session, model, tools, system_prompt, task, version, build):
    messages = [{"role": "user", "content": task["prompt"]}]
    calls, usage, final = [], {"input": 0, "output": 0}, ""
    for _ in range(MAX_TURNS):
        resp = await client.messages.create(model=model, max_tokens=8000, system=system_prompt, messages=messages, tools=tools)
        u = resp.usage
        usage["input"] += u.input_tokens + (u.cache_read_input_tokens or 0) + (u.cache_creation_input_tokens or 0)
        usage["output"] += u.output_tokens
        messages.append({"role": "assistant", "content": [b.model_dump(exclude_none=True) for b in resp.content]})
        uses = [b for b in resp.content if b.type == "tool_use"]
        final = "".join(b.text for b in resp.content if b.type == "text")
        if not uses:
            break
        results = []
        for tu in uses:
            args = tu.input if isinstance(tu.input, dict) else {}
            try:
                if tu.name == "open_skill_file":
                    rr = await session.read_resource(AnyUrl(str(args.get("uri", ""))))
                    text, is_error = "".join(getattr(c, "text", "") for c in rr.contents), False
                else:
                    r = await session.call_tool(tu.name, args)
                    text = "".join(getattr(p, "text", "") for p in r.content)
                    is_error = bool(getattr(r, "isError", None) or getattr(r, "is_error", False))
            except Exception as exc:
                text, is_error = f"client error: {exc}", True
            calls.append({"name": tu.name, "args": args, "bytes": len(text.encode("utf-8")), "is_error": is_error})
            results.append({"type": "tool_result", "tool_use_id": tu.id, "content": text or "(empty)", "is_error": is_error})
        messages.append({"role": "user", "content": results})
    verdict = evaluate(final, task, version, build)
    schema_calls = [c for c in calls if c["name"] != "open_skill_file"]
    skill_calls = [c for c in calls if c["name"] == "open_skill_file"]
    skill_uris = [str(c["args"].get("uri", "")) for c in skill_calls]
    dual_version_read = any("/v0.md" in u for u in skill_uris) and any("/v1.md" in u for u in skill_uris)
    return {"id": task["id"], "difficulty": task["difficulty"], **verdict, "schema_calls": len(schema_calls),
            "schema_bytes": sum(c["bytes"] for c in schema_calls), "skill_reads": len(skill_calls),
            "skill_bytes": sum(c["bytes"] for c in skill_calls), "dual_version_read": dual_version_read,
            "tool_calls": calls, "final": final}, usage


def build_anthropic_client(model: str) -> tuple[AsyncAnthropic, str]:
    key = (os.environ.get("ANTHROPIC_API_KEY") or "").strip()
    base_url = (os.environ.get("ANTHROPIC_BASE_URL") or "").strip() or None
    if base_url and key.startswith(("pat.", "sat.")):
        async def _rewrite(req):
            req.headers.pop("authorization", None)
            req.headers["anthropic-version"] = os.environ.get("ANTHROPIC_API_VERSION", "vertex-2023-10-16")
            req.headers["x-api-key"] = key
            req.headers.setdefault("x-source", "harness-evals")
            req.headers.setdefault("x-source-class", "LocalDev")

        wire_model = model if "/" in model else f"online/anthropic/{model}"
        http_client = DefaultAsyncHttpxClient(event_hooks={"request": [_rewrite]}, timeout=180.0)
        return AsyncAnthropic(api_key="unused", base_url=base_url, http_client=http_client), wire_model
    return AsyncAnthropic(), model


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--version", choices=["v0", "v1"], default="v0")
    ap.add_argument("--mode", choices=["full", "compact"], default="compact")
    ap.add_argument("--skills", choices=["off", "on"], default="off", help="Enable SEP-2640 Skills over MCP discovery & progressive reads")
    ap.add_argument("--model", default="claude-haiku-5-5")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--repeats", type=int, default=1)
    ap.add_argument("--concurrency", type=int, default=3)
    ap.add_argument("--tag", default="baseline")
    ap.add_argument("--build", type=Path, default=DEFAULT_BUILD)
    args = ap.parse_args()
    if args.repeats < 1 or args.concurrency < 1 or args.limit < 0:
        ap.error("repeats and concurrency must be positive; limit must be nonnegative")
    _, schema_hash = bundled_schema(args.version, args.build)

    tasks = [json.loads(l) for l in (HERE / f"tasks-{args.version}.jsonl").read_text().splitlines() if l.strip()]
    if args.limit:
        tasks = tasks[: args.limit]
    tasks = [{**t, "id": t["id"] if r == 0 else f"{t['id']}#{r}"} for r in range(args.repeats) for t in tasks]

    srv = HTTPServer(("127.0.0.1", 0), _Stub)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    env = {"PATH": os.environ["PATH"], "HARNESS_API_KEY": "pat.acct.tok.secret", "HARNESS_ACCOUNT_ID": "acct",
           "HARNESS_BASE_URL": f"http://127.0.0.1:{srv.server_port}", "HARNESS_ALLOW_HTTP": "true",
           "HARNESS_SCHEMA_MODE": args.mode, "HARNESS_MCP_SKILLS": "auto" if args.skills == "on" else "off",
           "LOG_LEVEL": "error"}
    params = StdioServerParameters(command="node", args=[str(args.build)], env=env)
    client, wire_model = build_anthropic_client(args.model)

    async with stdio_client(params) as (r, w), ClientSession(r, w) as session:
        await session.initialize()
        listed = (await session.list_tools()).tools
        tools = [
            {"name": t.name, "description": t.description or "", "input_schema": getattr(t, "inputSchema", None) or getattr(t, "input_schema", {})}
            for t in listed
            if t.name in TOOLS
        ]
        system_prompt = SYSTEM[args.version] + SYSTEM_TAIL
        if args.skills == "on":
            skills_cat = await fetch_skills_catalog(session)
            if not any(s["frontmatter"]["name"] == "harness-pipelines" for s in skills_cat):
                raise RuntimeError("--skills on requires harness-pipelines in skills/list")
            tools.append(OPEN_SKILL_FILE_TOOL)
            cat_lines = "\n".join(f"- {s['frontmatter']['name']} ({s['uri']}): {s['frontmatter']['description']}" for s in skills_cat)
            system_prompt += f"\n\nAvailable MCP Skills (load via open_skill_file when relevant):\n{cat_lines}"
        sem = asyncio.Semaphore(args.concurrency)

        async def one(t):
            async with sem:
                return await run_case(client, session, wire_model, tools, system_prompt, t, args.version, args.build)

        started = time.time()
        results = await asyncio.gather(*(one(t) for t in tasks))

    rows = [r for r, _ in results]
    n = len(rows)
    pct = lambda k: round(100 * sum(1 for r in rows if r[k]) / n, 1)
    summary = {"version": args.version, "model": args.model, "mode": args.mode, "skills": args.skills, "tag": args.tag, "n": n,
               "schema_sha256": schema_hash, "has_yaml": pct("has_yaml"), "parses": pct("parses"), "schema_valid": pct("schema_valid"),
               "semantic_valid": pct("semantic_valid"), "types_ok": pct("types_ok"),
               "all_pass": round(100 * sum(1 for r in rows if r["schema_valid"] and r["semantic_valid"] and r["types_ok"]) / n, 1),
               "schema_calls_per_task": round(sum(r["schema_calls"] for r in rows) / n, 2),
               "schema_bytes_per_task": round(sum(r["schema_bytes"] for r in rows) / n),
               "skill_reads_per_task": round(sum(r["skill_reads"] for r in rows) / n, 2),
               "skill_bytes_per_task": round(sum(r["skill_bytes"] for r in rows) / n),
               "dual_version_read_pct": pct("dual_version_read"),
               "input_tokens_per_task": round(sum(u["input"] for _, u in results) / n),
               "output_tokens_per_task": round(sum(u["output"] for _, u in results) / n),
               "seconds": round(time.time() - started)}
    out = HERE / "results" / f"{args.model}_{args.version}_{args.mode}_{args.tag}_skills-{args.skills}.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps({"summary": summary, "cases": rows}, indent=2))
    print(json.dumps(summary, indent=2))
    for r in rows:
        if not (r["schema_valid"] and r["semantic_valid"] and r["types_ok"]):
            print(f"FAIL {r['id']}: yaml={r['has_yaml']} schema={r['schema_error']} sem={r['semantic_errors']} missing={r['missing_types']}")


if __name__ == "__main__":
    asyncio.run(main())
