const SENSITIVE_KEYS =
  "webhook[_-]?url|callback[_-]?url|endpoint[_-]?url|private[_-]?key|privateKey|client[_-]?secret|clientSecret|api[_-]?key|apiKey|secret[_-]?key|secretKey|access[_-]?key|accessKey|ssh[_-]?key|sshKey|access[_-]?token|accessToken|refresh[_-]?token|refreshToken|id[_-]?token|idToken|session[_-]?token|sessionToken|authorization|bearer|credentials?|passphrase|encrypted|password|webhook|secret|cookie|token";

const SENSITIVE_KEY_PATTERN = new RegExp(`^(${SENSITIVE_KEYS})$`, "i");

const REDACTED = "[REDACTED]";
const FME_SDK_API_KEY_PATH = "/fme/api/v4/sdk-api-keys";

function redactFields(obj: unknown, depth: number, includeBareKey: boolean): unknown {
  if (depth > 10) return REDACTED;

  if (typeof obj === "string") return obj;
  if (obj === null || obj === undefined) return obj;
  if (typeof obj !== "object") return obj;

  if (Array.isArray(obj)) {
    return obj.map((item) => redactFields(item, depth + 1, includeBareKey));
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key) || (includeBareKey && key.toLowerCase() === "key")) {
      result[key] = REDACTED;
    } else if (typeof value === "object" && value !== null) {
      result[key] = redactFields(value, depth + 1, includeBareKey);
    } else {
      result[key] = value;
    }
  }
  return result;
}

/**
 * Recursively redact values whose keys match sensitive patterns.
 * Returns a new object — the original is never mutated.
 */
export function redactSensitiveFields(obj: unknown, depth = 0): unknown {
  return redactFields(obj, depth, false);
}

/**
 * Inline pattern for key-value pairs in non-JSON text that might contain secrets.
 * Matches patterns like: "token": "[redacted]]", token=[redacted]], authorization: Bearer [redacted], etc.
 * Value capture handles quoted strings (double or single) and unquoted values up to the next delimiter.
 */
const INLINE_SECRET_PATTERN = new RegExp(
  `(["']?(?:${SENSITIVE_KEYS})(?![A-Za-z0-9_-])["']?)[ \\t]*[:=][ \\t]*(?![|>](?:\\s|$))("[^"]*"|'[^']*'|[^,\\n}{\\]]+)`,
  "gi",
);

const INLINE_BARE_KEY_PATTERN = /(\bkey["']?)[ \t]*[:=][ \t]*("[^"]*"|'[^']*'|[^,\n}{\]]+)/gi;

const YAML_BLOCK_SECRET_PATTERN = new RegExp(
  `(^[ \\t]*["']?(?:${SENSITIVE_KEYS})["']?[ \\t]*:[ \\t]*[|>][^\\n]*\\n)(?:[ \\t]+.*(?:\\n|$))+`,
  "gim",
);

function redactJsonStringInternal(jsonStr: string, maxLen: number, includeBareKey: boolean): string {
  try {
    const parsed = JSON.parse(jsonStr);
    const redacted = redactFields(parsed, 0, includeBareKey);
    const out = JSON.stringify(redacted);
    return out.length > maxLen ? out.slice(0, maxLen) + "..." : out;
  } catch {
    let scrubbed = jsonStr
      .replace(YAML_BLOCK_SECRET_PATTERN, `$1  ${REDACTED}\n`)
      .replace(INLINE_SECRET_PATTERN, `$1: ${REDACTED}`);
    if (includeBareKey) scrubbed = scrubbed.replace(INLINE_BARE_KEY_PATTERN, `$1: ${REDACTED}`);
    return scrubbed.length > maxLen ? scrubbed.slice(0, maxLen) + "..." : scrubbed;
  }
}

/**
 * Redact sensitive fields in a JSON string. Returns the redacted string.
 * If parsing fails, scrubs inline sensitive key/value pairs then truncates.
 */
export function redactJsonString(jsonStr: string, maxLen = 1000): string {
  return redactJsonStringInternal(jsonStr, maxLen, false);
}

/** Redact an HTTP body for debug logs, including bare SDK-key fields only on their API path. */
export function redactJsonStringForLog(jsonStr: string, path: string, maxLen = 1000): string {
  const includeBareKey = path === FME_SDK_API_KEY_PATH || path.startsWith(`${FME_SDK_API_KEY_PATH}/`);
  return redactJsonStringInternal(jsonStr, maxLen, includeBareKey);
}
