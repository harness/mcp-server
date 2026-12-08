# Pipeline Runtime Input Resolution, Dynamic Runs, and Approvals

## 1. Determine Dialect When Unknown

Call `harness_get(resource_type="pipeline_v1")` and check `version` (`"0"` vs `"1"`).

## 2. Running a v0 Pipeline (`resource_type="pipeline"`)

1. Inspect required `<+input>` fields via `harness_get(resource_type="runtime_input_template", resource_id="<pipeline_id>")` (for remote Git pipelines, pass `params={"store_type": "REMOTE", "branch": "<pipeline_branch>", "repo_name": "<repo>", "connector_ref": "<conn>"}`).
2. For template-backed inputs, list saved sets via `harness_list(resource_type="input_set", filters={"pipeline_id": "<pipeline_id>"})`.
3. Call `harness_execute(resource_type="pipeline", action="run")` with `inputs` (`branch`, `tag`, `pr_number`, `commit_sha` shorthands auto-expand), optional `input_set_ids`, and matching remote Git `params` (`pipeline_branch`, `store_type`, `repo_name`, `connector_ref`) when loading remote YAML.
4. For dynamic YAML against a shell with dynamic execution enabled, call `harness_execute(resource_type="pipeline_dynamic_execution", action="run")` with fully resolved `body={"yaml": "..."}`.

## 3. Running a v1 Pipeline (`resource_type="pipeline_v1"`)

1. Fetch declared `${{ inputs.* }}` parameters via `harness_get(resource_type="runtime_input_template_v1", resource_id="<pipeline_id>")`.
2. Call `harness_execute(resource_type="pipeline_v1", action="run")` passing named values in top-level `inputs` (the server wraps them into `inputs_yaml` automatically).

## 4. Interrupts & Manual Approvals

- **Interrupt:** `harness_execute(resource_type="execution", action="interrupt")` with `params={"interrupt_type": "AbortAll"}` (or `"UserMarkedFailure"`).
- **Approvals:** List via `harness_list(resource_type="approval_instance")`, inspect `harness_describe(resource_type="approval_instance", operation="execute")`, then invoke `harness_execute`.
