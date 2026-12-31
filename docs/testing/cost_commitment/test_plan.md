# Test Plan: Cost Commitment (`cost_commitment`)

| Field | Value |
|-------|-------|
| **Resource Type** | `cost_commitment` |
| **Display Name** | Cost Commitment |
| **Toolset** | ccm |
| **Scope** | account |
| **Operations** | get |
| **Execute Actions** | landing |
| **Identifier Fields** | aspect |
| **Get Parameters** | aspect, start_date, end_date |
| **Deep Link** | Yes |

## Test Cases

| Test ID | Category | Description | Prompt | Expected Result |
|---------|----------|-------------|--------|-----------------|
| TC-cco-001 | Get | Get commitment coverage | `harness_get(resource_type="cost_commitment", params={aspect: "coverage", start_date: "2026-12-01", end_date: "2026-12-30"})` | Returns compute coverage data for RI/savings plans |
| TC-cco-002 | Get | Get commitment savings | `harness_get(resource_type="cost_commitment", params={aspect: "savings", start_date: "2026-12-01", end_date: "2026-12-30"})` | Returns savings data from commitments |
| TC-cco-003 | Get | Get commitment utilisation | `harness_get(resource_type="cost_commitment", params={aspect: "utilisation", start_date: "2026-12-01", end_date: "2026-12-30"})` | Returns commitment utilisation data |
| TC-cco-004 | Get | Get commitment analysis | `harness_get(resource_type="cost_commitment", params={aspect: "analysis", start_date: "2026-12-01", end_date: "2026-12-30"})` | Returns spend analysis data (v2 endpoint) |
| TC-cco-005 | Get | Get V2 coverage overview | `harness_get(resource_type="cost_commitment", params={aspect: "coverage_overview", start_date: "2026-12-01", end_date: "2026-12-30"})` | Returns V2 coverage overview data |
| TC-cco-006 | Get | Get default coverage with no aspect | `harness_get(resource_type="cost_commitment", params={start_date: "2026-12-01", end_date: "2026-12-30"})` | Returns coverage data using the default aspect |
| TC-cco-007 | Error | Get without required dates | `harness_get(resource_type="cost_commitment", params={aspect: "coverage"})` | Returns a local error requiring start_date and end_date |
| TC-cco-008 | Error | Invalid aspect value | `harness_get(resource_type="cost_commitment", params={aspect: "invalid", start_date: "2026-12-01", end_date: "2026-12-30"})` | Returns an unsupported-aspect error before request I/O |
| TC-cco-009 | Deep Link | Verify deep link in response | `harness_get(resource_type="cost_commitment", params={aspect: "coverage", start_date: "2026-12-01", end_date: "2026-12-30"})` | Response includes deep link to `/ng/account/{accountId}/ce/commitment-orchestration` |
| TC-cco-010 | Edge | Coverage when no commitments exist | `harness_get(resource_type="cost_commitment", params={aspect: "coverage", start_date: "2026-12-01", end_date: "2026-12-30"})` | Returns empty or zero-value coverage |
| TC-cco-011 | Error | Attempt list operation (not supported) | `harness_list(resource_type="cost_commitment")` | Returns error indicating list is not supported |
| TC-cco-012 | Error | Conflicting service casings | `harness_get(resource_type="cost_commitment", params={aspect: "coverage", start_date: "2026-12-01", end_date: "2026-12-30", body: {service: "Amazon Relational Database Service", Service: "Amazon Elastic Compute Cloud - Compute"}})` | Rejects the conflict before request I/O |

## Notes
- `start_date` and `end_date` are required YYYY-MM-DD query parameters for every analytics get.
- Default aspect is `coverage` when omitted; unsupported aspects are rejected.
- Legacy aspects map to `/v1/detail/compute_coverage`, `/v1/detail/savings`, `/v1/detail/commitment_utilisation`, and `/v2/spend/detail`.
- V2 coverage, savings, spend, and utilisation aspects map to their corresponding `/v2` routes.
- `landing` returns the fixed last-30-days account summary without a request body.
- Body service defaults to EC2. Legacy `Service` input is normalized to `service`; matching duplicate inputs emit one field and conflicting values are rejected.
- For `harness_get`, pass the filter object as `params.body`; a top-level `body` argument is not part of the tool's public input schema.
- Deep link: `/ng/account/{accountId}/ce/commitment-orchestration`
