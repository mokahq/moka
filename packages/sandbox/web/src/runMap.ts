import type { MokaEvent } from "./types";

/**
 * A run as a map: the model's steps, the tool calls each made (with the wait
 * for your approval), the servers they went to, how full the context was at
 * each step, and how the run ended. Built only from the run's events, so it
 * shows what happened and nothing more.
 */

export interface MapApproval {
  start: number;
  end?: number;
  outcome?: string;
}

export interface MapCall {
  id: string;
  /** The tool.call event, to open in the inspector. */
  eventId: string;
  tool: string;
  server: string;
  input?: unknown;
  /** When the model asked for it (ms from the run's start). */
  start: number;
  /** When it finished. */
  end?: number;
  approval?: MapApproval;
  status: "running" | "ok" | "error";
  error?: string;
  errorClass?: string;
  attempt?: number;
  /** Size of the result as sent back, and its rough token count. */
  bytes?: number;
  tokens?: number;
  /** Moka cut the result to fit the context window. */
  trimmed?: { from: number; to: number };
  /** The result is a large share of the context (or large outright). */
  oversized?: boolean;
  step: number;
}

export interface MapStep {
  n: number;
  eventId?: string;
  start: number;
  end?: number;
  inputTokens?: number;
  outputTokens?: number;
  finish?: string;
  /** What the model said or thought, briefly. */
  text?: string;
  reasoning?: string;
  calls: MapCall[];
  /** The request was refused (context overflow, an API error). */
  failed?: boolean;
}

export interface MapServer {
  name: string;
  calls: number;
  failed: number;
  approvals: number;
  approvalMs: number;
  largest?: { tool: string; bytes: number };
}

export interface RunMapData {
  runId: string;
  prompt?: string;
  model?: string;
  startedAt: number;
  durationMs: number;
  status: "running" | "done" | "error";
  steps: MapStep[];
  servers: MapServer[];
  contextWindow?: number;
  error?: string;
  overflow?: { prompt?: number; window?: number };
  /** The model's last words, when it answered. */
  answer?: string;
  totals: { modelMs: number; approvalMs: number; toolMs: number };
}

const num = (s: string | undefined) => (s ? Number(s.replace(/[,\s]/g, "")) : undefined);

/** Sizes of a tool result as the inspector holds it (big payloads are kept as a preview plus their byte count). */
function resultBytes(e: MokaEvent): number | undefined {
  const d = e.data as any;
  if (!d) return undefined;
  if (d.truncated && typeof d.bytes === "number") return d.bytes;
  try {
    return JSON.stringify(d.output ?? d).length;
  } catch {
    return undefined;
  }
}

export function buildRunMap(events: MokaEvent[], runId: string): RunMapData | undefined {
  const own = events.filter((e) => e.runId === runId);
  const start = own.find((e) => e.kind === "run.start");
  if (!start) return undefined;
  const t0 = start.ts;
  const at = (e: MokaEvent) => e.ts - t0;
  const sd = (start.data ?? {}) as Record<string, any>;

  const steps: MapStep[] = [];
  const calls = new Map<string, MapCall>();
  const approvals = new Map<string, MapApproval>();
  const approvalOf = new Map<string, string>(); // interaction id → tool call id
  let contextWindow: number | undefined;
  let end: MokaEvent | undefined;
  let answer: string | undefined;

  // Approvals belong to tool calls through the interaction's toolCallId (its events carry no run id).
  const callIds = new Set(own.filter((e) => e.kind === "tool.call").map((e) => String((e.data as any)?.id ?? "")));
  for (const e of events) {
    if (e.kind === "interaction.request") {
      const i = e.data as any;
      if (i?.kind === "tool-approval" && callIds.has(String(i.toolCallId))) {
        approvalOf.set(i.id, String(i.toolCallId));
        approvals.set(String(i.toolCallId), { start: at(e) });
      }
    } else if (e.kind === "interaction.resolved") {
      const r = e.data as any;
      const callId = approvalOf.get(r?.id);
      const a = callId ? approvals.get(callId) : undefined;
      if (a) Object.assign(a, { end: at(e), outcome: r.outcome === "cancelled" ? "cancelled" : r.response?.approved === false ? "declined" : "approved" });
    }
  }

  const current = () => steps[steps.length - 1];
  for (const e of own) {
    const d = (e.data ?? {}) as Record<string, any>;
    switch (e.kind) {
      case "llm.request": {
        if (typeof d.contextWindow === "number") contextWindow = d.contextWindow;
        steps.push({ n: steps.length + 1, eventId: e.id, start: at(e), calls: [] });
        break;
      }
      case "llm.response": {
        const s = current();
        if (!s) break;
        s.end = at(e);
        s.inputTokens = d.usage?.inputTokens;
        s.outputTokens = d.usage?.outputTokens;
        s.finish = d.finishReason;
        s.text = d.output?.text;
        s.reasoning = d.output?.reasoning;
        if (d.output?.text) answer = d.output.text;
        break;
      }
      case "tool.call": {
        const s = current();
        const m = /^(.*?) › (\S+)/.exec(e.title);
        const call: MapCall = {
          id: String(d.id),
          eventId: e.id,
          tool: m?.[2] ?? e.title,
          server: m?.[1] ?? "",
          input: d.input,
          start: at(e),
          status: "running",
          step: s?.n ?? 1,
          ...(d.lineage?.attempt > 1 ? { attempt: d.lineage.attempt } : {}),
        };
        const a = approvals.get(call.id);
        if (a) call.approval = a;
        calls.set(call.id, call);
        s?.calls.push(call);
        break;
      }
      case "tool.result":
      case "tool.error": {
        // Older exports kept only a preview of big results, without the call's id: the earliest open call of that tool.
        const name = /^(\S+) [✓✗]/.exec(e.title)?.[1];
        const call = calls.get(String(d.id)) ?? [...calls.values()].find((c) => c.status === "running" && c.tool === name);
        if (!call) break;
        call.end = at(e);
        call.status = e.kind === "tool.error" ? "error" : "ok";
        if (e.kind === "tool.error") {
          call.error = typeof d.error === "string" ? d.error : e.title;
          call.errorClass = d.errorClass;
        } else {
          call.bytes = resultBytes(e);
          call.tokens = call.bytes !== undefined ? Math.ceil(call.bytes / 4) : undefined;
        }
        break;
      }
      case "log": {
        for (const t of (d.trimmed ?? []) as Array<{ toolCallId: string; from: number; to: number }>) {
          const call = calls.get(t.toolCallId);
          if (call) call.trimmed = { from: t.from, to: t.to };
        }
        break;
      }
      case "run.finish":
      case "run.error":
        end = e;
        break;
    }
  }

  const status = end?.kind === "run.error" ? "error" : end ? "done" : "running";
  const durationMs = end ? (end.durationMs ?? at(end)) : Math.max(0, ...own.map(at));
  let overflow: RunMapData["overflow"];
  let error: string | undefined;
  if (end?.kind === "run.error") {
    error = end.title;
    const msg = `${end.title} ${JSON.stringify(end.data ?? "")}`;
    if (/can't fit the prompt|context length|context window|context_length_exceeded|too many tokens/i.test(msg)) {
      overflow = {
        prompt: num(/prompt alone has ([\d,]+)|resulted in ([\d,]+) tokens|prompt is too long: ([\d,]+)/i.exec(msg)?.slice(1).find(Boolean)),
        window: num(/maximum context length is ([\d,]+)|context window is set to ([\d,]+)|([\d,]+) maximum/i.exec(msg)?.slice(1).find(Boolean)) ?? contextWindow,
      };
      if (!contextWindow && overflow.window) contextWindow = overflow.window;
    }
    // The request that failed never streamed, so it has no llm.request: it is the step after the last one.
    const last = steps[steps.length - 1];
    if (!last || last.end !== undefined || last.calls.length) {
      steps.push({ n: steps.length + 1, start: last?.end ?? 0, end: at(end), calls: [], failed: true, ...(overflow?.prompt ? { inputTokens: overflow.prompt } : {}) });
    } else {
      last.failed = true;
      last.end = at(end);
      if (overflow?.prompt) last.inputTokens = overflow.prompt;
    }
  }

  // Oversized: a large share of the window, or large outright when the window isn't known.
  const allCalls = steps.flatMap((s) => s.calls);
  for (const c of allCalls) if (c.tokens !== undefined && (contextWindow ? c.tokens > contextWindow * 0.25 : c.tokens > 25_000)) c.oversized = true;

  const servers: MapServer[] = [];
  for (const c of allCalls) {
    let s = servers.find((x) => x.name === c.server);
    if (!s) servers.push((s = { name: c.server, calls: 0, failed: 0, approvals: 0, approvalMs: 0 }));
    s.calls++;
    if (c.status === "error") s.failed++;
    if (c.approval) {
      s.approvals++;
      s.approvalMs += Math.max(0, (c.approval.end ?? c.approval.start) - c.approval.start);
    }
    if (c.bytes !== undefined && (!s.largest || c.bytes > s.largest.bytes)) s.largest = { tool: c.tool, bytes: c.bytes };
  }

  const span = (a?: number, b?: number) => (a !== undefined && b !== undefined ? Math.max(0, b - a) : 0);
  const totals = { modelMs: 0, approvalMs: 0, toolMs: 0 };
  for (const s of steps) totals.modelMs += span(s.start, s.calls[0]?.start ?? s.end);
  for (const c of allCalls) {
    const approvalMs = c.approval ? span(c.approval.start, c.approval.end) : 0;
    totals.approvalMs += approvalMs;
    totals.toolMs += span(c.approval?.end ?? c.start, c.end);
  }

  return {
    runId,
    prompt: typeof sd.prompt === "string" ? sd.prompt : undefined,
    model: sd.model ?? sd.agent,
    startedAt: t0,
    durationMs,
    status,
    steps,
    servers,
    ...(contextWindow ? { contextWindow } : {}),
    ...(error ? { error } : {}),
    ...(overflow ? { overflow } : {}),
    ...(status === "done" && answer ? { answer } : {}),
    totals,
  };
}

/** Where the time went, as the swimlanes draw it: one row per actor. */
export interface Span {
  lane: string;
  start: number;
  end: number;
  kind: "model" | "approval" | "tool" | "error" | "oversized";
  label: string;
  /** The map node it belongs to. */
  ref: string;
}

export function runSpans(map: RunMapData): { lanes: string[]; spans: Span[] } {
  const spans: Span[] = [];
  for (const s of map.steps) {
    const end = s.calls[0]?.start ?? s.end ?? s.start;
    spans.push({ lane: "Model", start: s.start, end: Math.max(end, s.start + 1), kind: s.failed ? "error" : "model", label: s.failed ? `step ${s.n} · refused` : `step ${s.n}`, ref: `step:${s.n}` });
    for (const c of s.calls) {
      if (c.approval) spans.push({ lane: "You", start: c.approval.start, end: c.approval.end ?? c.approval.start, kind: "approval", label: `approve ${c.tool}`, ref: `call:${c.id}` });
      const from = c.approval?.end ?? c.start;
      spans.push({ lane: c.server || "Tools", start: from, end: Math.max(c.end ?? from, from + 1), kind: c.status === "error" ? "error" : c.oversized ? "oversized" : "tool", label: c.tool, ref: `call:${c.id}` });
    }
  }
  const lanes = ["Model", ...(spans.some((s) => s.lane === "You") ? ["You"] : []), ...map.servers.map((s) => s.name || "Tools")];
  return { lanes, spans };
}

export function formatBytes(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)} MB` : n >= 1000 ? `${Math.round(n / 1000)} KB` : `${n} B`;
}

export function formatTok(n: number): string {
  return n >= 100_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}
