/**
 * Build Harness UI deep-link URLs.
 */
export function buildDeepLink(
  baseUrl: string,
  accountId: string,
  template: string,
  params: Record<string, string>,
): string {
  let url = template;
  url = url.replace("{accountId}", accountId);
  for (const [key, value] of Object.entries(params)) {
    url = url.replace(`{${key}}`, encodeURIComponent(value));
  }
  // Strip empty scope segments (e.g. "orgs//projects//" at account level,
  // or "projects//" at org level). Keep the `/all` module segment — NG routes
  // are `/ng/account/{id}/all/settings/...` (account),
  // `/ng/account/{id}/all/orgs/{org}/settings/...` (org), and
  // `/ng/account/{id}/all/orgs/{org}/projects/{project}/settings/...` (project).
  url = url.replace(/\/orgs\/\/projects\/\//, "/");
  url = url.replace(/\/projects\/\//, "/");
  // Ensure base URL doesn't double-slash
  const base = baseUrl.replace(/\/$/, "");
  return `${base}${url}`;
}

/** Result keys whose array value marks a list result; list items get their own links. */
export const LIST_ARRAY_KEYS = ["items", "features", "content", "data", "objects"];

/**
 * deepLinkParamResolver that omits a single-item link unless every named placeholder resolved. Use on
 * resources whose execute actions return job status rather than the entity, so nothing fills the link.
 * List results keep their links only when every item can resolve its own.
 */
export function requireLinkParams(...keys: string[]) {
  return async (ctx: { result: Record<string, unknown>; linkParams: Readonly<Record<string, string>> }): Promise<null | undefined> => {
    const list = LIST_ARRAY_KEYS.map((key) => ctx.result[key]).find(Array.isArray);
    if (list) {
      // Each list item resolves its own link from identifier or name. Items without either (stats
      // rows, for example) would get a link with the placeholder left in, so drop every link.
      const resolvable = (item: unknown): boolean => {
        if (typeof item !== "object" || item === null) return true;
        const record = item as Record<string, unknown>;
        return keys.every((key) => [record[key], record.identifier, record.name].some((v) => typeof v === "string" && v !== ""));
      };
      return list.every(resolvable) ? undefined : null;
    }
    return keys.every((key) => typeof ctx.linkParams[key] === "string" && ctx.linkParams[key] !== "") ? undefined : null;
  };
}

/**
 * Append storeType query param to a deep link if the record has one.
 * Harness UI requires ?storeType=INLINE or ?storeType=REMOTE to resolve correctly.
 */
export function appendStoreType(link: string, record: Record<string, unknown>): string {
  const storeType = record.storeType;
  if (typeof storeType === "string" && storeType) {
    const separator = link.includes("?") ? "&" : "?";
    return `${link}${separator}storeType=${encodeURIComponent(storeType)}`;
  }
  return link;
}

/**
 * Agent details URLs use ?type=custom|system. List/get include both roles;
 * only append when the extracted record has a known role.
 */
export function appendAgentTypeQuery(link: string, record: Record<string, unknown>): string {
  const role = record.role;
  if (role !== "custom" && role !== "system") {
    return link;
  }
  const separator = link.includes("?") ? "&" : "?";
  return `${link}${separator}type=${encodeURIComponent(role)}`;
}
