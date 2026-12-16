# Remote pipelines

For remote writes set `params.store_type=REMOTE`, repository, branch, file path and commit message. Use `connector_ref` for external Git or `is_harness_code_repo=true` without a connector for Harness Code. Before updating, fetch the same branch and repository. Use the returned object and commit IDs for conflict detection. Check operation fields with `harness_describe`.
