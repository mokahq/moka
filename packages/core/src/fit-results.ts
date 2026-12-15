import type { ModelMessage } from "ai";
import { estimateTokens } from "./budget.js";

/**
 * Tool results that don't fit the model's context window. A page snapshot or a
 * directory tree can be hundreds of thousands of tokens; sent as is, the next
 * request fails (or a local server cuts the prompt without a word). Before each
 * model step, the biggest results are cut down, start and end kept, with a note
 * saying so. The chat and the inspector still have the full result.
 */

/** Tokens estimated at ~4 characters each run low for JSON, YAML and accessibility trees: allow for it. */
const SAFETY = 1.3;
/** A cut result keeps at least this much, so the model still sees what kind of result it was. */
const MIN_KEEP = 1_500;

export interface TrimmedResult {
  tool: string;
  toolCallId: string;
  /** Estimated tokens before and after. */
  from: number;
  to: number;
}

type Output = { type: string; value?: unknown };

function outputText(output: Output): string | undefined {
  switch (output.type) {
    case "text":
    case "error-text":
      return typeof output.value === "string" ? output.value : undefined;
    case "json":
    case "error-json":
      return JSON.stringify(output.value);
    case "content":
      return Array.isArray(output.value) ? output.value.map((p: any) => (p?.type === "text" ? p.text : "")).join("\n") : undefined;
    default:
      return undefined;
  }
}

/** Keep the start (most of it) and the end, with a note in between. */
export function cutText(text: string, keepTokens: number, tool: string): string {
  const keep = Math.max(200, Math.floor(keepTokens * 4));
  if (text.length <= keep) return text;
  const head = text.slice(0, Math.floor(keep * 0.75));
  const tail = text.slice(text.length - Math.floor(keep * 0.2));
  const dropped = estimateTokens(text.slice(head.length, text.length - tail.length));
  return `${head}\n\n[… Moka cut about ${dropped.toLocaleString("en-US")} tokens from the middle of this ${tool} result so the conversation fits the model's context window. Ask for a narrower result (a smaller page section, a deeper path, fewer rows) if you need what was cut. …]\n\n${tail}`;
}

/** Cut one tool-result part's output to about `keepTokens`, keeping files (images) as they are. */
function cutOutput(output: Output, keepTokens: number, tool: string): Output {
  if (output.type === "content" && Array.isArray(output.value)) {
    return { ...output, value: output.value.map((p: any) => (p?.type === "text" ? { ...p, text: cutText(p.text, keepTokens, tool) } : p)) };
  }
  const text = outputText(output);
  if (text === undefined) return output;
  return { type: output.type.startsWith("error") ? "error-text" : "text", value: cutText(text, keepTokens, tool) };
}

/**
 * Fit the messages into `budget` tokens (what's left of the window after the
 * system prompt, tool definitions and room for the reply) by cutting the
 * biggest tool results first. Returns the messages unchanged when they fit.
 */
export function fitToolResults(messages: ModelMessage[], budget: number): { messages: ModelMessage[]; trimmed: TrimmedResult[] } {
  const size = (m: ModelMessage[]) => Math.ceil(estimateTokens(JSON.stringify(m)) * SAFETY);
  let total = size(messages);
  if (total <= budget) return { messages, trimmed: [] };

  // Every tool result, biggest first.
  const results: Array<{ mi: number; pi: number; tool: string; toolCallId: string; tokens: number }> = [];
  messages.forEach((m, mi) => {
    if (m.role !== "tool" || !Array.isArray(m.content)) return;
    m.content.forEach((p: any, pi) => {
      if (p?.type !== "tool-result") return;
      const text = outputText(p.output ?? {});
      if (text) results.push({ mi, pi, tool: p.toolName, toolCallId: p.toolCallId, tokens: Math.ceil(estimateTokens(text) * SAFETY) });
    });
  });
  results.sort((a, b) => b.tokens - a.tokens);

  const out = messages.map((m) => (m.role === "tool" && Array.isArray(m.content) ? { ...m, content: [...m.content] } : m)) as ModelMessage[];
  const trimmed: TrimmedResult[] = [];
  for (const r of results) {
    if (total <= budget) break;
    const over = total - budget;
    const keep = Math.max(MIN_KEEP, r.tokens - over);
    if (keep >= r.tokens) continue;
    const part = (out[r.mi]!.content as any[])[r.pi];
    (out[r.mi]!.content as any[])[r.pi] = { ...part, output: cutOutput(part.output, Math.floor(keep / SAFETY), r.tool) };
    const after = Math.ceil(estimateTokens(outputText((out[r.mi]!.content as any[])[r.pi].output) ?? "") * SAFETY);
    total -= r.tokens - after;
    trimmed.push({ tool: r.tool, toolCallId: r.toolCallId, from: Math.round(r.tokens / SAFETY), to: Math.round(after / SAFETY) });
  }
  return { messages: out, trimmed };
}

/** The biggest tool result in these messages, for saying what filled the context. */
export function largestToolResult(messages: ModelMessage[]): { tool: string; tokens: number } | undefined {
  let best: { tool: string; tokens: number } | undefined;
  for (const m of messages) {
    if (m.role !== "tool" || !Array.isArray(m.content)) continue;
    for (const p of m.content as any[]) {
      if (p?.type !== "tool-result") continue;
      const tokens = estimateTokens(outputText(p.output ?? {}) ?? "");
      if (!best || tokens > best.tokens) best = { tool: p.toolName, tokens };
    }
  }
  return best;
}

/** "maximum context length is 262144 tokens" and friends: the window a server reports when a prompt is too big. */
export function reportedContextWindow(message: string): number | undefined {
  const m = /(?:maximum context length|context length|context window|context size|max(?:imum)? (?:context|tokens))[^\d]{0,24}(\d{3,8})/i.exec(message);
  const n = m ? Number(m[1]) : NaN;
  return Number.isFinite(n) && n >= 512 ? n : undefined;
}
