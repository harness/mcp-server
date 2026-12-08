# Inline vs Remote (Git Experience) Pipeline Storage

- **Inline (default):** Call `harness_create` / `harness_update` on `pipeline` (v0) or `pipeline_v1` (v1) with YAML `body`.
- **External Git (`params`):** `{ "store_type": "REMOTE", "connector_ref": "git_conn", "repo_name": "org/repo", "branch": "main", "file_path": ".harness/pipeline.yaml", "commit_msg": "Add pipeline" }`.
- **Harness Code (`params`):** Omit `connector_ref` and set `"is_harness_code_repo": true`: `{ "store_type": "REMOTE", "is_harness_code_repo": true, "repo_name": "my_repo", "branch": "main", "file_path": ".harness/pipeline.yaml", "commit_msg": "Add pipeline" }`.
- **Remote updates:** Fetch via `harness_get` first (`params={"branch": "<branch>", "repo_name": "<repo>"}`) and pass `last_object_id` / `last_commit_id` from `gitDetails` / `git_details` for conflict detection.
