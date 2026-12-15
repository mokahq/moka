/** How a tool call reads at a glance: its arguments as `key value` pairs, and the gist of its result. */

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function short(value: unknown, n = 48): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === "string") return clip(value.replace(/\s+/g, " "), n);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.length <= 3 && value.every((v) => typeof v !== "object") ? clip(value.map((v) => short(v, 16)).join(", "), n) : `[${value.length} items]`;
  return `{${Object.keys(value as object).length} fields}`;
}

/** Up to `max` arguments, in order, each shortened. */
export function argPairs(input: unknown, max = 4): { pairs: Array<[string, string]>; more: number } {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { pairs: input === undefined || input === null ? [] : [["", short(input)]], more: 0 };
  const entries = Object.entries(input as Record<string, unknown>).filter(([, v]) => v !== undefined);
  return { pairs: entries.slice(0, max).map(([k, v]) => [k, short(v)]), more: Math.max(0, entries.length - max) };
}

/** Flat arguments (no nested objects) read best as a table; others as JSON. */
export function isFlat(input: unknown): input is Record<string, unknown> {
  return !!input && typeof input === "object" && !Array.isArray(input) && Object.values(input).every((v) => v === null || typeof v !== "object" || (Array.isArray(v) && v.every((x) => typeof x !== "object")));
}

/**
 * A result's text: a string, the text parts of an MCP result, or its
 * structured content. Undefined when there's nothing readable (images only, empty).
 */
export function resultText(output: unknown): string | undefined {
  if (output === undefined || output === null) return undefined;
  if (typeof output === "string") return output;
  if (typeof output !== "object") return String(output);
  const o = output as { content?: Array<{ type?: string; text?: string; resource?: { text?: string; uri?: string } }>; structuredContent?: unknown };
  if (Array.isArray(o.content)) {
    const parts = o.content.map((c) => (c?.type === "text" ? c.text : c?.type === "resource" ? (c.resource?.text ?? c.resource?.uri) : c?.type ? `[${c.type}]` : undefined)).filter((t): t is string => !!t);
    if (parts.length) return parts.join("\n");
  }
  if (o.structuredContent !== undefined) return JSON.stringify(o.structuredContent);
  return undefined;
}

/**
 * A result on one line, for the collapsed card: JSON compacted, other text with
 * its lines run together ("Allowed directories:\n/Users/me" → "Allowed directories: /Users/me").
 */
export function resultPreview(output: unknown, n = 90): string | undefined {
  let text = resultText(output)?.trim();
  if (!text) return undefined;
  if (/^[[{]/.test(text)) {
    try {
      text = JSON.stringify(JSON.parse(text));
    } catch {
      // not JSON after all
    }
  }
  return clip(text.replace(/\s+/g, " ").trim(), n);
}
