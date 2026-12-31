import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function optionalDate(description: string) {
  return z.string()
    .regex(DATE_PATTERN, "Date must use YYYY-MM-DD format")
    .refine((value) => {
      const parsed = new Date(`${value}T00:00:00.000Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    }, "Date must be a real calendar date")
    .optional()
    .describe(description);
}

function reviewWindow(startDate?: string, endDate?: string): { startDate: string; endDate: string } {
  if ((startDate === undefined) !== (endDate === undefined)) throw new Error("startDate and endDate must be supplied together");
  const now = Date.now();
  const resolved = {
    startDate: startDate ?? new Date(now - 30 * DAY_MS).toISOString().slice(0, 10),
    endDate: endDate ?? new Date(now).toISOString().slice(0, 10),
  };
  if (resolved.startDate > resolved.endDate) throw new Error("startDate must be on or before endDate");
  return resolved;
}

export function registerCommitmentUtilizationPrompt(server: McpServer): void {
  server.registerPrompt(
    "commitment-utilization-review",
    {
      description: "Analyze reserved instance and savings plan utilization to find waste and optimize commitments",
      argsSchema: z.object({
        projectId: z.string().optional().describe("Project context only; commitment APIs are account-scoped"),
        startDate: optionalDate("Review start date (YYYY-MM-DD); supply with endDate, or omit both for the trailing 30 days"),
        endDate: optionalDate("Review end date (YYYY-MM-DD); supply with startDate, or omit both for the trailing 30 days"),
      }),
    },
    async ({ startDate, endDate }) => {
      const window = reviewWindow(startDate, endDate);
      return {
        messages: [{
          role: "user" as const,
          content: {
            type: "text" as const,
            text: `Analyze commitment utilization (reserved instances, savings plans) and recommend optimizations.

Commitment data is account-scoped; projectId does not filter Lightwing results.
Review window: ${window.startDate} through ${window.endDate} (an explicit trailing-30-day window unless startDate/endDate were supplied).
All calls default to AWS EC2. To analyze another supported service, include body: { service: "<service>" } inside params on every call; use harness_describe for valid services.

Steps:
1. **Coverage analysis**: Call harness_get with resource_type="cost_commitment", params={aspect: "coverage", start_date: "${window.startDate}", end_date: "${window.endDate}"} to see what percentage of compute is covered by commitments
2. **Utilization check**: Call harness_get with resource_type="cost_commitment", params={aspect: "utilisation", start_date: "${window.startDate}", end_date: "${window.endDate}"} to see how well existing commitments are being used
3. **Savings realized**: Call harness_get with resource_type="cost_commitment", params={aspect: "savings", start_date: "${window.startDate}", end_date: "${window.endDate}"} to quantify actual savings from commitments
4. **Detailed analysis**: Call harness_get with resource_type="cost_commitment", params={aspect: "analysis", start_date: "${window.startDate}", end_date: "${window.endDate}"} for detailed breakdown by commitment type
5. **Present findings**:
   - **Utilization rate**: Percentage of commitments being used (target >80%)
   - **Coverage rate**: Percentage of eligible compute covered (identify gaps)
   - **Wasted spend**: Dollar value of underutilized commitments
   - **Recommendations**:
     - Right-size existing commitments
     - Purchase additional commitments for uncovered high-usage resources
     - Convert commitment types (RI → Savings Plan) where beneficial
     - Let low-utilization commitments expire`,
          },
        }],
      };
    },
  );
}
