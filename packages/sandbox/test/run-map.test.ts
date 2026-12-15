import { describe, expect, it } from "vitest";
import { buildRunMap, runSpans } from "../web/src/runMap";
import type { MokaEvent } from "../web/src/types";

let n = 0;
const ev = (ts: number, e: Partial<MokaEvent>): MokaEvent => ({ id: `e${++n}`, ts: 1_000_000 + ts, kind: "log", title: "", ...e }) as MokaEvent;
const R = "run_1";

// A run like the one that overflowed: an approval, a failed call, a retry, a huge snapshot, then a request too big for the window.
const events: MokaEvent[] = [
  ev(0, { kind: "run.start", runId: R, title: "Run started · Qwen", data: { model: "qwen3", prompt: "Screenshot the article" } }),
  ev(70, { kind: "llm.request", runId: R, title: "→ step 1", data: { step: 1, contextWindow: 262144 } }),
  ev(1040, { kind: "tool.call", runId: R, title: "Playwright › browser_navigate", data: { id: "c1", input: { url: "https://en.wikipedia.org/wiki/X" } } }),
  ev(1041, { kind: "interaction.request", title: "Approval", data: { id: "i1", kind: "tool-approval", toolCallId: "c1" } }),
  ev(2540, { kind: "interaction.resolved", title: "Approval · approved", data: { id: "i1", kind: "tool-approval", outcome: "answered", response: { approved: true } } }),
  ev(2545, { kind: "tool.error", runId: R, title: "browser_navigate ✗ Protocol error", durationMs: 1505, data: { id: "c1", error: "Protocol error (browsingContext.create)", errorClass: "tool" } }),
  ev(2546, { kind: "llm.response", runId: R, title: "← tool-calls", data: { finishReason: "tool-calls", usage: { inputTokens: 37480, outputTokens: 90 }, output: { reasoning: "Open the page." } } }),
  ev(2590, { kind: "llm.request", runId: R, title: "→ step 2", data: { step: 2, contextWindow: 262144 } }),
  ev(3000, { kind: "tool.call", runId: R, title: "Playwright › browser_navigate · retry after an error (attempt 2)", data: { id: "c2", input: {}, lineage: { id: "l1", attempt: 2 } } }),
  ev(5000, { kind: "tool.result", runId: R, title: "browser_navigate ✓", durationMs: 2000, data: { id: "c2", output: "ok" } }),
  ev(5001, { kind: "llm.response", runId: R, title: "← tool-calls", data: { finishReason: "tool-calls", usage: { inputTokens: 37700, outputTokens: 40 } } }),
  ev(5050, { kind: "llm.request", runId: R, title: "→ step 3", data: { step: 3, contextWindow: 262144 } }),
  ev(5700, { kind: "tool.call", runId: R, title: "Playwright › browser_snapshot", data: { id: "c3", input: {} } }),
  // Older exports: the big result kept as a preview, without its id.
  ev(6340, { kind: "tool.result", runId: R, title: "browser_snapshot ✓", durationMs: 640, data: { truncated: true, preview: "{…", bytes: 703_100 } }),
  ev(6341, { kind: "llm.response", runId: R, title: "← tool-calls", data: { finishReason: "tool-calls", usage: { inputTokens: 38167, outputTokens: 45 } } }),
  ev(6600, { kind: "run.error", runId: R, level: "error", title: "Qwen can't fit the prompt in its context window. (This model's maximum context length is 262144 tokens, but the prompt alone has 268324 tokens)", durationMs: 6600 }),
];

describe("run map", () => {
  const map = buildRunMap(events, R)!;

  it("lays the run out as steps with their calls, and how it ended", () => {
    expect(map.prompt).toBe("Screenshot the article");
    expect(map.status).toBe("error");
    expect(map.steps.map((s) => [s.n, s.inputTokens, s.calls.map((c) => c.tool), !!s.failed])).toEqual([
      [1, 37480, ["browser_navigate"], false],
      [2, 37700, ["browser_navigate"], false],
      [3, 38167, ["browser_snapshot"], false],
      // The refused request never streamed: a step of its own, with the size the server reported.
      [4, 268324, [], true],
    ]);
    expect(map.overflow).toEqual({ prompt: 268324, window: 262144 });
    expect(map.contextWindow).toBe(262144);
  });

  it("knows each call's approval, failure, retry and result size", () => {
    const [c1, c2, c3] = map.steps.flatMap((s) => s.calls);
    expect(c1).toMatchObject({ server: "Playwright", status: "error", error: "Protocol error (browsingContext.create)", approval: { start: 1041, end: 2540, outcome: "approved" } });
    expect(c2).toMatchObject({ status: "ok", attempt: 2 });
    expect(c3).toMatchObject({ status: "ok", bytes: 703_100, oversized: true });
    expect(map.servers).toEqual([{ name: "Playwright", calls: 3, failed: 1, approvals: 1, approvalMs: 1499, largest: { tool: "browser_snapshot", bytes: 703_100 } }]);
  });

  it("splits the time between the model, you and the tools, and draws a lane for each", () => {
    expect(map.totals).toEqual({ modelMs: (1040 - 70) + (3000 - 2590) + (5700 - 5050) + (6600 - 6341), approvalMs: 1499, toolMs: 5 + 2000 + 640 });
    const { lanes, spans } = runSpans(map);
    expect(lanes).toEqual(["Model", "You", "Playwright"]);
    expect(spans.filter((s) => s.lane === "Playwright").map((s) => s.kind)).toEqual(["error", "tool", "oversized"]);
    expect(spans.find((s) => s.lane === "Model" && s.kind === "error")?.label).toBe("step 4 · refused");
  });

  it("marks results Moka cut to fit, and a finished run's answer", () => {
    const ok = [
      ev(0, { kind: "run.start", runId: "r2", data: { prompt: "hi" } }),
      ev(10, { kind: "llm.request", runId: "r2", data: { step: 1 } }),
      ev(20, { kind: "tool.call", runId: "r2", title: "Browser › browser_snapshot", data: { id: "x1", input: {} } }),
      ev(30, { kind: "tool.result", runId: "r2", title: "browser_snapshot ✓", data: { id: "x1", output: "a".repeat(400_000) } }),
      ev(40, { kind: "llm.response", runId: "r2", data: { usage: { inputTokens: 900 } } }),
      ev(50, { kind: "log", runId: "r2", level: "warn", title: "Step 2: cut browser_snapshot", data: { trimmed: [{ toolCallId: "x1", tool: "browser_snapshot", from: 100_000, to: 20_000 }] } }),
      ev(60, { kind: "llm.request", runId: "r2", data: { step: 2 } }),
      ev(90, { kind: "llm.response", runId: "r2", data: { usage: { inputTokens: 21_000 }, output: { text: "Done." } } }),
      ev(95, { kind: "run.finish", runId: "r2", durationMs: 95, data: { totalTokens: 22_000 } }),
    ];
    const m = buildRunMap(ok, "r2")!;
    expect(m.status).toBe("done");
    expect(m.answer).toBe("Done.");
    expect(m.steps[0]!.calls[0]).toMatchObject({ trimmed: { from: 100_000, to: 20_000 }, oversized: true });
    expect(buildRunMap(ok, "nope")).toBeUndefined();
  });
});

import { safeEvent } from "../src/server.js";

describe("big event payloads", () => {
  it("keep the fields that tie them to the run when shortened", () => {
    const out = safeEvent({ kind: "tool.result", data: { id: "call_9", errorClass: "tool", lineage: { id: "l", attempt: 2 }, output: "x".repeat(300_000) } });
    expect(out.data).toMatchObject({ id: "call_9", errorClass: "tool", lineage: { id: "l", attempt: 2 }, truncated: true, bytes: expect.any(Number) });
    expect((out.data as any).output).toBeUndefined();
    const small = { kind: "x", data: { id: "a" } };
    expect(safeEvent(small)).toBe(small);
  });
});
