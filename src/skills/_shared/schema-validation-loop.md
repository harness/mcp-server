# Before a YAML write

1. Inspect the operation via `harness_describe` and verify required fields and enums with `harness_schema` and `path`.
2. Resolve referenced entities via `harness_get` or `harness_list`. Ask once about missing or ambiguous prerequisites. Never invent IDs or substitute unrequested runtime inputs.
3. Send the full body and resolved scope to `harness_create` or `harness_update`. Leave confirmation to the host. On validation failure, inspect the failing schema path, correct it and retry once.
