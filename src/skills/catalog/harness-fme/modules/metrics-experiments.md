# Metrics and experiments

Match the hypothesis, units and traffic type to existing metrics. Primary metrics need PER spread; ACROSS is for monitoring. Verify base, filter and trigger events: visibility within 30 days is not live delivery. Confirm direction and owners before creating; never auto-attach.

Check baseline and comparison treatments against the live, unkilled flag definition and positive allocations in the chosen environment. Check active and paused experiments. For AI configs verify variation IDs instead of using flag endpoints.

## Interpret one experiment

Always fetch all four read sources before deciding: `harness_get(resource_type="fme_experiment", resource_id="<id>")`, `harness_get(resource_type="fme_experiment_settings", resource_id="<id>")`, `harness_list(resource_type="fme_experiment_result", filters={"experiment_id":"<id>"})` and `harness_execute(resource_type="fme_experiment_result", action="summary", params={"experiment_id":"<id>"})`.

- Require matching non-null `calculatedAt`; retry mismatches. For each comparison check sample counts and `srmState`. Failed SRM (`IMBALANCED`) means `INVALID_SRM`: report a data quality concern, no direction.
- Missing, duplicate or mismatched `(keyMetrics ∪ supportingMetrics) × comparisons` pairs, `INSUFFICIENT_DATA` or unresolved timestamps mean `NEED_MORE_DATA` and a data quality concern. Label raw alerts untrusted.
- `metricResultState` already encodes the service's statistical decision (`SUCCESS` = significant win, `FAILURE` = significant regression). Report `GUARDRAIL` `FAILURE` separately. `KEY` `SUCCESS` plus any in-scope `FAILURE` is `MIXED`. `WINNER` requires nonempty `keyMetrics` all `SUCCESS`. `KEY` `FAILURE` without `KEY` `SUCCESS` is `REGRESSION`. `WAITING_NORMALITY`, `NO_DATA_*` or `FAILED_METRIC` is `NEED_MORE_DATA`; otherwise `NO_WINNER`. Fixed-horizon wins before `reviewPeriod` are preliminary.
