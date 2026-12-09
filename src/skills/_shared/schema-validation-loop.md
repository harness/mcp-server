# Schema Discovery and Validation Loop

Never guess required YAML properties from memory. Always verify field shapes against the connected MCP server's live metadata and schemas before calling `harness_create` or `harness_update`.

## 1. Discover Operations and Entity Schema

1. Call `harness_describe(resource_type="<type>", operation="create")` (or `"update"`) to inspect `scope`, `identifierFields`, `inputShorthands`, and `bodySchema`.
2. For YAML-backed entities (`pipeline`, `pipeline_v1`, `template`, `template_v1`, `trigger`, `input_set`, `connector`, `service`, `environment`, `infrastructure`, `secret`, `release_process`, `release_activity`), call `harness_schema(resource_type="<type>")` and drill down with `path` until every required property and enum value on your chosen subtype is concrete.

## 2. Verify Prerequisites Before Drafting

- Check every referenced `connectorRef`, `serviceRef`, `environmentRef`, `registryRef`, or secret via `harness_get` or `harness_list` before referencing its identifier in YAML.
- If a required reference does not exist or is ambiguous, stop and ask the user whether to select an existing identifier or create the prerequisite first.
- Never invent placeholder identifiers or substitute runtime inputs unless the user explicitly asked for runtime inputs.

## 3. Execute Mutation and Handle Validation Feedback

1. Call `harness_create` or `harness_update` with the resolved `org_id` / `project_id` (and `resource_scope` when multi-scope) and the complete body; the server or host handles any required confirmation prompt.
2. If the Harness API returns a schema or field validation error, inspect the failing field path with `harness_schema(resource_type="<type>", path="...")`, correct the exact field, and retry once.
