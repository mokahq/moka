import { mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { startSandbox } from "../src/index.js";
import { eventsOfRun, matchesRun, runFileName, summarizeRuns } from "../web/src/runs";
import { argPairs, isFlat, resultPreview, resultText } from "../web/src/toolText";
import type { MokaEvent } from "../web/src/types";
import { startFakeLlm } from "./fake-llm.js";

let n = 0;
const ev = (e: Partial<MokaEvent>): MokaEvent => ({ id: `e${++n}`, ts: 1000 + n, kind: "log", title: "", ...e }) as MokaEvent;

describe("inspector runs", () => {
  it("names each run by your message, newest first, with what it took", () => {
    const events = [
      ev({ kind: "run.start", runId: "r1", title: "Run started · Qwen (qwen3)", data: { model: "qwen3", prompt: "Book a table for 2" } }),
      ev({ kind: "tool.call", runId: "r1", title: "demo › book_table", data: { id: "call_1" } }),
      ev({ kind: "tool.error", runId: "r1", title: "book_table failed", level: "error" }),
      ev({ kind: "run.finish", runId: "r1", title: "Run finished", durationMs: 900, data: { totalTokens: 1200 } }),
      ev({ kind: "run.start", runId: "r2", title: "Run started · Qwen (qwen3)", data: { model: "qwen3" } }),
      ev({ kind: "run.error", runId: "r2", title: "boom", durationMs: 50 }),
    ];
    const runs = summarizeRuns(events);
    expect(runs.map((r) => [r.runId, r.label, r.hasPrompt, r.status, r.toolCalls, r.errors, r.tokens])).toEqual([
      ["r2", "Qwen (qwen3)", false, "error", 0, 0, undefined],
      ["r1", "Book a table for 2", true, "done", 1, 1, 1200],
    ]);
    expect(matchesRun(runs[1]!, "table")).toBe(true);
    expect(matchesRun(runs[1]!, "zuni")).toBe(false);
    expect(runFileName(runs[1]!)).toMatch(/^moka-run-book-a-table-for-2-\d{4}-\d{2}-\d{2}-\d{4}\.json$/);
  });

  it("takes a run's own events and the MCP messages of its tool calls, not another run's", () => {
    const start = ev({ kind: "run.start", runId: "r1", data: { prompt: "hi" } });
    const call = ev({ kind: "tool.call", runId: "r1", data: { id: "call_1" } });
    const request = ev({ kind: "mcp.rpc", serverId: "demo", rpc: { id: "5", method: "tools/call", callId: "call_1" } });
    const response = ev({ kind: "mcp.rpc", serverId: "demo", rpc: { id: "5", pairId: request.id, outcome: "ok" } });
    const other = ev({ kind: "mcp.rpc", serverId: "demo", rpc: { id: "6", method: "tools/call", callId: "call_9" } });
    const init = ev({ kind: "mcp.rpc", serverId: "demo", rpc: { id: "0", method: "initialize" } });
    const step = ev({ kind: "agent.event", runId: "r1" });
    const nested = ev({ kind: "log", parentId: step.id });
    const otherRun = ev({ kind: "run.start", runId: "r2" });
    expect(eventsOfRun([start, init, call, request, other, response, step, nested, otherRun], "r1").map((e) => e.id)).toEqual([start, call, request, response, step, nested].map((e) => e.id));
  });

  it("puts your message on the run's start event", async () => {
    const fake = await startFakeLlm("none", {});
    const home = mkdtempSync(path.join(os.tmpdir(), "moka-runs-"));
    const configPath = path.join(home, "moka.json");
    writeFileSync(configPath, JSON.stringify({ version: 1, llms: [{ id: "f", name: "F", provider: "openai-compatible", model: "f-1", baseURL: fake.baseURL }], mcpServers: [], workspaces: [{ id: "w", name: "W", llmId: "f", mcpServerIds: [], skillIds: [] }] }));
    const sb = await startSandbox({ port: 0, configPath, token: false, env: { ...process.env, MOKA_HOME: home }, ui: false });
    try {
      for await (const _ of sb.engine.chat({ messages: [{ role: "user", content: "earlier" }, { role: "assistant", content: "ok" }, { role: "user", content: "What's the weather in Lisbon?" }] })) void _;
      const start = sb.engine.bus.history().find((e) => e.kind === "run.start");
      expect((start?.data as any).prompt).toBe("What's the weather in Lisbon?");
    } finally {
      await sb.close();
      await fake.close();
    }
  }, 30_000);
});

describe("tool card text", () => {
  it("shows arguments as short key-value pairs", () => {
    expect(argPairs({ restaurant: "Nopa", party_size: 4, notes: "a ".repeat(60), tags: ["a", "b"], extra: { x: 1 }, more: true })).toEqual({
      pairs: [
        ["restaurant", "Nopa"],
        ["party_size", "4"],
        ["notes", `${"a ".repeat(60).replace(/\s+/g, " ").slice(0, 47)}…`],
        ["tags", "a, b"],
      ],
      more: 2,
    });
    expect(argPairs({})).toEqual({ pairs: [], more: 0 });
    expect(isFlat({ a: 1, b: ["x"] })).toBe(true);
    expect(isFlat({ a: { b: 1 } })).toBe(false);
  });

  it("reads a result's text from MCP content, a string or structured content", () => {
    expect(resultText({ content: [{ type: "text", text: "42" }, { type: "image" }] })).toBe("42\n[image]");
    expect(resultText("Fetch failed")).toBe("Fetch failed");
    expect(resultText({ content: [], structuredContent: { ok: true } })).toBe('{"ok":true}');
    expect(resultText({ content: [] })).toBeUndefined();
    expect(resultPreview({ content: [{ type: "text", text: "Allowed directories:\n/Users/me/projects" }] })).toBe("Allowed directories: /Users/me/projects");
    expect(resultPreview({ content: [{ type: "text", text: '[\n  {\n    "name": "src",\n    "type": "directory"\n  }\n]' }] })).toBe('[{"name":"src","type":"directory"}]');
  });
});
