---
name: harness-platform-conventions
description: >-
  Use when resolving scope, identifiers or secret references across Harness YAML entities.
  Do NOT use for simple reads or execution diagnosis.
license: Apache-2.0
compatibility: Requires harness-mcp-server (>= 3.2.0)
metadata:
  author: Harness
  version: 1.0.0
  mcp-server: harness-mcp-server
  summary: Naming, scope, reference, secret, and schema rules for Harness YAML authoring
  toolsets-mode: any
  toolsets: pipelines,templates,services,environments,infrastructure,connectors,secrets,governance
  requires-write: "true"
---

# Harness YAML

Check [scope](references/scope-resolution.md) and [schema](references/schema-validation-loop.md) before writes. Never send secret values. In v0 use `<+secrets.getValue("my_secret")>` in expressions, but bare scoped IDs such as `org.my_secret` in connector credential references.
