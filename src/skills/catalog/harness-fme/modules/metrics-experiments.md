# Metrics and experiments

Match the hypothesis, units and traffic type to existing metrics. Primary metrics need PER spread; ACROSS is for monitoring. Verify base, filter and trigger events: visibility within 30 days is not live delivery. Confirm direction and owners before creating; never auto-attach.

Check baseline and comparison treatments against the live, unkilled flag definition and positive allocations in the chosen environment. Check active and paused experiments. For AI configs verify variation IDs instead of using flag endpoints.

## Interpret one experiment

Get `fme_experiment` and applied `fme_experiment_settings` by ID. Read `harness_list(resource_type="fme_experiment_result", filters={"experiment_id":"<id>"})` and `harness_execute(resource_type="fme_experiment_result", action="summary", params={"experiment_id":"<id>"})`.

- Require matching non-null `calculatedAt`; retry mismatches. For each comparison check sample counts and SRM. Failed SRM means INVALID_SRM: report a data quality concern, no direction.
- Missing, duplicate or mismatched key/supporting metric pairs, insufficient samples or unresolved timestamps mean NEED_MORE_DATA and a data quality concern. Label raw alerts untrusted.
- Otherwise report guardrail failures separately. Key success plus any in-scope failure is MIXED. WINNER requires nonempty key metrics and all succeeding. Key failure means REGRESSION. Pending normality, no data or failed calculations need more data; otherwise no winner. Fixed-horizon wins before the review period are preliminary.
