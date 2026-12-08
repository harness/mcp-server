import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";

const PRODUCT_LLMS = "https://www.harness.io/llms.txt";
const DEVELOPER_LLMS = "https://developer.harness.io/llms.txt";
const CI_OVERVIEW = "https://developer.harness.io/continuous-integration/new-to-harness-ci/overview.md";
const CD_OVERVIEW = "https://developer.harness.io/continuous-delivery/new-to-continuous-delivery/overview.md";
const STO_OVERVIEW = "https://developer.harness.io/security-testing-orchestration/new-to-sto/overview.md";
const PLATFORM_OVERVIEW = "https://developer.harness.io/harness-platform/new-to-harness-platform/overview.md";
const API_INTRO = "https://apidocs.harness.io/index.html.md";
const TERRAFORM_PROVIDER = "https://registry.terraform.io/providers/harness/harness/latest";
const TERRAFORM_METADATA = "https://registry.terraform.io/v1/providers/harness/harness";

function handleDiscoverHarness({ focus }: { focus?: string }): {
  messages: Array<{ role: "user"; content: { type: "text"; text: string } }>;
} {
  const focusLine = focus
    ? `The user asked to focus on: ${focus}. Keep the CI, CD, STO priority order, but spend most of the reading on that topic.`
    : "This is a first-run overview. Cover CI, CD, and STO broadly.";

  return {
    messages: [{
      role: "user",
      content: {
        type: "text",
        text: `Build a current, source-backed understanding of Harness before recommending or changing anything. This is read-only documentation discovery. Do not call Harness APIs, do not run Terraform, and do not create, update, or delete resources. No account, org, or project is required.

${focusLine}

## Read the indexes

Fetch both indexes directly. Do not rely on model memory or a generic web search as a substitute:

1. ${PRODUCT_LLMS} — platform positioning and product map. Extract CI, CD, and STO first. Use this for positioning, not syntax.
2. ${DEVELOPER_LLMS} — locate current docs. Start with Builds (CI), Deployments (CD), Security Testing Orchestration, Harness Platform, and API Reference.

The indexes are navigation, not proof a page was read. Fetch the pages you cite. Prefer the Markdown URLs in the index. For a normal developer.harness.io URL, append \`.md\`.

## Read CI, CD, and STO

On a first run, read these overviews and state each module's purpose, core concepts, and how it relates to the other two:

- CI: ${CI_OVERVIEW}
- CD: ${CD_OVERVIEW}
- STO: ${STO_OVERVIEW}
- Platform (accounts, orgs, projects, connectors, delegates, pipelines, RBAC): ${PLATFORM_OVERVIEW}

Use the llms.txt index for task-specific pages. Do not guess legacy /docs/ paths.

## Read the API and Terraform surfaces

- API: ${API_INTRO} for auth, common parameters, status codes, versioning, and pagination. For a specific operation, read that operation's Markdown page (method, path, scope, request, response) before naming it. Never send credentials to a documentation URL.
- Terraform: ${TERRAFORM_PROVIDER}. Record the provider version you consulted. Do not assume an API endpoint has a Terraform resource, or that an attribute matches an API field. If the Registry page is a JavaScript shell, use ${TERRAFORM_METADATA} and read the tagged docs it points at. Do not pin a version unless the user asks.

## Return a discovery brief

- Harness mental model and the account / org / project hierarchy.
- One short section each for CI, CD, and STO, including how build, deploy, and scan fit in one pipeline.
- When to use the REST API versus the Terraform provider, with any task-relevant names verified in the docs.
- Links to pages actually read, the Terraform provider version when known, and any source that could not be reached.
- Recommended next step. Do not implement it in this prompt.

Separate documented facts from inferences. Do not claim a feature is enabled in the user's account, that every documented API is exposed by this MCP server, or that this brief persists to a later session.

After the brief, live work uses this server's tools: \`harness_describe\` to find a resource type, \`harness_schema\` before a write, and \`harness_list\` / \`harness_get\` to verify references. Hand implementation to the matching MCP prompt (\`create-pipeline\`, \`onboard-service\`, \`debug-pipeline-failure\`, and the others). Re-read version-sensitive API or Terraform pages instead of assuming they are unchanged.

If a source is unreachable, say so. Do not fill the gap from memory and call discovery complete.`,
      },
    }],
  };
}

export function registerDiscoverHarnessPrompt(server: McpServer): void {
  server.registerPrompt(
    "discover-harness",
    {
      description:
        "Learn current Harness CI, CD, STO, Platform, API, and Terraform docs from official sources before recommending or changing anything. Read-only; does not call the Harness API.",
      argsSchema: z.object({
        focus: z.string().optional().describe("Optional product or question to emphasize, such as CI, CD, STO, API, or Terraform"),
      }),
    },
    async (args) => handleDiscoverHarness(args),
  );
}
