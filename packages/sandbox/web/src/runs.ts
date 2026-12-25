import type { MokaEvent } from "./types";

/** One run as the inspector lists it: named by the message that started it. */
export interface RunSummary {
  runId: string;
  startedAt: number;
  /** The user's message (or the run's title for runs without one). */
  label: string;
  hasPrompt: boolean;
  model?: string;
  fork?: boolean;
  status: "running" | "done" | "error";
  durationMs?: number;
  tokens?: number;
  toolCalls: number;
  /** Errors along the way (failed tool calls…), whether or not the run failed. */
  errors: number;
  events: number;
}

/** The runs in these events, newest first. */
export function summarizeRuns(events: MokaEvent[]): RunSummary[] {
  const runs = new Map<string, RunSummary>();
  for (const e of events) {
    if (!e.runId) continue;
    let run = runs.get(e.runId);
    if (!run) {
      run = { runId: e.runId, startedAt: e.ts, label: e.title ?? "Run", hasPrompt: false, status: "running", toolCalls: 0, errors: 0, events: 0 };
      runs.set(e.runId, run);
    }
    run.events++;
    if ((e.level === "error" || e.kind === "tool.error") && e.kind !== "run.error") run.errors++;
    const data = (e.data ?? {}) as Record<string, any>;
    if (e.kind === "run.start") {
      run.startedAt = e.ts;
      const prompt = typeof data.prompt === "string" ? data.prompt.trim() : "";
      run.label = prompt || String(e.title ?? "").replace(/^Run started · /, "") || "Run";
      run.hasPrompt = Boolean(prompt);
      run.model = data.model ?? data.agent ?? data.service;
      run.fork = Boolean(data.forkOf);
    } else if (e.kind === "run.finish") {
      run.status = "done";
      run.durationMs = e.durationMs;
      run.tokens = typeof data.totalTokens === "number" ? data.totalTokens : run.tokens;
    } else if (e.kind === "run.error") {
      run.status = "error";
      run.durationMs = e.durationMs;
    } else if (e.kind === "tool.call") run.toolCalls++;
  }
  return [...runs.values()].sort((a, b) => b.startedAt - a.startedAt);
}

/**
 * Which events belong to a run: its own, the MCP messages of its tool calls
 * (linked by call id), and anything nested under those.
 */
export function eventsOfRun(events: MokaEvent[], runId: string): MokaEvent[] {
  const callIds = new Set<string>();
  for (const e of events) if (e.runId === runId && e.kind === "tool.call" && (e.data as any)?.id) callIds.add(String((e.data as any).id));
  const ids = new Set<string>();
  const out: MokaEvent[] = [];
  for (const e of events) {
    const mine = e.runId === runId || (e.rpc?.callId !== undefined && callIds.has(e.rpc.callId)) || (e.parentId !== undefined && ids.has(e.parentId)) || (e.rpc?.pairId !== undefined && ids.has(e.rpc.pairId));
    if (!mine) continue;
    ids.add(e.id);
    out.push(e);
  }
  return out;
}

export function matchesRun(run: RunSummary, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return String(run.label ?? "").toLowerCase().includes(q) || (run.model ?? "").toLowerCase().includes(q) || run.runId.toLowerCase().includes(q);
}

/** A file name from the run's message: "moka-run-book-a-table-for-2-2026-12-13-1402.json". */
export function runFileName(run: RunSummary): string {
  const slug = String(run.label ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "run";
  const d = new Date(run.startedAt);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `moka-run-${slug}-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
}
