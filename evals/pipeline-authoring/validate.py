"""Score authored pipeline YAML against the same schema as the built MCP server."""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
from functools import lru_cache
from pathlib import Path

import yaml
from jsonschema import Draft7Validator
from jsonschema.exceptions import best_match

DEFAULT_BUILD = Path(__file__).resolve().parents[2] / "build" / "index.js"


@lru_cache(maxsize=2)
def bundled_schema(version: str, build: Path = DEFAULT_BUILD) -> tuple[Draft7Validator, str]:
    path = build.resolve().parent / "data" / "schemas" / version / "pipeline.js"
    if not path.is_file():
        raise FileNotFoundError(f"Missing {path}; run pnpm build first")
    content = subprocess.check_output([
        "node", "--input-type=module", "-e",
        "process.stdout.write(JSON.stringify((await import(process.argv[1])).default))",
        path.as_uri(),
    ])
    return Draft7Validator(json.loads(content)), hashlib.sha256(content).hexdigest()


def extract_yaml(text: str) -> str | None:
    blocks = re.findall(r"```(?:ya?ml)?\s*\n(.*?)```", text, re.S)
    return max(blocks, key=len) if blocks else None


def _steps(execution: dict | None):
    for item in (execution or {}).get("steps", []) or []:
        if "step" in item:
            yield item["step"]
        elif "parallel" in item:
            for p in item["parallel"] or []:
                if "step" in p:
                    yield p["step"]
        elif "stepGroup" in item:
            yield from _steps({"steps": item["stepGroup"].get("steps", [])})


def _stages(pipeline: dict):
    for item in pipeline.get("stages", []) or []:
        if "stage" in item:
            yield item["stage"]
        elif "parallel" in item:
            for p in item["parallel"] or []:
                if "stage" in p:
                    yield p["stage"]


def semantic_errors(doc: dict) -> list[str]:
    errs: list[str] = []
    pipeline = doc.get("pipeline", {})
    stage_ids = [s.get("identifier") for s in _stages(pipeline)]
    dup = {i for i in stage_ids if stage_ids.count(i) > 1}
    if dup:
        errs.append(f"duplicate stage identifiers: {sorted(dup)}")
    for s in _stages(pipeline):
        ids = [st.get("identifier") for st in _all_steps_v0(s)]
        dup = {i for i in ids if ids.count(i) > 1}
        if dup:
            errs.append(f"duplicate step identifiers in stage {s.get('identifier')}: {sorted(dup)}")
    errs += _expression_refs_v0(pipeline)
    return errs


def _expression_refs_v0(pipeline: dict) -> list[str]:
    """<+pipeline.stages.X[.spec.execution.steps.Y]> and <+pipeline.variables.V> must name things that exist."""
    stages = {s.get("identifier"): s for s in _stages(pipeline)}
    var_names = {v.get("name") for v in pipeline.get("variables", []) or [] if isinstance(v, dict)}
    errs: list[str] = []
    text = json.dumps(pipeline)
    for sid, stepid in re.findall(r"<\+pipeline\.stages\.(\w+)(?:\.spec\.execution\.steps\.(\w+))?", text):
        if sid not in stages:
            errs.append(f"expression references unknown stage {sid!r}")
        elif stepid:
            ids = {st.get("identifier") for st in _all_steps_v0(stages[sid])}
            if stepid not in ids:
                errs.append(f"expression references unknown step {stepid!r} in stage {sid!r}")
    for name in re.findall(r"<\+pipeline\.variables\.(\w+)", text):
        if name not in var_names:
            errs.append(f"expression references undefined pipeline variable {name!r}")
    return errs


def _evaluate(text: str, task: dict, validator: Draft7Validator, semantics, types_missing) -> dict:
    out = {"has_yaml": False, "parses": False, "schema_valid": False, "semantic_valid": False, "types_ok": False,
           "schema_error": None, "semantic_errors": [], "missing_types": []}
    raw = extract_yaml(text)
    if raw is None:
        return out
    out["has_yaml"] = True
    try:
        doc = yaml.safe_load(raw)
        if not isinstance(doc, dict):
            raise ValueError("expected a YAML mapping")
    except Exception as exc:
        out["schema_error"] = f"yaml: {str(exc)[:200]}"
        return out
    out["parses"] = True
    err = best_match(validator.iter_errors(doc))
    if err is None:
        out["schema_valid"] = True
    else:
        out["schema_error"] = f"{'/'.join(map(str, err.absolute_path))}: {err.message[:200]}"
    try:
        out["semantic_errors"] = semantics(doc)
        out["missing_types"] = types_missing(doc, task)
    except (AttributeError, TypeError, KeyError) as exc:
        if out["schema_valid"]:
            raise
        out["semantic_errors"] = [f"invalid document shape: {exc}"]
        return out
    out["semantic_valid"] = not out["semantic_errors"]
    out["types_ok"] = not out["missing_types"]
    return out


def _all_steps_v0(stage: dict):
    """Steps in execution.steps and execution.rollbackSteps."""
    execution = (stage.get("spec") or {}).get("execution") or {}
    yield from _steps(execution)
    yield from _steps({"steps": execution.get("rollbackSteps")})


def _missing_v0(doc: dict, task: dict) -> list[str]:
    pipeline = doc.get("pipeline", {}) if isinstance(doc, dict) else {}
    have_stages = {s.get("type") for s in _stages(pipeline)}
    have_steps = {st.get("type") for s in _stages(pipeline) for st in _all_steps_v0(s)}
    return [t for t in task["expected_stages"] if t not in have_stages] + [t for t in task["expected_steps"] if t not in have_steps]


# ---- v1: stages[].{id,steps}, steps carry a kind key (run, approval, wait, ...); needs references stage ids ----
def _walk_v1(node):
    """Yield every dict in a subtree."""
    if isinstance(node, dict):
        yield node
        for v in node.values():
            yield from _walk_v1(v)
    elif isinstance(node, list):
        for v in node:
            yield from _walk_v1(v)


def _stages_v1(pipeline: dict):
    for s in pipeline.get("stages", []) or []:
        if isinstance(s, dict):
            if "steps" in s or "id" in s:
                yield s
            for key in ("parallel", "group"):
                inner = s.get(key)
                inner = inner.get("stages") if isinstance(inner, dict) else inner
                for t in inner or []:
                    if isinstance(t, dict):
                        yield t


def _step_dicts_v1(stage: dict):
    dicts = [d for d in _walk_v1(stage.get("steps") or []) if "id" in d]
    # a step wrapper and its own `group` body may repeat the id; ambiguous in the schema, so count it once
    inner = {id(d["group"]) for d in dicts if isinstance(d.get("group"), dict) and d["group"].get("id") == d["id"]}
    return [d for d in dicts if id(d) not in inner]


def semantic_errors_v1(doc: dict) -> list[str]:
    errs: list[str] = []
    pipeline = doc.get("pipeline", {}) if isinstance(doc, dict) else {}
    stages = list(_stages_v1(pipeline))
    ids = [s.get("id") for s in stages]
    dup = {i for i in ids if ids.count(i) > 1}
    if dup:
        errs.append(f"duplicate stage ids: {sorted(dup)}")
    for s in stages:
        sids = [d["id"] for d in _step_dicts_v1(s)]
        dup = {i for i in sids if sids.count(i) > 1}
        if dup:
            errs.append(f"duplicate step ids in stage {s.get('id')}: {sorted(dup)}")
        needs = s.get("needs")
        for n in ([needs] if isinstance(needs, str) else needs or []):
            if n not in ids:
                errs.append(f"stage {s.get('id')} needs unknown stage {n!r}")
            elif n == s.get("id"):
                errs.append(f"stage {s.get('id')} needs itself")
    return errs


def _missing_v1(doc: dict, task: dict) -> list[str]:
    pipeline = doc.get("pipeline", {}) if isinstance(doc, dict) else {}
    stage_keys = {k for s in _stages_v1(pipeline) for k in s}
    step_keys = {k for s in _stages_v1(pipeline) for d in _walk_v1(s.get("steps") or []) for k in d}
    anywhere = stage_keys | step_keys   # e.g. timeout / on-failure may sit on the stage or on a step
    return [k for k in task["expected_stage_keys"] if k not in anywhere] + [k for k in task["expected_step_keys"] if k not in anywhere]


def evaluate(text: str, task: dict, version: str = "v0", build: Path = DEFAULT_BUILD) -> dict:
    validator, _ = bundled_schema(version, build)
    if version == "v1":
        return _evaluate(text, task, validator, semantic_errors_v1, _missing_v1)
    return _evaluate(text, task, validator, semantic_errors, _missing_v0)
