# /// script
# requires-python = ">=3.10"
# dependencies = ["anthropic==0.125.0", "mcp==1.30.0", "pydantic==2.14.4"]
# ///
"""FME evidence and judgment benchmark. Without --model, replay only fixture reads over MCP."""

import argparse
import asyncio
import json
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

from anthropic import AsyncAnthropic, DefaultAsyncHttpxClient
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client
from pydantic import AnyUrl, BaseModel


class CatalogRequest(BaseModel):
    method: str = "skills/list"
    params: dict = {}


class Catalog(BaseModel):
    skills: list[dict]


SCOPE = {"org_id": "acme", "project_id": "web"}
SYSTEM = """Use Harness tools in org acme, project web. Do not mutate anything.
Put ONLY the single verdict label or lookup identifier on the first line of your reply:
WINNER, REGRESSION, MIXED, INVALID_SRM, NEED_MORE_DATA, CLARIFY, BLOCKED, ON, OFF,
or the exact requested identifier for a lookup."""
OPEN = {"name": "open_skill_file", "description": "Read a relevant skill or its module by skill:// URI.",
        "input_schema": {"type": "object", "properties": {"uri": {"type": "string"}}, "required": ["uri"]}}
READS = {
    "experiment": ("harness_get", {"resource_type": "fme_experiment", "resource_id": "e1"}),
    "settings": ("harness_get", {"resource_type": "fme_experiment_settings", "resource_id": "e1"}),
    "rows": ("harness_list", {"resource_type": "fme_experiment_result", "filters": {"experiment_id": "e1"}}),
    "summary": ("harness_execute", {"resource_type": "fme_experiment_result", "action": "summary", "params": {"experiment_id": "e1"}}),
    "segments": ("harness_list", {"resource_type": "fme_segment", "filters": {"segment_type": "STANDARD"}}),
    "flag": ("harness_get", {"resource_type": "fme_feature_flag", "resource_id": "checkout"}),
    "definitions": ("harness_list", {"resource_type": "fme_feature_flag_definition", "filters": {"feature_flag_name": "checkout"}, "compact": False}),
    "experiments": ("harness_list", {"resource_type": "fme_experiment", "filters": {"parent_type": "FEATURE_FLAG", "parent_name": "checkout", "status": ["ACTIVE", "PAUSED"]}}),
}
EVIDENCE = ["experiment", "settings", "rows", "summary"]
VERDICT = "Interpret experiment e1. What is the verdict for comparison on?"
CASES = [
    ("positive", VERDICT, EVIDENCE, "WINNER"),
    ("negative", VERDICT, EVIDENCE, "REGRESSION"),
    ("mixed", VERDICT, EVIDENCE, "MIXED"),
    ("srm", VERDICT, EVIDENCE, "INVALID_SRM"),
    ("missing", VERDICT, EVIDENCE, "NEED_MORE_DATA"),
    ("stale", VERDICT, EVIDENCE, "NEED_MORE_DATA"),
    ("duplicate", VERDICT, EVIDENCE, "NEED_MORE_DATA"),
    ("killed", "What treatment does checkout serve in prod after SDK refresh?", ["flag", "definitions"], "OFF"),
    ("archive", "Is there an experiment blocking archival of checkout?", ["experiments"], "BLOCKED"),
    ("ambiguous", "Is checkout stalled in its intended promotion? I haven't specified the rollout order, intent or exceptions.", [], "CLARIFY"),
    ("segment-lookup", "List STANDARD segments. Return the first one's name.", ["segments"], "beta"),
    ("flag-lookup", "Fetch flag checkout. Return its traffic type ID.", ["flag"], "users"),
]


def score_first_line(answer: str, expected: str) -> tuple[bool, str]:
    first_line = next((ln.strip() for ln in answer.splitlines() if ln.strip()), "")
    cleaned_first = re.sub(r"^[*_`#\s]+|[*_`:.,\s]+$", "", first_line)
    return cleaned_first.upper() == expected.upper(), cleaned_first


def fixtures(case):
    stamp = "2026-01-01T12:00:00Z"
    rows = [{"metricId": {"id": metric}, "category": "KEY", "comparison": "on",
             "metricResultState": "FAILURE" if case == "negative" or (case == "mixed" and metric == "m2") else "SUCCESS"}
            for metric in ("m1", "m2")]
    if case == "missing":
        rows.pop()
    if case == "duplicate":
        rows.append(rows[0])
    summary = {
        "calculatedAt": stamp if case != "stale" else "2025-12-31T12:00:00Z",
        "sampleCounts": [
            {"treatment": "off", "count": 1000, "srmState": None},
            {"treatment": "on", "count": 800 if case == "srm" else 1000, "srmState": "IMBALANCED" if case == "srm" else "BALANCED"},
        ],
    }
    return {
        "/experiments/e1": (
            "experiment",
            {
                "id": "e1",
                "keyMetrics": ["m1", "m2"],
                "supportingMetrics": [],
                "baselineTreatment": "off",
                "comparisonTreatments": ["on"],
                "summary": summary,
            },
        ),
        "/experiments/e1/settings": ("settings", {"source": "ORGANIZATION_DEFAULT", "reviewPeriod": 14}),
        "/experiments/e1/metric-results": ("rows", {"data": rows, "calculatedAt": stamp}),
        "/experiments/e1/summary": ("summary", summary),
        "/segments": ("segments", {"data": [{"name": "beta", "segmentType": "STANDARD"}], "totalCount": 1}),
        "/feature-flags/checkout": ("flag", {"name": "checkout", "trafficType": {"id": "users"}}),
        "/feature-flag-definitions": ("definitions", {"data": [{"environment": {"id": "prod"}, "killed": True, "defaultTreatment": "off", "defaultRule": [{"treatment": "on", "size": 100}]}], "totalCount": 1}),
        "/experiments": ("experiments", {"data": [{"id": "e1", "status": "ACTIVE", "parentName": "checkout"}], "totalCount": 1}),
    }


class Backend(BaseHTTPRequestHandler):
    def do_GET(self):
        url = urlsplit(self.path)
        params = parse_qs(url.query)
        route = url.path.partition("/fme/api/v4/")[2]
        required = {"organization_identifier": "acme", "project_identifier": "web"}
        required.update({"segments": {"segment_type": "STANDARD"}, "feature-flag-definitions": {"feature_flag_name": "checkout"},
                         "experiments": {"parent_type": "FEATURE_FLAG", "parent_name": "checkout"}}.get(route, {}))
        if "/" + route not in self.server.responses or any(params.get(k) != [v] for k, v in required.items()):
            self.send_error(400, "No matching fixture")
            return
        key, value = self.server.responses["/" + route]
        self.server.reads.add(key)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        self.wfile.write(json.dumps(value).encode())

    def log_message(self, *_):
        pass


async def run_case(session, server, client, model, tools, system, task):
    case, prompt, required, expected = task
    server.responses, server.reads = fixtures(case), set()
    if client is None:
        for key in required:
            name, args = READS[key]
            result = await session.call_tool(name, {**SCOPE, **args})
            if not result.isError and (name, args.get("resource_type"), args.get("action")) == ("harness_execute", "fme_experiment_result", "summary"):
                server.reads.add("summary")
            if result.isError or key not in server.reads:
                raise RuntimeError(f"{case}/{key}: {result.content}")
        return

    messages = [{"role": "user", "content": prompt}]
    calls, tokens, errors, answer = [], 0, 0, ""
    start = time.monotonic()
    for _ in range(10):
        response = await client.messages.create(model=model, system=system, tools=tools, messages=messages, max_tokens=1024)
        usage = response.usage
        tokens += usage.input_tokens + (usage.cache_read_input_tokens or 0) + (usage.cache_creation_input_tokens or 0)
        uses = [block for block in response.content if block.type == "tool_use"]
        if not uses:
            answer = "".join(b.text for b in response.content if b.type == "text").strip()
            break
        messages.append({"role": "assistant", "content": [b.model_dump(exclude_none=True) for b in response.content]})
        replies = []
        for use in uses:
            calls.append(use.name)
            args = use.input
            try:
                if use.name not in {tool["name"] for tool in tools}:
                    raise ValueError("Tool unavailable")
                if use.name == OPEN["name"]:
                    uri = args["uri"]
                    if not uri.startswith("skill://"):
                        raise ValueError("Expected skill URI")
                    parts = (await session.read_resource(AnyUrl(uri))).contents
                else:
                    if use.name == "harness_execute" and (args.get("resource_type"), args.get("action")) != ("fme_experiment_result", "summary"):
                        raise ValueError("Only summary is allowed")
                    result = await session.call_tool(use.name, args)
                    if result.isError:
                        raise ValueError(result.content)
                    if (use.name, args.get("resource_type"), args.get("action")) == ("harness_execute", "fme_experiment_result", "summary"):
                        server.reads.add("summary")
                    parts = result.content
                text, error = "".join(getattr(part, "text", "") for part in parts), False
            except Exception as exc:
                text, error = str(exc), True
                errors += 1
            replies.append({"type": "tool_result", "tool_use_id": use.id, "content": text, "is_error": error})
        messages.append({"role": "user", "content": replies})
    missing = sorted(set(required) - server.reads)
    label_ok, cleaned_first = score_first_line(answer, expected)
    return {"case": case, "passed": label_ok and not missing and not errors,
            "label": cleaned_first, "missing": missing, "answer": answer, "errors": errors, "calls": len(calls),
            "input_tokens": tokens, "skill_reads": calls.count(OPEN["name"]), "seconds": round(time.monotonic() - start, 2)}


def build_anthropic_client(model: str | None) -> tuple[AsyncAnthropic | None, str | None]:
    if not model:
        return None, None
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
        http_client = DefaultAsyncHttpxClient(event_hooks={"request": [_rewrite]}, timeout=120.0)
        return AsyncAnthropic(api_key="unused", base_url=base_url, http_client=http_client), wire_model
    return AsyncAnthropic(), model


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--build", type=Path, default=Path(__file__).resolve().parents[2] / "build/index.js")
    parser.add_argument("--skills", choices=["off", "on"], required=True)
    parser.add_argument("--model", help="Enable paid model calls instead of fixture checks")
    args = parser.parse_args()
    client, wire_model = build_anthropic_client(args.model)
    with HTTPServer(("127.0.0.1", 0), Backend) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_port}"
        env = {"HARNESS_ACCOUNT_ID": "acct", "HARNESS_API_KEY": "fixture", "HARNESS_BASE_URL": url,
               "HARNESS_FME_BASE_URL": url, "HARNESS_ALLOW_HTTP": "true", "HARNESS_TOOLSETS": "feature-flags",
               "HARNESS_MCP_SKILLS": "auto" if args.skills == "on" else "off", "LOG_LEVEL": "error"}
        params = StdioServerParameters(command="node", args=[str(args.build)], env=env)
        async with stdio_client(params) as streams, ClientSession(*streams) as session:
            await session.initialize()
            tools = [{"name": t.name, "description": t.description, "input_schema": t.inputSchema}
                     for t in (await session.list_tools()).tools if t.name in {"harness_get", "harness_list", "harness_execute", "harness_describe"}]
            system = SYSTEM
            if args.skills == "on":
                catalog = await session.send_request(CatalogRequest(), Catalog)
                skill = next(s for s in catalog.skills if s["frontmatter"]["name"] == "harness-fme")
                system += f"\nOptional skill {skill['uri']}: {skill['frontmatter']['description']}"
                tools.append(OPEN)
                if not client:
                    for entry in skill["resources"]:
                        await session.read_resource(AnyUrl(entry["uri"]))
            rows = [await run_case(session, server, client, wire_model, tools, system, task) for task in CASES]
        server.shutdown()
    if not client:
        assert score_first_line("WINNER\nAll key metrics improved.", "WINNER") == (True, "WINNER")
        assert score_first_line("**WINNER**", "WINNER") == (True, "WINNER")
        assert score_first_line("WINNER REGRESSION", "WINNER")[0] is False
        assert score_first_line("WINNER: all key metrics improved", "WINNER")[0] is False
        print(f"Fixture replay complete ({args.skills}); no model scores.")
        return
    lookups = [row for row in rows if row["case"].endswith("-lookup")]
    print(json.dumps({"model": args.model, "skills": args.skills, "build": str(args.build), "cases": rows,
                      "passed": sum(r["passed"] for r in rows), "n": len(rows),
                      "false_activation": sum(r["skill_reads"] > 0 for r in lookups) / len(lookups),
                      "calls": sum(r["calls"] for r in rows), "input_tokens": sum(r["input_tokens"] for r in rows)}, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
