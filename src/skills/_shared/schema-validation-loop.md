# Before a YAML write

1. Verify referenced entities exist; ask once on missing or ambiguous prerequisites and never invent IDs or substitute unrequested `<+input>`.
2. Leave confirmation to the host. On validation failure, inspect the failing schema `path`, correct it and retry once.
