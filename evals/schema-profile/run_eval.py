#!/usr/bin/env python3
"""Model-in-the-loop eval: does HARNESS_SCHEMA_MODE=compact change how well a model uses the tools?

Starts the built MCP server over stdio against a stub Harness API, gives a model the real tools/list,
and scores the tool calls it makes with harness-evals metrics plus a few deterministic checks.

  ANTHROPIC_API_KEY=... python run_eval.py --mode compact --instructions on --model claude-haiku-5-5
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import statistics
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import ClassVar

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from mcp.types import JSONRPCRequest
from pydantic import BaseModel
from anthropic import AsyncAnthropic, DefaultAsyncHttpxClient

from harness_evals.core.eval_case import EvalCase
from harness_evals.core.types import ToolCall
from harness_evals.metrics.mcp.tool_selection import ToolSelectionAccuracyMetric

HERE = Path(__file__).parent
REPO = HERE.parent.parent
SCOPED_TOOLS = {"harness_list", "harness_get", "harness_create", "harness_update", "harness_delete", "harness_execute", "harness_diagnose"}
MAX_TURNS = 5
DEFAULT_TOOL_RESULT_CHARS = 120_000
SYSTEM = "You are an assistant that operates a Harness account through the provided tools. Use the tools to complete the task. Be concise."


class _Stub(BaseHTTPRequestHandler):
    """Answers every Harness API call with an empty-but-valid success payload."""

    def _reply(self) -> None:
        body = json.dumps({"status": "SUCCESS", "data": {"content": [], "totalElements": 0, "pageIndex": 0}}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = do_PUT = do_DELETE = do_PATCH = _reply

    def log_message(self, *_: object) -> None:
        pass


def start_stub() -> tuple[HTTPServer, int]:
    srv = HTTPServer(("127.0.0.1", 0), _Stub)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_port


# Mirrors the server's near-miss resolution, so a call the server accepts counts as correct.
ALIASES = {"repo": "repository", "repos": "repository", "pr": "pull_request", "exec": "execution", "env": "environment", "svc": "service", "probe": "chaos_probe"}


def canon(key: str, v: object) -> set[str]:
    """Candidate canonical forms of a value; resource_type mirrors the server's alias resolution."""
    s = str(v).strip().lower().replace("-", "_").replace(" ", "_")
    if key != "resource_type":
        return {s}
    stems = [s]
    if s.endswith("ies"):
        stems.append(s[:-3] + "y")
    if s.endswith("es"):
        stems.append(s[:-2])
    if s.endswith("s"):
        stems.append(s[:-1])
    return {x for t in stems for x in (t, ALIASES.get(t, t))}


def find(obj: object, key: str, value: object) -> bool:
    """True if `key: value` appears anywhere in a nested args structure."""
    if isinstance(obj, dict):
        return any((k == key and canon(k, v) & canon(k, value)) or find(v, key, value) for k, v in obj.items())
    if isinstance(obj, list):
        return any(find(v, key, value) for v in obj)
    return False


class _SkillsListRequest(BaseModel):
    name_param: ClassVar[None] = None
    method: str = "skills/list"
    params: dict = {}


class _SkillsListResult(BaseModel):
    skills: list[dict] = []


OPEN_SKILL_FILE_TOOL = {
    "name": "open_skill_file",
    "description": "Read a skill's SKILL.md or one of its manifest supporting files (e.g. skill://<name>/SKILL.md) ONLY when the user's request matches that skill's 'Use when' criteria.",
    "input_schema": {
        "type": "object",
        "properties": {"uri": {"type": "string", "description": "skill:// URI from the available skills catalog"}},
        "required": ["uri"],
    },
}


def is_simple_non_workflow_golden(golden: dict) -> bool:
    """True for single-call routing goldens that do not target multi-step pipeline/FME skill workflows."""
    if golden["read_only"]:
        return True
    exp_args = golden.get("expected_args") or {}
    rt = exp_args.get("resource_type")
    if golden["expected_tool"] == "harness_execute" and rt in {"pipeline", "pipeline_v1"}:
        return False
    return True


def score_case(golden: dict, all_calls: list[dict]) -> dict:
    skill_calls = [c for c in all_calls if c["name"] == "open_skill_file"]
    calls = [c for c in all_calls if c["name"] != "open_skill_file"]
    exp_tool, exp_args = golden["expected_tool"], dict(golden["expected_args"])
    if exp_tool not in SCOPED_TOOLS:
        exp_args = {k: v for k, v in exp_args.items() if k not in ("org_id", "project_id")}

    def matches(call: dict) -> bool:
        return call["name"] == exp_tool and all(find(call["args"], k, v) for k, v in exp_args.items())

    first = calls[0] if calls else None
    errors = " ".join(c["output"] for c in calls if c["is_error"])
    selection = ToolSelectionAccuracyMetric().measure(
        EvalCase(input=golden["prompt"], output="", tool_calls=[ToolCall(name=c["name"], input=c["args"]) for c in calls], expected_tools=[exp_tool])
    )
    wrong_scope = any(
        c["name"] in SCOPED_TOOLS and exp_args.get(k) is not None and c["args"].get(k) not in (None, exp_args[k])
        for c in calls
        for k in ("org_id", "project_id", "resource_scope")
    )
    describe = [c for c in calls if c["name"] == "harness_describe"]
    expected_operation = golden.get("expected_operation")
    # Hit = a describe call asked for the expected operation. A correct call made without any describe is tracked separately (catalog skipped), not counted as a hit.
    if not expected_operation:
        operation_filter_hit = None
        catalog_skipped = None
    else:
        operation_filter_hit = any(c["args"].get("operation") == expected_operation for c in describe)
        catalog_skipped = not describe and any(matches(c) for c in calls)
    return {
        "id": golden["id"],
        "first_call_correct": bool(first and matches(first)),
        "any_call_correct": any(matches(c) for c in calls),
        "tool_selection": selection.value,
        "calls": len(calls),
        "wasted_calls": sum(1 for c in calls if c["is_error"]),
        "category": golden.get("category", "other"),
        "unknown_type_error": "Unknown resource_type" in errors or ("resource_type" in errors and "Invalid" in errors),
        "wrong_scope": wrong_scope,
        "confirm_on_read_only": golden["read_only"] and any(c["args"].get("confirm") is True for c in calls),
        "write_first_call_confirm": (not golden["read_only"]) and bool(first and first["args"].get("confirm") is True),
        "describe_calls": len(describe),
        "describe_with_operation": sum(1 for c in describe if c["args"].get("operation")),
        "describe_response_bytes": sum(len(c["output"]) for c in describe),
        "expected_operation": expected_operation,
        "operation_filter_hit": operation_filter_hit,
        "catalog_skipped": catalog_skipped,
        "skill_reads": len(skill_calls),
        "read_only": bool(golden["read_only"]),
        "simple_request": is_simple_non_workflow_golden(golden),
        "false_skill_activation": bool(golden["read_only"] and len(skill_calls) > 0),
        "simple_request_false_activation": bool(is_simple_non_workflow_golden(golden) and len(skill_calls) > 0),
        "tool_calls": all_calls,
    }


def build_anthropic_client(model: str) -> tuple[AsyncAnthropic, str]:
    key = (os.environ.get("ANTHROPIC_API_KEY") or "").strip()
    base_url = (os.environ.get("ANTHROPIC_BASE_URL") or "").strip() or None
    if base_url and key.startswith(("pat.", "sat.")):
        async def _rewrite(req: object) -> None:
            headers = getattr(req, "headers")
            headers.pop("authorization", None)
            headers["anthropic-version"] = os.environ.get("ANTHROPIC_API_VERSION", "vertex-2023-10-16")
            headers["x-api-key"] = key
            headers.setdefault("x-source", "harness-evals")
            headers.setdefault("x-source-class", "LocalDev")

        wire_model = model if "/" in model else f"online/anthropic/{model}"
        http_client = DefaultAsyncHttpxClient(event_hooks={"request": [_rewrite]}, timeout=120.0)
        return AsyncAnthropic(api_key="unused", base_url=base_url, http_client=http_client), wire_model
    return AsyncAnthropic(), model
def system_blocks(system: str) -> list[dict]:
    return [{"type": "text", "text": system, "cache_control": {"type": "ephemeral"}}]


async def run_case(client: AsyncAnthropic, session: ClientSession, model: str, tools: list[dict], system: str, golden: dict, tool_result_chars: int) -> tuple[dict, dict]:
    messages: list[dict] = [{"role": "user", "content": golden["prompt"]}]
    calls: list[dict] = []
    usage = {"input": 0, "output": 0}
    for _ in range(MAX_TURNS):
        resp = await client.messages.create(model=model, max_tokens=1024, system=system_blocks(system), messages=messages, tools=tools)
        u = resp.usage
        usage["input"] += u.input_tokens + (u.cache_read_input_tokens or 0) + (u.cache_creation_input_tokens or 0)
        usage["output"] += resp.usage.output_tokens
        messages.append({"role": "assistant", "content": [b.model_dump(exclude_none=True) for b in resp.content]})
        tool_uses = [b for b in resp.content if b.type == "tool_use"]
        if not tool_uses:
            break
        results = []
        for tu in tool_uses:
            args = tu.input if isinstance(tu.input, dict) else {}
            try:
                if tu.name == "open_skill_file":
                    rr = await session.read_resource(str(args.get("uri", "")))
                    text = "".join(getattr(c, "text", "") for c in rr.contents)[:tool_result_chars]
                    is_error = False
                else:
                    result = await session.call_tool(tu.name, args)
                    text = "".join(getattr(p, "text", "") for p in result.content)[:tool_result_chars]
                    is_error = bool(getattr(result, "isError", None) or getattr(result, "is_error", False))
            except Exception as exc:  # e.g. client-side outputSchema validation failure
                text, is_error = f"client error: {type(exc).__name__}: {str(exc)[:300]}", True
            calls.append({"name": tu.name, "args": args, "is_error": is_error, "output": text})
            results.append({"type": "tool_result", "tool_use_id": tu.id, "content": text or "(empty)", "is_error": is_error})
        messages.append({"role": "user", "content": results})
    return score_case(golden, calls), usage


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["full", "compact"], required=True)
    ap.add_argument("--instructions", choices=["on", "off"], default="on")
    ap.add_argument("--skills", choices=["off", "on"], default="off", help="Enable SEP-2640 Skills over MCP catalog to measure routing & false-activation rate")
    ap.add_argument("--model", default="claude-haiku-5-5")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--golden-id", action="append", default=[], help="Run only this golden ID; repeat for multiple IDs")
    ap.add_argument("--concurrency", type=int, default=4)
    ap.add_argument("--out", default="")
    ap.add_argument("--repeats", type=int, default=1)
    ap.add_argument("--build", default=str(REPO / "build" / "index.js"))
    ap.add_argument("--tag", default="")
    ap.add_argument("--tool-result-chars", type=int, default=DEFAULT_TOOL_RESULT_CHARS, help="Max characters of a tool result returned to the model. High enough to fit a full harness_describe catalog.")
    args = ap.parse_args()

    goldens = [json.loads(line) for line in (HERE / "goldens.jsonl").read_text().splitlines() if line.strip()]
    if args.golden_id:
        wanted = set(args.golden_id)
        goldens = [g for g in goldens if g["id"] in wanted]
        missing = wanted - {g["id"] for g in goldens}
        if missing:
            ap.error(f"unknown golden ID(s): {', '.join(sorted(missing))}")
    if args.limit:
        goldens = goldens[: args.limit]
    goldens = [{**g, "id": g["id"] if r == 0 else f"{g['id']}#{r}"} for r in range(args.repeats) for g in goldens]

    _, port = start_stub()
    env = {
        **os.environ,
        "HARNESS_API_KEY": "pat.acct.tok.secret",
        "HARNESS_ACCOUNT_ID": "acct",
        "HARNESS_BASE_URL": f"http://127.0.0.1:{port}",
        "HARNESS_ALLOW_HTTP": "true",
        "HARNESS_SCHEMA_MODE": args.mode,
        "HARNESS_MCP_SKILLS": "auto" if args.skills == "on" else "off",
        "LOG_LEVEL": "error",
    }
    env.pop("HARNESS_ORG", None)
    env.pop("HARNESS_PROJECT", None)
    params = StdioServerParameters(command="node", args=[args.build], env=env)
    client, wire_model = build_anthropic_client(args.model)

    async with stdio_client(params) as (r, w), ClientSession(r, w) as session:
        init = await session.initialize()
        listed = (await session.list_tools()).tools
        tools = [
            {"name": t.name, "description": t.description or "", "input_schema": getattr(t, "inputSchema", None) or getattr(t, "input_schema", {})}
            for t in listed
        ]
        schema_bytes = len(json.dumps([t.model_dump(by_alias=True, exclude_none=True) for t in listed]))
        system = SYSTEM + (("\n\n" + init.instructions) if args.instructions == "on" and init.instructions else "")
        skills_frontmatter_bytes = 0
        if args.skills == "on":
            skills_res = await session.send_request(_SkillsListRequest(), _SkillsListResult)
            skills_frontmatter_bytes = len(json.dumps([s.get("frontmatter", {}) for s in skills_res.skills]))
            if skills_res.skills:
                tools.append(OPEN_SKILL_FILE_TOOL)
                cat_lines = "\n".join(
                    f"- {s['frontmatter']['name']} ({s['uri']}): {s['frontmatter']['description']}"
                    for s in skills_res.skills
                )
                system += f"\n\nAvailable MCP Skills (load via open_skill_file ONLY when matching 'Use when'):\n{cat_lines}"

        sem = asyncio.Semaphore(args.concurrency)
        started = time.time()

        async def one(g: dict) -> tuple[dict, dict]:
            async with sem:
                return await run_case(client, session, wire_model, tools, system, g, args.tool_result_chars)

        results = await asyncio.gather(*(one(g) for g in goldens))

    scored = [s for s, _ in results]
    op_scored = [s for s in scored if s["expected_operation"]]
    n = len(scored)
    tin = sum(u["input"] for _, u in results)
    tout = sum(u["output"] for _, u in results)
    read_only_n = sum(1 for s in scored if s["read_only"])
    simple_n = sum(1 for s in scored if s["simple_request"])
    summary = {
        "mode": args.mode,
        "instructions": args.instructions,
        "skills": args.skills,
        "model": args.model,
        "cases": n,
        "read_only_cases": read_only_n,
        "simple_request_cases": simple_n,
        "tools_list_bytes": schema_bytes,
        "skills_frontmatter_bytes": skills_frontmatter_bytes,
        "false_skill_activation_rate": sum(s["false_skill_activation"] for s in scored) / max(1, read_only_n),
        "simple_request_false_activation_count": sum(1 for s in scored if s["simple_request_false_activation"]),
        "simple_request_false_activation_rate": sum(s["simple_request_false_activation"] for s in scored) / max(1, simple_n),
        "any_skill_activation_count": sum(1 for s in scored if s["skill_reads"] > 0),
        "any_skill_activation_rate": sum(1 for s in scored if s["skill_reads"] > 0) / max(1, n),
        "skill_reads_per_task": statistics.mean(s["skill_reads"] for s in scored),
        "wasted_calls_per_task": statistics.mean(s["wasted_calls"] for s in scored),
        "by_category": {c: round(sum(s["any_call_correct"] for s in scored if s["category"] == c) / sum(1 for s in scored if s["category"] == c), 2) for c in sorted({s["category"] for s in scored})},
        "first_call_correct": sum(s["first_call_correct"] for s in scored) / n,
        "any_call_correct": sum(s["any_call_correct"] for s in scored) / n,
        "tool_selection_mean": statistics.mean(s["tool_selection"] for s in scored),
        "calls_per_task": statistics.mean(s["calls"] for s in scored),
        "unknown_type_error_rate": sum(s["unknown_type_error"] for s in scored) / n,
        "wrong_scope_rate": sum(s["wrong_scope"] for s in scored) / n,
        "confirm_on_read_only": sum(s["confirm_on_read_only"] for s in scored),
        "write_first_call_confirm": sum(s["write_first_call_confirm"] for s in scored),
        "input_tokens": tin,
        "output_tokens": tout,
        "input_tokens_per_task": round(tin / n),
        "describe_calls_per_task": statistics.mean(s["describe_calls"] for s in scored),
        "describe_response_bytes_per_task": round(statistics.mean(s["describe_response_bytes"] for s in scored)),
        "describe_operation_filter_rate": (
            sum(s["describe_with_operation"] for s in scored) / sum(s["describe_calls"] for s in scored)
            if sum(s["describe_calls"] for s in scored)
            else 0
        ),
        "operation_filter_hit_rate": (
            sum(s["operation_filter_hit"] for s in op_scored) / len(op_scored) if op_scored else None
        ),
        "catalog_skipped_rate": (
            sum(s["catalog_skipped"] for s in op_scored) / len(op_scored) if op_scored else None
        ),
        "tool_result_chars": args.tool_result_chars,
        "elapsed_s": round(time.time() - started, 1),
    }
    print(json.dumps(summary, indent=2))
    out = args.out or str(HERE / "results" / f"{args.model}_{args.mode}{args.tag}_instr-{args.instructions}_skills-{args.skills}.json")
    Path(out).parent.mkdir(parents=True, exist_ok=True)
    Path(out).write_text(json.dumps({"summary": summary, "cases": scored}, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
