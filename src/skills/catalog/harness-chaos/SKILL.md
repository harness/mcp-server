---
name: harness-chaos
description: >-
  Use when authoring a Harness Chaos APM probe, including choosing an
  observability connector and query. Do NOT use for simple probe lookups,
  listings, or standalone comparator calculations.
license: Apache-2.0
compatibility: Requires harness-mcp-server (>= 3.2.0)
metadata:
  author: Harness
  version: 1.0.0
  mcp-server: harness-mcp-server
  summary: Chaos probe authoring and calibration
  toolsets: chaos
  owns-resources: chaos_probe
  requires-write: "true"
---

# Harness Chaos

Open [APM probes](modules/apm-probes.md) for connector and query selection, probe creation, or comparator calibration. Keep the account, organization, and project consistent across reads and writes.
