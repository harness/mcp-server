#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["pyyaml==6.0.4", "jsonschema==4.26.0"]
# ///
"""Re-score saved results with the current validator, without calling the model.

  python rescore.py results/claude-haiku-5-5_v0_compact_hard.json [--write]
"""
import json
import sys
from pathlib import Path

from validate import bundled_schema, evaluate

HERE = Path(__file__).parent
for path in [a for a in sys.argv[1:] if not a.startswith("--")]:
    data = json.loads(Path(path).read_text())
    version = data["summary"]["version"]
    _, schema_hash = bundled_schema(version)
    data["summary"]["schema_sha256"] = schema_hash
    tasks = {}
    for line in (HERE / f"tasks-{version}.jsonl").read_text().splitlines():
        if line.strip():
            t = json.loads(line)
            tasks[t["id"]] = t
    changed = 0
    for c in data["cases"]:
        v = evaluate(c["final"], tasks[c["id"].split("#")[0]], version)
        changed += any(c[k] != v[k] for k in v)
        c.update(v)
    n = len(data["cases"])
    pct = lambda k: round(100 * sum(1 for c in data["cases"] if c[k]) / n, 1)
    data["summary"].update(schema_valid=pct("schema_valid"), semantic_valid=pct("semantic_valid"), types_ok=pct("types_ok"),
                           all_pass=round(100 * sum(1 for c in data["cases"] if c["schema_valid"] and c["semantic_valid"] and c["types_ok"]) / n, 1))
    s = data["summary"]
    print(f"{version} {s['model']:<18} n={n} all={s['all_pass']}% schema={s['schema_valid']}% sem={s['semantic_valid']}% types={s['types_ok']}% (re-scored, {changed} cases changed; schema {schema_hash})")
    for c in data["cases"]:
        if not (c["schema_valid"] and c["semantic_valid"] and c["types_ok"]):
            print("   FAIL", c["id"], "| schema:", (c["schema_error"] or "")[:90], "| sem:", c["semantic_errors"], "| missing:", c["missing_types"])
    if "--write" in sys.argv:
        Path(path).write_text(json.dumps(data, indent=2))
