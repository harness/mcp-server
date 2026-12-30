# APM probe authoring

1. If the user supplies an exact connector or scoped reference, use it directly without listing or searching connectors. Use `account.{id}`, `org.{id}`, or the project identifier as `connector_ref`. Otherwise, use `harness_list` with `resource_type="connector"` and `include_all_connectors_available_at_scope=true`, filtered by monitoring category or Prometheus, Dynatrace, AppDynamics, SignalFX, NewRelic, Datadog, or Splunk. Show name, type, and scope; let the user pick the connector. If connector listing is unavailable, ask for the scoped reference. For GCP Cloud Monitoring use `gcp.service_account_key_ref` and optional `gcp.project_id` instead. For a bare Prometheus URL without a connector, use `promProbe`, not `apmProbe`.
2. Choose a query using `harness_execute` with `resource_type="chaos_probe"`:
   - Start with `action="recommend_apm"` for a natural-language check. Show the expression, direction, and reason; let the user choose. Use `service_id` if the user wants to narrow the recommendation to a discovered service.
   - Use `action="list_apm_queries"` with `connector_ref` to browse the bounded provider catalogue. `nextOffset` advances within the returned set, not necessarily the full catalogue. If the metric isn't shown, try a targeted recommendation or ask the user for the vendor expression; do not assume it doesn't exist.
   - Use an exact vendor expression supplied by the user as-is. Do not invent a connector ID or query. Carry forward `direction`, `aggregation`, `resultField` as `result_field`, and `query.applicationName` as `application_name` when available. Ask for missing AppDynamics application names or New Relic/Splunk Enterprise result fields.
3. Ask for the probe name and whether to use a manual comparator or allow the server to compute it. Preview the payload and wait for explicit confirmation before `action="create_apm"`. Report the returned `probeId` and comparator; explain any `<+input>` runtime fields. Do not recreate the probe to calculate a comparator.

## Existing probe calibration

Use `action="recommend_apm_comparator"` with the existing `body.probeId` and optional `body.lookback`. This is read-only. Report operator, threshold, source, and reasoning or fallback. `<+input>` means no fixed threshold was calculated. A 502 does not establish that the feature is disabled.
