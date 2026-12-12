# Pipeline execution

For unknown versions get `pipeline_v1` by ID and check `version`.

- **v0:** Get `runtime_input_template` by pipeline ID. For saved sets list `input_set` with `filters.pipeline_id`. Run `pipeline` with resolved `inputs` and optional `input_set_ids`. For remote YAML match repository, connector and branch on both reads and runs (`branch` on template, `pipeline_branch` on run). For enabled dynamic execution only, submit fully resolved YAML in `body.yaml` to `pipeline_dynamic_execution`.
- **v1:** Get `runtime_input_template_v1` by pipeline ID. Run `pipeline_v1` with named values in top-level `inputs`.

Use `resource_id` for the pipeline on runs and the execution on interrupts. Check interrupt options with `harness_describe`. For approvals inspect `harness_list(resource_type="approval_instance", filters={"execution_id":"<execution_id>","approval_status":"WAITING"})` before acting on the chosen approval.
